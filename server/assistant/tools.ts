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
import { HttpError } from '../validation';
import { modelName, safeCompany } from './projections';
import { readDayQueues, type QueueHead } from './queues';
import type { Skill } from './skills';
import type { LinkTarget, ToolSpec } from './types';

export interface ToolContext {
  db: DB;
  project: Project;
  user: User;
  companyId: number | null;
  tz: string;
  clock: () => number;
}

interface Result {
  content: string;
  links: LinkTarget[];
}

function refuse(error: string): Result {
  return { content: JSON.stringify({ error }), links: [] };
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
    tz: tz.raw,
    dayStart: dayStartIsoInTimeZone(y, m, d, tz, 0),
    dayEnd: dayStartIsoInTimeZone(y, m, d, tz, 1),
  };
}

function myDay(ctx: ToolContext): Result {
  const { db, project, user } = ctx;
  const window = dayWindow(ctx);
  const { companies, inbox_waiting, bda, sales, manager } = readDayQueues(
    db,
    project,
    user,
    window,
  );
  const items: Array<{
    id: string;
    count: number;
    first?: { id: number; name: string };
    at?: string;
    oldest?: string;
  }> = [];
  const targets = new Map<number, LinkTarget>();
  function add(id: string, queue: QueueHead | number) {
    const count = typeof queue === 'number' ? queue : queue.count;
    if (!count) return;
    if (typeof queue === 'number' || !queue.first) {
      items.push({ id, count });
      return;
    }
    const lead = getLead(db, project, queue.first.lead_id);
    const first = { id: lead.id, name: modelName(db, lead) };
    targets.set(lead.id, link(lead));
    const at = 'at' in queue && typeof queue.at === 'string' ? queue.at : undefined;
    items.push({ id, count, first, at });
  }

  if (manager) add('waiting_for_sales', manager.waiting_for_sales);
  if (!sales) add('replies', inbox_waiting);
  if (bda) {
    add('hand_over', bda.to_hand_over);
    add('calls_due', bda.calls_due);
    add('review_check', bda.review_check);
    add('first_email', bda.first_email);
    add('choose_brand', bda.choose_brand);
    add('to_check', bda.to_check);
  }
  if (sales) {
    add('overdue_call', sales.overdue);
    add('call_today', sales.later_today);
    add('take', sales.take);
    add('book_call', sales.book);
    add('offer', sales.offer);
  }
  if (manager) {
    add('no_person', manager.no_person);
    if (manager.slowest_bda) {
      const { count, oldest } = manager.slowest_bda;
      items.push({ id: 'slowest_bda', count, oldest });
    }
  }
  return bounded(
    items,
    (kept) => ({ today: window.today, tz: window.tz, companies, items: kept }),
    (kept) =>
      [...targets.values()].filter((target) =>
        kept.some((item) => item.first?.id === target.company_id),
      ),
  );
}

const filters = z.strictObject({
  words: z.string().max(200).optional(),
  stage: z.enum(stages).optional(),
  mine: z.boolean().optional(),
  calls_due: z.boolean().optional(),
  limit: z.int().min(1).max(20).optional(),
});

function findCompanies(ctx: ToolContext, args: z.infer<typeof filters>): Result {
  const { db, project, user } = ctx;
  const sales = user.role === 'sales';
  const input = leadQuerySchema.parse({
    search: args.words,
    lead_status: args.stage,
    assigned_to: args.mine && !sales ? 'me' : 'any',
  });
  let { where, params } = leadFilter(project, input, user.id, false);
  if (sales && args.mine) {
    where += ` AND EXISTS (SELECT 1 FROM sales_handoffs h
      WHERE h.project_id=l.project_id AND h.lead_id=l.id AND h.owner_id=?)`;
    params.push(user.id);
  }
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
  const ids = db
    .prepare(`SELECT l.id FROM leads l WHERE ${where} ORDER BY ${leadOrder('queue')} LIMIT ?`)
    .pluck()
    .all(...params, args.limit ?? 20) as number[];
  const rows = ids.map((id) => {
    const lead = getLead(db, project, id);
    const { name, city, country, industry, website_host, stage, owner, next_step } = safeCompany(
      db,
      project,
      user,
      lead,
    );
    return {
      company: { id, name, city, country, industry, website_host, stage, owner, next_step },
      target: link(lead),
    };
  });
  return bounded(
    rows,
    (kept) => ({ companies: kept.map((row) => row.company) }),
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
  const check = company.check;
  return bounded(
    check?.rules ?? [],
    (rules) => ({ ...company, check: check && { ...check, rules } }),
    () => [link(lead)],
  );
}

function tool<T extends z.ZodType>(
  description: string,
  input: T,
  run: (ctx: ToolContext, args: z.infer<T>) => Result,
) {
  return {
    roles,
    description,
    parameters: z.toJSONSchema(input),
    execute(ctx: ToolContext, args: unknown) {
      const parsed = input.safeParse(args);
      return parsed.success ? run(ctx, parsed.data) : refuse('Invalid arguments.');
    },
  };
}

const tools = {
  get_my_day: tool('Read your work for today in priority order.', z.strictObject({}), myDay),
  find_companies: tool(
    'Find companies in this project. Mine means your companies or your Sales hand-offs. Calls due include overdue calls and calls due today.',
    filters,
    findCompanies,
  ),
  get_company: tool(
    'Read a company by ID or use the open company.',
    z.strictObject({ company_id: z.int().positive().optional() }),
    getCompany,
  ),
};

export function isTool(name: string): name is keyof typeof tools {
  return Object.hasOwn(tools, name);
}

function allowed(skill: Skill, role: Role, name: string): name is keyof typeof tools {
  return (
    isTool(name) &&
    tools[name].roles.includes(role) &&
    skill.roles.includes(role) &&
    skill.tools.includes(name)
  );
}

export function toolSpecs(skill: Skill, role: Role): ToolSpec[] {
  return skill.tools
    .filter((name) => allowed(skill, role, name))
    .map((name) => {
      const { description, parameters } = tools[name];
      return { name, description, parameters };
    });
}

export function runTool(
  ctx: ToolContext,
  skill: Skill,
  name: string,
  rawArguments: string,
): Result {
  if (!allowed(skill, ctx.user.role, name)) return refuse('Tool not allowed.');
  if (rawArguments.length > 4000) return refuse('Invalid arguments.');
  let args: unknown;
  try {
    args = JSON.parse(rawArguments);
  } catch {
    return refuse('Invalid arguments.');
  }
  return tools[name].execute(ctx, args);
}
