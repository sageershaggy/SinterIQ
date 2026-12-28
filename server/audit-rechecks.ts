import { latestDna } from './company-check';
import type { DB } from './database';

export const repairPriority = -1;
export const repairBatchSql = `SELECT DISTINCT lead_id FROM company_checks INDEXED BY audit_repair
  WHERE project_id=? AND lead_id>? AND (result<>'checked' OR voided_at IS NOT NULL)
  ORDER BY lead_id LIMIT 256`;

// A run ID distinguishes two completions in the same millisecond. Never use
// leads.updated_at: assignments and other bookkeeping are not repairs.
export const repairKeySql = `WITH candidate AS MATERIALIZED (
  SELECT c.id,c.voided_at,c.checked_at,c.dna_run_id,
    d.id AS run,d.created_at,l.identity_changed_at,l.country_checked_at,
    (SELECT max(h.id) FROM lead_field_history h WHERE h.project_id=l.project_id AND h.lead_id=l.id
      AND h.origin='person' AND julianday(h.changed_at)>julianday(c.checked_at)) AS edit,
    (SELECT max(a.confirmed_at) FROM address_confirmations a WHERE a.project_id=l.project_id
      AND a.lead_id=l.id AND julianday(a.confirmed_at)>julianday(c.checked_at)) AS confirmation
  FROM leads l JOIN projects p ON p.id=l.project_id
  JOIN company_checks c ON c.project_id=l.project_id AND c.lead_id=l.id
    AND c.id=(SELECT max(k.id) FROM company_checks k WHERE k.project_id=l.project_id AND k.lead_id=l.id)
  LEFT JOIN dna_runs d ON d.project_id=l.project_id AND d.lead_id=l.id AND d.id=${latestDna}
  WHERE l.project_id=? AND l.id=? AND l.archived_at IS NULL AND p.archived_at IS NULL
    AND (c.voided_at IS NOT NULL OR (c.method='reader' AND c.result<>'checked'))
)
SELECT json_array(id,voided_at,run,identity_changed_at,country_checked_at,edit,confirmation)
FROM candidate WHERE voided_at IS NOT NULL
  OR (run IS NOT dna_run_id AND julianday(created_at)>=julianday(checked_at))
  OR julianday(identity_changed_at)>julianday(checked_at)
  OR julianday(country_checked_at)>julianday(checked_at)
  OR edit IS NOT NULL OR confirmation IS NOT NULL`;

export function auditRechecks(db: DB) {
  const batch = db.prepare(repairBatchSql).pluck();
  const changes = db
    .prepare(
      `SELECT lead_id FROM audit_changes
    WHERE project_id=? ORDER BY lead_id LIMIT 256`,
    )
    .pluck();
  const consume = db.prepare('DELETE FROM audit_changes WHERE project_id=? AND lead_id=?');
  const key = db.prepare(repairKeySql).pluck();
  const enqueue =
    db.prepare(`INSERT INTO audit_queue(project_id,lead_id,priority,updated_at,repair_key)
    VALUES(?,?,?,?,?) ON CONFLICT(project_id,lead_id) DO UPDATE SET
      priority=excluded.priority,repair_key=excluded.repair_key,state='queued',attempts=0,needs_reader=0,
      last_error='',done_day=NULL,prior_check_id=NULL,retry_at=NULL,retry_until=NULL,updated_at=excluded.updated_at
    WHERE audit_queue.repair_key IS NOT excluded.repair_key AND audit_queue.state<>'working'`);
  const working = db.prepare(
    "SELECT 1 FROM audit_queue WHERE project_id=? AND lead_id=? AND state='working'",
  );

  // Called inside acquisition. Never give a second worker an in-flight company.
  function collect(project: number, cursor: number | null) {
    const ids = new Set(changes.all(project) as number[]);
    let more = false;
    if (cursor !== null) {
      const page = batch.all(project, cursor) as number[];
      more = page.length === 256;
      for (const id of page) ids.add(id);
      db.prepare('UPDATE audit_control SET repair_cursor=? WHERE id=1').run(
        more ? page.at(-1) : null,
      );
    }
    for (const id of ids) {
      if (working.get(project, id)) continue;
      const stamp = key.get(project, id);
      if (stamp) enqueue.run(project, id, repairPriority, Date.now(), stamp);
      consume.run(project, id);
    }
    return more;
  }
  return { collect, key };
}
