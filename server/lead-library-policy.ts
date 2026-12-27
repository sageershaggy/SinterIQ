import { calendarDayInTimeZone, parseTimeZone, UTC_TIME_ZONE } from '../shared/lead-filters';
import type { User, Project } from '../shared/types';
import { resolveImportAssign } from './lead-import';
import { listBdaPeople, noBdaMessage } from './assign-even';
import { websiteKey, type DB } from './database';
import type { CandidateRow, Filters } from './lead-library-find';
import { stageSql } from './stage-sql';
import { HttpError } from './validation';
import { readChannels, readLanes } from './workspace-lists';
import { savedWorkspaceZone } from './workspace-profile-schema';

type Viewer = Pick<User, 'id' | 'role'>;
export const capKey = 'lead_library_bda_daily_cap';
export function cap(db: DB) {
  return Number(db.prepare('SELECT value FROM settings WHERE key=?').pluck().get(capKey) ?? 5000);
}
export function allowance(db: DB, user: Viewer, now: number) {
  const day = calendarDayInTimeZone(now, parseTimeZone(savedWorkspaceZone(db)) ?? UTC_TIME_ZONE);
  if (user.role === 'admin') return { day, daily_cap: null, remaining: null };
  const used = db
    .prepare('SELECT companies_added FROM lead_library_usage WHERE account_id=? AND day=?')
    .pluck()
    .get(user.id, day) as number | undefined;
  const daily_cap = cap(db);
  return { day, daily_cap, remaining: Math.max(0, daily_cap - (used ?? 0)) };
}

export function checkChoices(db: DB, project: Project, user: Viewer, filters: Filters) {
  const { assign_to, assign_mode, lane, channel } = filters;
  const assignment = resolveImportAssign(db, project, user, assign_to, undefined, assign_mode);
  if (assign_mode && !listBdaPeople(db, project.id).length) throw new HttpError(409, noBdaMessage);
  if (lane && !readLanes(db).includes(lane)) throw new HttpError(400, 'Choose a workspace lane.');
  if (channel && !readChannels(db).includes(channel))
    throw new HttpError(400, 'Choose a workspace channel.');
  return assignment;
}

// Use the same live stage, hand-off and suppression checks for READY and Add.
// An inaccessible project contributes only to the hidden count.
export function overlapReader(db: DB, user: Viewer) {
  const visible = db
    .prepare(
      `SELECT p.id,p.name FROM projects p WHERE p.archived_at IS NULL AND
    (?='admin' OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.account_id=?))`,
    )
    .all(user.role, user.id) as { id: number; name: string }[];
  const projects = new Map(visible.map((p) => [p.id, { ...p, count: 0 }]));
  const stages = db.prepare(`SELECT ${stageSql} AS stage,
    EXISTS(SELECT 1 FROM email_suppressions WHERE recipient=lower(trim(l.contact_email))) AS opted_out,
    EXISTS(SELECT 1 FROM sales_handoffs h WHERE h.project_id=l.project_id AND h.lead_id=l.id) AS handed_off
    FROM leads l WHERE l.project_id=@project AND l.id IN (
      SELECT lead_id FROM lead_library_ledger WHERE project_id=@project AND company_id=@company
      UNION SELECT id FROM leads WHERE project_id=@project AND @domain<>'' AND website_key=@domain AND archived_at IS NULL)`);
  const tombstone = db.prepare(`SELECT 1 FROM lead_library_ledger
    WHERE project_id=? AND company_id=? AND lead_id IS NULL`);
  const suppressed = db.prepare('SELECT 1 FROM email_suppressions WHERE recipient=?');

  function inspect(company: string, row: CandidateRow, ids: number[]) {
    const matches = [];
    let restricted = !!suppressed.get(row.contact_email.toLowerCase());
    let unseen = false;
    for (const pid of ids) {
      const other = projects.get(pid);
      if (!other) {
        unseen = true;
        continue;
      }
      const records = stages.all({
        project: pid,
        company,
        domain: websiteKey(row.website),
      }) as { stage: string; opted_out: number; handed_off: number }[];
      // Project IDs can be reused after deletion. Require a live match before
      // naming a project, including a ledger entry for a deleted company.
      if (!records.length && !tombstone.get(pid, company)) {
        unseen = true;
        continue;
      }
      other.count++;
      const won = records.some((r) => r.stage === 'WON');
      const active_sales = records.some(
        (r) =>
          ['CALL_BOOKED', 'PROPOSAL'].includes(r.stage) ||
          (r.handed_off && !['LOST', 'NOT_A_FIT', 'WON'].includes(r.stage)),
      );
      const opted_out = records.some((r) => r.opted_out);
      restricted ||= won || active_sales || opted_out;
      matches.push({
        project: other.name,
        stages: records.map((r) => r.stage),
        won,
        active_sales,
        opted_out,
      });
    }

    return { matches, restricted, unseen };
  }
  return { projects, inspect };
}
