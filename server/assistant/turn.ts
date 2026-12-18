import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { calendarDayInTimeZone, parseTimeZone, UTC_TIME_ZONE } from '../../shared/lead-filters';
import { pageTitles, type View } from '../../shared/project-nav';
import type { Lead, User } from '../../shared/types';
import { HttpError } from '../validation';
import { liveAccess } from './access';
import { saveAction, type Plan } from './actions';
import { AiFailure } from './converse';
import { emailRequest, prepareEmail } from './email-help';
import { briefRequest, renderBrief } from './company-brief';
import { companySources } from './company-sources';
import { activePracticeTurn, coachTurn, parseCoachReply } from './coach-turn';
import { hasCitation, hasCitationInValue } from './answers';
import { boundedConverse, meteredConverse } from './metering';
import { modelName, safeText } from './projections';
import type { AssistantDeps } from './routes';
import { assistantReady, configKey, readAssistantSettings } from './settings';
import { observeSelectedSkill } from '../assistant-quality';
import { pickSkill, systemPrompt } from './skills';
import { historyFor, linksJson, ownedThread, readThread } from './threads';
import { runTool, toolSpecs } from './tools';
import type { ChatMessage, LinkTarget } from './types';

const question = z.strictObject({
  thread_id: z.uuid().nullable(),
  text: z
    .string()
    .min(1)
    .max(4000)
    .refine((value) => !!value.trim()),
  context: z.strictObject({
    view: z.enum(Object.keys(pageTitles) as View[]),
    company_id: z.int().positive().nullable(),
  }),
  tz: z.string().max(100),
});
const locked = 'The assistant is not switched on yet.';
const refused = '{"error":"Tool limit reached."}';
const onePlan = '{"error":"One assignment at a time."}';

/**
 * A search can read 20 companies for an answer that names one. Show the named ones, or the first few
 * when the answer names none in full.
 */
export function linksFor(answer: string, read: Array<{ target: LinkTarget; name: string }>) {
  const text = answer.toLowerCase();
  const named = read.filter(({ name }) => name && text.includes(name.toLowerCase()));
  return (named.length ? named : read.slice(0, 5)).map(({ target }) => target);
}

export function createTurns(deps: AssistantDeps) {
  const { db, getConfig, clock } = deps;
  const base = boundedConverse(deps);
  const recent = new Map<number, number[]>();
  // One entry per answering account, even when several share the same project.
  const active = new Map<number, number>();
  const busy = (id: number) => [...active.values()].includes(id);

  async function run(projectId: number, user: User, sessionHash: string, body: unknown) {
    const start = clock();
    const deadline = start + 60_000;
    const { id: accountId, role } = user;
    const access = liveAccess(db, { projectId, accountId, role, sessionHash });
    access();
    const config = { ...getConfig() };
    if (!assistantReady(db, config).ready) throw new HttpError(409, locked);
    const key = configKey(config);
    const { thread_id, text, context, tz } = question.parse(body);
    const times = (recent.get(accountId) ?? []).filter((time) => time > start - 15 * 60_000);
    if (times.length >= 20) throw new HttpError(429, 'You can send 20 messages in 15 minutes.');
    recent.set(accountId, [...times, start]);
    if (active.has(accountId)) throw new HttpError(409, 'Wait for the current answer.');
    active.set(accountId, projectId);
    try {
      const hint = context.company_id;
      const thread = thread_id ? ownedThread(db, projectId, user, thread_id) : null;
      const coachCtx = { db, ...access(), clock };
      const activePractice = activePracticeTurn(coachCtx, text, hint, thread_id, key);
      const email = activePractice ? null : emailRequest(db, projectId, text, hint);
      const brief = activePractice || email ? null : briefRequest(db, projectId, text, hint);
      const coach = activePractice ?? (email || brief ? null : coachTurn(coachCtx, text, hint, key));
      const companyId =
        email?.id ??
        brief?.id ??
        (hint && db.prepare('SELECT 1 FROM leads WHERE project_id=? AND id=?').get(projectId, hint)
          ? hint
          : null);
      const skill = coach
        ? { id: coach.skill, title: 'Coach', body: '', roles: [role], tools: [] }
        : email
          ? { id: 'email-help', title: 'Email help', body: '', roles: [role], tools: [] }
          : pickSkill(context.view, companyId, role, brief?.kind);
      observeSelectedSkill(skill.id);
      if (!skill.roles.includes(role))
        throw new HttpError(403, 'Only a BDA or Manager can ask why to contact a company.');
      const today = calendarDayInTimeZone(start, parseTimeZone(tz) ?? UTC_TIME_ZONE);
      const system = systemPrompt(skill, { role, today, companyId });
      const tools = toolSpecs(skill, role);
      const messages: ChatMessage[] =
        thread && !coach && !email && !brief ? historyFor(db, thread, key, start) : [];
      if (!coach && !email && !brief) messages.push({ role: 'user', content: text });

      function checkTime() {
        if (clock() >= deadline) throw new AiFailure('timeout');
      }
      const send = meteredConverse(db, base, {
        projectId,
        actor: user.name,
        clock,
        beforeSend() {
          access();
          const live = getConfig();
          if (
            !assistantReady(db, live).ready ||
            configKey(live) !== key ||
            live.api_key !== config.api_key ||
            live.source !== config.source
          )
            throw new HttpError(409, locked);
          return { monthlyTokens: readAssistantSettings(db).monthly_tokens };
        },
      });

      const cache = new Map<string, ReturnType<typeof runTool>>();
      const names: string[] = [];
      const ownerLabels = new Map<number, string>();
      const links = new Map<number, LinkTarget>();
      let plan: Plan | undefined;
      let saveEmailOrigin: (() => void) | undefined;
      let remaining = 60_000;
      let answer = '';
      if (coach) {
        let data: unknown;
        if (coach.input) {
          const reply = await send(config, {
            system: coach.system,
            messages: [{ role: 'user', content: JSON.stringify(coach.input) }],
            tools: [],
            max_tokens: 4000,
            deadline,
          });
          if (reply.tool_calls.length) throw new AiFailure('reply');
          data = parseCoachReply(reply.content);
        }
        const current = access();
        const output = coach.finish(data);
        if (
          output.plan?.request.kind === 'training' &&
          current.project.revision !== output.plan.request.revision
        )
          throw new HttpError(409, 'Training changed. Ask again.');
        answer = output.answer;
        plan = output.plan;
        if (coach.link?.company_id) links.set(coach.link.company_id, coach.link);
      } else if (email) {
        const input = prepareEmail({ db, ...access(), clock }, email);
        let raw = '';
        if (!input.skipModel) {
          const reply = await send(config, {
            system: input.system,
            messages: [{ role: 'user', content: JSON.stringify(input.input) }],
            tools: [],
            max_tokens: 1000,
            deadline,
          });
          if (reply.tool_calls.length) throw new AiFailure('reply');
          raw = reply.content;
        }
        access();
        plan = input.finish(raw);
        saveEmailOrigin = input.saveOrigin;
        answer =
          (plan.request.category
            ? 'Suggested category is ' +
              plan.request.category.toLowerCase().replaceAll('_', ' ') +
              '. '
            : '') +
          (plan.kind === 'draft'
            ? 'Confirm to open the composer. Only Send there delivers an email.'
            : 'Review the proposed change and press Confirm to apply it.');
        links.set(email.id, input.link);
      } else if (brief) {
        const current = access();
        const input = companySources(
          db,
          current.project,
          current.user,
          brief.id,
          brief.kind,
          start,
        );
        const reply = await send(config, {
          system,
          messages: [{ role: 'user', content: JSON.stringify(input.sections) }],
          tools: [],
          max_tokens: 1000,
          deadline,
        });
        if (reply.tool_calls.length) throw new AiFailure('reply');
        answer = renderBrief(brief.kind, input, reply.content);
        links.set(brief.id, input.link);
      }
      for (let pass = 1; !coach && !email && !brief && pass <= 8; pass++) {
        checkTime();
        access();
        const reply = await send(config, {
          system,
          messages,
          tools: pass === 8 ? [] : tools,
          max_tokens: 4000,
          deadline,
        });
        checkTime();
        const { tool_calls, provider_data, content } = reply;
        if (!tool_calls.length) {
          if (!content.trim()) throw new AiFailure('reply');
          answer = content;
          break;
        }
        if (pass === 8) throw new AiFailure('reply');
        messages.push({ role: 'assistant', content: safeText(content), tool_calls, provider_data });
        for (const [i, call] of tool_calls.entries()) {
          checkTime();
          const current = access();
          let result = refused;
          if (plan && call.name.startsWith('propose_')) {
            result =
              call.name === 'propose_assignment'
                ? onePlan
                : '{"error":"One proposed change at a time."}';
          } else if (i < 4) {
            const cacheKey = JSON.stringify([call.name, call.arguments]);
            let output = cache.get(cacheKey);
            if (!output && cache.size < 12) {
              output = runTool(
                {
                  db,
                  ...current,
                  companyId,
                  text,
                  tz,
                  clock,
                  ownerLabels,
                  companyOps: deps.discovery
                    ? { model: config.model, key, discovery: deps.discovery() }
                    : undefined,
                  funnels: deps.funnels,
                },
                skill,
                call.name,
                call.arguments,
              );
              cache.set(cacheKey, output);
              if (tools.some((tool) => tool.name === call.name)) names.push(call.name);
            }
            if (output && output.content.length <= remaining) {
              result = output.content;
              plan ??= output.plan;
              for (const link of output.links) {
                if (link.company_id !== null) links.set(link.company_id, link);
              }
            }
          }
          remaining -= result.length;
          if (remaining < 0) throw new AiFailure('reply');
          messages.push({ role: 'tool', tool_call_id: call.id, content: result });
        }
      }

      if (
        coach?.skill !== 'approved-answer' &&
        (hasCitation(answer) || (plan && hasCitationInValue(plan)))
      ) {
        answer = 'Ask for an approved answer to look up a verified quotation.';
        plan = undefined;
        links.clear();
      }
      return db
        .transaction(() => {
          checkTime();
          const { user: owner } = access();
          const id = thread_id ?? randomUUID();
          const at = new Date(clock()).toISOString();
          if (thread_id) {
            ownedThread(db, projectId, owner, id);
            db.prepare(
              `UPDATE assistant_threads SET updated_at=?
            WHERE project_id=? AND account_id=? AND role=? AND id=?`,
            ).run(at, projectId, accountId, role, id);
          } else {
            db.prepare(
              `INSERT INTO assistant_threads(id,project_id,account_id,role,title,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?)`,
            ).run(id, projectId, accountId, role, [...text].slice(0, 60).join(''), at, at);
          }
          const insert = db.prepare(`INSERT INTO assistant_messages
          (project_id,thread_id,author,content,skill,config_key,tools_json,links_json,created_at)
          VALUES(?,?,?,?,?,?,?,?,?)`);
          insert.run(projectId, id, 'person', text, skill.id, key, '[]', '[]', at);
          const read = [...links.values()].flatMap((target) => {
            const lead = db
              .prepare('SELECT * FROM leads WHERE project_id=? AND id=? AND created_at=?')
              .get(projectId, target.company_id, target.company_created_at) as Lead | undefined;
            return lead ? [{ target, name: modelName(db, lead) }] : [];
          });
          const { lastInsertRowid } = insert.run(
            projectId,
            id,
            'assistant',
            // Numbered owners only have meaning in the live answer.
            ownerLabels.size ? answer.replace(/\bPerson\s+#?\d+\b/gi, 'A teammate') : answer,
            skill.id,
            key,
            JSON.stringify(names),
            linksJson(linksFor(answer, read)),
            at,
          );
          if (plan) {
            const messageId = Number(lastInsertRowid);
            saveAction(db, { projectId, threadId: id, messageId, accountId }, plan, clock);
            saveEmailOrigin?.();
          }
          const message = readThread(db, projectId, owner, id, undefined, clock).messages.at(-1)!;
          checkTime();
          return { thread_id: id, message: { ...message, content: answer } };
        })
        .immediate();
    } finally {
      active.delete(accountId);
    }
  }

  return { run, busy, active };
}
