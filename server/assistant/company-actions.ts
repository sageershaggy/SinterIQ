import { z } from 'zod';
import type { User } from '../../shared/types';
import type { DB } from '../database';
import { HttpError } from '../validation';
import type { liveAccess } from './access';
import type { AssistantDeps } from './routes';
import type { ToolContext } from './tools';
import { usedThisMonth } from './budget';
import { assistantReady, configKey, readAssistantSettings } from './settings';
import { meteredConverse, boundedConverse } from './metering';
import {
  checkSeed,
  discover,
  importSelection,
  planSearch,
  searchCard,
  searchInput,
  type Search,
} from './find-companies';
import { applyFill, checkTargets, fillInput, planFill, research, type Fill } from './fill-details';

export type CompanyPlan = {
  kind: 'find_companies' | 'fill_details';
  role: User['role'];
  company: Search | Fill;
  key: string;
};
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
        const company =
          kind === 'find_companies'
            ? planSearch(ctx, searchInput.parse(args), discovery.provider() ?? 'tavily', model)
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

function left(db: DB, now: number) {
  return Math.max(0, readAssistantSettings(db).monthly_tokens - usedThisMonth(db, now));
}
export function companyCard(db: DB, pid: number, user: User, plan: CompanyPlan, now: number) {
  const c = plan.company;
  return {
    ...(c.kind === 'find_companies' ? searchCard(db, pid, user, c) : c),
    tokens_left: left(db, now),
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
  if (!row || row.status !== 'waiting') return;
  const plan = JSON.parse(row.plan_json) as CompanyPlan;
  if (user.role === 'sales' || user.role !== plan.role)
    throw new HttpError(403, 'Change unavailable.');
  const config = { ...deps.getConfig() };
  const deadline = row.expires_at;
  const check = () => {
    const ctx = { db, clock, ...access() };
    const current = read();
    if (clock() >= deadline) throw new HttpError(409, 'This change expired. Ask again.');
    if (!current || current.status !== 'waiting' || current.plan_json !== row.plan_json)
      throw new HttpError(409, 'The proposal changed. Reload it.');
    const live = deps.getConfig();
    if (
      !assistantReady(db, live).ready ||
      configKey(live) !== plan.key ||
      config.api_key !== live.api_key ||
      config.source !== live.source
    )
      throw new HttpError(409, 'Assistant settings changed. Ask again.');
    if (!left(db, clock()))
      throw new HttpError(409, "The assistant has reached this month's limit.");
    return ctx;
  };
  const ctx = check();
  const c = plan.company;
  const preview = c.kind === 'find_companies' ? !c.results : !c.review;
  if (active.has(user.id)) throw new HttpError(409, 'Wait for the current answer.');
  active.set(user.id, project.id);
  try {
    if (preview) {
      z.strictObject({}).parse(body ?? {});
      if (c.tokens > left(db, clock()))
        throw new HttpError(
          409,
          'Not enough assistant tokens left this month. Try fewer companies.',
        );
      if (c.kind === 'find_companies') {
        if (!deps.discovery) throw new HttpError(409, 'Discovery unavailable.');
        await discover(ctx, c, deps.discovery());
      } else {
        if (!deps.fetchWebsite) throw new HttpError(409, 'Research unavailable.');
        const send = meteredConverse(db, boundedConverse(deps), {
          projectId: project.id,
          actor: user.name,
          clock,
          beforeSend() {
            check();
            return { monthlyTokens: readAssistantSettings(db).monthly_tokens };
          },
        });
        await research(ctx, c, config, send, deps.fetchWebsite, check, deadline);
      }
    }
    db.transaction(() => {
      const fresh = check();
      if (c.kind === 'find_companies') checkSeed(fresh, c);
      else checkTargets(fresh, c);
      if (!preview) {
        if (c.kind === 'fill_details') applyFill(fresh, c, body);
        else importSelection(fresh, c, deps.discovery!(), body, left(db, clock()));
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
  } finally {
    active.delete(user.id);
  }
}
