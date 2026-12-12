import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { pipelineStatusSql } from './crm';
import type { DB } from './database';
import { joinedQualificationStateSql } from './lead-filters';
import { calendarDay, HttpError, positiveId } from './validation';
import { pipelineStatusLabels, pipelineStatuses } from '../shared/crm';
import { csvCell } from '../shared/csv';
import type { QualificationState } from '../shared/lead-filters';
import {
  qualificationStateBucket,
  totalCreated,
  type TeamActivityRow,
} from '../shared/team-activity';

const querySchema = z.object({
  from: calendarDay.optional(),
  to: calendarDay.optional(),
  project_id: z.string().optional(),
});

function formatUtcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function nextUtcDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return formatUtcDay(new Date(Date.UTC(y, m - 1, d + 1)));
}

function resolveRange(input: z.infer<typeof querySchema>, nowMs = Date.now()) {
  let from = input.from;
  let to = input.to;
  if (!from && !to) {
    const today = new Date(nowMs);
    const y = today.getUTCFullYear();
    const m = today.getUTCMonth();
    const d = today.getUTCDate();
    to = formatUtcDay(new Date(Date.UTC(y, m, d)));
    // 30 inclusive calendar days ending today.
    from = formatUtcDay(new Date(Date.UTC(y, m, d - 29)));
  }
  if (from && to && from > to) {
    throw new HttpError(400, 'The end date cannot be earlier than the start date.');
  }
  const fromIso = from ? from + 'T00:00:00.000Z' : null;
  const toExclusiveIso = to ? nextUtcDay(to) + 'T00:00:00.000Z' : null;
  const projectId = input.project_id ? positiveId(input.project_id) : null;
  return { from, to, fromIso, toExclusiveIso, projectId };
}

function emptyOwnedByStatus(): Record<string, number> {
  return Object.fromEntries(pipelineStatuses.map((status) => [status, 0]));
}

/**
 * Per-person activity summary for administrators.
 *
 * Uses one grouped SQL query per metric (no per-person query loops) and applies the optional
 * project filter to every metric. Date bounds apply to created leads, captures, calls, sent
 * emails and status changes; owned counts, pipeline status breakdown and qualification breakdown
 * reflect the current owner and are not ranged.
 *
 * Attribution note: `email_messages` and `call_logs` store only `created_by` (the account's
 * display name) rather than an `account_id` column, while `email_deliveries` has no account
 * column at all. Sent emails (`email_messages.status = 'SENT'`, excluding refused/failed sends)
 * and calls are therefore matched by `accounts.name`.
 */
export function teamActivity(db: DB, rawQuery: unknown, nowMs = Date.now()): TeamActivityRow[] {
  const parsed = querySchema.parse(rawQuery ?? {});
  const { fromIso, toExclusiveIso, projectId } = resolveRange(parsed, nowMs);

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
      created: { manual: 0, import: 0, extension: 0, discovery: 0 },
      captures: { saved: 0, duplicate: 0, refused: 0 },
      owned: 0,
      owned_by_status: emptyOwnedByStatus(),
      qualification: { QUALIFIED: 0, NEEDS_REVIEW: 0, NOT_TARGET: 0, UNREVIEWED: 0 },
      calls: 0,
      emails_sent: 0,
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
        SUM(CASE WHEN l.created_via = 'discovery' THEN 1 ELSE 0 END) AS discovery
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
  }>;
  for (const item of createdRows) {
    const target = byId.get(item.account_id);
    if (!target) continue;
    target.created.manual = item.manual;
    target.created.import = item.import;
    target.created.extension = item.extension;
    target.created.discovery = item.discovery;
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

  // 3. Currently owned leads and pipeline status breakdown (current, NOT ranged).
  const ownedStatusRows = db
    .prepare(
      `SELECT l.assigned_to AS account_id,
        ${pipelineStatusSql} AS pipeline_status,
        COUNT(*) AS n
      FROM leads l
      WHERE l.assigned_to IS NOT NULL
        AND l.archived_at IS NULL
        AND (? IS NULL OR l.project_id = ?)
      GROUP BY l.assigned_to, pipeline_status`,
    )
    .all(projectId, projectId) as Array<{ account_id: number; pipeline_status: string; n: number }>;
  for (const item of ownedStatusRows) {
    const target = byId.get(item.account_id);
    if (!target) continue;
    target.owned += item.n;
    target.owned_by_status[item.pipeline_status] =
      (target.owned_by_status[item.pipeline_status] ?? 0) + item.n;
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

  // 5. Calls logged (ranged). Matched by accounts.name because call_logs stores created_by text.
  const callRows = db
    .prepare(
      `SELECT c.created_by AS actor, COUNT(*) AS n
      FROM call_logs c
      WHERE (? IS NULL OR c.project_id = ?)
        AND (? IS NULL OR julianday(c.created_at) >= julianday(?))
        AND (? IS NULL OR julianday(c.created_at) < julianday(?))
      GROUP BY c.created_by`,
    )
    .all(
      projectId,
      projectId,
      fromIso,
      fromIso,
      toExclusiveIso,
      toExclusiveIso,
    ) as Array<{ actor: string; n: number }>;
  for (const item of callRows) {
    const target = byName.get(item.actor);
    if (target) target.calls += item.n;
  }

  // 6. Emails sent (ranged). email_deliveries has no account column and email_messages stores
  //    only created_by (the sender's display name), so match by name and count only status='SENT'.
  const emailRows = db
    .prepare(
      `SELECT m.created_by AS actor, COUNT(*) AS n
      FROM email_messages m
      WHERE m.status = 'SENT'
        AND (? IS NULL OR m.project_id = ?)
        AND (? IS NULL OR julianday(m.created_at) >= julianday(?))
        AND (? IS NULL OR julianday(m.created_at) < julianday(?))
      GROUP BY m.created_by`,
    )
    .all(
      projectId,
      projectId,
      fromIso,
      fromIso,
      toExclusiveIso,
      toExclusiveIso,
    ) as Array<{ actor: string; n: number }>;
  for (const item of emailRows) {
    const target = byName.get(item.actor);
    if (target) target.emails_sent += item.n;
  }

  // 7. Pipeline status changes (ranged), attributed by lead_status_events.created_by_id.
  const statusChangeRows = db
    .prepare(
      `SELECT s.created_by_id AS account_id, COUNT(*) AS n
      FROM lead_status_events s
      WHERE (? IS NULL OR s.project_id = ?)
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
    ) as Array<{ account_id: number; n: number }>;
  for (const item of statusChangeRows) {
    const target = byId.get(item.account_id);
    if (target) target.status_changes += item.n;
  }

  return rows;
}

export function teamActivityCsv(rows: TeamActivityRow[]): string {
  const headers = [
    'Name',
    'Created (Manual)',
    'Created (Import)',
    'Created (Extension)',
    'Created (Discovery)',
    'Created (Total)',
    'Captures (Saved)',
    'Captures (Duplicate)',
    'Captures (Refused)',
    'Owned',
    ...pipelineStatuses.map((status) => 'Owned (' + pipelineStatusLabels[status] + ')'),
    'Qualified',
    'Needs review',
    'Not a target',
    'Unreviewed',
    'Calls',
    'Emails sent',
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
      totalCreated(row.created),
      row.captures.saved,
      row.captures.duplicate,
      row.captures.refused,
      row.owned,
      ...pipelineStatuses.map((status) => row.owned_by_status[status] ?? 0),
      row.qualification.QUALIFIED,
      row.qualification.NEEDS_REVIEW,
      row.qualification.NOT_TARGET,
      row.qualification.UNREVIEWED,
      row.calls,
      row.emails_sent,
      row.status_changes,
      row.last_seen_at ?? '',
    ]),
  ];
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
}

export function installTeamActivity(app: Express, db: DB) {
  app.get('/api/admin/team-activity', adminOnly, (req, res) => {
    res.json(teamActivity(db, req.query));
  });
  app.get('/api/admin/team-activity.csv', adminOnly, (req, res) => {
    const rows = teamActivity(db, req.query);
    res.setHeader('Content-Disposition', 'attachment; filename="innovista-team-activity.csv"');
    res.type('text/csv').send('\uFEFF' + teamActivityCsv(rows));
  });
}
