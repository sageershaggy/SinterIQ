import { createHash, randomBytes } from 'node:crypto';
import type { Express } from 'express';
import { z } from 'zod';
import { chromeExtensionId } from '../shared/extension-capture';
import { flowGuide } from '../shared/flow';
import { stageLabel } from '../shared/stages';
import type { Lead, User } from '../shared/types';
import { privacy, safeText } from './assistant/projections';
import { websiteKey, type DB } from './database';
import { enabled } from './limits';
import { currentStage } from './stages';
import { HttpError } from './validation';

export function installExtensionStatusSchema(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS extension_status_tokens(
 session_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
 digest TEXT NOT NULL UNIQUE, pairing_until INTEGER, window_start INTEGER NOT NULL DEFAULT 0,
 lookups INTEGER NOT NULL DEFAULT 0)`);
}

// Slack and the extension share the same narrow projection. Fetch no notes, mail
// or contact channels. The name is used only for the person-record mask.
export function companyName(db: DB, project: number, id: number) {
  const row = db
    .prepare(
      'SELECT project_id,id,name,website,industry,contact_name FROM leads WHERE project_id=? AND id=?',
    )
    .get(project, id) as Lead;
  const masked = privacy(db, row);
  return masked.person
    ? 'Company'
    : safeText(masked.name)
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 160);
}
export function companyStatus(
  db: DB,
  user: Pick<User, 'id' | 'role'>,
  origin: string,
  now: number,
  filter: { name: string } | { host: string },
) {
  const byName = 'name' in filter;
  const parts = byName ? [] : filter.host.split('.');
  const suffixes = parts.slice(0, -1).map((_, i) => parts.slice(i).join('.'));
  const rows = db
    .prepare(
      `SELECT l.id,l.project_id,p.name project,l.assigned_to,b.name bda,l.brand_id,
 h.id handoff,h.owner_id,s.name sales,l.status,
 EXISTS(SELECT 1 FROM email_deliveries e WHERE e.project_id=l.project_id AND e.lead_id=l.id AND e.status IN ('SENT','UNKNOWN','SENDING')) emailed,
 (l.latest_run_id IS NOT NULL AND l.qualified_revision=l.revision AND l.training_version=p.active_version AND p.trained_revision=p.revision) checked,
 max(l.updated_at,coalesce(h.updated_at,''),
 ${[
   'lead_status_events',
   'call_logs',
   'lead_comments',
   'sales_calls',
   'incoming_messages',
   'email_messages',
   'outreach_events',
 ]
   .map(
     (table) =>
       'coalesce((SELECT max(x.created_at) FROM ' +
       table +
       ' x WHERE x.project_id=l.project_id AND x.lead_id=l.id' +
       (table === 'email_messages' ? " AND x.status='SENT'" : '') +
       "),'')",
   )
   .join(',')}) activity
 FROM leads l JOIN projects p ON p.id=l.project_id
 LEFT JOIN accounts b ON b.id=l.assigned_to
 LEFT JOIN sales_handoffs h ON h.project_id=l.project_id AND h.lead_id=l.id
 LEFT JOIN accounts s ON s.id=h.owner_id
 WHERE p.archived_at IS NULL AND l.archived_at IS NULL AND
 (?='admin' OR EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.account_id=?))
 AND ${byName ? 'l.name=? COLLATE NOCASE LIMIT 2' : 'l.website_key IN (' + suffixes.map(() => '?').join(',') + ') ORDER BY p.id,length(l.website_key) DESC,l.id'}`,
    )
    .all(user.role, user.id, ...(byName ? [filter.name] : suffixes)) as Array<{
    id: number;
    project_id: number;
    project: string;
    assigned_to: number | null;
    bda: string | null;
    brand_id: number | null;
    handoff: number | null;
    owner_id: number | null;
    sales: string | null;
    checked: number;
    activity: string;
    status: string;
    emailed: number;
  }>;
  // Only the most specific host per project. A Slack name must be unambiguous.
  return rows
    .filter((r, i) => byName || !i || r.project_id !== rows[i - 1].project_id)
    .map((r) => {
      const stage = currentStage(db, r.project_id, r.id);
      const bda = r.bda ? safeText(r.bda) : null,
        sales = r.sales ? safeText(r.sales) : null;
      const guide = flowGuide(
        {
          stage,
          assigned_to: r.assigned_to,
          assigned_to_name: bda,
          has_check: !!r.checked,
          brand_id: r.brand_id,
          first_email_ready: r.status === 'QUALIFIED' && !r.emailed,
          sales: r.handoff ? { owner_id: r.owner_id, owner_name: sales } : null,
        },
        user,
      );
      return {
        project: safeText(r.project),
        company: companyName(db, r.project_id, r.id),
        stage: stageLabel(stage),
        owner: (r.handoff ? sales : bda) || 'Unassigned',
        days: Math.max(0, Math.floor((now - Date.parse(r.activity)) / 86400000)),
        next_step: guide.action?.label ?? guide.chip ?? guide.title,
        link: origin + '/#projects/' + r.project_id + '/leads/' + r.id,
      };
    });
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const extension = 'chrome-extension://' + chromeExtensionId;
export function installExtensionStatus(app: Express, db: DB, origin: string, clock: () => number) {
  const account = '/api/account/extension/status';
  app.get(account, (req, res) => {
    res.json({
      enabled: enabled(db, 'extension'),
      paired: !!db
        .prepare(
          'SELECT 1 FROM extension_status_tokens WHERE session_hash=? AND pairing_until IS NULL',
        )
        .get(req.sessionHash),
    });
  });
  app.post(account, (req, res) => {
    if (!enabled(db, 'extension')) throw new HttpError(404, 'Unavailable.');
    const code = secret();
    db.prepare(
      'INSERT OR REPLACE INTO extension_status_tokens(session_hash,digest,pairing_until) VALUES(?,?,?)',
    ).run(req.sessionHash, digest(code), clock() + 60000);
    res.json({ code });
  });
  app.delete(account, (req, res) => {
    db.prepare('DELETE FROM extension_status_tokens WHERE session_hash=?').run(req.sessionHash);
    res.json({ ok: true });
  });
  app.use(['/extension/pair', '/extension/status'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.get('Origin') !== extension || !enabled(db, 'extension'))
      return void res.sendStatus(403);
    res.set({
      'Access-Control-Allow-Origin': extension,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'POST',
    });
    if (req.method === 'OPTIONS') return void res.sendStatus(204);
    next();
  });
  const live = ` FROM extension_status_tokens t JOIN sessions s ON t.session_hash=s.token_hash
 JOIN accounts a ON a.id=s.account_id WHERE t.digest=? AND s.expires_at>? AND s.view_as_account_id IS NULL
 AND a.active=1 AND a.removed_at IS NULL`;
  app.post('/extension/pair', (req, res) => {
    const { code } = z
      .object({ code: z.string().regex(/^[a-f0-9]{64}$/) })
      .strict()
      .parse(req.body);
    const token = secret();
    const changed = db
      .prepare(
        `UPDATE extension_status_tokens SET digest=?,pairing_until=NULL
 WHERE session_hash IN (SELECT t.session_hash ${live} AND t.pairing_until>?)`,
      )
      .run(digest(token), digest(code), Date.now(), clock());
    if (!changed.changes) return void res.sendStatus(401);
    res.json({ token });
  });
  app.post('/extension/status', (req, res) => {
    const match = /^Bearer ([a-f0-9]{64})$/.exec(req.get('Authorization') ?? '');
    if (!match) return void res.sendStatus(401);
    const hash = digest(match[1]);
    const user = db
      .prepare(`SELECT a.id,a.role ${live} AND t.pairing_until IS NULL`)
      .get(hash, Date.now()) as User | undefined;
    if (!user) return void res.sendStatus(401);
    const now = clock();
    const used = db
      .prepare(
        `UPDATE extension_status_tokens SET lookups=CASE WHEN window_start<=? THEN 1 ELSE lookups+1 END,
 window_start=CASE WHEN window_start<=? THEN ? ELSE window_start END WHERE digest=? AND (window_start<=? OR lookups<30)`,
      )
      .run(now - 60000, now - 60000, now, hash, now - 60000);
    if (!used.changes) return void res.sendStatus(429);
    const { website } = z
      .object({
        website: z
          .string()
          .max(2048)
          .regex(/^https?:\/\//i),
      })
      .strict()
      .parse(req.body);
    const host = websiteKey(website).replace(/\.$/, '');
    if (host.length > 253 || !host.includes('.') || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host))
      throw new HttpError(400, 'Choose a website.');
    res.json({ rows: companyStatus(db, user, origin, now, { host }) });
  });
}
