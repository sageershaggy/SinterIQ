import type { Express } from 'express';
import type { DailyListData, DailyListRow, DailyListStatus } from '../shared/daily-list';
import { dailyListStatuses } from '../shared/daily-list';
import {
  calendarDayInTimeZone,
  dayStartIsoInTimeZone,
  type ParsedTimeZone,
} from '../shared/lead-filters';
import type { User } from '../shared/types';
import type { DB } from './database';
import { projectForWork } from './lead-query';
import { resolveScorecardTimeZone } from './scorecard';
import { HttpError, positiveId } from './validation';

/**
 * Daily list: the companies the daily share handed out on one day (daily_share_assignments),
 * with a status label worked out from stored data. Read-only, no AI and no contact details.
 *
 * Needs repair wins over In progress, which wins over Not started.
 */

const DAY_LIMIT = 30;

// The latest company check no longer stands: the reader or person could not confirm the company
// (failed or unclear), or the check was cancelled later (company details changed, the website
// page changed, contacts were erased). Or research found the website moved and nobody has
// accepted or kept the move yet (website_moves, kept=0 for the website still on the company).
const repairSql = `(
  EXISTS (SELECT 1 FROM company_checks c
    WHERE c.id=(SELECT c2.id FROM company_checks c2 WHERE c2.project_id=l.project_id
      AND c2.lead_id=l.id ORDER BY c2.id DESC LIMIT 1)
      AND (c.result<>'checked' OR c.voided_at IS NOT NULL))
  OR EXISTS (SELECT 1 FROM website_moves w WHERE w.project_id=l.project_id AND w.lead_id=l.id
    AND w.kept=0 AND w.previous=l.website)
)`;

const after = (column: string) => `julianday(${column})>=julianday(@since)`;
const touched = (table: string, column: string, extra = '') =>
  `EXISTS (SELECT 1 FROM ${table} x WHERE x.project_id=l.project_id AND x.lead_id=l.id
    AND ${after('x.' + column)}${extra})`;

// Anything a person (or IMT acting on their send, call or reply) did on the company since the
// start of its hand-out day in the workspace time zone. The hand-out's own automatic move to
// Assigned is not work on the company.
const activitySql = `(
  ${touched('lead_comments', 'created_at')}
  OR ${touched('outreach_events', 'created_at')}
  OR ${touched('email_drafts', 'updated_at')}
  OR ${touched('scheduled_emails', 'created_at')}
  OR ${touched('email_messages', 'created_at')}
  OR EXISTS (SELECT 1 FROM email_deliveries x WHERE x.project_id=l.project_id AND x.lead_id=l.id
    AND x.started_at>=@sinceMs)
  OR ${touched('call_logs', 'created_at')}
  OR ${touched('lead_status_events', 'created_at', " AND NOT (x.cause='system' AND x.to_status='ASSIGNED')")}
  OR ${touched('lead_contacts', 'created_at')}
  OR ${touched('lead_field_history', 'changed_at', " AND x.origin='person'")}
  OR ${touched('tasks', 'created_at')}
  OR ${touched('company_checks', 'checked_at')}
  OR ${touched('sales_handoffs', 'given_at')}
  OR ${touched('lead_feedback', 'created_at')}
  OR EXISTS (SELECT 1 FROM reviews r JOIN qualification_runs q ON q.id=r.run_id
    WHERE q.project_id=l.project_id AND q.lead_id=l.id AND ${after('r.created_at')})
)`;

function parseDay(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new HttpError(400, 'Choose a day as YYYY-MM-DD.');
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d)
    throw new HttpError(400, 'Choose a day as YYYY-MM-DD.');
  return value;
}

/** Managers choose everyone or one person. Everyone else always sees only their own rows. */
function parsePerson(user: User, value: unknown): 'all' | number {
  if (user.role !== 'admin') return user.id;
  if (value === undefined || value === '' || value === 'all') return 'all';
  if (typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value)) return Number(value);
  throw new HttpError(400, 'Choose everyone or one person.');
}

function dayStart(day: string, tz: ParsedTimeZone) {
  const [y, m, d] = day.split('-').map(Number);
  return dayStartIsoInTimeZone(y, m, d, tz);
}

export function readDailyList(
  db: DB,
  projectId: number,
  user: User,
  query: { day?: unknown; person?: unknown },
  clock: () => number,
): DailyListData {
  const requestedDay = parseDay(query.day);
  const person = parsePerson(user, query.person);
  const manager = user.role === 'admin';
  // The same workspace day the daily share uses when it records a hand-out.
  const tz = resolveScorecardTimeZone(db, undefined);
  const nowMs = clock();
  const today = calendarDayInTimeZone(nowMs, tz);
  const yesterday = calendarDayInTimeZone(nowMs, tz, -1);

  const own = manager ? null : user.id;
  const days = db
    .prepare(
      `SELECT DISTINCT day FROM daily_share_assignments
       WHERE project_id=@project AND (@own IS NULL OR account_id=@own)
       ORDER BY day DESC LIMIT ${DAY_LIMIT}`,
    )
    .pluck()
    .all({ project: projectId, own }) as string[];
  const people = manager
    ? (db
        .prepare(
          `SELECT DISTINCT a.id,a.name FROM daily_share_assignments d JOIN accounts a ON a.id=d.account_id
           WHERE d.project_id=? ORDER BY a.name COLLATE NOCASE, a.id`,
        )
        .all(projectId) as DailyListData['people'])
    : [];

  const day = requestedDay ?? days[0] ?? null;
  const counts = Object.fromEntries(dailyListStatuses.map((s) => [s, 0])) as Record<
    DailyListStatus,
    number
  >;
  let rows: DailyListRow[] = [];
  if (day) {
    const since = dayStart(day, tz);
    rows = db
      .prepare(
        `SELECT l.id lead_id,l.name,l.country,l.score,a.name handed_to,
           CASE WHEN ${repairSql} THEN 'needs_repair'
                WHEN ${activitySql} THEN 'in_progress'
                ELSE 'not_started' END status
         FROM daily_share_assignments d
         JOIN leads l ON l.project_id=d.project_id AND l.id=d.lead_id
         JOIN accounts a ON a.id=d.account_id
         WHERE d.project_id=@project AND d.day=@day AND l.archived_at IS NULL
           AND (@person IS NULL OR d.account_id=@person)
         ORDER BY l.score IS NULL, l.score DESC, l.name COLLATE NOCASE, l.id`,
      )
      .all({
        project: projectId,
        day,
        person: person === 'all' ? null : person,
        since,
        sinceMs: Date.parse(since),
      }) as DailyListRow[];
    for (const row of rows) counts[row.status]++;
  }
  return { today, yesterday, days, day, person, people, counts, rows };
}

export function installDailyList(app: Express, db: DB, clock: () => number) {
  app.get('/api/projects/:projectId/daily-list', (req, res) => {
    // The same membership check as the company routes: 404 outside the caller's projects.
    const project = projectForWork(db, positiveId(req.params.projectId), req.user);
    res.json(readDailyList(db, project.id, req.user, req.query, clock));
  });
}
