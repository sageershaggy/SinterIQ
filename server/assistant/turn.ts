import { conversation, latestUndo } from './conversation';
import { choiceAnswer } from './followups';
import type { ToolContext } from './tools';
import { engineText, engineArguments } from './card-input';
import { contextOf, guardConfig } from '../ai-dispatch';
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
import { activePracticeTurn, coachTurn, companyQuestion, parseCoachReply } from './coach-turn';
import { hasCitation, hasCitationInValue } from './answers';
import { holdback } from './holdback';
import { boundedConverse, meteredConverse } from './metering';
import { liveTransport, type LiveTransport } from './live';
import { modelName, privacy, safeText } from './projections';
import { getInternalLead } from '../lead-query';
import type { AssistantDeps } from './routes';
import { assistantReady, configKey, projectAssistantSettings } from './settings';
import { observeSelectedSkill } from '../assistant-quality';
import { pickSkill, systemPrompt } from './skills';
import { historyFor, linksJson, ownedThread, readThread } from './threads';
import { runTool, toolSpecs, isKnownTool } from './tools';
import { cardTools, builderOrSendRequest, threadCompanyIds } from './intent';
import { redactResult, screenRequest } from './redact';
import { sendEnabled, toolsEnabled, type GuardCode } from './guard';
import { reserveToolRun } from './limits';
import { attachPlan, newTurnId, recordToolEvent } from './audit';

const gateText: Record<GuardCode | 'daily_limit', string> = {
  workspace_off: 'Assistant tools are off for this workspace.',
  project_off: 'Assistant tools are off for this project.',
  person_blocked: 'Assistant tools are off for this person in this project.',
  daily_limit: 'The daily limit for Assistant tool use is reached. Try again tomorrow.',
};

function parsedArgs(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
import type { ChatMessage, LinkTarget } from './types';

const question = z.strictObject({
  thread_id: z.uuid().nullable(),
  answer: choiceAnswer.optional(),
  retry_action_id: z.uuid().optional(),
  text: z
    .string()
    .min(1)
    .max(4000)
    .refine((value) => !!value.trim())
    .optional(),
  context: z.strictObject({
    view: z.enum(Object.keys(pageTitles) as View[]),
    company_id: z.int().positive().nullable(),
  }),
  tz: z.string().max(100),
  client_turn_id: z
    .string()
    .regex(/^[A-Za-z0-9-]{8,64}$/)
    .optional(),
});

/** Progress for a live (streamed) answer. Tool names only, never arguments or results. */
export type TurnEvent =
  | { type: 'ack'; thread_id?: string; engine?: 'agy' | 'codex' }
  | { type: 'delta'; text: string }
  | { type: 'delta_reset' }
  | { type: 'step'; tool: string; state: 'running' | 'done' | 'cached' | 'refused' | 'failed' }
  | { type: 'thinking'; pass: number };
export interface TurnLive {
  signal?: AbortSignal;
  onEvent?: (event: TurnEvent) => void;
}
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
  const { db, clock } = deps;
  // An in-house project on agy chats on the live engine route; every other project on its key.
  const getConfig = (id: number) => deps.liveConfig?.(id) ?? deps.getConfig(id);
  const base = boundedConverse(deps);
  const recent = new Map<number, number[]>();
  // One entry per answering account, even when several share the same project.
  const active = new Map<number, number>();
  const busy = (id: number) => [...active.values()].includes(id);

  /** The saved answer for a question already answered, or null. */
  function savedTurn(projectId: number, user: User, clientTurnId: string) {
    const row = db
      .prepare(
        `SELECT thread_id,message_id FROM assistant_turns
         WHERE project_id=? AND account_id=? AND role=? AND client_turn_id=?`,
      )
      .get(projectId, user.id, user.role, clientTurnId) as
      { thread_id: string; message_id: number } | undefined;
    if (!row) return null;
    const message = readThread(
      db,
      projectId,
      user,
      row.thread_id,
      row.message_id + 1,
      clock,
    ).messages.find((m) => m.id === row.message_id);
    return message?.author === 'assistant' ? { thread_id: row.thread_id, message } : null;
  }

  async function run(
    projectId: number,
    user: User,
    sessionHash: string,
    body: unknown,
    live: TurnLive = {},
  ) {
    const start = clock();
    const deadline = start + 60_000;
    const { id: accountId, role } = user;
    const access = liveAccess(db, { projectId, accountId, role, sessionHash });
    access();
    // Allocated before anything can fail, so refused and failed turns are logged too.
    const turnId = newTurnId();
    const selected = getConfig(projectId);
    if (!selected || !assistantReady(db, selected, projectId).ready)
      throw new HttpError(409, locked);
    const config = selected;
    const key = configKey(config);
    const parsed = question.parse(body);
    const {
      thread_id: requested,
      context,
      tz,
      client_turn_id,
      answer: choiceAnswerInput,
      retry_action_id,
    } = parsed;
    if (!parsed.text && !choiceAnswerInput && !retry_action_id)
      throw new HttpError(400, 'Invalid request.');
    const input = parsed.text ?? (retry_action_id ? 'Try again' : 'Selected');
    const pendingJson = JSON.stringify({ context, tz, answer: choiceAnswerInput, retry_action_id });
    if (choiceAnswerInput && retry_action_id) throw new HttpError(400, 'Choose one request.');
    let thread_id = requested;
    let pendingId: number | undefined;
    if (client_turn_id) {
      const saved = savedTurn(projectId, access().user, client_turn_id);
      if (saved) {
        if (requested && requested !== saved.thread_id)
          throw new HttpError(409, 'The request changed.');
        return saved;
      }
      const pending = db
        .prepare(
          `SELECT t.thread_id,m.id,m.content,m.config_key,t.pending_json FROM assistant_turns t JOIN assistant_messages m
        ON m.project_id=t.project_id AND m.thread_id=t.thread_id AND m.id=t.message_id
        WHERE t.project_id=? AND t.account_id=? AND t.role=? AND t.client_turn_id=? AND m.author='person'`,
        )
        .get(projectId, accountId, role, client_turn_id) as
        | {
            thread_id: string;
            id: number;
            content: string;
            config_key: string;
            pending_json: string;
          }
        | undefined;
      if (pending) {
        if (
          (requested && requested !== pending.thread_id) ||
          pending.config_key !== key ||
          pending.pending_json !== pendingJson ||
          (!choiceAnswerInput && pending.content !== input)
        )
          throw new HttpError(409, 'The request changed.');
        thread_id = pending.thread_id;
        pendingId = pending.id;
      }
    }
    const times = (recent.get(accountId) ?? []).filter((time) => time > start - 15 * 60_000);
    if (times.length >= 20) throw new HttpError(429, 'You can send 20 messages in 15 minutes.');
    recent.set(accountId, [...times, start]);
    if (active.has(accountId)) throw new HttpError(409, 'Wait for the current answer.');
    active.set(accountId, projectId);
    let liveSession: LiveTransport | undefined;
    const emit = (event: TurnEvent) => {
      try {
        live.onEvent?.(event);
      } catch {
        // A closed stream must not break the answer; the signal stops the turn instead.
      }
    };
    const id = thread_id ?? randomUUID();
    let inserted: number | undefined;
    try {
      emit({ type: 'ack', thread_id: id });
      const thread = thread_id ? ownedThread(db, projectId, user, thread_id) : null;
      const flow = conversation(
        db,
        projectId,
        user,
        id,
        key,
        start,
        input,
        choiceAnswerInput,
        retry_action_id,
      );
      const { text, resolved, exact } = flow;
      const hint = resolved.companyId ?? context.company_id;
      const coachCtx = { db, ...access(), clock };
      const activePractice = activePracticeTurn(coachCtx, text, hint, thread_id, key);
      const ordinary = !!(choiceAnswerInput || resolved.restricted || resolved.rows);
      // Draft instructions can contain ordinals. Only typed requests can start email help.
      const email =
        activePractice || choiceAnswerInput || retry_action_id
          ? null
          : emailRequest(db, projectId, input, context.company_id);
      const brief =
        activePractice || ordinary || email ? null : briefRequest(db, projectId, text, hint);
      const company =
        activePractice || ordinary || email || brief ? null : companyQuestion(coachCtx, text);
      const coach =
        activePractice ??
        (ordinary || email || brief || company
          ? null
          : coachTurn(coachCtx, text, hint, key, context.view));
      const companyId = company
        ? company.id
        : (email?.id ??
          brief?.id ??
          (hint &&
          db.prepare('SELECT 1 FROM leads WHERE project_id=? AND id=?').get(projectId, hint)
            ? hint
            : null));
      const skill = coach
        ? { id: coach.skill, title: 'Coach', body: '', roles: [role], tools: [] }
        : email
          ? { id: 'email-help', title: 'Email help', body: '', roles: [role], tools: [] }
          : pickSkill(company ? 'leads' : context.view, companyId, role, brief?.kind);
      observeSelectedSkill(skill.id);
      if (!skill.roles.includes(role))
        throw new HttpError(403, 'Only a BDA or Manager can ask why to contact a company.');
      const today = calendarDayInTimeZone(start, parseTimeZone(tz) ?? UTC_TIME_ZONE);
      const system =
        systemPrompt(skill, { role, today, companyId }) +
        (resolved.note && !coach ? '\n' + resolved.note : '');
      // With tools switched off the Assistant still answers, but cannot read or prepare anything.
      const tools = toolsEnabled(db, projectId, accountId).ok
        ? toolSpecs(skill, role, sendEnabled(db, projectId))
        : [];
      const audit = (
        call: { name: string; arguments: string },
        outcome: 'ok' | 'refused' | 'error',
        code?: string,
        rows?: number,
      ) => {
        const args = parsedArgs(call.arguments) as { action?: unknown } | null;
        recordToolEvent(db, {
          turnId,
          accountId,
          projectId,
          tool: isKnownTool(call.name) ? call.name : 'unknown',
          action: typeof args?.action === 'string' ? args.action : undefined,
          args,
          outcome,
          code,
          rows,
        });
      };
      const auditResult = (call: { name: string; arguments: string }, content: string) => {
        const data = parsedArgs(content);
        if (!data || typeof data !== 'object') return audit(call, 'ok');
        if ('error' in data) return audit(call, 'refused', 'not_allowed');
        if (call.name.startsWith('propose_')) return audit(call, 'ok');
        // Read tools return bounded lists at the top level. Count the retained rows,
        // including both pipeline lists, without counting totals or nested evidence.
        const rows =
          call.name === 'get_company'
            ? Number('id' in data)
            : Object.values(data).reduce<number>(
                (count, value) => count + (Array.isArray(value) ? value.length : 0),
                0,
              );
        audit(call, 'ok', undefined, rows);
      };
      // Every run, cached or not, passes the switches and the person's daily limit first.
      const gate = (call: { name: string; arguments: string }): string | null => {
        const state = toolsEnabled(db, projectId, accountId);
        const budget = state.ok
          ? // The browser sends its own time zone, so the quota day is counted in UTC: switching zones
            // must never buy an extra day.
            reserveToolRun(db, { projectId, accountId, tz: 'UTC', now: clock() })
          : undefined;
        const code = !state.ok ? state.code : budget && !budget.ok ? 'daily_limit' : null;
        if (!code) return null;
        audit(call, 'refused', code);
        return JSON.stringify({ error: gateText[code] });
      };
      const messages: ChatMessage[] =
        thread && !coach && !email && !brief ? historyFor(db, thread, key, start) : [];
      if (!coach && !email && !brief) {
        // Builder and scheduling instructions never need raw contact values.
        const input = engineText(text);
        if (builderOrSendRequest(text)) {
          const clean = companyId
            ? privacy(db, getInternalLead(db, coachCtx.project, companyId)).clean
            : safeText;
          for (const message of messages)
            if (message.role === 'user') message.content = clean(message.content);
          messages.push({ role: 'user', content: clean(input) });
        } else messages.push({ role: 'user', content: input });
      }

      function checkTime() {
        if (live.signal?.aborted) throw new AiFailure('cancelled');
        if (clock() >= deadline) throw new AiFailure('timeout');
      }
      function checkLiveConfig() {
        guardConfig(config, projectId);
        const live = getConfig(projectId);
        if (
          !live ||
          !assistantReady(db, live, projectId).ready ||
          configKey(live) !== key ||
          live.api_key !== config.api_key ||
          live.source !== config.source
        )
          throw new HttpError(409, locked);
      }
      const beforeSend = () => {
        access();
        checkLiveConfig();
        return { monthlyTokens: projectAssistantSettings(db, projectId).monthly_tokens };
      };
      if (config.provider === 'agy')
        liveSession = liveTransport({
          db,
          config,
          projectId,
          actor: user.name,
          clock,
          beforeSend,
          access: () => void access(),
          onEvent: emit,
        });
      const metered = meteredConverse(db, base, { projectId, actor: user.name, clock, beforeSend });
      // Every text sent to an engine, on every route, passes the secret screen first.
      const screen = (request: Parameters<typeof metered>[1]) => screenRequest(request);
      const send = (
        current: typeof config,
        initial: Parameters<typeof metered>[1],
        rebuild?: Parameters<typeof metered>[2],
      ) => {
        const request = screen(initial);
        const prepare = rebuild && (() => screen(rebuild()));
        const reply = liveSession
          ? liveSession.send(current, request, prepare)
          : current.provider === 'agy'
            ? Promise.reject(new HttpError(409, locked))
            : metered(current, request, prepare);
        return deps.observe
          ? reply.then((answer) => {
              deps.observe?.(request, answer);
              return answer;
            })
          : reply;
      };

      const changed = () => new HttpError(409, 'The request changed. Ask again.');
      // Only serialize isolated inputs after admission. Use the same refreshed
      // projection for reply validation and evidence lookup as for dispatch.
      async function isolated(
        max_tokens: number,
        prepare: () => { system: string; input: object },
      ) {
        const initial = {
          system: '',
          messages: [],
          tools: [],
          max_tokens,
          deadline,
          signal: live.signal,
        };
        const reply = await send(config, initial, () => {
          const { system, input } = prepare();
          return {
            ...initial,
            system,
            messages: [{ role: 'user', content: JSON.stringify(input) }],
          };
        });
        if (reply.tool_calls.length) throw new AiFailure('reply');
        return reply.content;
      }

      const ordinaryTurn = !coach && !email && !brief;
      const insert = db.prepare(`INSERT INTO assistant_messages
          (project_id,thread_id,author,content,skill,config_key,tools_json,links_json,created_at)
          VALUES(?,?,?,?,?,?,?,?,?)`);
      function saveQuestion() {
        const at = new Date(start).toISOString();
        if (!thread_id)
          db.prepare(
            `INSERT INTO assistant_threads(id,project_id,account_id,role,title,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?)`,
          ).run(id, projectId, accountId, role, [...text].slice(0, 60).join(''), at, at);
        const personId = Number(
          insert.run(projectId, id, 'person', text, skill.id, key, '[]', '[]', at).lastInsertRowid,
        );
        if (client_turn_id)
          db.prepare(
            `INSERT INTO assistant_turns
            (project_id,account_id,role,client_turn_id,thread_id,message_id,created_at,pending_json)
            VALUES(?,?,?,?,?,?,?,?)`,
          ).run(projectId, accountId, role, client_turn_id, id, personId, at, pendingJson);
        return personId;
      }
      // Keep failed, idempotent browser questions on the same thread. Isolated turns
      // must not see a partial practice exchange while rebuilding their projections.
      if ((ordinaryTurn || client_turn_id) && !pendingId)
        inserted = db.transaction(saveQuestion).immediate();
      const cache = new Map<string, ReturnType<typeof runTool>>();
      const names: string[] = [];
      const ownerLabels = new Map<number, string>();
      const links = new Map<number, LinkTarget>();
      // Companies the person has already been shown; a proposal may reach only these or the open one.
      const shownBefore = threadCompanyIds(db, projectId, thread?.id ?? null);
      let plan: Plan | undefined;
      let saveEmailOrigin: (() => void) | undefined;
      let remaining = 60_000;
      let answer = '';
      let undoActionId: string | undefined;
      const toolContext = (): ToolContext => ({
        db,
        ...access(),
        companyId,
        text,
        tz,
        clock,
        ownerLabels,
        seenIds: shownBefore,
        foundIds: new Set(links.keys()),
        companyOps: deps.discovery
          ? {
              model: config.model,
              key: contextOf(config)?.fingerprint ?? key,
              discovery: deps.discovery(),
            }
          : undefined,
        funnels: deps.funnels,
        previewEmail: deps.previewEmail,
      });
      if (ordinaryTurn && resolved.undo) {
        undoActionId = latestUndo(db, projectId, user, id, start);
        answer = undoActionId
          ? 'Use the Undo button on the confirmed proposal above.'
          : 'There is no change here that can still be undone.';
      } else if (ordinaryTurn && exact) {
        const call = { name: exact.tool, arguments: JSON.stringify(exact.args) };
        checkTime();
        access();
        const blocked = gate(call);
        if (!blocked) {
          emit({ type: 'step', tool: call.name, state: 'running' });
          const result = flow.replan(toolContext(), skill);
          plan = result.plan;
          auditResult(call, result.content);
          names.push(call.name);
          emit({ type: 'step', tool: call.name, state: plan ? 'done' : 'refused' });
        } else emit({ type: 'step', tool: call.name, state: 'refused' });
      }
      if (coach) {
        let prepared = coach;
        let data: unknown;
        if (coach.input) {
          const raw = await isolated(4000, () => {
            const ctx = { db, ...access(), clock };
            const fresh = activePractice
              ? activePracticeTurn(ctx, text, hint, thread_id, key)
              : coachTurn(ctx, text, hint, key, context.view);
            if (
              !fresh?.input ||
              fresh.skill !== coach.skill ||
              fresh.link?.company_id !== coach.link?.company_id ||
              fresh.link?.company_created_at !== coach.link?.company_created_at ||
              (coach.skill === 'training-coach' &&
                ctx.project.revision !== coachCtx.project.revision)
            )
              throw changed();
            prepared = fresh;
            return { system: fresh.system, input: fresh.input };
          });
          data = parseCoachReply(raw);
        }
        const current = access();
        const output = prepared.finish(data);
        if (
          output.plan?.request.kind === 'training' &&
          current.project.revision !== output.plan.request.revision
        )
          throw new HttpError(409, 'Training changed. Ask again.');
        answer = output.answer;
        plan = output.plan;
        if (coach.link?.company_id) links.set(coach.link.company_id, coach.link);
      } else if (email) {
        let input = prepareEmail({ db, ...access(), clock }, email);
        let raw = '';
        if (!input.skipModel) {
          raw = await isolated(1000, () => {
            const fresh = prepareEmail({ db, ...access(), clock }, email);
            if (fresh.skipModel || fresh.link.company_created_at !== input.link.company_created_at)
              throw changed();
            input = fresh;
            return fresh;
          });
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
        let input: ReturnType<typeof companySources> | undefined;
        const raw = await isolated(1000, () => {
          const current = access();
          input = companySources(db, current.project, current.user, brief.id, brief.kind, start);
          return { system, input: input.sections };
        });
        if (!input) throw changed();
        answer = renderBrief(brief.kind, input, raw);
        links.set(brief.id, input.link);
      }
      for (
        let pass = 1;
        ordinaryTurn &&
        !resolved.undo &&
        !resolved.manager &&
        !retry_action_id &&
        !exact?.isolated &&
        pass <= 8;
        pass++
      ) {
        checkTime();
        access();
        emit({ type: 'thinking', pass });
        let released = false;
        let revoked = false;
        const stream =
          live.onEvent &&
          holdback((text) => {
            if (revoked || live.signal?.aborted || clock() >= deadline) return;
            // Provisional text is only released while the person still has access.
            try {
              access();
            } catch {
              revoked = true;
              return;
            }
            released = true;
            emit({ type: 'delta', text });
          });
        const reply = await send(config, {
          system,
          messages,
          tools:
            pass === 8
              ? []
              : tools.filter((t) => t.name !== 'propose_email_send' || sendEnabled(db, projectId)),
          max_tokens: 4000,
          deadline,
          signal: live.signal,
          ...(stream && { onDelta: stream.push }),
        });
        checkTime();
        access();
        const { tool_calls, provider_data, content } = reply;
        if (!tool_calls.length) {
          if (!content.trim()) throw new AiFailure('reply');
          stream?.finish();
          answer = content;
          break;
        }
        // Text written before a tool call is not the answer: clear it on screen. The live engine
        // route streams through its own holdback, so clear whenever this turn is streamed.
        if (released || live.onEvent) emit({ type: 'delta_reset' });
        if (pass === 8) throw new AiFailure('reply');
        messages.push({
          role: 'assistant',
          content: safeText(content),
          // The provider only needs call IDs to match readiness results.
          tool_calls: tool_calls.map((call) => ({
            ...call,
            arguments: cardTools.includes(call.name)
              ? '{}'
              : engineArguments(call.name, call.arguments),
          })),
          provider_data,
        });
        for (const [i, call] of tool_calls.entries()) {
          let result = refused;
          const label = isKnownTool(call.name) ? call.name : 'unknown';
          let step: 'done' | 'cached' | 'refused' | 'failed' = 'refused';
          try {
            checkTime();
            access();
            let blocked: string | null = null;
            if (plan && call.name.startsWith('propose_')) {
              result =
                call.name === 'propose_assignment'
                  ? onePlan
                  : '{"error":"One proposed change at a time."}';
              audit(call, 'refused', 'proposal_limit');
            } else if (i < 4 && (blocked = gate(call)) !== null) {
              result = blocked;
            } else if (i < 4) {
              const cacheKey = JSON.stringify([call.name, call.arguments]);
              let output = cache.get(cacheKey);
              const cached = !!output;
              if (!output && cache.size < (exact ? 11 : 12))
                emit({ type: 'step', tool: label, state: 'running' });
              if (!output && cache.size < (exact ? 11 : 12)) {
                output = flow.execute(toolContext(), skill, call, (pendingId ?? inserted)!);
                cache.set(cacheKey, output);
                if (tools.some((tool) => tool.name === call.name)) names.push(call.name);
              }
              const safe = output && redactResult(output.content);
              if (output && safe && safe.length <= remaining) {
                result = safe;
                plan ??= output.plan;
                if (!JSON.parse(safe).error) step = cached ? 'cached' : 'done';
                flow.record(call.name, output, safe);
                for (const link of output.links) {
                  if (link.company_id !== null) links.set(link.company_id, link);
                }
                auditResult(call, output.content);
              } else audit(call, 'refused', 'tool_limit');
            } else audit(call, 'refused', 'tool_limit');
          } catch (error) {
            step = 'failed';
            audit(call, 'error', 'failed');
            throw error;
          } finally {
            emit({ type: 'step', tool: label, state: step });
          }
          remaining -= result.length;
          if (remaining < 0) throw new AiFailure('reply');
          messages.push({ role: 'tool', tool_call_id: call.id, content: result });
        }
        if (flow.choice) break;
      }
      if (ordinaryTurn) answer = flow.finish(answer, plan);

      const invalidCitation =
        coach?.skill !== 'approved-answer' &&
        (hasCitation(answer) || (plan && hasCitationInValue(plan)));
      if (invalidCitation) {
        answer = 'Ask for an approved answer to look up a verified quotation.';
        plan = undefined;
        links.clear();
      }
      return db
        .transaction(() => {
          checkTime();
          const { user: owner } = access();
          checkLiveConfig();
          const at = new Date(clock()).toISOString();
          if (thread_id || inserted) ownedThread(db, projectId, owner, id);
          const source = pendingId ?? inserted ?? saveQuestion();
          db.prepare(
            'UPDATE assistant_threads SET updated_at=? WHERE project_id=? AND account_id=? AND role=? AND id=?',
          ).run(at, projectId, accountId, role, id);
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
            linksJson(
              flow.rows?.[0]?.kind === 'company'
                ? flow.rows.flatMap((row) => links.get(row.id) ?? [])
                : linksFor(answer, read),
            ),
            at,
          );
          if (client_turn_id)
            db.prepare(
              'UPDATE assistant_turns SET message_id=?,pending_json=NULL WHERE project_id=? AND account_id=? AND role=? AND client_turn_id=? AND thread_id=? AND message_id=?',
            ).run(Number(lastInsertRowid), projectId, accountId, role, client_turn_id, id, source);
          let planId: string | undefined;
          if (plan) {
            if (email || coach?.skill === 'training-coach')
              flow.rememberIsolated(plan, source, tz, skill.id);
            const messageId = Number(lastInsertRowid);
            planId = saveAction(db, { projectId, threadId: id, messageId, accountId }, plan, clock);
            attachPlan(db, turnId, planId);
            saveEmailOrigin?.();
          }
          if ((ordinaryTurn || plan?.replay?.isolated) && !invalidCitation)
            flow.persist(Number(lastInsertRowid), source, planId);
          else
            db.prepare(
              'DELETE FROM assistant_thread_state WHERE project_id=? AND account_id=? AND role=? AND thread_id=?',
            ).run(projectId, accountId, role, id);
          const message = readThread(db, projectId, owner, id, undefined, clock).messages.at(-1)!;
          checkTime();
          const engine = liveSession?.engine();
          return {
            thread_id: id,
            message: {
              ...message,
              content: answer,
              ...(undoActionId && { undo_action_id: undoActionId }),
            },
            ...(engine && { engine }),
          };
        })
        .immediate();
    } catch (error) {
      let keep = client_turn_id && error instanceof AiFailure && error.kind !== 'cancelled';
      if (keep)
        try {
          access();
        } catch {
          keep = false;
        }
      if (inserted && !keep)
        db.transaction(() => {
          if (thread_id) {
            db.prepare(
              'DELETE FROM assistant_turns WHERE project_id=? AND account_id=? AND role=? AND thread_id=? AND message_id=?',
            ).run(projectId, accountId, role, id, inserted);
            db.prepare(
              "DELETE FROM assistant_messages WHERE project_id=? AND thread_id=? AND id=? AND author='person'",
            ).run(projectId, id, inserted);
          } else
            db.prepare(
              'DELETE FROM assistant_threads WHERE project_id=? AND account_id=? AND role=? AND id=?',
            ).run(projectId, accountId, role, id);
        }).immediate();
      throw error;
    } finally {
      await liveSession?.close();
      active.delete(accountId);
    }
  }

  return { run, busy, active, savedTurn };
}
