import { confirmSentence } from './confirm';
import { salesState } from './sales-cards';
import { cardValue, intentText, noteValue } from './card-input';
import { salesCallResults } from '../../shared/sales';
import { callRefusal } from './intent';
import {
  selectionFilter,
  describeSelection,
  resolveSelection,
  filterRefusal,
  laterDatePattern,
} from './selection';
import { stageLabels } from '../../shared/stages';
import { callOutcomes } from '../../shared/calls';
import { sequenceDraftSchema, planChange, type ChangeContext } from './changes';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  calendarDayInTimeZone,
  dayStartIsoInTimeZone,
  parseTimeZone,
  UTC_TIME_ZONE,
} from '../../shared/lead-filters';
import { roles, type Role } from '../../shared/roles';
import { stages } from '../../shared/stages';
import type { Lead, Project, User } from '../../shared/types';
import { latestCallSql } from '../calls';
import type { DB } from '../database';
import { leadOrder } from '../lead-filters';
import { getLead, leadFilter, leadQuerySchema } from '../lead-query';
import { sendEnabled } from './guard';
import { CampaignDraftError } from '../campaigns';
import { HttpError } from '../validation';
import { editableTask, listDueTasks } from '../tasks';
import { companyTool } from './company-actions';
import { companyFields } from './company-update';
import { bulkError, proposeAssign, type Plan } from './actions';
import { addDueTasks, rankDay } from './brief';
import { modelName, safeCompany, textMask } from './projections';
import { readLanes } from '../workspace-lists';
import { pipeline, pipelineOwner, results, revenue, scorecard, typed } from './metrics';
import { readDayQueues, type QueueHead } from './queues';
import type { Skill } from './skills';
import type { LinkTarget, ToolSpec } from './types';
import {
  selectionIntent,
  asksForWholeQueue,
  asksForResearch,
  asksForSearch,
  campaignRefusal,
  namedSequenceRefusal,
  operationRefusal,
  taskRefusal,
  typedCompanyIds,
  scopeRefusal,
  sequenceRefusal,
} from './intent';
import { askInput, makeChoice, type Choice, type Entity, type Row } from './followups';
import { areas } from './tools/areas';
import { readTaskRef } from './task-refs';
import { areaSpec, runArea } from './tools/registry';

export interface ToolContext {
  db: DB;
  project: Project;
  user: User;
  companyId: number | null;
  /** What the person typed this time. */
  text: string;
  /**
   * Only for the verb checks (operation, and which paid action was asked for) of a server-built
   * offer: the person's text plus the offer wording. Scope and target checks always read `text`.
   */
  operationText?: string;
  tz: string;
  clock: () => number;
  funnels?: ChangeContext['funnels'];
  previewEmail?: ChangeContext['previewEmail'];
  companyOps?: { model: string; key: string; discovery: import('./find-companies').Discovery };
  ownerLabels?: Map<number, string>;
  /** Companies IMT linked in this turn or recent answers; proposals may reach only these. */
  seenIds?: ReadonlySet<number>;
  foundIds?: ReadonlySet<number>;
  results?: Row[];
  boundCompanies?: number[];
}

export interface Result {
  content: string;
  links: LinkTarget[];
  plan?: Plan;
  question?: Choice;
  entities?: Entity[];
  intentOnly?: boolean;
}

export function refuse(error: string, expected?: object): Result {
  return { content: JSON.stringify({ error, expected }), links: [] };
}

function link(lead: Lead): LinkTarget {
  return { view: 'leads', company_id: lead.id, company_created_at: lead.created_at };
}

// Keep whole rows (including quotes) and make links from the retained rows only.
function bounded<T>(
  rows: T[],
  render: (kept: T[]) => object,
  links: (kept: T[]) => LinkTarget[],
): Result {
  const full = JSON.stringify(render(rows));
  if (full.length <= 12000) return { content: full, links: links(rows) };
  const shortened = (n: number) => JSON.stringify({ ...render(rows.slice(0, n)), shortened: true });
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (shortened(mid).length <= 12000) low = mid;
    else high = mid - 1;
  }
  const content = shortened(low);
  if (content.length > 12000) return { content: '{"shortened":true}', links: [] };
  return { content, links: links(rows.slice(0, low)) };
}

function dayWindow(ctx: ToolContext) {
  const now = ctx.clock();
  const tz = parseTimeZone(ctx.tz) ?? UTC_TIME_ZONE;
  const today = calendarDayInTimeZone(now, tz, 0);
  const [y, m, d] = today.split('-').map(Number);
  return {
    now,
    today,
    zone: tz,
    dayStart: dayStartIsoInTimeZone(y, m, d, tz, 0),
    dayEnd: dayStartIsoInTimeZone(y, m, d, tz, 1),
  };
}

// The same ranking as the panel, so the chat and the screen cannot disagree. Names are made safe
// before the sentences are built.
function myDay(ctx: ToolContext): Result {
  const { db, project, user } = ctx;
  const window = dayWindow(ctx);
  const queues = readDayQueues(db, project, user, window);
  const firsts = new Map<string, Lead>();
  function safe<T extends QueueHead>(id: string, queue: T): T {
    if (!queue.first) return queue;
    const lead = getLead(db, project, queue.first.lead_id);
    firsts.set(id, lead);
    return { ...queue, first: { lead_id: lead.id, name: modelName(db, lead) } };
  }
  const { bda, sales, manager } = queues;
  const ranked = rankDay(
    {
      ...queues,
      bda: bda && {
        ...bda,
        to_hand_over: safe('hand_over', bda.to_hand_over),
        review_check: safe('review_check', bda.review_check),
        first_email: safe('first_email', bda.first_email),
        choose_brand: safe('choose_brand', bda.choose_brand),
        to_check: safe('to_check', bda.to_check),
      },
      sales: sales && {
        overdue: safe('overdue_call', sales.overdue),
        later_today: safe('call_today', sales.later_today),
        take: safe('take', sales.take),
        book: safe('book_call', sales.book),
        offer: safe('offer', sales.offer),
      },
      manager: manager && {
        waiting_for_sales: safe('waiting_for_sales', manager.waiting_for_sales),
        no_person: safe('no_person', manager.no_person),
        stalled: manager.stalled && safe('stalled', manager.stalled),
        inquiries: manager.inquiries && safe('inquiries', manager.inquiries),
        slowest_bda: manager.slowest_bda && { ...manager.slowest_bda, name: 'One BDA' },
      },
    },
    { id: user.id, name: '', role: user.role },
    window.today,
    project.id,
    window.zone,
  );
  addDueTasks(ranked, db, project.id, user.id, window.now, undefined, false, window.dayEnd);
  const items = [...ranked.top, ...ranked.more].map(({ id, title, reason, count }) => {
    const lead = firsts.get(id);
    return {
      title,
      reason,
      count,
      first_company: lead && { id: lead.id, name: modelName(db, lead) },
    };
  });
  return bounded(
    items,
    (kept) => ({
      today: window.today,
      companies: queues.companies,
      items: kept,
      empty: ranked.empty ?? undefined,
    }),
    (kept) =>
      [...new Map([...firsts.values()].map((lead) => [lead.id, lead])).values()]
        .filter((lead) => kept.some((item) => item.first_company?.id === lead.id))
        .map(link),
  );
}

const filters = z.strictObject({
  words: z.string().max(200).optional(),
  stage: z.enum(stages).optional(),
  mine: z.boolean().optional(),
  calls_due: z.boolean().optional(),
  limit: z.int().min(1).max(20).optional(),
  order: z.enum(['queue', 'fit_score']).optional(),
  cursor: z.string().max(300).optional(),
  offset: z.int().min(0).max(100000).optional(),
});

// "Top", "best" or "highest scoring" means the fit score of the current check.
const rankingWords =
  /\b(?:top|best|highest|strongest|most promising|hottest|leading)\b|\b(?:highest|best)[- ]scor/i;

const cursorSchema = z.strictObject({
  v: z.literal(1),
  q: z.string().length(16),
  k: z.tuple([z.number(), z.union([z.string(), z.number()]), z.string(), z.int()]),
});

/**
 * One stable position in one search: the sort key of the last company shown, bound to the filters
 * and order, so a page never repeats or skips a company when others join the list meanwhile.
 */
function searchKey(args: z.infer<typeof filters>, order: string) {
  const { words, stage, mine, calls_due } = args;
  return createHash('sha256')
    .update(JSON.stringify([words ?? '', stage ?? '', !!mine, !!calls_due, order]))
    .digest('base64url')
    .slice(0, 16);
}

function findCompanies(ctx: ToolContext, args: z.infer<typeof filters>): Result {
  const { db, project, user } = ctx;
  const sales = user.role === 'sales';
  // A BDA's calls due are their own queue, as on Today, unless they ask for everyone's.
  const mine = args.mine ?? (args.calls_due && user.role === 'researcher' ? true : undefined);
  const scope = !args.calls_due
    ? undefined
    : sales
      ? 'your booked calls'
      : mine
        ? 'your queue'
        : 'everyone in the project';
  const input = leadQuerySchema.parse({
    search: args.words,
    lead_status: args.stage,
    assignee: mine ? 'me' : undefined,
  });
  let { where, params } = leadFilter(project, input, user.id, false, {
    role: user.role,
    nowMs: ctx.clock(),
  });
  if (args.calls_due) {
    const window = dayWindow(ctx);
    if (sales) {
      where += ` AND EXISTS (SELECT 1 FROM sales_calls sc
        WHERE sc.project_id=l.project_id AND sc.lead_id=l.id AND sc.caller_id=?
        AND sc.status='SCHEDULED' AND julianday(sc.scheduled_at)<julianday(?))`;
      params.push(user.id, window.dayEnd);
    } else {
      where += ` AND EXISTS (SELECT 1 FROM call_logs c
        WHERE c.project_id=l.project_id AND c.lead_id=l.id AND c.id=${latestCallSql}
        AND c.next_action_at<=?)`;
      params.push(window.today);
    }
  }
  const total = db
    .prepare(`SELECT COUNT(*) FROM leads l WHERE ${where}`)
    .pluck()
    .get(...params) as number;
  const order = args.order ?? (rankingWords.test(ctx.text) ? 'fit_score' : 'queue');
  // A score counts only from a check that is still current (same training and record revision).
  const fit = `(CASE WHEN l.latest_run_id IS NOT NULL AND l.training_version IS ?
    AND l.qualified_revision IS l.revision AND ? IS ? THEN l.score END)`;
  const fitParams = [project.active_version || 0, project.trained_revision || 0, project.revision];
  // Four sort keys, always ending on the id, so the order is total and a cursor is exact.
  const keys =
    order === 'fit_score'
      ? [`(${fit} IS NULL)`, `-COALESCE(${fit},0)`, "''", 'l.id']
      : ['(l.came_to_us_at IS NULL)', "COALESCE(l.came_to_us_at,'')", 'l.created_at', 'l.id'];
  const keyParams = order === 'fit_score' ? [...fitParams, ...fitParams] : [];
  const fingerprint = searchKey({ ...args, mine }, order);
  let after = '';
  const afterParams: unknown[] = [];
  if (args.cursor) {
    let position: z.infer<typeof cursorSchema> | undefined;
    try {
      position = cursorSchema.parse(
        JSON.parse(Buffer.from(args.cursor, 'base64url').toString('utf8')),
      );
    } catch {
      position = undefined;
    }
    if (!position || position.q !== fingerprint)
      return refuse('This cursor belongs to another list. Search again with the same filters.');
    after = ` AND (${keys.join(',')}) > (?,?,?,?)`;
    afterParams.push(...keyParams, ...position.k);
  }
  const limit = args.limit ?? 20;
  const skip = args.cursor ? 0 : (args.offset ?? 0);
  // One extra row says whether the list goes on.
  const found = db
    .prepare(
      `SELECT l.id, ${keys.join(',')} FROM leads l
       WHERE ${where}${after} ORDER BY ${keys.join(',')} LIMIT ? OFFSET ?`,
    )
    .raw()
    .all(...keyParams, ...params, ...afterParams, ...keyParams, limit + 1, skip) as [
    number,
    number,
    string | number,
    string,
    number,
  ][];
  const page = found.slice(0, limit);
  const rows = page.map(([id]) => {
    const lead = getLead(db, project, id);
    const { name, city, country, industry, website_host, stage, owner, next_step } = safeCompany(
      db,
      project,
      user,
      lead,
    );
    const fit_score = lead.latest_run_id && !lead.stale ? lead.score : null;
    return {
      company: {
        id: lead.id,
        name,
        city,
        country,
        industry,
        website_host,
        stage,
        owner,
        next_step,
        fit_score,
      },
      target: link(lead),
    };
  });
  return bounded(
    rows,
    (kept) => {
      const last = page[kept.length - 1];
      const more = !!last && (kept.length < page.length || found.length > limit);
      return {
        total,
        order,
        scope,
        companies: kept.map((row) => row.company),
        next_cursor: more
          ? Buffer.from(JSON.stringify({ v: 1, q: fingerprint, k: last.slice(1) })).toString(
              'base64url',
            )
          : undefined,
        next_offset: more && !args.cursor ? skip + kept.length : undefined,
      };
    },
    (kept) => kept.map((row) => row.target),
  );
}

function getCompany(ctx: ToolContext, args: { company_id?: number }): Result {
  const { db, project, user } = ctx;
  const id = args.company_id ?? ctx.companyId;
  if (id === null) return refuse('No company is open.');
  let lead: Lead;
  try {
    lead = getLead(db, project, id);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return refuse('not found');
    throw error;
  }
  const company = safeCompany(db, project, user, lead);
  const state =
    !lead.archived_at && user.role !== 'researcher' ? salesState(db, project.id, id) : undefined;
  const booking =
    state?.call && (user.role === 'admin' || state.owner?.owner_id === user.id)
      ? { call_id: state.call.id, scheduled_at: state.call.scheduled_at }
      : undefined;
  const check = company.check;
  return bounded(
    check?.rules ?? [],
    (rules) => ({ ...company, booking, check: check && { ...check, rules } }),
    () => [link(lead)],
  );
}

const assignment = z.strictObject({
  filter: selectionFilter.optional(),
  to: z.enum(['sales', 'bda']),
  company_ids: z.array(z.int().positive()).max(50).optional(),
  all_unassigned: z.boolean().optional(),
  person: z.string().max(200).optional(),
});

const range = z.strictObject({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  id: z.int().positive().optional(),
});
function report(sequence: boolean) {
  return (ctx: ToolContext, args: z.infer<typeof range>) => {
    const data = results(ctx, sequence, args);
    if (!data) return refuse('Choose up to 90 days in order.');
    return bounded(
      data.results.slice(0, 50),
      (kept) => ({
        from: data.from,
        to: data.to,
        results: kept,
        shortened: data.results.length > 50 || undefined,
      }),
      () => [],
    );
  };
}

const grouping = z.strictObject({
  person: z.string().trim().min(1).max(200).optional(),
  group_by: z.enum(['owner', 'brand', 'lane', 'channel', 'industry']).optional(),
});
function getPipeline(ctx: ToolContext, { group_by, person }: z.infer<typeof grouping>) {
  if (person && !typed(ctx.text, person))
    return refuse('Use a name only when the person typed it in this message.');
  const ownerId = person ? pipelineOwner(ctx, person) : undefined;
  if (person && !ownerId) return refuse('Choose a name that matches one owner.');
  const dimension = group_by ?? (person ? 'owner' : undefined);
  const { counts, groups, stalled } = pipeline(ctx, dimension, ownerId);
  const stalled_count = stalled[0]?.count ?? 0;
  const companies = stalled.map((row) => {
    const lead = getLead(ctx.db, ctx.project, row.lead_id);
    return {
      target: link(lead),
      company: { id: lead.id, name: modelName(ctx.db, lead).slice(0, 160), stage: row.stage },
    };
  });
  return bounded(
    [...companies, ...groups.slice(0, 50)],
    (kept) => ({
      stages: counts,
      group_by: dimension,
      groups: dimension ? kept.filter((r) => 'label' in r) : undefined,
      stalled_count,
      stalled: kept.flatMap((r) => ('company' in r ? [r.company] : [])),
      shortened: groups.length > 50 || stalled_count > companies.length || undefined,
    }),
    (kept) => kept.flatMap((r) => ('target' in r ? [r.target] : [])),
  );
}

// Prepares a card and changes nothing. The AI learns only that the card is ready, never who is on it.
function proposeAssignment(ctx: ToolContext, args: z.infer<typeof assignment>): Result {
  const { db, project, companyId, clock } = ctx;
  const all_unassigned = args.all_unassigned || undefined;
  const person = args.person?.trim() || undefined;
  // Checked before any lookup, so the AI cannot try names to learn who works here.
  if (person && !typed(ctx.text, person))
    return refuse('Use a name only when the person typed it in this message.');
  // Models send an empty list beside all_unassigned. Alone it means nothing was found.
  if (selectionIntent(ctx.text, true) && !args.filter && !all_unassigned)
    return refuse('Use a filter for a group of companies.');
  if (args.filter || all_unassigned) {
    if (!selectionIntent(ctx.text, true) || args.company_ids?.length)
      return refuse(
        'Use the whole queue only for an explicit request for all unassigned companies.',
      );
    const filter = { assigned: 'none' as const, ...args.filter };
    if (!asksForWholeQueue(ctx.text) && !filter.country && !filter.industry)
      return refuse('Use a country or industry filter for this group.');
    const source = ctx.text.trim().replace(/[.!?]+$/, '');
    // The existing BDA queue is exactly New and unassigned.
    const queueWords =
      !args.filter && args.to === 'bda'
        ? source
            .replace(/\bnobody is working on the new companies\.?\s*/i, 'unassigned ')
            .replace(/\bnew companies\b/i, 'unassigned companies')
            .replace(/\bthem\b/i, 'companies')
        : source;
    const refusal = filterRefusal(queueWords, filter, person);
    if (refusal) return refuse(refusal);
    if (args.filter) {
      const { ids, total } = resolveSelection(ctx, filter, args.to);
      if (!ids.length) return refuse('No matching companies.');
      const plan = proposeAssign(db, project, { kind: args.to, company_ids: ids, person }, clock);
      if ('error' in plan) return refuse(plan.error);
      plan.selection = describeSelection(filter, total);
      plan.left_out = total - ids.length;
      return {
        plan,
        links: [],
        content: JSON.stringify({ ready: true, companies: ids.length, left_out: plan.left_out }),
      };
    }
  }
  const ids = args.company_ids?.length || !all_unassigned ? args.company_ids : undefined;
  const company_ids = ids ?? (all_unassigned || companyId === null ? undefined : [companyId]);
  const outOfScope = scopeRefusal(intentOf(ctx), company_ids ?? [], {
    wholeQueue: !!all_unassigned,
  });
  if (outOfScope) return refuse(outOfScope);
  const plan = proposeAssign(
    db,
    project,
    { kind: args.to, company_ids, all_unassigned, person },
    clock,
  );
  if ('error' in plan) return refuse(plan.error);
  const { steps, left_out } = plan;
  return {
    content: JSON.stringify({ ready: true, companies: steps.length, left_out }),
    links: [],
    plan,
  };
}

function tool<T extends z.ZodType>(
  description: string,
  input: T,
  run: (ctx: ToolContext, args: z.infer<T>) => Result,
  allowedRoles: readonly Role[] = roles,
) {
  const parameters = z.toJSONSchema(input);
  return {
    roles: allowedRoles,
    description,
    parameters,
    execute(ctx: ToolContext, args: unknown) {
      const parsed = input.safeParse(args);
      // agy does not show its model the fields of a tool, so the refusal names them.
      return parsed.success ? run(ctx, parsed.data) : refuse('Invalid arguments.', parameters);
    },
  };
}

const one = { company_id: z.int().positive().optional() };
const many = { company_ids: z.array(z.int().positive()).min(1).max(50) };
function proposal(
  ctx: ToolContext,
  request: Parameters<typeof planChange>[1],
  ids: number[] = [],
  // The task came from a ref in a list this person was shown, not from a typed number.
  byRef = false,
): Result {
  try {
    // Scope a task against its real company, never a company supplied in its place.
    let companies = ids;
    if (request.kind === 'task_done') {
      const task = editableTask(ctx.db, ctx.project.id, request.task_id, ctx.user);
      if (ids.length && ids[0] !== task.lead_id) return refuse('Task unavailable.');
      if (
        task.lead_id === null &&
        !byRef &&
        !new RegExp('\\btask\\s*#?' + request.task_id + '\\b', 'i').test(ctx.text)
      )
        return refuse('Use the task number the person gave.');
      companies = task.lead_id === null ? [] : [task.lead_id];
    }
    if (
      request.kind === 'task_update' ||
      request.kind === 'task_reopen' ||
      request.kind === 'task_delete'
    ) {
      const named = typedCompanyIds(ctx.text);
      companies = [];
      for (const id of ids) {
        const task = editableTask(ctx.db, ctx.project.id, id, ctx.user);
        if (named.size && (task.lead_id === null || !named.has(task.lead_id)))
          return refuse('Task unavailable.');
        // A task picked from a list is scoped by its real company, as task_done is.
        if (byRef && task.lead_id !== null) companies.push(task.lead_id);
      }
    }
    // A server-resolved group has already passed selectionIntent and filterRefusal.
    if (request.selection) companies = [];
    const outOfScope = scopeRefusal(intentOf(ctx), companies);
    if (outOfScope) return refuse(outOfScope);
    const plan = planChange(ctx, request, request.kind === 'task_done' ? [request.task_id] : ids);
    return {
      plan,
      links: [],
      content: JSON.stringify({
        confirmation_required: true,
        changes: plan.rows.filter((row) => !row.skip).length,
        skipped: plan.rows.filter((row) => row.skip).length,
      }),
    };
  } catch (error) {
    if (error instanceof CampaignDraftError) return refuse(error.message);
    if (error instanceof HttpError)
      return refuse(
        'This change is not allowed or the record is unavailable. Check the company, ownership and stage.',
      );
    throw error;
  }
}
function moveProposal(
  ctx: ToolContext,
  companyId: number | undefined,
  filter: z.infer<typeof selectionFilter> | undefined,
  request: Extract<Parameters<typeof planChange>[1], { kind: 'stage' | 'later' }>,
) {
  if (!filter) {
    if (selectionIntent(ctx.text, false)) return refuse('Use a filter for a group of companies.');
    return proposal(ctx, request, target(ctx, companyId));
  }
  if (companyId || !Object.keys(filter).length || !selectionIntent(ctx.text, false))
    return refuse('Ask explicitly for a filtered group.');
  const destination = request.kind === 'stage' ? stageLabels[request.to] : 'Later';
  const match = new RegExp('\\b(?:to|as|for) ' + destination + '\\b', 'i').exec(ctx.text);
  if (!match) return refuse('Name the destination stage.');
  let tail = ctx.text.slice(match.index + match[0].length);
  if (request.kind === 'later' && request.later_on)
    tail = tail.replace(laterDatePattern(ctx, request.later_on), ' ');
  if (/^\s*until\b/i.test(tail)) return refuse('Use the Later date given with the filter.');
  const refusal = filterRefusal(ctx.text.slice(0, match.index) + ' ' + tail, filter);
  if (refusal) return refuse(refusal);
  const { ids, total } = resolveSelection(ctx, filter);
  if (!ids.length) return refuse('No matching companies.');
  return proposal(ctx, { ...request, selection: describeSelection(filter, total) }, ids);
}

function intentOf(ctx: ToolContext) {
  return {
    text: ctx.boundCompanies?.length
      ? 'companies ' + ctx.boundCompanies.join(', ')
      : intentText(ctx.text),
    companyId: ctx.companyId,
    seenIds: ctx.seenIds ?? new Set<number>(),
    foundIds: ctx.foundIds,
  };
}
function target(ctx: ToolContext, id?: number) {
  return [id ?? ctx.companyId ?? 0];
}
// An unknown sequence is a refusal for the model, never an error that ends the chat.
function sequenceName(ctx: ToolContext, id: number): string | undefined {
  try {
    return ctx.funnels?.getFunnel(ctx.project.id, id)?.name;
  } catch (error) {
    if (error instanceof HttpError) return undefined;
    throw error;
  }
}
const enrollment = {
  ...one,
  sequence_id: z.int().positive(),
  enrollment_id: z.int().positive().optional(),
};
const taskId = z.int().positive();
const taskRefArg = z.string().max(120);
const typedTaskNumber = /\btasks?\s*(?:ids?|numbers?)?\s*#?\s*\d+|#\s*\d+/i;
const listPick =
  /\b(?:first|second|third|fourth|fifth|last|top|next|1st|2nd|3rd|4th|5th)\s+(?:one|task)\b|\b(?:that|this)\s+(?:one|task)\b/i;

/**
 * The task a card may reach: a number the person typed, or a ref from a task list this person
 * was shown (bound to them and this project), never a number the model chose.
 */
function chosenTask(ctx: ToolContext, task_id?: number, task_ref?: string): number | Result {
  if ((task_id === undefined) === (task_ref === undefined))
    return refuse('Give either the task number the person typed or the task ref from the list.');
  if (task_ref !== undefined) {
    const id = readTaskRef(task_ref, ctx.project.id, ctx.user.id);
    if (id === null)
      return refuse('That task reference is not valid here. Read the task list again.');
    // A typed task number always wins: the ref must be that same task.
    if (typedTaskNumber.test(ctx.text)) {
      const reason = taskRefusal(ctx.text, id);
      return reason ? refuse(reason) : id;
    }
    // Otherwise the person must have picked a task from a list ("the first task", "that one").
    if (!listPick.test(ctx.text))
      return refuse(
        'Use a task ref only when the person picked a task from the list, such as "the first task".',
      );
    return id;
  }
  const reason = taskRefusal(ctx.text, task_id!);
  return reason ? refuse(reason) : task_id!;
}

const tools = {
  ask_user: tool(
    'Ask one short question, then stop. Give 2-6 options with unique id and label. Use entity_id only for an item in the latest returned list. Set multi for multiple selections.',
    askInput,
    (ctx, args) => {
      const question = makeChoice(args, ctx.results ?? []);
      return question
        ? { question, links: [], content: '{"asked":true}' }
        : refuse('Choose distinct available options.');
    },
  ),
  propose_task_update: tool(
    'Edit tasks by typed task_id or task_ids. For "my overdue tasks" omit both IDs. Use ISO with zone or YYYY-MM-DD for due_at.',
    z.strictObject({
      task_id: taskId.optional(),
      task_ids: z.array(taskId).min(1).max(50).optional(),
      due_at: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).optional(),
      title: z.string().trim().min(1).max(160).optional(),
    }),
    (ctx, { task_id, task_ids, due_at, title }) => {
      if (title) title = cardValue(ctx.text, title, '[task title]');
      if (
        (title && title.length > 160) ||
        (!title && !due_at) ||
        (title && !ctx.text.includes(title)) ||
        (task_id && task_ids)
      )
        return refuse('Use only changes requested in this message.');
      if (due_at?.length === 10) {
        const [y, m, d] = due_at.split('-').map(Number);
        due_at = dayStartIsoInTimeZone(y, m, d, parseTimeZone(ctx.tz) ?? UTC_TIME_ZONE, 0);
      }
      let ids = task_id ? [task_id] : task_ids;
      let total: number | undefined;
      if (/\bmy overdue tasks\b/i.test(ctx.text)) {
        if (
          ids?.length ||
          title ||
          !due_at ||
          typedCompanyIds(ctx.text).size ||
          !/\bmy overdue tasks (?:to|until|for) (?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|\d{4}-\d{2}-\d{2})[.!]?$/i.test(
            ctx.text,
          )
        )
          return refuse('Ask for a date for your overdue tasks only.');
        ids = listDueTasks(
          ctx.db,
          ctx.project.id,
          ctx.user.id,
          ctx.clock(),
          (n) => {
            total = n;
          },
          new Date(ctx.clock()).toISOString(),
        ).map((t) => t.id);
      } else if (!ids || ids.some((id) => taskRefusal(ctx.text, id)))
        return refuse('Use the task numbers the person gave.');
      return proposal(ctx, { kind: 'task_update', due_at, title, total }, ids);
    },
  ),
  propose_task_reopen: tool(
    'Reopen a completed task by typed number or by its ref from the task list.',
    z.strictObject({ task_id: taskId.optional(), task_ref: taskRefArg.optional() }),
    (ctx, { task_id, task_ref }) => {
      const id = chosenTask(ctx, task_id, task_ref);
      return typeof id !== 'number'
        ? id
        : proposal(ctx, { kind: 'task_reopen' }, [id], task_ref !== undefined);
    },
  ),
  propose_task_delete: tool(
    'Permanently delete one task by typed number or by its ref from the task list.',
    z.strictObject({ task_id: taskId.optional(), task_ref: taskRefArg.optional() }),
    (ctx, { task_id, task_ref }) => {
      const id = chosenTask(ctx, task_id, task_ref);
      return typeof id !== 'number'
        ? id
        : proposal(ctx, { kind: 'task_delete' }, [id], task_ref !== undefined);
    },
  ),
  propose_sales_take: tool(
    'Take an unowned Sales hand-off for yourself. Only Sales can take it.',
    z.strictObject(one),
    (ctx, { company_id }) => proposal(ctx, { kind: 'sales_take' }, target(ctx, company_id)),
    ['sales'],
  ),
  propose_sales_call: tool(
    'Book a Sales call at starts_at with time zone. Use get_company to find the booking call_id and include it to reschedule.',
    z.strictObject({
      ...one,
      starts_at: z.iso.datetime({ offset: true }),
      call_id: z.int().positive().optional(),
    }),
    (ctx, { company_id, call_id, starts_at }) => {
      const refusal = callRefusal(ctx.text, call_id);
      if (refusal) return refuse(refusal);
      return proposal(
        ctx,
        call_id
          ? { kind: 'reschedule_call', starts_at, call_id }
          : { kind: 'schedule_call', starts_at },
        target(ctx, company_id),
      );
    },
    ['admin', 'sales'],
  ),
  propose_sales_call_result: tool(
    'Record the result of a booked Sales call. Get the booking call_id from get_company. Additional details are entered privately on the card.',
    z.strictObject({
      ...one,
      call_id: z.int().positive(),
      result: z.enum(salesCallResults),
      note: z.string().max(4000).optional(),
    }),
    (ctx, { company_id, ...args }) => {
      const refusal = callRefusal(ctx.text, args.call_id);
      if (refusal) return refuse(refusal);
      if (args.note) {
        args.note = cardValue(ctx.text, args.note, '[call note]');
        if (args.note.length > 4000 || !ctx.text.includes(args.note))
          return refuse('Use only a note from this message.');
      }
      return proposal(ctx, { kind: 'booked_result', ...args }, target(ctx, company_id));
    },
    ['admin', 'sales'],
  ),
  propose_company_create: tool(
    'Add a company named in this message. No contact details.',
    z.strictObject({
      name: z.string().trim().min(1).max(200),
      website: z.string().max(500).optional(),
      country: z.string().max(120).optional(),
      industry: z.string().max(200).optional(),
      size: z.string().max(60).optional(),
    }),
    (ctx, args) =>
      typed(ctx.text, args.name)
        ? proposal(ctx, { kind: 'company_create', ...args })
        : refuse('Use the company name the person typed.'),
  ),
  propose_comment: tool(
    'Add a team comment. Copy the exact comment from this message.',
    z.strictObject({ ...one, text: z.string().min(1).max(2000) }),
    (ctx, { company_id, text }) => {
      text = cardValue(ctx.text, text, '[comment]');
      return text.length <= 2000 && text.trim() && ctx.text.includes(text)
        ? proposal(ctx, { kind: 'comment', text }, target(ctx, company_id))
        : refuse('Use the exact comment from this message.');
    },
  ),
  propose_archive: tool(
    'Archive these companies and stop active sequences.',
    z.strictObject(many),
    (ctx, { company_ids }) => proposal(ctx, { kind: 'archive' }, company_ids),
    ['admin', 'researcher'],
  ),
  propose_restore: tool(
    'Restore archived companies by number.',
    z.strictObject(many),
    (ctx, { company_ids }) => proposal(ctx, { kind: 'restore' }, company_ids),
    ['admin', 'researcher'],
  ),
  propose_task_create: tool(
    'Create your task for one company. Copy the title from this message. Optional due_at is an ISO timestamp with zone or YYYY-MM-DD.',
    z.strictObject({
      ...one,
      title: z.string().trim().min(1).max(160),
      due_at: z
        .union([
          z.iso.datetime({ offset: true }).refine((value) => !/\.\d{4}/.test(value)),
          z.iso.date(),
        ])
        .optional(),
    }),
    (ctx, { company_id, title, due_at }) => {
      title = cardValue(ctx.text, title, '[task title]');
      if (title.length > 160 || !ctx.text.toLowerCase().includes(title.toLowerCase()))
        return refuse('Use only a task title from this message.');
      if (due_at?.length === 10) {
        const [y, m, d] = due_at.split('-').map(Number);
        due_at = dayStartIsoInTimeZone(y, m, d, parseTimeZone(ctx.tz) ?? UTC_TIME_ZONE, 0);
      }
      return proposal(ctx, { kind: 'task_create', title, due_at }, target(ctx, company_id));
    },
  ),
  propose_task_done: tool(
    'Mark one task done: task_id for a number the person gave, or task_ref for a task they picked from a task list you read ("the first one").',
    z.strictObject({ ...one, task_id: taskId.optional(), task_ref: taskRefArg.optional() }),
    (ctx, { company_id, task_id, task_ref }) => {
      const id = chosenTask(ctx, task_id, task_ref);
      if (typeof id !== 'number') return id;
      return proposal(
        ctx,
        { kind: 'task_done', task_id: id },
        company_id ? [company_id] : [],
        task_ref !== undefined,
      );
    },
  ),
  propose_company_update: tool(
    'Update only the requested company details. Size is employee count. Never include contact information.',
    z.strictObject({ ...one, ...companyFields.shape }),
    (ctx, { company_id, ...fields }) =>
      proposal(ctx, { kind: 'company_update', fields }, target(ctx, company_id)),
    ['admin', 'researcher'],
  ),
  propose_sequence_pause: tool(
    'Pause one company in a sequence. Optional until is a future date.',
    z.strictObject({ ...enrollment, until: z.iso.date().optional() }),
    (ctx, { company_id, ...args }) => {
      const refusal = namedSequenceRefusal(
        ctx.text,
        args.sequence_id,
        sequenceName(ctx, args.sequence_id),
      );
      if (refusal) return refuse(refusal);
      return proposal(ctx, { kind: 'sequence_pause', ...args }, target(ctx, company_id));
    },
    ['admin', 'researcher'],
  ),
  propose_sequence_resume: tool(
    'Resume one paused company in a sequence.',
    z.strictObject(enrollment),
    (ctx, { company_id, ...args }) => {
      const refusal = namedSequenceRefusal(
        ctx.text,
        args.sequence_id,
        sequenceName(ctx, args.sequence_id),
      );
      if (refusal) return refuse(refusal);
      return proposal(ctx, { kind: 'sequence_resume', ...args }, target(ctx, company_id));
    },
    ['admin', 'researcher'],
  ),
  propose_find_companies: companyTool('find_companies'),
  propose_fill_details: companyTool('fill_details'),
  propose_call: tool(
    'Prepare a call log entry. Optional next_action_at is a date for CALLBACK or FOLLOW_UP only.',
    z.strictObject({
      ...one,
      outcome: z.enum(callOutcomes),
      notes: z.string().max(4000).optional(),
      next_action_at: z.iso.date().optional(),
    }),
    (ctx, { company_id, ...args }) => {
      if (args.notes) args.notes = noteValue(ctx.text, args.notes);
      return proposal(ctx, { kind: 'call', ...args }, target(ctx, company_id));
    },
  ),
  propose_next_step: tool(
    'Set the commercial next step.',
    z.strictObject({ ...one, step: z.string().trim().min(1).max(200) }),
    (ctx, { company_id, step }) =>
      proposal(ctx, { kind: 'next_step', step }, target(ctx, company_id)),
  ),
  propose_stage: tool(
    'Use filter for explicit groups. Prepare an allowed stage move. Never use it for Call booked, Won or Lost, and do not call this tool for them: say you can’t do that and that Sales or a Manager enters the call result under Sales leads. Use propose_later for Later.',
    z.strictObject({
      ...one,
      filter: selectionFilter.optional(),
      to: z.enum(stages),
      reason: z.string().max(200).optional(),
    }),
    (ctx, { company_id, filter, ...args }) =>
      moveProposal(ctx, company_id, filter, { kind: 'stage', ...args }),
  ),
  propose_later: tool(
    'Use filter for explicit groups. Set Later for a Sales hand-off. The person can choose a future date on the card.',
    z.strictObject({
      ...one,
      filter: selectionFilter.optional(),
      later_on: z.iso.date().optional(),
    }),
    (ctx, { company_id, filter, later_on }) =>
      moveProposal(ctx, company_id, filter, { kind: 'later', later_on }),
    ['sales', 'admin'],
  ),
  propose_handoff: tool(
    'Give a company to Sales with an editable note based only on known facts.',
    z.strictObject({ ...one, note: z.string().trim().min(1).max(4000) }),
    (ctx, { company_id, note }) =>
      proposal(
        ctx,
        { kind: 'handoff', note: noteValue(ctx.text, note).trim() },
        target(ctx, company_id),
      ),
    ['admin', 'researcher'],
  ),
  propose_reopen: tool(
    'Reopen companies marked Not a fit.',
    z.strictObject(many),
    (ctx, args) => proposal(ctx, { kind: 'reopen' }, args.company_ids),
    ['admin'],
  ),
  propose_sequence: tool(
    'Prepare enrollment in a sequence. The card explains skips.',
    z.strictObject({ ...many, sequence_id: z.int().positive() }),
    (ctx, args) => {
      const refusal = sequenceRefusal(
        ctx.text,
        args.sequence_id,
        sequenceName(ctx, args.sequence_id),
      );
      if (refusal) return { ...refuse(refusal), intentOnly: true };
      return proposal(ctx, { kind: 'sequence', sequence_id: args.sequence_id }, args.company_ids);
    },
    ['admin', 'researcher'],
  ),
  propose_sequence_draft: tool(
    'Create a draft only. Start with email, then wait at least one day per step. wait_days counts from the step before: "after 4 days" is 4, but for a day of the sequence such as "on day 7" subtract the day of the step before. Give email writing briefs, never recipient details. To change timing supply based_on_sequence_id and the requested timing. For a numbered step change the server preserves all other steps. Copies retain existing content.',
    sequenceDraftSchema,
    (ctx, args) => {
      if (args.based_on_sequence_id) {
        const id = args.based_on_sequence_id;
        const sourceName = sequenceName(ctx, id);
        if (!sourceName) return refuse('Choose an existing sequence.');
        const refusal = namedSequenceRefusal(ctx.text, id, sourceName);
        if (refusal) return refuse(refusal);
        // A timing edit needs no source copy or recipient data from the model.
        // Derive all other steps directly from the named sequence.
        const timing = /\bstep\s*#?(\d+)\b.*?\b(?:to|wait|after)\s+(\d+)\s+days?\b/i.exec(ctx.text);
        if (timing) {
          const source = ctx.funnels?.getFunnel(ctx.project.id, id);
          const index = Number(timing[1]) - 1;
          if (!source?.steps[index]) return refuse('Choose an existing sequence step.');
          const copy = sequenceDraftSchema.safeParse({
            ...args,
            steps: source.steps.map((s, i) => ({
              channel: s.channel ?? 'email',
              brief: 'Keep existing content',
              wait_days: i === index ? Number(timing[2]) : s.delay_days,
            })),
          });
          return copy.success
            ? proposal(ctx, { kind: 'sequence_draft', ...copy.data })
            : refuse('Check the sequence timing.');
        }
      } else if (
        !/\b(create|make|draft|build|design|prepare|write)\b/i.test(ctx.text) ||
        !/\b(sequence|funnel)\b/i.test(ctx.text)
      )
        return refuse('Name the sequence to copy.');
      return proposal(ctx, { kind: 'sequence_draft', ...args });
    },
    ['admin'],
  ),
  propose_campaign_draft: tool(
    'Prepare a draft campaign in a workspace lane. No audience, launch or spend. Omit brand and channel for workspace defaults.',
    z.strictObject({
      name: z.string().trim().min(1).max(120),
      // A masked name can be longer than the 40 characters of a real lane.
      lane: z.string().trim().min(1).max(200),
      channel: z.string().trim().min(1).max(40).optional(),
      brand_id: z.int().positive().optional(),
    }),
    (ctx, args) => {
      // Lanes are listed with colleagues' names masked. Turn the listed form back into the real lane.
      const { clean } = textMask(ctx.db);
      const lanes = readLanes(ctx.db);
      const shown = lanes.filter((lane) => clean(lane) === args.lane);
      const lane = shown[0] ?? lanes.find((lane) => lane === args.lane);
      if (!lane || shown.length > 1) return refuse('Ask the person which workspace lane to use.');
      return proposal(ctx, { kind: 'campaign_draft', ...args, lane });
    },
    ['admin'],
  ),
  propose_email_send: tool(
    'Only for an explicit request to send or schedule email. Plain text, no placeholders. One open company or up to 50 explicitly selected company_ids. Never include addresses. Confirm schedules with ten minutes for Undo.',
    z.strictObject({
      ...one,
      company_ids: many.company_ids.optional(),
      subject: z
        .string()
        .trim()
        .min(3)
        .max(200)
        .regex(/^[^\r\n]+$/),
      body: z.string().trim().min(20).max(10000),
      send_at: z.iso.datetime({ offset: true }).optional(),
    }),
    (ctx, { company_id, company_ids, ...message }) => {
      if (company_id && company_ids) return refuse('Choose one company or one list.');
      const ids = company_ids ?? target(ctx, company_id);
      const typed = typedCompanyIds(ctx.text);
      if ((typed.size && typed.size !== ids.length) || typed.size > 50)
        return refuse('Use every named company, up to 50 per card.');
      return proposal(ctx, { kind: 'email_send', ...message, preview_at: ctx.clock() }, ids);
    },
    ['admin', 'researcher'],
  ),
  propose_campaign: tool(
    'Pause or resume a campaign.',
    z.strictObject({ campaign_id: z.int().positive(), status: z.enum(['LIVE', 'PAUSED']) }),
    (ctx, args) => {
      const name = ctx.db
        .prepare('SELECT name FROM campaigns WHERE project_id=? AND id=?')
        .pluck()
        .get(ctx.project.id, args.campaign_id) as string | undefined;
      const refusal = campaignRefusal(ctx.text, args.campaign_id, args.status, name);
      return refusal
        ? { ...refuse(refusal), intentOnly: true }
        : proposal(ctx, { kind: 'campaign', ...args });
    },
    ['admin'],
  ),
  get_pipeline: tool(
    'Active company counts by stage and optional group (omitted stages within a group are zero). Sales sees only hand-offs. Filter by person only for a name typed in this message. Use only the returned aliases. Stalled offers have had no activity for seven days.',
    grouping,
    getPipeline,
  ),
  get_scorecard: tool(
    'Weekly scorecard totals and targets, this week first then four previous weeks. End dates are exclusive. Rates are percentages.',
    z.strictObject({}),
    (ctx) => {
      const { weeks, ...info } = scorecard(ctx.db, ctx.project.id, ctx.clock());
      return bounded(
        weeks,
        (kept) => ({ ...info, weeks: kept }),
        () => [],
      );
    },
  ),
  get_campaign_results: tool(
    'Campaign results by company. Positive replies count hand-offs. Inclusive dates, up to 90 days, default last 30. Optional campaign id.',
    range,
    report(false),
    ['admin', 'researcher'],
  ),
  get_sequence_results: tool(
    'Sequence results by enrollment with A/B counts. Positive replies count hand-offs. Inclusive dates, up to 90 days, default last 30. Optional sequence id.',
    range,
    report(true),
    ['admin', 'researcher'],
  ),
  get_revenue: tool(
    'Monthly recurring revenue won and lost by currency. Give YYYY-MM for one month or omit for the latest 12 months.',
    z.strictObject({
      month: z
        .string()
        .regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/)
        .optional(),
    }),
    (ctx, args) =>
      bounded(
        revenue(ctx, args.month),
        (months) => ({ months }),
        () => [],
      ),
  ),
  get_my_day: tool('Read your work for today in priority order.', z.strictObject({}), myDay),
  find_companies: tool(
    'Search only existing companies in this project. Never use this for external discovery. Mine means your companies or your Sales hand-offs. Calls due include overdue calls and calls due today; for a BDA they default to their own queue (mine false for everyone’s), and scope says whose calls were counted. Total counts every match, even when the list is shorter. fit_score is the score of the current check (null when unchecked or out of date). For top, best or highest-scoring companies use order fit_score. For "next 20" or "show more" call again with the same filters and next_cursor; in a later message without it, give offset as the number already shown.',
    filters,
    findCompanies,
  ),
  get_company: tool(
    'Read a company by ID or use the open company.',
    z.strictObject({ company_id: z.int().positive().optional() }),
    getCompany,
  ),
  propose_assignment: tool(
    'Prepare a card that gives companies with nobody assigned to a Sales person or a BDA. It changes nothing until the person presses Confirm. IMT picks whoever has the fewest open companies and shows the name on the card. Use to=sales for companies that need a Sales person and to=bda for companies nobody is working on. Use filter for a subset of the queue, including every requested filter. Give company_ids, or all_unassigned for the whole queue, or neither for the open company. Give person only when the person typed a name.',
    assignment,
    proposeAssignment,
    ['admin'],
  ),
};

export function isTool(name: string): name is keyof typeof tools {
  return Object.hasOwn(tools, name);
}

function areaNamed(name: string) {
  return areas.find((area) => area.name === name);
}

/** Any name the model may see: a direct tool or an area tool. */
export function isKnownTool(name: string) {
  return isTool(name) || !!areaNamed(name);
}

function allowed(skill: Skill, role: Role, name: string): name is keyof typeof tools {
  return (
    isTool(name) &&
    tools[name].roles.includes(role) &&
    skill.roles.includes(role) &&
    skill.tools.includes(name)
  );
}

// Area tools join ordinary skills only; skills built with no tools (briefs, coach) stay without.
function areaAllowed(skill: Skill, role: Role) {
  return skill.tools.length > 0 && skill.roles.includes(role);
}

export function toolSpecs(skill: Skill, role: Role, allowSending = false): ToolSpec[] {
  const direct = skill.tools
    .filter((name) => allowed(skill, role, name))
    .filter((name) => name !== 'propose_email_send' || allowSending)
    .map((name) => {
      const { description, parameters } = tools[name];
      return { name, description, parameters };
    });
  if (!areaAllowed(skill, role)) return direct;
  const grouped = areas.flatMap((area) => areaSpec(area, role) ?? []);
  return [...direct, ...grouped];
}

// Searches and research cost money: only when the person asked for that job in this message, and
// only for companies within their intent.
function paidRefusal(ctx: ToolContext, name: string, args: unknown): string | null {
  const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const numbers = (value: unknown) =>
    Array.isArray(value) ? value.filter((v): v is number => Number.isInteger(v)) : [];
  if (name === 'propose_find_companies') {
    if (!asksForSearch(ctx.operationText ?? ctx.text))
      return 'Start an outside search only when the person asks for new companies in this message.';
    const seed = Number.isInteger(given.company_id) ? [given.company_id as number] : [];
    return scopeRefusal(intentOf(ctx), seed);
  }
  if (name === 'propose_fill_details') {
    if (!asksForResearch(ctx.operationText ?? ctx.text))
      return 'Start website research only when the person asks for it in this message.';
    const ids = numbers(given.company_ids);
    return scopeRefusal(intentOf(ctx), ids.length ? ids : ctx.companyId ? [ctx.companyId] : []);
  }
  return null;
}

export function runTool(
  ctx: ToolContext,
  skill: Skill,
  name: string,
  rawArguments: string,
): Result {
  const area = areaNamed(name);
  if (!area && !allowed(skill, ctx.user.role, name)) return refuse('Tool not allowed.');
  if (area && !areaAllowed(skill, ctx.user.role)) return refuse('Tool not allowed.');
  if (name === 'propose_email_send' && !sendEnabled(ctx.db, ctx.project.id))
    return refuse('Tool not allowed.');
  if (rawArguments.length > (name === 'propose_email_send' ? 64000 : 4000))
    return refuse('Invalid arguments.');
  let args: unknown;
  try {
    args = JSON.parse(rawArguments);
  } catch {
    return refuse('Invalid arguments.');
  }
  if (area) return runArea(area, ctx.user.role, ctx, args, refuse);
  const ids = (args as { company_ids?: unknown } | null)?.company_ids;
  if (name.startsWith('propose_') && Array.isArray(ids) && ids.length > 50)
    return refuse(bulkError(ids.length));
  const paid = paidRefusal(ctx, name, args);
  if (paid) return { ...refuse(paid), intentOnly: paid.includes('only when the person asks') };
  const operation = operationRefusal(name, intentText(ctx.operationText ?? ctx.text));
  if (operation) return { ...refuse(operation), intentOnly: true };
  const output = tools[name as keyof typeof tools].execute(ctx, args);
  const { plan } = output;
  if (!plan) return output;
  const confirm_sentence = confirmSentence(plan) ?? undefined;
  return {
    ...output,
    content: JSON.stringify({ ...JSON.parse(output.content), confirm_sentence }),
  };
}
