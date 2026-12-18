import type { Express } from 'express';
import { z } from 'zod';
import type { DB, Secrets } from './database';
import type { Send } from './email';
import { sendSystemEmail, getSystemEmail } from './system-email';
import { resolveScorecardTimeZone } from './scorecard';
import { calendarDayInTimeZone, dayStartIsoInTimeZone } from '../shared/lead-filters';
import { escapeHtml } from '../shared/email-html';

export function installMondayPreferences(app: Express, db: DB) {
  const path = '/api/account/monday-summary';
  app.get(path, (req, res) =>
    res.json({
      enabled:
        db
          .prepare('SELECT enabled FROM monday_preferences WHERE account_id=?')
          .pluck()
          .get((req.viewAs ?? req.user).id) !== 0,
    }),
  );
  app.put(path, (req, res) => {
    const input = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    db.prepare('INSERT OR REPLACE INTO monday_preferences(account_id,enabled) VALUES(?,?)').run(
      req.user.id,
      +input.enabled,
    );
    res.json(input);
  });
}

// Reserve before SMTP. Never retry a possibly accepted message.
export async function runMondaySummary(
  db: DB,
  now: number,
  origin: string,
  send: (recipient: string, body: string, html: string) => Promise<boolean>,
  ready = () => true,
) {
  if (!origin) return;
  const tz = resolveScorecardTimeZone(db, undefined);
  const week = calendarDayInTimeZone(now, tz);
  if (new Date(week).getUTCDay() !== 1) return;
  const [y, m, d] = week.split('-').map(Number);
  const hour =
    tz.kind === 'offset'
      ? new Date(now + tz.minutes * 60000).getUTCHours()
      : Number(
          new Intl.DateTimeFormat('en', {
            hour: '2-digit',
            hourCycle: 'h23',
            timeZone: tz.zone,
          }).format(now),
        );
  if (hour !== 8 || !ready()) return;
  const start = dayStartIsoInTimeZone(y, m, d, tz, -7),
    end = dayStartIsoInTimeZone(y, m, d, tz);
  const eligible = db
    .prepare(
      `SELECT a.email FROM accounts a LEFT JOIN monday_preferences p ON p.account_id=a.id
WHERE a.id=? AND a.active=1 AND a.password_set=1 AND a.removed_at IS NULL AND coalesce(p.enabled,1)=1 AND a.email<>''`,
    )
    .pluck();
  const members = db
    .prepare(
      `SELECT a.id FROM accounts a WHERE a.active=1 AND NOT EXISTS(SELECT 1 FROM monday_deliveries d WHERE d.account_id=a.id AND d.week=?)`,
    )
    .all(week) as { id: number }[];
  for (const { id } of members) {
    const email = eligible.get(id) as string | undefined;
    if (!email) continue;
    const projects = db
      .prepare(
        `SELECT p.id, p.name,
(SELECT count(*) FROM tasks t WHERE t.project_id=p.id AND t.owner_id=@id AND done_at IS NULL) tasks,
(SELECT count(*) FROM leads l WHERE l.project_id=p.id AND l.created_at>=@start AND l.created_at<@end AND l.archived_at IS NULL) added
FROM projects p JOIN accounts a ON a.id=@id WHERE p.archived_at IS NULL AND
(a.role='admin' OR EXISTS(SELECT 1 FROM project_members pm WHERE pm.account_id=a.id AND pm.project_id=p.id)) ORDER BY p.id`,
      )
      .all({ id, start, end }) as { id: number; name: string; tasks: number; added: number }[];
    if (!projects.length) continue;
    const sections = projects.map((p) => {
      const link = origin + '/#projects/' + p.id + '/';
      return {
        name: p.name,
        links: [
          { label: p.added + ' new companies last week', url: link + 'pipeline' },
          { label: p.tasks + ' open tasks', url: link + 'tasks' },
        ],
      };
    });
    const body = sections
      .map(({ name, links }) =>
        [name, ...links.map(({ label, url }) => label + ' ' + url)].join('\n'),
      )
      .join('\n\n');
    const html = sections
      .map(
        ({ name, links }) =>
          '<h3>' +
          escapeHtml(name) +
          '</h3>' +
          links
            .map(
              ({ label, url }) =>
                '<p><a href="' + escapeHtml(url) + '">' + escapeHtml(label) + '</a></p>',
            )
            .join(''),
      )
      .join('');
    if (
      !db
        .prepare("INSERT OR IGNORE INTO monday_deliveries VALUES (?,?,'pending',?)")
        .run(id, week, new Date(now).toISOString()).changes
    )
      continue;
    const ok = await send(email, body, html).catch(() => false);
    db.prepare('UPDATE monday_deliveries SET status=? WHERE week=? AND account_id=?').run(
      ok ? 'sent' : 'failed',
      week,
      id,
    );
  }
}

export function startMondayJob(
  db: DB,
  secrets: Secrets,
  deliver: Send,
  clock: () => number,
  origin: string,
) {
  if (!origin) return;
  let running = false;
  const timer = setInterval(() => {
    if (!db.open) {
      clearInterval(timer);
      return;
    }
    if (running) return;
    running = true;
    void runMondaySummary(
      db,
      clock(),
      origin,
      (to, text, html) =>
        sendSystemEmail(db, secrets, deliver, to, 'IMT Monday summary', text, html),
      () => Boolean(getSystemEmail(db, secrets)),
    )
      .catch(() => {
        /* Retry unreserved work on the next tick. */
      })
      .finally(() => {
        running = false;
      });
  }, 60000);
  timer.unref();
}
