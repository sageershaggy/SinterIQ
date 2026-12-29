import { stopsFollowUp } from '../shared/funnels';
import type { DB } from './database';
import { isValidTaskOwner, taskDayEnd } from './tasks';
import { notifyLead } from './workspace';

type Activity = {
  project_id: number;
  message_id: number;
  atMs: number;
} & ({ kind: 'open'; lead_id: number } | { kind: 'click'; clickId: number });

const titles = {
  click: 'Clicked your email: call today',
  open: 'Opened your email twice: follow up',
};

/** Run after the public response. A second link may still flag a pending click as automatic. */
export function queueEmailActivity(db: DB, event: Activity, delayMs = 0) {
  setTimeout(() => {
    if (!db.open) return;
    try {
      db.transaction(() => followUp(db, event)).immediate();
    } catch {
      console.error('[mail] Email follow-up could not be saved.');
    }
  }, delayMs).unref();
}

function followUp(db: DB, event: Activity) {
  const { project_id: project, message_id: message, atMs, kind } = event;
  // A merge can move the click and its message during the scanner detection window.
  const lead =
    kind === 'open'
      ? event.lead_id
      : (db
          .prepare(
            `SELECT lead_id FROM email_link_clicks
             WHERE project_id=? AND message_id=? AND id=? AND clicked_ms=? AND automatic=0`,
          )
          .pluck()
          .get(project, message, event.clickId, atMs) as number | undefined);
  if (lead === undefined) return;

  const company = db
    .prepare(
      `
    SELECT l.name,l.outreach_status,a.id owner
    FROM leads l JOIN projects p ON p.id=l.project_id AND p.archived_at IS NULL
    JOIN email_messages m ON m.project_id=l.project_id AND m.lead_id=l.id
      AND m.id=@message AND m.status='SENT'
    LEFT JOIN accounts a ON a.id=l.assigned_to AND a.active=1 AND a.removed_at IS NULL
      AND (a.role='admin' OR (a.role='researcher' AND EXISTS (
        SELECT 1 FROM project_members WHERE project_id=l.project_id AND account_id=a.id)))
    WHERE l.project_id=@project AND l.id=@lead AND l.archived_at IS NULL
      AND trim(m.to_email)<>''
      AND NOT EXISTS (SELECT 1 FROM email_suppressions WHERE recipient=lower(trim(m.to_email)))
      AND NOT EXISTS (SELECT 1 FROM incoming_messages WHERE project_id=@project AND lead_id=@lead
        AND coalesce(reply_category,'')<>'OUT_OF_OFFICE')
      AND NOT EXISTS (SELECT 1 FROM email_bounces WHERE project_id=@project AND lead_id=@lead)
      AND NOT EXISTS (SELECT 1 FROM outreach_events WHERE project_id=@project AND lead_id=@lead
        AND outcome IN ('REPLIED','INTERESTED','CONVERTED','UNSUBSCRIBED','BOUNCED'))
  `,
    )
    .get({ project, lead, message }) as
    { name: string; outreach_status: string; owner: number | null } | undefined;
  if (!company || company.outreach_status === 'BOUNCED' || stopsFollowUp(company.outreach_status))
    return;

  const stamp = new Date(atMs).toISOString();
  const pending = db
    .prepare(
      `
    SELECT id,owner_id,email_activity FROM tasks WHERE project_id=? AND lead_id=?
      AND done_at IS NULL AND email_activity IS NOT NULL
  `,
    )
    .all(project, lead) as { id: number; owner_id: number; email_activity: Activity['kind'] }[];
  const close = (id: number) =>
    db.prepare(
      `UPDATE tasks SET done_at=?,updated_at=?
       WHERE project_id=? AND lead_id=? AND id=? AND done_at IS NULL`,
    ).run(stamp, stamp, project, lead, id);

  // Retire inaccessible reminders without reassigning anyone's task or losing its history.
  let clickId: number | undefined;
  let openId: number | undefined;
  for (const task of pending) {
    if (!isValidTaskOwner(db, project, task.owner_id)) close(task.id);
    else if (task.email_activity === 'click') clickId = task.id;
    else openId = task.id;
  }
  if (clickId && kind === 'click')
    db.prepare(
      `UPDATE tasks SET due_at=?,updated_at=?
       WHERE project_id=? AND lead_id=? AND id=? AND done_at IS NULL`,
    ).run(taskDayEnd(db, atMs, 0), stamp, project, lead, clickId);

  // A task can still have a valid assignee after the company is released.
  const { owner, name } = company;
  if (!owner) {
    const title =
      (kind === 'click' ? 'Email clicked' : 'Email opened twice') +
      ' at ' +
      name +
      '. Assign an owner to follow up.';
    const managers = db
      .prepare(
        `
      SELECT id FROM accounts a WHERE role='admin' AND active=1 AND removed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM notifications WHERE project_id=? AND lead_id=?
          AND account_id=a.id AND kind='email' AND title=? AND read_at IS NULL)
    `,
      )
      .pluck()
      .all(project, lead, title.slice(0, 300)) as number[];
    for (const id of managers) notifyLead(db, project, lead, 'email', title, id);
    return;
  }

  // A later image load must not keep pushing tomorrow's follow-up back a day.
  if (clickId || (kind === 'open' && openId)) return;

  // Only supersede a valid reminder when we can create the call task in this transaction.
  if (openId) close(openId);
  const due = taskDayEnd(db, atMs, kind === 'click' ? 0 : 1);
  db.prepare(
    `INSERT INTO tasks
    (project_id,lead_id,owner_id,title,due_at,created_by_id,created_by,created_at,updated_at,email_activity)
    VALUES (?,?,?,?,?,?,'IMT',?,?,?)`,
  ).run(project, lead, owner, titles[kind], due, owner, stamp, stamp, kind);
  notifyLead(db, project, lead, 'email', name + ' — ' + titles[kind], owner);
}
