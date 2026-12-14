import { savedWorkspaceZone } from './workspace-profile-schema';
import { getProfile } from './workspace-profile';
import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { stageSql } from './stages';
import type { DB } from './database';
import { joinedQualificationStateSql, tzSchema } from './lead-filters';
import { calendarDay, HttpError, positiveId } from './validation';
import { stageLabels, stages } from '../shared/stages';
import { csvCell } from '../shared/csv';
import {
  UTC_TIME_ZONE,
  calendarDayInTimeZone,
  dayStartIsoInTimeZone,
  type QualificationState,
} from '../shared/lead-filters';
import {
  qualificationStateBucket,
  totalCreated,
  type TeamActivityRow,
} from '../shared/team-activity';

const querySchema = z.object({
  from: calendarDay.optional(),
  to: calendarDay.optional(),
  project_id: z.string().optional(),
  tz: z.string().optional(),
});

function resolveRange(input: z.infer<typeof querySchema>, nowMs = Date.now()) {
  const tzParsed = tzSchema.safeParse(input.tz);
  const tz = tzParsed.success ? tzParsed.data : UTC_TIME_ZONE;
  let from = input.from;
  let to = input.to;
  if (!from && !to) {
    to = calendarDayInTimeZone(nowMs, tz, 0);
    // 30 inclusive calendar days ending today in the requested timezone.
    from = calendarDayInTimeZone(nowMs, tz, -29);
  }
  if (from && to && from > to) {
    throw new HttpError(400, 'The end date cannot be earlier than the start date.');
  }
  const dayStart = (day: string, offsetDays: number) => {
    const [y, m, d] = day.split('-').map(Number);
    return dayStartIsoInTimeZone(y, m, d, tz, offsetDays);
  };
  const fromIso = from ? dayStart(from, 0) : null;
  const toExclusiveIso = to ? dayStart(to, 1) : null;
  const projectId = input.project_id ? positiveId(input.project_id) : null;
  return { from, to, fromIso, toExclusiveIso, projectId };
}

function emptyOwnedByStatus(): Record<string, number> {
  return Object.fromEntries(stages.map((stage) => [stage, 0]));
}

/**
 * Per-person activity summary for administrators.
 *
 * Uses one grouped SQL query per metric (no per-person query loops) and applies the optional
 * project filter to every metric. Date bounds apply to created leads, captures, calls, sent
 * emails and status changes; owned counts, pipeline status breakdown and qualification breakdown
 * reflect the current owner and are not ranged.
 *
 * Attribution note: `call_logs` and `email_messages` record `created_by_id` (the sender/caller
 * account id) alongside the display name `created_by`; rows with `created_by_id` are matched
 * strictly by account id, falling back to `accounts.name` only for pre-existing legacy rows
 * where `created_by_id` is NULL. Sent emails count only `email_messages.status = 'SENT'`.
 */
export function teamActivity(db: DB, rawQuery: unknown, nowMs = Date.now()): TeamActivityRow[] {
  const parsed = querySchema.parse(rawQuery ?? {});
  const { fromIso, toExclusiveIso, projectId } = resolveRange(
    { ...parsed, tz: parsed.tz ?? savedWorkspaceZone(db) },
    nowMs,
  );

  const accounts = db
    .prepare(
      'SELECT id, name, last_seen_at FROM accounts WHERE removed_at IS NULL ORDER BY name COLLATE NOCASE, id',
    )
    .all() as Array<{ id: number; name: string; last_seen_at: string | null }>;

  const rows: TeamActivityRow[] = [];
  const byId = new Map<number, TeamActivityRow>();
  const byName = new Map<string, TeamActivityRow>();

  for (const account of accounts) {
    const row: TeamActivityRow = {
      account_id: account.id,
      name: account.name,
      created: { manual: 0, import: 0, extension: 0, discovery: 0, inquiry: 0 },
      captures: { saved: 0, duplicate: 0, refused: 0 },
      owned: 0,
      owned_by_status: emptyOwnedByStatus(),
      qualification: { QUALIFIED: 0, NEEDS_REVIEW: 0, NOT_TARGET: 0, UNREVIEWED: 0 },
      calls: 0,
      emails_sent: 0,
      checked: 0,
      given_to_sales: 0,
      status_changes: 0,
      last_seen_at: account.last_seen_at,
    };
    rows.push(row);
    byId.set(account.id, row);
    if (!byName.has(account.name)) byName.set(account.name, row);
  }

  // 1. Created leads by creator and source (ranged). NULL created_via predates tracking and counts as 0.
  const createdRows = db
    .prepare(
      `SELECT l.created_by AS account_id,
        SUM(CASE WHEN l.created_via = 'manual' THEN 1 ELSE 0 END) AS manual,
        SUM(CASE WHEN l.created_via = 'import' THEN 1 ELSE 0 END) AS import,
        SUM(CASE WHEN l.created_via = 'extension' THEN 1 ELSE 0 END) AS extension,
        SUM(CASE WHEN l.created_via = 'discovery' THEN 1 ELSE 0 END) AS discovery,
        SUM(CASE WHEN l.created_via = 'inquiry' THEN 1 ELSE 0 END) AS inquiry
      FROM leads l
      WHERE l.created_by IS NOT NULL
        AND l.archived_at IS NULL
        AND (? IS NULL OR l.project_id = ?)
        AND (? IS NULL OR julianday(l.created_at) >= julianday(?))
        AND (? IS NULL OR julianday(l.created_at) < julianday(?))
      GROUP BY l.created_by`,
    )
    .all(
      projectId,
      projectId,
      fromIso,
      fromIso,
      toExclusiveIso,
      toExclusiveIso,
    ) as Array<{
    account_id: number;
    manual: number;
    import: number;
    extension: number;
    discovery: number;
    inquiry: number;
  }>;
  for (const item of createdRows) {
    const target = byId.get(item.account_id);
    if (!target) continue;
    target.created.manual = item.manual;
    target.created.import = item.import;
    target.created.extension = item.extension;
    target.created.discovery = item.discovery;
    target.created.inquiry = item.inquiry;
  }

  // 2. Chrome extension captures (ranged).
  const captureRows = db
    .prepare(
      `SELECT e.account_id AS account_id,
        SUM(CASE WHEN e.outcome = 'saved' THEN 1 ELSE 0 END) AS saved,
        SUM(CASE WHEN e.outcome = 'duplicate' THEN 1 ELSE 0 END) AS duplicate,
        SUM(CASE WHEN e.outcome = 'refused' THEN 1 ELSE 0 END) AS refused
      FROM extension_capture_events e
      WHERE (? IS NULL OR e.project_id = ?)
        AND (? IS NULL OR julianday(e.created_at) >= julianday(?))
        AND (? IS NULL OR julianday(e.created_at) < julianday(?))
      GROUP BY e.account_id`,
    )
    .all(
      projectId,
      projectId,
      fromIso,
      fromIso,
      toExclusiveIso,
      toExclusiveIso,
    ) as Array<{ account_id: number; saved: number; duplicate: number; refused: number }>;
  for (const item of captureRows) {
    const target = byId.get(item.account_id);
    if (!target) continue;
    target.captures.saved = item.saved;
    target.captures.duplicate = item.duplicate;
    target.captures.refused = item.refused;
  }

  // 3. Currently owned leads and stage breakdown (current, NOT ranged).
  const ownedStatusRows = db
    .prepare(
      `SELECT l.assigned_to AS account_id,
        ${stageSql} AS stage,
        COUNT(*) AS n
      FROM leads l
      WHERE l.assigned_to IS NOT NULL
        AND l.archived_at IS NULL
        AND (? IS NULL OR l.project_id = ?)
      GROUP BY l.assigned_to, stage`,
    )
    .all(projectId, projectId) as Array<{ account_id: number; stage: string; n: number }>;
  for (const item of ownedStatusRows) {
    const target = byId.get(item.account_id);
    if (!target) continue;
    target.owned += item.n;
    target.owned_by_status[item.stage] = (target.owned_by_status[item.stage] ?? 0) + item.n;
  }

  // 4. Qualification breakdown of currently owned leads (current, NOT ranged).
  const qualificationRows = db
    .prepare(
      `SELECT l.assigned_to AS account_id,
        ${joinedQualificationStateSql} AS state,
        COUNT(*) AS n
      FROM leads l
      JOIN projects p ON p.id = l.project_id
      WHERE l.assigned_to IS NOT NULL
        AND l.archived_at IS NULL
        AND (? IS NULL OR l.project_id = ?)
      GROUP BY l.assigned_to, state`,
    )
    .all(projectId, projectId) as Array<{
    account_id: number;
    state: QualificationState;
    n: number;
  }>;
  for (const item of qualificationRows) {
    const target = byId.get(item.account_id);
    if (!target) continue;
    const bucket = qualificationStateBucket[item.state];
    if (bucket) target.qualification[bucket] += item.n;
  }

  // 5. Calls logged (ranged). Matched by created_by_id when present, falling back to name for legacy rows.
  const callRows = db
    .prepare(
      `SELECT c.created_by_id AS account_id, c.created_by AS actor, COUNT(*) AS n
      FROM call_logs c
      WHERE (? IS NULL OR c.project_id = ?)
        AND (? IS NULL OR julianday(c.created_at) >= julianday(?))
        AND (? IS NULL OR julianday(c.created_at) < julianday(?))
      GROUP BY c.created_by_id, c.created_by`,
    )
    .all(
      projectId,
      projectId,
      fromIso,
      fromIso,
      toExclusiveIso,
      toExclusiveIso,
    ) as Array<{ account_id: number | null; actor: string; n: number }>;
  for (const item of callRows) {
    const target =
      item.account_id !== null ? byId.get(item.account_id) : byName.get(item.actor);
    if (target) target.calls += item.n;
  }

  // 6. Emails sent (ranged). Matched by created_by_id when present, falling back to name for legacy rows.
  const emailRows = db
    .prepare(
      `SELECT m.created_by_id AS account_id, m.created_by AS actor, COUNT(*) AS n
      FROM email_messages m
      WHERE m.status = 'SENT'
        AND (? IS NULL OR m.project_id = ?)
        AND (? IS NULL OR julianday(m.created_at) >= julianday(?))
        AND (? IS NULL OR julianday(m.created_at) < julianday(?))
      GROUP BY m.created_by_id, m.created_by`,
    )
    .all(
      projectId,
      projectId,
      fromIso,
      fromIso,
      toExclusiveIso,
      toExclusiveIso,
    ) as Array<{ account_id: number | null; actor: string; n: number }>;
  for (const item of emailRows) {
    const target =
      item.account_id !== null ? byId.get(item.account_id) : byName.get(item.actor);
    if (target) target.emails_sent += item.n;
  }

  // 7. Stage changes and checks (QUALIFIED / NOT_A_FIT) by a person (ranged).
  const statusChangeRows = db
    .prepare(
      `SELECT s.created_by_id AS account_id,
        COUNT(*) AS status_changes,
        SUM(CASE WHEN s.to_status IN ('QUALIFIED','NOT_A_FIT') THEN 1 ELSE 0 END) AS checked
      FROM lead_status_events s
      WHERE s.cause = 'person'
        AND s.created_by_id IS NOT NULL
        AND (? IS NULL OR s.project_id = ?)
        AND (? IS NULL OR julianday(s.created_at) >= julianday(?))
        AND (? IS NULL OR julianday(s.created_at) < julianday(?))
      GROUP BY s.created_by_id`,
    )
    .all(
      projectId,
      projectId,
      fromIso,
      fromIso,
      toExclusiveIso,
      toExclusiveIso,
    ) as Array<{ account_id: number; status_changes: number; checked: number }>;
  for (const item of statusChangeRows) {
    const target = byId.get(item.account_id);
    if (!target) continue;
    target.status_changes += item.status_changes;
    target.checked += item.checked;
  }

  // 8. Companies given to Sales (ranged, by given_by_id).
  const handoffRows = db
    .prepare(
      `SELECT h.given_by_id AS account_id, COUNT(*) AS n
      FROM sales_handoffs h
      WHERE h.given_by_id IS NOT NULL
        AND (? IS NULL OR h.project_id = ?)
        AND (? IS NULL OR julianday(h.given_at) >= julianday(?))
        AND (? IS NULL OR julianday(h.given_at) < julianday(?))
      GROUP BY h.given_by_id`,
    )
    .all(
      projectId,
      projectId,
      fromIso,
      fromIso,
      toExclusiveIso,
      toExclusiveIso,
    ) as Array<{ account_id: number; n: number }>;
  for (const item of handoffRows) {
    const target = byId.get(item.account_id);
    if (target) target.given_to_sales += item.n;
  }

  return rows;
}

export function teamActivityCsv(rows: TeamActivityRow[], labels = stageLabels): string {
  const headers = [
    'Name',
    'Created (Manual)',
    'Created (Import)',
    'Created (Extension)',
    'Created (Discovery)',
    'Created (Inquiry)',
    'Created (Total)',
    'Captures (Saved)',
    'Captures (Duplicate)',
    'Captures (Refused)',
    'Owned',
    ...stages.map((stage) => 'Owned (' + labels[stage] + ')'),
    'Qualified',
    'Needs review',
    'Not a target',
    'Unreviewed',
    'Calls',
    'Emails sent',
    'Checked',
    'Given to Sales',
    'Status changes',
    'Last active',
  ];
  const lines = [
    headers,
    ...rows.map((row) => [
      row.name,
      row.created.manual,
      row.created.import,
      row.created.extension,
      row.created.discovery,
      row.created.inquiry,
      totalCreated(row.created),
      row.captures.saved,
      row.captures.duplicate,
      row.captures.refused,
      row.owned,
      ...stages.map((stage) => row.owned_by_status[stage] ?? 0),
      row.qualification.QUALIFIED,
      row.qualification.NEEDS_REVIEW,
      row.qualification.NOT_TARGET,
      row.qualification.UNREVIEWED,
      row.calls,
      row.emails_sent,
      row.checked,
      row.given_to_sales,
      row.status_changes,
      row.last_seen_at ?? '',
    ]),
  ];
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
}

export function installTeamActivity(app: Express, db: DB, clock: () => number = Date.now) {
  app.get('/api/admin/team-activity', adminOnly, (req, res) => {
    res.json(teamActivity(db, req.query, clock()));
  });
  app.get('/api/admin/team-activity.csv', adminOnly, (req, res) => {
    const rows = teamActivity(db, req.query, clock());
    res.setHeader('Content-Disposition', 'attachment; filename="innovista-team-activity.csv"');
    res.type('text/csv').send('\uFEFF' + teamActivityCsv(rows, getProfile(db).stage_labels));
  });
}
