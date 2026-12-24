import { screenRequest } from './redact';
import { AiUnavailable, contextOf, guardConfig } from '../ai-dispatch';
import { closedCompanyRun } from '../../shared/assistant';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { User } from '../../shared/types';
import type { DB } from '../database';
import { HttpError } from '../validation';
import type { liveAccess } from './access';
import type { AssistantDeps } from './routes';
import type { ToolContext } from './tools';
import { reserve, settle, usedThisMonth } from './budget';
import { AiFailure, type ConverseReply } from './converse';
import {
  assistantBudgetProject,
  assistantReady,
  configKey,
  projectAssistantSettings,
} from './settings';
import { meteredConverse, boundedConverse, type MeteredConverse } from './metering';
import {
  checkSeed,
  discover,
  importSelection,
  planSearch,
  searchCard,
  searchInput,
  type Search,
  researchCall,
  sourceLink,
} from './find-companies';
import { applyFill, checkTargets, fillInput, planFill, research, type Fill } from './fill-details';

export type CompanyPlan = {
  kind: 'find_companies' | 'fill_details';
  role: User['role'];
  company: Search | Fill;
  key: string;
  executionId?: string;
  failure?: { status: number; message: string };
};

export const interruptedCompanyRun = 'This run stopped before it finished. ' + closedCompanyRun;

/** Settle any in-flight company runs left behind by a server crash or restart. */
export function recoverCompanyActions(db: DB, clock: () => number): number {
  return db
    .transaction(() => {
      const rows = db
        .prepare(
          "SELECT id,project_id,account_id,plan_json FROM assistant_actions WHERE status='processing'",
        )
        .all() as { id: string; project_id: number; account_id: number; plan_json: string }[];
      if (!rows.length) return 0;
      const at = new Date(clock()).toISOString();
      const updateAction = db.prepare(
        "UPDATE assistant_actions SET status='failed',plan_json=?,settled_at=? WHERE project_id=? AND account_id=? AND id=? AND status='processing'",
      );
      const settleApi = db.prepare(
        'UPDATE api_usage_events SET pending=0 WHERE pending=1 AND execution_id=?',
      );
      const settleBudget = db.prepare(
        'UPDATE assistant_budget SET settled_at=? WHERE settled_at IS NULL AND substr(id, 1, ?)=?',
      );
      let count = 0;
      for (const row of rows) {
        let plan: CompanyPlan | Record<string, unknown>;
        try {
          plan = JSON.parse(row.plan_json) as CompanyPlan;
        } catch {
          plan = {};
        }
        const executionId =
          typeof (plan as CompanyPlan).executionId === 'string'
            ? (plan as CompanyPlan).executionId
            : undefined;
        (plan as CompanyPlan).failure = { status: 409, message: interruptedCompanyRun };
        count += updateAction.run(
          JSON.stringify(plan),
          at,
          row.project_id,
          row.account_id,
          row.id,
        ).changes;
        if (executionId) {
          const prefix = executionId + '/';
          settleApi.run(executionId);
          settleBudget.run(at, prefix.length, prefix);
        }
      }
      return count;
    })
    .immediate();
}
const registry = {
  find_companies: {
    input: searchInput,
    description:
      'Prepare a new external company search like the open company or by industry, place, size and services. Use only requested terms. Omit company_id for the open company.',
  },
  fill_details: {
    input: fillInput,
    description:
      'Prepare website research for missing details of the open company or 1 to 50 selected company IDs. Never for contacts.',
  },
};

export function companyTool(kind: CompanyPlan['kind']) {
  const { input, description } = registry[kind];
  return {
    roles: ['admin', 'researcher'] as User['role'][],
    description,
    parameters: z.toJSONSchema(input),
    execute(ctx: ToolContext, args: unknown) {
      try {
        if (!ctx.companyOps || ctx.user.role === 'sales') throw new HttpError(403, 'Unavailable.');
        const { model, key, discovery } = ctx.companyOps;
        const provider = kind === 'find_companies' ? discovery.provider(ctx.project.id) : null;
        if (
          kind === 'find_companies' &&
          !provider &&
          assistantBudgetProject(ctx.db, ctx.project.id) !== null
        )
          return {
            links: [],
            content: JSON.stringify({
              error: "Add this project's Tavily or Google Places key in Project settings.",
            }),
          };
        const company =
          kind === 'find_companies'
            ? planSearch(ctx, searchInput.parse(args), provider ?? 'tavily')
            : planFill(ctx, fillInput.parse(args), model);
        const plan: CompanyPlan = { kind, role: ctx.user.role, company, key };
        return {
          plan,
          links: [],
          content: JSON.stringify({
            confirmation_required: true,
            companies:
              company.kind === 'fill_details' ? company.details.length : company.input.max_results,
          }),
        };
      } catch (e) {
        if (e instanceof AiUnavailable) throw e;
        if (!(e instanceof HttpError || e instanceof z.ZodError)) throw e;
        return {
          links: [],
          content: JSON.stringify({
            error:
              kind === 'find_companies'
                ? 'Choose a company or provide a business type and place without personal details.'
                : 'Choose 1 to 50 available companies with missing or unverified details.',
          }),
        };
      }
    },
  };
}

function left(db: DB, now: number, pid: number) {
  return Math.max(
    0,
    projectAssistantSettings(db, pid).monthly_tokens -
      usedThisMonth(db, now, assistantBudgetProject(db, pid)),
  );
}
export function companyCard(db: DB, pid: number, user: User, plan: CompanyPlan, now: number) {
  const c = plan.company;
  return {
    ...(c.kind === 'find_companies'
      ? searchCard(db, pid, user, c)
      : {
          ...c,
          details: c.details.map(({ fingerprint, ...d }) => ({
            ...d,
            changes: d.changes.map((change) => ({
              ...change,
              source_url: sourceLink(change.source_url),
            })),
          })),
        }),
    ...(plan.failure && { failure: plan.failure.message }),
    tokens_left: left(db, now, pid),
  };
}

// Only the first Confirm can use remote services. Never await a provider in a transaction.
// Reload the exact waiting proposal (including owner and role) before and after each call.
export async function confirmCompany(
  deps: AssistantDeps,
  access: ReturnType<typeof liveAccess>,
  id: string,
  body: unknown,
  active: Map<number, number>,
) {
  const { db, clock } = deps;
  const { user, project } = access();
  const get = db.prepare(`SELECT a.plan_json,a.expires_at,a.status FROM assistant_actions a
 JOIN assistant_threads t ON t.project_id=a.project_id AND t.id=a.thread_id AND t.account_id=a.account_id
 WHERE a.project_id=? AND a.account_id=? AND t.role=? AND a.id=? AND a.kind IN ('find_companies','fill_details')`);
  const read = () =>
    get.get(project.id, user.id, user.role, id) as
      { plan_json: string; expires_at: number; status: string } | undefined;
  const row = read();
  if (!row) return;
  const plan = JSON.parse(row.plan_json) as CompanyPlan;
  if (user.role === 'sales' || user.role !== plan.role)
    throw new HttpError(403, 'Change unavailable.');
  if (row.status === 'failed' && plan.failure)
    throw new HttpError(plan.failure.status, plan.failure.message);
  if (row.status !== 'waiting') return;
  const c = plan.company;
  const preview = c.kind === 'find_companies' ? !c.results : !c.review;
  // An empty Confirm always means the first stage, including after its response was lost.
  if (!preview && z.strictObject({}).safeParse(body ?? {}).success) return;
  let expected = row.plan_json;
  let processing = false;
  // An agy project has no key: its Assistant config is the agy route (never a paid key).
  const configFor = (pid: number) => deps.liveConfig?.(pid) ?? deps.getConfig(pid);
  const config = configFor(project.id);
  if (!config) throw new HttpError(409, 'Assistant settings changed. Ask again.');
  const onAgy = config.provider === 'agy';
  const deadline = row.expires_at;
  const check = () => {
    const ctx = { db, clock, ...access() };
    const current = read();
    if (clock() >= deadline) throw new HttpError(409, 'This change expired. Ask again.');
    if (
      !current ||
      current.status !== (processing ? 'processing' : 'waiting') ||
      current.plan_json !== expected
    )
      throw new HttpError(409, 'The proposal changed. Reload it.');
    guardConfig(config, project.id);
    const live = configFor(project.id);
    if (
      !live ||
      !assistantReady(db, live, project.id).ready ||
      (contextOf(live)?.fingerprint ?? configKey(live)) !== plan.key ||
      config.api_key !== live.api_key ||
      config.source !== live.source
    )
      throw new HttpError(409, 'Assistant settings changed. Ask again.');
    return ctx;
  };
  const ctx = { db, clock, ...access() };
  // Fill details on agy makes its AI calls as agy jobs. Without that route it fails closed.
  const job =
    onAgy && preview && c.kind === 'fill_details' ? deps.agyJob?.(project.id, user.name) : null;
  if (onAgy && preview && c.kind === 'fill_details' && !job)
    throw new HttpError(409, 'AI unavailable right now.');
  if (active.has(user.id)) throw new HttpError(409, 'Wait for the current answer.');
  active.set(user.id, project.id);
  try {
    if (preview) {
      z.strictObject({}).parse(body ?? {});
      const executionId = randomUUID();
      const claimed = db
        .transaction(() => {
          // Another connection may have claimed or completed this same Confirm since read().
          const latest = read();
          if (latest && (latest.status !== 'waiting' || latest.plan_json !== expected)) {
            const previous = JSON.parse(latest.plan_json) as CompanyPlan;
            if (latest.status === 'failed' && previous.failure)
              throw new HttpError(previous.failure.status, previous.failure.message);
            return false;
          }
          const fresh = check();
          if (c.kind === 'find_companies') checkSeed(fresh, c);
          else checkTargets(fresh, c);
          if (
            left(db, clock(), project.id) <
            (c.kind === 'find_companies' ? 1 : researchCall.input + researchCall.output)
          )
            throw new HttpError(409, "The assistant has reached this month's limit.");
          plan.executionId = executionId;
          expected = JSON.stringify(plan);
          db.prepare(
            "UPDATE assistant_actions SET status='processing',plan_json=? WHERE project_id=? AND account_id=? AND id=? AND status='waiting'",
          ).run(expected, project.id, user.id, id);
          return true;
        })
        .immediate();
      if (!claimed) return;
      processing = true;
      if (c.kind === 'find_companies') {
        if (!deps.discovery) throw new HttpError(409, 'Discovery unavailable.');
        await discover(ctx, c, deps.discovery(), executionId);
      } else {
        if (!deps.fetchWebsite) throw new HttpError(409, 'Research unavailable.');
        const raw = job
          ? agySend(db, job, { projectId: project.id, executionId, clock, check })
          : meteredConverse(db, boundedConverse(deps), {
              projectId: project.id,
              actor: user.name,
              executionId,
              reserveTokens: researchCall.input + researchCall.output,
              clock,
              beforeSend() {
                check();
                return { monthlyTokens: projectAssistantSettings(db, project.id).monthly_tokens };
              },
            });
        // Website research passes the same secret screen as chat, on both routes.
        const send: typeof raw = (current, initial, rebuild) =>
          raw(current, screenRequest(initial), rebuild && (() => screenRequest(rebuild())));
        // On agy the research calls go through agySend (agy jobs), never a key.
        await research(ctx, c, config, send, deps.fetchWebsite, check, deadline);
      }
    }
    db.transaction(() => {
      const fresh = check();
      if (c.kind === 'find_companies') checkSeed(fresh, c);
      else checkTargets(fresh, c);
      if (!preview) {
        if (c.kind === 'fill_details') applyFill(fresh, c, body);
        else importSelection(fresh, c, deps.discovery!(), body);
      }
      const done =
        !preview ||
        (c.kind === 'find_companies'
          ? !c.results?.length
          : !c.details.some((d) => d.changes.length));
      db.prepare(
        'UPDATE assistant_actions SET plan_json=?,status=?,settled_at=? WHERE project_id=? AND account_id=? AND id=?',
      ).run(
        JSON.stringify(plan),
        done ? 'done' : 'waiting',
        done ? new Date(clock()).toISOString() : null,
        project.id,
        user.id,
        id,
      );
    }).immediate();
  } catch (error) {
    if (!processing) throw error;
    if (error instanceof AiUnavailable) {
      // Keep the execution ID so replay cannot dispatch again. The claimed plan
      // predates all provider replies, including any partial fill results.
      db.prepare(
        `UPDATE assistant_actions SET status='cancelled',settled_at=?
         WHERE project_id=? AND account_id=? AND id=? AND status='processing' AND plan_json=?`,
      ).run(new Date(clock()).toISOString(), project.id, user.id, id, expected);
      throw error;
    }
    // Never persist partial provider replies or raw errors after losing access or freshness.
    const failed = JSON.parse(expected) as CompanyPlan;
    failed.failure = {
      status: error instanceof HttpError ? error.status : 502,
      message:
        (error instanceof HttpError ? error.message : 'The request failed.') +
        ' ' +
        closedCompanyRun,
    };
    db.prepare(
      `UPDATE assistant_actions SET status='failed',plan_json=?,settled_at=?
      WHERE project_id=? AND account_id=? AND id=? AND status='processing' AND plan_json=?`,
    ).run(
      JSON.stringify(failed),
      new Date(clock()).toISOString(),
      project.id,
      user.id,
      id,
      expected,
    );
    throw new HttpError(failed.failure.status, failed.failure.message);
  } finally {
    active.delete(user.id);
  }
}

/**
 * One research call as an agy job (agy, then the fallback list; never a paid key), with the same admission,
 * reservation and settlement as the metered key path. Usage the engine did not report keeps the
 * reservation counted.
 */
function agySend(
  db: DB,
  job: NonNullable<ReturnType<NonNullable<AssistantDeps['agyJob']>>>,
  ctx: { projectId: number; executionId: string; clock: () => number; check: () => void },
): MeteredConverse {
  return async (_config, initial, prepare) => {
    const { request, id } = db
      .transaction(() => {
        ctx.check();
        const request = prepare?.() ?? initial;
        if (ctx.clock() >= request.deadline) throw new AiFailure('timeout');
        const id = reserve(
          db,
          researchCall.input + researchCall.output,
          projectAssistantSettings(db, ctx.projectId).monthly_tokens,
          ctx.clock(),
          ctx.executionId,
          null,
        );
        return { request, id };
      })
      .immediate();
    let usage: ConverseReply['usage'] = null;
    let refused = false;
    try {
      const content = request.messages[0]?.content;
      const data = await job.generate(
        job.config,
        request.system,
        typeof content === 'string' ? JSON.parse(content) : {},
        {
          op: 'research',
          onUsage: (u) => {
            usage = {
              input_tokens: (usage?.input_tokens ?? 0) + u.input_tokens,
              output_tokens: (usage?.output_tokens ?? 0) + u.output_tokens,
            };
          },
        },
      );
      return { content: JSON.stringify(data), tool_calls: [], usage };
    } catch (error) {
      refused = error instanceof AiUnavailable && !usage;
      throw error;
    } finally {
      const used = usage as ConverseReply['usage'];
      settle(db, id, used ? used.input_tokens + used.output_tokens : refused ? 0 : null);
    }
  };
}
