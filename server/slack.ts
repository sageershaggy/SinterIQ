import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { type Express } from 'express';
import { z } from 'zod';
import type { User } from '../shared/types';
import { adminOnly } from './auth';
import type { IntegrationOptions } from './calendar-sync';
import { companyStatus } from './extension-status';
import { HttpError } from './validation';

const titles = {
  handoff_waiting: 'Sales hand-off waiting',
  deal_won: 'Deal won',
  deal_lost: 'Deal lost',
  mailbox_paused: 'Mailbox paused',
  call_starting: 'Call starting soon',
  callback_due: 'Callback due',
};
type Delivery = {
  project_id: number;
  event: keyof typeof titles;
  object_key: string;
  recipient_key: string;
  email: string;
  account_id: number;
  role: User['role'];
};
const pending = `SELECT d.project_id,d.event,d.object_key,d.recipient_key,a.email,a.role,a.id account_id
 FROM alert_deliveries d JOIN slack_preferences f ON d.recipient_key='account:'||f.account_id
 JOIN accounts a ON a.id=f.account_id JOIN projects p ON p.id=d.project_id
 WHERE d.slack_status='PENDING' AND d.bell_status='SENT' AND a.active=1 AND a.removed_at IS NULL AND a.password_set=1
 AND p.archived_at IS NULL AND coalesce(a.email,'')<>''
 AND (a.role='admin' OR EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=d.project_id AND m.account_id=a.id))
 AND (a.role='admin' OR d.event IN ('call_starting','callback_due') OR (a.role='sales' AND d.event='handoff_waiting'))`;
const settings = z
  .object({
    bot_token: z.string().trim().min(1).max(4096),
    signing_secret: z.string().trim().min(1).max(4096),
  })
  .strict();

export function installSlack(
  app: Express,
  { db, secrets, origin, clock, request }: IntegrationOptions,
) {
  const config = () =>
    db.prepare('SELECT credentials FROM slack_config').pluck().get() as string | undefined;
  const read = (encrypted: string) => settings.parse(JSON.parse(secrets.decrypt(encrypted)));
  const reset = () => db.exec('DELETE FROM slack_preferences; DELETE FROM slack_config;');
  app.put('/api/settings/slack', adminOnly, (req, res) => {
    if (!origin) throw new HttpError(409, 'Set the workspace origin first.');
    const cfg = settings.parse(req.body);
    db.transaction(() => {
      reset();
      db.prepare('INSERT INTO slack_config VALUES(1,?)').run(secrets.encrypt(JSON.stringify(cfg)));
    })();
    res.json({ saved: true });
  });
  app.delete('/api/settings/slack', adminOnly, (_req, res) => {
    db.transaction(reset)();
    res.json({ saved: false });
  });
  app.get('/api/account/slack', (req, res) => {
    if (!origin || !config() || req.viewAs) return void res.json({ saved: false });
    res.json({
      saved: true,
      enabled: !!db.prepare('SELECT 1 FROM slack_preferences WHERE account_id=?').get(req.user.id),
    });
  });
  app.put('/api/account/slack', (req, res) => {
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    if (!origin || !config()) throw new HttpError(409, 'Slack is unavailable.');
    if (enabled) {
      if (
        !db.prepare("SELECT 1 FROM accounts WHERE id=? AND coalesce(email,'')<>''").get(req.user.id)
      )
        throw new HttpError(409, 'Ask a Manager to add your work email first.');
      db.prepare('INSERT OR IGNORE INTO slack_preferences VALUES(?)').run(req.user.id);
    } else db.prepare('DELETE FROM slack_preferences WHERE account_id=?').run(req.user.id);
    res.json({ enabled });
  });

  async function slack(
    cfg: string,
    method: 'users.info' | 'users.lookupByEmail' | 'conversations.open' | 'chat.postMessage',
    params: Record<string, string>,
  ) {
    if (config() !== cfg) throw Error();
    const result = await request('https://slack.com/api/' + method, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + read(cfg).bot_token,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(params).toString(),
      followRedirects: false,
      timeout: method === 'users.info' ? 2000 : 6000,
      maxBytes: 128000,
    });
    if (result.status !== 200) throw Error();
    const data = JSON.parse(result.text);
    if (!data.ok) throw Error();
    return data;
  }

  app.post(
    '/slack/command',
    express.raw({ type: 'application/x-www-form-urlencoded', limit: '16kb', inflate: false }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const cfg = config();
      if (!cfg || !origin) return void res.sendStatus(404);
      const stamp = req.get('X-Slack-Request-Timestamp') || '';
      const signature = req.get('X-Slack-Signature') || '';
      if (
        !Buffer.isBuffer(req.body) ||
        !/^\d{10}$/.test(stamp) ||
        Math.abs(clock() / 1000 - Number(stamp)) > 300 ||
        !/^v0=[a-f0-9]{64}$/.test(signature)
      )
        return void res.sendStatus(401);
      const expected = createHmac('sha256', read(cfg).signing_secret)
        .update('v0:' + stamp + ':')
        .update(req.body)
        .digest('hex');
      if (!timingSafeEqual(Buffer.from(signature), Buffer.from('v0=' + expected)))
        return void res.sendStatus(401);
      const form = new URLSearchParams(req.body.toString('utf8'));
      const id = form.get('user_id') ?? '',
        name = form.get('text')?.trim();
      const reply = (text = 'No single company available.') =>
        res.json({ response_type: 'ephemeral', text });
      if (form.get('command') !== '/imt' || !name || name.length > 300 || !/^U[A-Z0-9]+$/.test(id))
        return void reply();
      try {
        const { user } = await slack(cfg, 'users.info', { user: id });
        const email = user?.profile?.email;
        if (
          user?.id !== id ||
          user.deleted ||
          user.is_bot ||
          typeof email !== 'string' ||
          !email.trim() ||
          config() !== cfg
        )
          return void reply();
        const people = db
          .prepare(
            `SELECT id,role FROM accounts WHERE active=1 AND password_set=1 AND removed_at IS NULL AND email=? COLLATE NOCASE LIMIT 2`,
          )
          .all(email.trim()) as User[];
        if (people.length !== 1) return void reply();
        const rows = companyStatus(db, people[0], origin, clock(), { name });
        if (rows.length !== 1) return void reply();
        const row = rows[0];
        const text = [row.company, row.stage, 'Owner ' + row.owner, row.next_step]
          .join(' · ')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        reply(text + ' · <' + row.link + '|Open in IMT>');
      } catch {
        reply();
      }
    },
  );

  // Use the bell's recipient and event key, never the free-text notification.
  function link(d: Delivery) {
    const id = Number(d.object_key.split(':')[1]);
    if (!Number.isSafeInteger(id)) return;
    if (d.event === 'mailbox_paused') return origin + '/#settings?section=mailboxes';
    const table =
      d.event === 'handoff_waiting'
        ? 'sales_handoffs'
        : d.event === 'call_starting'
          ? 'sales_calls'
          : d.event === 'callback_due'
            ? 'call_logs'
            : 'deals';
    const lead = db
      .prepare(
        `SELECT x.lead_id FROM ${table} x JOIN leads l ON l.project_id=x.project_id AND l.id=x.lead_id
 WHERE x.project_id=? AND x.id=? AND l.archived_at IS NULL ${table === 'sales_calls' ? "AND x.status='SCHEDULED' AND x.caller_id=@account" : table === 'call_logs' ? 'AND l.assigned_to=@account' : ''}`,
      )
      .pluck()
      .get(
        ...(table === 'sales_calls' || table === 'call_logs'
          ? [{ account: d.account_id }, d.project_id, id]
          : [d.project_id, id]),
      );
    if (lead) return origin + '/#projects/' + d.project_id + '/leads/' + lead;
  }
  let running = false;
  async function tick() {
    if (running || !db.open || !origin) return;
    const cfg = config();
    if (!cfg) return;
    running = true;
    try {
      const rows = db.prepare(pending + ' LIMIT 30').all() as Delivery[];
      for (const d of rows) {
        if (!db.open || config() !== cfg) break;
        const keys = [d.project_id, d.event, d.object_key, d.recipient_key];
        const where = 'project_id=? AND event=? AND object_key=? AND recipient_key=?';
        const mark = (status: string, from: string) =>
          db
            .prepare(
              'UPDATE alert_deliveries SET slack_status=? WHERE ' + where + ' AND slack_status=?',
            )
            .run(status, ...keys, from).changes;
        try {
          const current = () =>
            config() === cfg &&
            db
              .prepare(
                pending +
                  ' AND d.project_id=? AND d.event=? AND d.object_key=? AND d.recipient_key=? AND a.email=?',
              )
              .get(...keys, d.email) &&
            link(d);
          if (!titles[d.event] || !current()) {
            mark('SKIPPED', 'PENDING');
            continue;
          }
          const { user } = await slack(cfg, 'users.lookupByEmail', { email: d.email });
          if (!/^U[A-Z0-9]+$/.test(user?.id) || user.deleted || user.is_bot || !current())
            throw Error();
          const { channel } = await slack(cfg, 'conversations.open', { users: user.id });
          if (!/^D[A-Z0-9]+$/.test(channel?.id)) throw Error();
          // Claim before sending. An ambiguous timeout cannot safely be retried.
          const url = current();
          if (!url || !mark('SENDING', 'PENDING')) continue;
          await slack(cfg, 'chat.postMessage', {
            channel: channel.id,
            text: titles[d.event] + ' · <' + url + '|Open in IMT>',
            unfurl_links: 'false',
            unfurl_media: 'false',
          });
          if (db.open) mark('SENT', 'SENDING');
        } catch {
          if (!db.open) return;
          mark('FAILED', 'SENDING');
          mark('FAILED', 'PENDING');
        }
      }
    } finally {
      running = false;
    }
  }
  return { tick };
}
