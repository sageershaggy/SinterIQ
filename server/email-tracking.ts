import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { hash, type DB } from './database';
import { issueOpenToken, withOpenPixel } from './funnel-opens';
import { queueEmailActivity } from './email-activity-tasks';

/**
 * Counting opens and link clicks on outgoing email. outreach.send calls trackMessage as its last
 * step before the mail server, so drafts, previews, the saved message and the plain-text part
 * always keep the links their author wrote.
 *
 * Counting is a side record of a delivery and never a condition of one. Anything that goes wrong
 * before sending leaves the original HTML to be sent, and is ignored after the message has left.
 *
 * Each link gets its own random 256-bit token, stored only as its hash beside the address the
 * author wrote. GET /e/c/<token> can therefore only lead to an address stored at send time.
 * Nothing in the request is ever used as a destination.
 */

/** A link followed this soon after sending was most likely followed by a mail scanner. */
const SCANNER_AFTER_SEND_MS = 10_000;
/** Different links of one email followed within this time were most likely swept by a scanner. */
const SCANNER_SWEEP_MS = 2_000;
/** A forwarded or abused link must not grow the database without end. */
const MAX_CLICKS_PER_MESSAGE = 500;
const MAX_LINKS_PER_MESSAGE = 200;

const anchorTag = /<a(?=\s)(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const attribute = /\s([^\s=>"'/]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s>"']+)/g;
const decode = (value: string) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** The address of a link whose clicks may be counted, or null for one that must stay as it is. */
function countable(raw: string, label: string) {
  // An entity this file does not decode would store the wrong address, so leave that link alone.
  if (/&(?!(?:quot|#39|lt|gt|amp);)#?\w+;/i.test(raw)) return null;
  const href = decode(raw);
  // Someone leaving must never pass through a counter, whoever wrote the link.
  if (/unsubscribe|opt[-_ ]?out/i.test(href + ' ' + label.replace(/<[^>]*>/g, ' '))) return null;
  if (!/^https?:\/\//i.test(href)) return null;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Replaces the address of every countable link in an HTML body, and changes nothing else. */
export function rewriteLinks(html: string, replacement: (url: string) => string | null) {
  return html.replace(anchorTag, (tag, offset: number) => {
    const start = offset + tag.length;
    const close = html.slice(start).search(/<\/a/i);
    const label = close === -1 ? '' : html.slice(start, start + close);
    return tag.replace(attribute, (whole, name: string, equals: string, quoted: string) => {
      if (name.toLowerCase() !== 'href') return whole;
      const url = countable(quoted.replace(/^["']|["']$/g, '').trim(), label);
      const next = url && replacement(url);
      return next ? whole[0] + name + equals + '"' + next + '"' : whole;
    });
  });
}

export interface TrackedMessage {
  html: string;
  /** The mail server accepted the message. */
  accepted: (atMs: number) => void;
  /** The message certainly did not leave, so there is nothing to count. */
  discard: () => void;
}

// Only the error code: a message could quote an address or a token.
function reportFailure(error: unknown) {
  console.error('[mail] Counting failed:', (error as { code?: string })?.code || 'UnknownError');
}
function quietly(work: () => void) {
  try {
    work();
  } catch (error) {
    reportFailure(error);
  }
}

/**
 * Adds the open image and counted links to one message. The rows are written before the message
 * leaves, so a click can never arrive for a token the database does not hold. They belong to this
 * email's own row, so sending again never adds to an earlier message.
 */
export function trackMessage(
  db: DB,
  message: {
    publicOrigin: string;
    projectId: number;
    leadId: number;
    messageId: number;
    html: string;
    nowMs: number;
    /** A sequence decides about opens itself. */
    sequence?: { enabled: boolean; enrollmentId: number; step: number };
  },
): TrackedMessage {
  const { publicOrigin, projectId, leadId, messageId, sequence } = message;
  const untouched = { html: message.html, accepted: () => {}, discard: () => {} };
  // A counting address must work for the recipient, wherever they read their mail.
  if (!message.html || !publicOrigin.startsWith('https://')) return untouched;
  try {
    return db.transaction(() => {
      const settings = db
        .prepare('SELECT track_email_opens,track_email_clicks FROM projects WHERE id=?')
        .get(projectId) as { track_email_opens: number; track_email_clicks: number };
      let html = message.html;
      if (settings.track_email_clicks) {
        const insert = db.prepare(
          `INSERT INTO email_links (token_hash,project_id,lead_id,message_id,url,created_ms)
           VALUES (?,?,?,?,?,?)`,
        );
        let count = 0;
        html = rewriteLinks(html, (url) => {
          if (++count > MAX_LINKS_PER_MESSAGE) return null;
          const token = crypto.randomBytes(32).toString('hex');
          insert.run(hash(token), projectId, leadId, messageId, url, message.nowMs);
          return publicOrigin + '/e/c/' + token;
        });
      }
      if (sequence ? sequence.enabled : settings.track_email_opens) {
        const open = issueOpenToken(db, publicOrigin, {
          projectId,
          leadId,
          messageId,
          enrollmentId: sequence?.enrollmentId ?? 0,
          step: sequence?.step ?? 0,
        });
        html = withOpenPixel(html, open.url);
      }
      return {
        html,
        accepted: (atMs: number) =>
          quietly(() =>
            db
              .prepare('UPDATE email_links SET accepted_ms=? WHERE message_id=?')
              .run(atMs, messageId),
          ),
        discard: () =>
          quietly(() =>
            db.transaction(() => {
              db.prepare('DELETE FROM email_links WHERE message_id=?').run(messageId);
              db.prepare('DELETE FROM funnel_message_opens WHERE message_id=?').run(messageId);
            })(),
          ),
      };
    })();
  } catch (error) {
    reportFailure(error);
    return untouched;
  }
}

interface LinkRow {
  id: number;
  project_id: number;
  lead_id: number;
  message_id: number;
  url: string;
  created_ms: number;
  accepted_ms: number | null;
}

/** Records one followed link, and marks it when it looks like a scanner rather than a person. */
function recordClick(db: DB, link: LinkRow, atMs: number) {
  const { project_id, lead_id, message_id } = link;
  const save = db.transaction(() => {
    const total = db
      .prepare('SELECT COUNT(*) FROM email_link_clicks WHERE project_id=? AND message_id=?')
      .pluck()
      .get(project_id, message_id) as number;
    if (total >= MAX_CLICKS_PER_MESSAGE) return;
    // Some gateways follow the links before they accept the message.
    const sending = db
      .prepare(
        `SELECT 1 FROM email_deliveries
         WHERE project_id=? AND lead_id=? AND message_id=? AND status='SENDING'`,
      )
      .get(project_id, lead_id, message_id);
    const sweptFrom = atMs - SCANNER_SWEEP_MS;
    const swept = db
      .prepare(
        `SELECT 1 FROM email_link_clicks
         WHERE project_id=? AND message_id=? AND clicked_ms>=? AND link_id<>? LIMIT 1`,
      )
      .get(project_id, message_id, sweptFrom, link.id);
    // The first link of a sweep looked like a person until the next one was followed.
    if (swept)
      db.prepare(
        'UPDATE email_link_clicks SET automatic=1 WHERE project_id=? AND message_id=? AND clicked_ms>=?',
      ).run(project_id, message_id, sweptFrom);
    const automatic =
      sending || swept || atMs - (link.accepted_ms ?? link.created_ms) < SCANNER_AFTER_SEND_MS;
    const result = db.prepare(
      `INSERT INTO email_link_clicks (project_id,lead_id,message_id,link_id,clicked_ms,automatic)
       VALUES (?,?,?,?,?,?)`,
    ).run(project_id, lead_id, message_id, link.id, atMs, automatic ? 1 : 0);
    if (!automatic) return Number(result.lastInsertRowid);
  });
  const clickId = save.immediate();
  if (clickId) {
    queueEmailActivity(
      db,
      { project_id, message_id, atMs, kind: 'click', clickId },
      SCANNER_SWEEP_MS + 1,
    );
  }
}

const unavailable =
  '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width">' +
  '<title>Link not available</title></head><body><main><h1>Link not available</h1>' +
  '<p>Please reply to the email to ask for the address.</p></main></body></html>';

/**
 * The public address behind a counted link. Like the open image it sits outside /api: no session
 * and no CSRF header, because the recipient is the caller and the token is the only authority.
 * The person always goes on to the page. Recording comes after the answer, and may fail.
 */
export function installLinkTracking(app: Express, db: DB, clock: () => number = Date.now) {
  const find = (token: string) =>
    /^[a-f0-9]{64}$/.test(token)
      ? (db
          .prepare(
            `SELECT id,project_id,lead_id,message_id,url,created_ms,accepted_ms
             FROM email_links WHERE token_hash=?`,
          )
          .get(hash(token)) as LinkRow | undefined)
      : undefined;
  function answer(req: Request, res: Response, record: boolean) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    let link: LinkRow | undefined;
    try {
      link = find(String(req.params.token));
    } catch (error) {
      reportFailure(error);
      return void res.status(503).type('html').send(unavailable);
    }
    if (!link) return void res.status(404).type('html').send(unavailable);
    res.status(302).setHeader('Location', link.url);
    res.end();
    // Express answers HEAD with this route too, and a link checker's HEAD is not a click.
    const found = link;
    if (record && req.method === 'GET') quietly(() => recordClick(db, found, clock()));
  }
  const limit = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: false,
    legacyHeaders: false,
    // Over the limit the person still reaches the page, and nothing is recorded.
    handler: (req, res) => answer(req, res, false),
  });
  app.get('/e/c/:token', limit, (req, res) => answer(req, res, true));
}
