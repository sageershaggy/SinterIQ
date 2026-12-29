import crypto from 'node:crypto';
import type { Express, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { hash, now, type DB } from './database';
import { queueEmailActivity } from './email-activity-tasks';

/**
 * Counting opens, for every outgoing email that has an HTML part. server/email-tracking.ts decides
 * which messages carry the image: a sequence's own "Count opens", or the project setting for mail
 * outside a sequence. Mailbox tests, system mail and internal notifications never carry it.
 *
 * The HTML part ends with a 1×1 transparent GIF whose address holds a random
 * token made for that one message (256 bits, only its hash stored). When a mail app loads the
 * image, GET /e/o/<token>.gif records the first time and counts the fetch. Like the unsubscribe
 * page, the route sits outside /api: no session and no CSRF header, because the recipient's mail
 * app is the caller and the token is the only authority. Unlike it, the route never changes a
 * preference. Repeated opens an hour apart can prompt an internal follow-up after the response.
 *
 * The answer never says whether a token matched: every request, a rate-limited one included,
 * gets the same image with the same headers. Nothing about the reader is kept — no address, no
 * user agent. The rate limiter keys on the address in memory for one minute and writes nothing.
 */

/** The smallest transparent GIF. */
const pixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const pixelFile = /^([a-f0-9]{64})\.gif$/;

/**
 * Makes the token for one message, before it is sent: an open can then never arrive for a token
 * the database does not hold yet. Returns the image address to put in its HTML. A message outside
 * a sequence has enrollment 0 and step 0.
 */
export function issueOpenToken(
  db: DB,
  publicOrigin: string,
  message: {
    projectId: number;
    leadId: number;
    enrollmentId: number;
    step: number;
    messageId?: number;
  },
) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hash(token);
  db.prepare(
    `INSERT INTO funnel_message_opens (token_hash,project_id,lead_id,enrollment_id,step,created_at,message_id)
    VALUES (?,?,?,?,?,?,?)`,
  ).run(
    tokenHash,
    message.projectId,
    message.leadId,
    message.enrollmentId,
    message.step,
    now(),
    message.messageId ?? null,
  );
  return { tokenHash, url: publicOrigin + '/e/o/' + token + '.gif' };
}

/**
 * Puts the image at the end of the HTML body. A message without an HTML part gets none, and the
 * plain-text part never does. The address is the app's own origin and a hex token, so it needs
 * no escaping.
 */
export function withOpenPixel(html: string, url: string) {
  if (!html) return html;
  const image =
    '<img src="' +
    url +
    '" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;margin:0;padding:0">';
  const end = html.lastIndexOf('</body>');
  return end === -1 ? html + image : html.slice(0, end) + image + html.slice(end);
}

export interface HotOpenEvent {
  projectId: number;
  leadId: number;
  /** 0 for an email outside a sequence. */
  enrollmentId: number;
  step: number;
  openCount: number;
}

export function installOpenTracking(
  app: Express,
  db: DB,
  options?: { onHotOpen?: (event: HotOpenEvent) => void; clock?: () => number },
) {
  const answer = (res: Response) => {
    res.setHeader('Content-Type', 'image/gif');
    res.setHeader('Content-Length', String(pixel.length));
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // Helmet allows same-origin embedding only; a webmail page showing the message is another
    // origin, and the image is all this route ever returns.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.status(200).end(pixel);
  };
  const record = db.prepare(
    `UPDATE funnel_message_opens
     SET open_count=open_count+1,first_opened_at=COALESCE(first_opened_at,@at),last_opened_at=@at
     WHERE token_hash=@token
     RETURNING project_id,lead_id,enrollment_id,step,open_count,message_id,first_opened_at,last_opened_at`,
  );
  const limit = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: false,
    legacyHeaders: false,
    // Over the limit, the same image and nothing recorded.
    handler: (_req, res) => answer(res),
  });
  app.get('/e/o/:file', limit, (req, res) => {
    const match = pixelFile.exec(String(req.params.file));
    // Express answers HEAD with this route too; a link checker's HEAD is not an open.
    let updated:
      | {
          project_id: number;
          lead_id: number;
          enrollment_id: number;
          step: number;
          open_count: number;
          message_id: number | null;
          first_opened_at: string;
          last_opened_at: string;
        }
      | undefined;
    try {
      if (match && req.method === 'GET')
        updated = record.get({
          at: new Date(options?.clock?.() ?? Date.now()).toISOString(),
          token: hash(match[1]),
        }) as typeof updated;
    } catch (error) {
      // A reader never sees a broken image because an open could not be saved.
      console.error('[mail] Open not saved:', (error as { code?: string }).code || 'UnknownError');
    }
    answer(res);
    if (updated?.message_id && updated.open_count >= 2) {
      const { project_id, lead_id, message_id } = updated;
      const atMs = Date.parse(updated.last_opened_at);
      if (atMs - Date.parse(updated.first_opened_at) >= 3_600_000)
        queueEmailActivity(db, { project_id, lead_id, message_id, atMs, kind: 'open' });
    }
    // Fire hot-open alert asynchronously once per token when open_count transitions 1 -> 2.
    if (updated && updated.open_count === 2 && options?.onHotOpen) {
      const handler = options.onHotOpen;
      setImmediate(() => {
        handler({
          projectId: updated.project_id,
          leadId: updated.lead_id,
          enrollmentId: updated.enrollment_id,
          step: updated.step,
          openCount: updated.open_count,
        });
      });
    }
  });
}
