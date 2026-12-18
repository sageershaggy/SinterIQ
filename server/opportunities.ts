import { dayStartIsoInTimeZone, parseTimeZone } from '../shared/lead-filters';
import type { DealReasonsSummary } from '../shared/sales';
import type { Express } from 'express';
import { z } from 'zod';
import { audit, type DB } from './database';
import { submission } from './submissions';
import { listSalesPeople, readDealCurrencies } from './sales';
import { calendarDay, HttpError, positiveId } from './validation';
import { dealConfidences, dealTrackedFields, type LeadDealFields } from '../shared/deal-fields';
import { LOST_REASON_OPTIONS, WON_REASON_OPTIONS, type SalesLeadRow } from '../shared/sales';
import type { User } from '../shared/types';

export interface Opportunity extends Pick<
  LeadDealFields,
  | 'lead_id'
  | 'expected_value'
  | 'expected_currency'
  | 'expected_close_date'
  | 'confidence'
  | 'close_date_pushes'
  | 'sales_next_step'
> {
  id: number;
  name: string;
  owner_id: number | null;
  owner_name: string | null;
  stage: 'OPEN' | 'WON' | 'LOST';
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  reason_code: string | null;
  lost_reason: string;
  competitor_name: string;
  currency: string;
  monthly_value: number | null;
  legacy_deal_id: number | null;
}
export interface DealList extends LeadDealFields {
  opportunities: Opportunity[];
  owner_id: number | null;
  sales_people: { id: number; name: string }[];
}

const fields = z
  .object({
    expected_value: z.number().int().min(0).max(10000000).nullable().optional(),
    expected_currency: z.string().trim().toUpperCase().max(10).nullable().optional(),
    expected_close_date: calendarDay.nullable().optional(),
    confidence: z.enum(dealConfidences).nullable().optional(),
    sales_next_step: z.string().trim().max(200).nullable().optional(),
  })
  .strict();
export const legacyPatch = fields.extend({ updated_at: z.string().nullable().optional() });
const name = z.string().trim().min(1).max(120);
const owner_id = z.number().int().positive().nullable().optional();
const token = { deal_id: z.number().int().positive(), updated_at: z.string().min(1) };
export const changeSchema = z.discriminatedUnion('action', [
  fields.extend({ action: z.literal('create'), name, owner_id, request_id: z.uuid().optional() }),
  fields.extend({ action: z.literal('edit'), ...token, name: name.optional(), owner_id }),
  z
    .object({
      action: z.literal('close'),
      ...token,
      outcome: z.enum(['WON', 'LOST']),
      reason_code: z.string().trim().min(1),
      competitor_name: z.string().trim().max(80).optional(),
    })
    .strict(),
]);

export function listOpportunities(db: DB, projectId: number, leadId: number) {
  return db
    .prepare(
      `SELECT o.*,a.name AS owner_name FROM opportunities o
 LEFT JOIN accounts a ON a.id=o.owner_id
 WHERE o.project_id=? AND o.lead_id=? ORDER BY o.id`,
    )
    .all(projectId, leadId) as Opportunity[];
}

export function recordDealHistory(
  db: DB,
  project: number,
  lead: number,
  deal: number | null,
  changes: { field: string; previous: string; next: string }[],
  stamp: string,
  user: User,
) {
  const insert =
    db.prepare(`INSERT INTO deal_field_history(project_id,lead_id,deal_id,field,previous_value,new_value,changed_by_id,changed_by,changed_at)
 VALUES(?,?,?,?,?,?,?,?,?)`);
  for (const c of changes)
    if (c.previous !== c.next)
      insert.run(project, lead, deal, c.field, c.previous, c.next, user.id, user.name, stamp);
}

export function monotonicIso(now: number, previous: string | null) {
  const last = Date.parse(previous ?? '');
  return new Date(Number.isFinite(last) ? Math.max(now, last + 1) : now).toISOString();
}

export function saveOpportunity(
  db: DB,
  project: number,
  list: DealList,
  input: z.infer<typeof changeSchema>,
  user: User,
  now: number,
) {
  const lead = list.lead_id;
  if (user.role === 'researcher')
    throw new HttpError(403, 'Only Sales or a Manager can change a deal.');
  const prior =
    input.action === 'create' ? undefined : list.opportunities.find((o) => o.id === input.deal_id);
  if (input.action !== 'create' && !prior)
    throw new HttpError(404, 'Deal not found for this company.');
  if (!list.has_handoff && !prior) throw new HttpError(409, 'Give this company to Sales first.');
  const owner = prior ? prior.owner_id : list.owner_id;
  if (
    user.role === 'sales' &&
    (owner !== user.id ||
      ('owner_id' in input && input.owner_id !== undefined && input.owner_id !== user.id))
  )
    throw new HttpError(403, 'Only the deal owner or a Manager can change this deal.');
  if (
    input.action !== 'create' &&
    (prior?.updated_at !== input.updated_at || prior.stage !== 'OPEN')
  )
    throw new HttpError(409, 'This deal changed or closed. Refresh first.');
  const stamp = monotonicIso(now, prior?.updated_at ?? null);
  const creation =
    input.action === 'create'
      ? submission(db, project, lead, user.id, 'opportunity', input, now)
      : undefined;
  if (creation?.previous) return;
  if (input.action === 'close') {
    const reasons: readonly string[] =
      input.outcome === 'WON' ? WON_REASON_OPTIONS : LOST_REASON_OPTIONS;
    if (input.outcome === 'WON' && prior?.expected_value == null)
      throw new HttpError(400, 'Enter the monthly value before marking a deal won.');
    if (!reasons.includes(input.reason_code))
      throw new HttpError(400, 'Choose a reason for this outcome.');
    // An independent close supersedes the previous signed terms. Detach first so
    // updating the Sales projection cannot fire the legacy writer back into this deal.
    const linked = prior?.legacy_deal_id;
    db.prepare(
      `UPDATE opportunities SET stage=?,reason_code=?,competitor_name=?,monthly_value=expected_value,
 legacy_deal_id=NULL,plan='',setup_fee=NULL,minimum_term_months=NULL,lost_reason='',
 currency=coalesce(expected_currency,?),closed_at=?,updated_at=?
 WHERE project_id=? AND lead_id=? AND id=?`,
    ).run(
      input.outcome,
      input.reason_code,
      input.competitor_name ?? '',
      readDealCurrencies(db)[0] || 'USD',
      new Date(now).toISOString(),
      stamp,
      project,
      lead,
      input.deal_id,
    );
    if (linked != null) {
      db.prepare(
        `UPDATE deals SET (outcome,plan,setup_fee,monthly_value,minimum_term_months,currency,
          lost_reason,reason_code,competitor_name,updated_at) = (
          SELECT stage,plan,setup_fee,monthly_value,minimum_term_months,currency,
            lost_reason,reason_code,competitor_name,updated_at FROM opportunities
          WHERE project_id=? AND lead_id=? AND id=?
        ), updated_by=? WHERE project_id=? AND lead_id=? AND id=?`,
      ).run(project, lead, input.deal_id, user.name, project, lead, linked);
    }
    audit(
      db,
      project,
      user.name,
      'sales.opportunity_closed',
      `Company #${lead}, deal #${input.deal_id}, ${input.outcome}`,
    );
    return;
  }
  const nextOwner = input.owner_id === undefined ? owner : input.owner_id;
  if (
    nextOwner !== null &&
    nextOwner !== owner &&
    !list.sales_people.some((p) => p.id === nextOwner)
  )
    throw new HttpError(400, 'Choose a Sales person in this project.');
  const codes = readDealCurrencies(db);
  const value =
    input.expected_value === undefined ? (prior?.expected_value ?? null) : input.expected_value;
  const code =
    input.expected_currency === undefined ? prior?.expected_currency : input.expected_currency;
  if (input.expected_currency && !codes.includes(input.expected_currency))
    throw new HttpError(400, 'Choose a supported currency.');
  const next = {
    name: input.name ?? prior?.name ?? 'First deal',
    expected_value: value,
    expected_currency: code || (value === null ? null : codes[0] || 'USD'),
    expected_close_date:
      input.expected_close_date === undefined
        ? (prior?.expected_close_date ?? null)
        : input.expected_close_date,
    confidence: input.confidence === undefined ? (prior?.confidence ?? null) : input.confidence,
    sales_next_step:
      input.sales_next_step === undefined
        ? (prior?.sales_next_step ?? '')
        : (input.sales_next_step ?? ''),
    owner_id: nextOwner,
  };
  const changes = dealTrackedFields
    .map((field) => ({
      field,
      previous: String(prior?.[field] ?? ''),
      next: String(next[field] ?? ''),
    }))
    .filter((c) => c.previous !== c.next);
  let id: number;
  if (prior) {
    if (!changes.length && prior.name === next.name && prior.owner_id === nextOwner) return;
    const pushed =
      prior.expected_close_date &&
      next.expected_close_date &&
      next.expected_close_date > prior.expected_close_date;
    db.prepare(
      `UPDATE opportunities SET name=@name,expected_value=@expected_value,expected_currency=@expected_currency,
 expected_close_date=@expected_close_date,confidence=@confidence,sales_next_step=@sales_next_step,
 owner_id=@owner_id,close_date_pushes=close_date_pushes+@push,updated_at=@stamp
 WHERE project_id=@project AND lead_id=@lead AND id=@id`,
    ).run({ ...next, project, lead, stamp, id: prior.id, push: pushed ? 1 : 0 });
    id = prior.id;
  } else {
    id = Number(
      db
        .prepare(
          `INSERT INTO opportunities(project_id,lead_id,name,expected_value,expected_currency,expected_close_date,confidence,sales_next_step,owner_id,created_at,updated_at)
 VALUES(@project,@lead,@name,@expected_value,@expected_currency,@expected_close_date,@confidence,@sales_next_step,@owner_id,@stamp,@stamp)`,
        )
        .run({ ...next, project, lead, stamp }).lastInsertRowid,
    );
  }
  creation?.record(id);
  recordDealHistory(db, project, lead, id, changes, stamp, user);
  audit(
    db,
    project,
    user.name,
    prior ? 'sales.deal_fields_updated' : 'sales.opportunity_created',
    `Company #${lead}, deal #${id}, ${changes.map((c) => c.field).join(', ')}`,
  );
}

export function peopleForDeals(db: DB, project: number) {
  return listSalesPeople(db, project).map(({ id, name }) => ({ id, name }));
}

// Project the first opportunity onto the existing Sales and hand-off responses.
// Narrow the batch to the companies the underlying, authorised route returned.
export function installOpportunityProjections(app: Express, db: DB) {
  const base = '/api/projects/:projectId';
  const lead = base + '/leads/:leadId';
  app.get(base + '/sales/reasons-summary', (req, res, next) => {
    const send = res.json.bind(res);
    res.json = (body) =>
      send(res.statusCode === 200 ? dealReasons(db, positiveId(req.params.projectId), body) : body);
    next();
  });
  app.get([base + '/sales', lead + '/sales', lead + '/handoff', lead], (req, res, next) => {
    const send = res.json.bind(res);
    const projectId = positiveId(req.params.projectId);
    if (req.params.leadId && !/^\d+$/.test(String(req.params.leadId))) return next();
    const leadId = req.params.leadId ? positiveId(req.params.leadId) : null;
    res.json = (body) => {
      if (res.statusCode === 200 && body && typeof body === 'object') {
        const targets = new Map<number, SalesLeadRow>();
        if (leadId) {
          const target = body.handoff ?? body;
          if ('expected_value' in target) targets.set(leadId, target);
        } else if (Array.isArray(body.rows))
          for (const row of body.rows) targets.set(row.lead_id, row);
        if (targets.size) {
          const rows = db
            .prepare(
              `SELECT lead_id,expected_value,expected_currency,expected_close_date,confidence,close_date_pushes
 FROM opportunities o WHERE project_id=? AND lead_id IN (SELECT value FROM json_each(?))
 AND id=(SELECT min(id) FROM opportunities WHERE project_id=o.project_id AND lead_id=o.lead_id)`,
            )
            .all(projectId, JSON.stringify([...targets.keys()])) as SalesLeadRow[];
          for (const { lead_id, ...fields } of rows) Object.assign(targets.get(lead_id)!, fields);
        }
      }
      return send(body);
    };
    next();
  });
}
// The existing report route validates the date range and resolves the workspace
// time zone. Use those same boundaries for every opportunity, including renewals.
function dealReasons(db: DB, project: number, report: DealReasonsSummary): DealReasonsSummary {
  const tz = parseTimeZone(report.tz)!;
  function start(day: string, offset = 0) {
    const [y, m, d] = day.split('-').map(Number);
    return dayStartIsoInTimeZone(y, m, d, tz, offset);
  }
  const range = report.from && report.to ? [start(report.from), start(report.to, 1)] : [];
  const rows = db
    .prepare(
      `SELECT stage,coalesce(nullif(trim(reason_code),''),'Unspecified') reason,competitor_name
 FROM opportunities WHERE project_id=? AND stage IN ('WON','LOST')
 ${range.length ? 'AND julianday(closed_at)>=julianday(?) AND julianday(closed_at)<julianday(?)' : ''}
 ORDER BY id`,
    )
    .all(project, ...range) as { stage: 'WON' | 'LOST'; reason: string; competitor_name: string }[];
  const counts = { WON: new Map<string, number>(), LOST: new Map<string, number>() };
  const rivals = new Map<string, { competitor: string; count: number }>();
  for (const row of rows) {
    const map = counts[row.stage];
    map.set(row.reason, (map.get(row.reason) ?? 0) + 1);
    const competitor = row.competitor_name.trim();
    if (competitor) {
      const key = competitor.toLowerCase(),
        entry = rivals.get(key) ?? { competitor, count: 0 };
      entry.count++;
      rivals.set(key, entry);
    }
  }
  const reasons = (map: Map<string, number>) =>
    Array.from(map, ([reason, count]) => ({ reason, count })).sort(
      (a, b) => b.count - a.count || a.reason.localeCompare(b.reason),
    );
  const won_total = rows.filter((r) => r.stage === 'WON').length;
  return {
    ...report,
    won_total,
    lost_total: rows.length - won_total,
    won: reasons(counts.WON),
    lost: reasons(counts.LOST),
    competitors: [...rivals.values()].sort(
      (a, b) => b.count - a.count || a.competitor.localeCompare(b.competitor),
    ),
  };
}
