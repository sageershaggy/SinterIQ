import type { DB } from './database';
import { emailStatus, type EmailEngagement } from '../shared/email-engagement';

/**
 * What happened after each sent email. The email reports and a company's email history read the
 * same signals and the same windows, so an outcome is credited to one email everywhere: the
 * latest one sent before it.
 */
export interface IncomingRow {
  lead_id: number;
  from_email: string;
  reply_category: string;
  received_ms: number;
}

export interface TimeEvent {
  lead_id: number;
  ms: number;
  recipient?: string;
  outcome?: string;
}

/** The fixed note on the outcome that a hand-off to Sales records. */
export const handoffNotes = 'Given to Sales.';

export function inWindow(ms: number, startMs: number, endMs: number): boolean {
  return Number.isFinite(ms) && ms >= startMs && ms < endMs;
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export type OutcomeSignals = ReturnType<typeof loadOutcomeSignals>;

/** Replies, bounces, opt-outs and recorded responses of a project, or of one of its companies. */
export function loadOutcomeSignals(db: DB, projectId: number, leadId?: number) {
  const one = leadId !== undefined;
  const args = one ? [projectId, leadId] : [projectId];
  const only = one ? ' AND lead_id=?' : '';

  const incomingByLead = new Map<number, IncomingRow[]>();
  for (const r of db
    .prepare(
      `SELECT lead_id, lower(trim(from_email)) AS from_email, COALESCE(reply_category,'') AS reply_category, received_at
       FROM incoming_messages
       WHERE project_id=? AND lead_id IS NOT NULL${only}`,
    )
    .all(...args) as Array<{
    lead_id: number;
    from_email: string;
    reply_category: string;
    received_at: string;
  }>) {
    const received_ms = Date.parse(r.received_at);
    if (Number.isFinite(received_ms))
      append(incomingByLead, r.lead_id, {
        lead_id: r.lead_id,
        from_email: r.from_email,
        reply_category: r.reply_category,
        received_ms,
      });
  }

  const bouncesByLead = new Map<number, TimeEvent[]>();
  for (const r of db
    .prepare(
      `SELECT lead_id, lower(trim(recipient)) AS recipient, created_at FROM email_bounces
       WHERE project_id=? AND lead_id IS NOT NULL${only}`,
    )
    .all(...args) as Array<{ lead_id: number; recipient: string; created_at: string }>) {
    const ms = Date.parse(r.created_at);
    if (Number.isFinite(ms))
      append(bouncesByLead, r.lead_id, { lead_id: r.lead_id, recipient: r.recipient, ms });
  }

  const suppressionsByRecipient = new Map<string, number[]>();
  for (const r of db
    .prepare(
      // A workspace suppression is counted once, on the last delivery to this
      // address. An inbound message, when available, determines its project and lead.
      // Opening one company looks only at the addresses mailed there.
      `SELECT lower(trim(s.recipient)) AS recipient,s.created_at,m.lead_id
       FROM email_suppressions s JOIN email_messages m ON m.id=(
         SELECT x.id FROM email_messages x WHERE x.status='SENT'
           AND lower(trim(x.to_email))=s.recipient AND x.created_at<=s.created_at
           AND (s.incoming_message_id IS NULL OR EXISTS(
             SELECT 1 FROM incoming_messages i WHERE i.id=s.incoming_message_id AND i.project_id=x.project_id AND i.lead_id=x.lead_id))
         ORDER BY x.created_at DESC,x.id DESC LIMIT 1)
       WHERE m.project_id=? AND s.source NOT IN ('bounce','import')${
         one
           ? ' AND m.lead_id=? AND s.recipient IN (SELECT lower(trim(to_email)) FROM email_messages WHERE lead_id=?)'
           : ''
       }`,
    )
    .all(...args, ...(one ? [leadId] : [])) as Array<{
    lead_id: number;
    recipient: string;
    created_at: string;
  }>) {
    const ms = Date.parse(r.created_at);
    if (Number.isFinite(ms)) append(suppressionsByRecipient, `${r.lead_id}:${r.recipient}`, ms);
  }

  const outreachEventsByLead = new Map<number, TimeEvent[]>();
  for (const r of db
    .prepare(
      `SELECT lead_id, outcome, created_at FROM outreach_events o WHERE project_id=?${only}
      AND (outcome<>'UNSUBSCRIBED' OR NOT EXISTS(SELECT 1 FROM email_suppressions s WHERE s.created_at=o.created_at))`,
    )
    .all(...args) as Array<{ lead_id: number; outcome: string; created_at: string }>) {
    const ms = Date.parse(r.created_at);
    if (Number.isFinite(ms))
      append(outreachEventsByLead, r.lead_id, { lead_id: r.lead_id, outcome: r.outcome, ms });
  }

  // A reply recorded by hand names the company but no address. It answers the latest email sent
  // before it to the main contact, or to anyone at the company when that person had none.
  // Mailbox events repeat an incoming message, and a hand-off to Sales is not an answer.
  // The + keeps SQLite on the company's index instead of reading the project's emails each time.
  const handAnswered = new Set(
    db
      .prepare(
        `SELECT (SELECT m.id FROM email_messages m
           WHERE +m.project_id=o.project_id AND m.lead_id=o.lead_id AND m.status='SENT'
             AND m.created_at<=o.created_at
           ORDER BY lower(trim(m.to_email))=lower(trim(l.contact_email)) DESC,
             m.created_at DESC,m.id DESC LIMIT 1)
         FROM outreach_events o JOIN leads l ON l.id=o.lead_id AND l.project_id=o.project_id
         WHERE o.project_id=?${one ? ' AND o.lead_id=?' : ''}
           AND o.outcome IN ('REPLIED','INTERESTED','CONVERTED')
           AND o.created_by<>'Mailbox' AND NOT (o.outcome='INTERESTED' AND o.notes=?)`,
      )
      .pluck()
      .all(...args, handoffNotes) as Array<number | null>,
  );

  return {
    incomingByLead,
    bouncesByLead,
    suppressionsByRecipient,
    outreachEventsByLead,
    handAnswered,
  };
}

export type SentWindow<T> = T & { startMs: number; endMs: number; companyEnd: number };

/**
 * Closes each email's window at the next email to the same address, and at the next to the same
 * company. Rows come newest first by (time, id), which gives even simultaneous sends a
 * deterministic winner.
 */
export function sentWindows<T extends { lead_id: number; recipient: string; created_at: string }>(
  newestFirst: T[],
): Array<SentWindow<T>> {
  const nextCompany = new Map<number, number>();
  const nextAddress = new Map<string, number>();
  return newestFirst.map((msg) => {
    const startMs = Date.parse(msg.created_at);
    const key = `${msg.lead_id}:${msg.recipient}`;
    const endMs = nextAddress.get(key) ?? Infinity;
    const companyEnd = nextCompany.get(msg.lead_id) ?? Infinity;
    nextAddress.set(key, startMs);
    nextCompany.set(msg.lead_id, startMs);
    return { ...msg, startMs, endMs, companyEnd };
  });
}

/** Whether this email was answered, bounced or led to an opt-out. */
export function messageOutcome(
  signals: OutcomeSignals,
  msg: SentWindow<{ id: number; lead_id: number; recipient: string }>,
) {
  return {
    replied:
      signals.handAnswered.has(msg.id) ||
      (signals.incomingByLead.get(msg.lead_id) ?? []).some(
        (i) =>
          i.from_email === msg.recipient &&
          i.reply_category !== 'OUT_OF_OFFICE' &&
          inWindow(i.received_ms, msg.startMs, msg.endMs),
      ),
    bounced: (signals.bouncesByLead.get(msg.lead_id) ?? []).some(
      (b) => b.recipient === msg.recipient && inWindow(b.ms, msg.startMs, msg.endMs),
    ),
    unsubscribed:
      (signals.suppressionsByRecipient.get(`${msg.lead_id}:${msg.recipient}`) ?? []).some((ms) =>
        inWindow(ms, msg.startMs, msg.endMs),
      ) ||
      (signals.outreachEventsByLead.get(msg.lead_id) ?? []).some(
        (e) => e.outcome === 'UNSUBSCRIBED' && inWindow(e.ms, msg.startMs, msg.companyEnd),
      ),
  };
}

export type MessageCounts = Omit<EmailEngagement, 'status'>;

const nothingCounted = (): MessageCounts => ({
  opens_counted: false,
  open_count: 0,
  first_opened_at: null,
  last_opened_at: null,
  clicks_counted: false,
  click_count: 0,
  first_clicked_at: null,
  last_clicked_at: null,
  automatic_clicks: 0,
  links: [],
});

const earliest = (a: string | null, b: string) => (a === null || b < a ? b : a);
const latest = (a: string | null, b: string) => (a === null || b > a ? b : a);

/** Opens and clicks by email. An email that is not in the map was sent without counting. */
export function loadMessageCounts(db: DB, projectId: number, leadId?: number) {
  const one = leadId !== undefined;
  const args = one ? [projectId, leadId] : [projectId];
  const counts = new Map<number, MessageCounts>();
  const of = (id: number) => {
    let entry = counts.get(id);
    if (!entry) {
      entry = nothingCounted();
      counts.set(id, entry);
    }
    return entry;
  };
  for (const row of db
    .prepare(
      `SELECT message_id,open_count,first_opened_at,last_opened_at FROM funnel_message_opens
       WHERE project_id=? AND message_id IS NOT NULL${one ? ' AND lead_id=?' : ''}`,
    )
    .all(...args) as Array<{
    message_id: number;
    open_count: number;
    first_opened_at: string | null;
    last_opened_at: string | null;
  }>)
    Object.assign(of(row.message_id), {
      opens_counted: true,
      open_count: row.open_count,
      first_opened_at: row.first_opened_at,
      last_opened_at: row.last_opened_at,
    });
  for (const row of db
    .prepare(
      `SELECT l.message_id,l.url,COUNT(c.id) FILTER (WHERE c.automatic=0) clicks,
        COUNT(c.id) FILTER (WHERE c.automatic=1) automatic,
        MIN(c.clicked_ms) FILTER (WHERE c.automatic=0) first_ms,
        MAX(c.clicked_ms) FILTER (WHERE c.automatic=0) last_ms
       FROM email_links l LEFT JOIN email_link_clicks c ON c.link_id=l.id
       WHERE l.project_id=?${one ? ' AND l.lead_id=?' : ''}
       GROUP BY l.id ORDER BY l.id`,
    )
    .all(...args) as Array<{
    message_id: number;
    url: string;
    clicks: number;
    automatic: number;
    first_ms: number | null;
    last_ms: number | null;
  }>) {
    const entry = of(row.message_id);
    entry.clicks_counted = true;
    entry.automatic_clicks += row.automatic;
    if (row.first_ms === null || row.last_ms === null) continue;
    const first = new Date(row.first_ms).toISOString();
    const last = new Date(row.last_ms).toISOString();
    entry.click_count += row.clicks;
    entry.first_clicked_at = earliest(entry.first_clicked_at, first);
    entry.last_clicked_at = latest(entry.last_clicked_at, last);
    // The same address behind a picture and a button is one link to a reader.
    const known = entry.links.find((link) => link.url === row.url);
    if (known) {
      known.click_count += row.clicks;
      known.first_clicked_at = earliest(known.first_clicked_at, first);
      known.last_clicked_at = latest(known.last_clicked_at, last);
    } else
      entry.links.push({
        url: row.url,
        click_count: row.clicks,
        first_clicked_at: first,
        last_clicked_at: last,
      });
  }
  return counts;
}

/** The one status and the counts of each email accepted for this company. */
export function leadEngagement(db: DB, projectId: number, leadId: number) {
  const sent = db
    .prepare(
      `SELECT id,lead_id,lower(trim(to_email)) AS recipient,created_at FROM email_messages
       WHERE project_id=? AND lead_id=? AND status='SENT' ORDER BY created_at DESC,id DESC`,
    )
    .all(projectId, leadId) as Array<{
    id: number;
    lead_id: number;
    recipient: string;
    created_at: string;
  }>;
  const result = new Map<number, EmailEngagement>();
  if (!sent.length) return result;
  const signals = loadOutcomeSignals(db, projectId, leadId);
  const counts = loadMessageCounts(db, projectId, leadId);
  for (const msg of sentWindows(sent)) {
    const counted = counts.get(msg.id) ?? nothingCounted();
    result.set(msg.id, {
      ...counted,
      status: emailStatus({
        ...messageOutcome(signals, msg),
        clicks: counted.click_count,
        opens: counted.open_count,
      }),
    });
  }
  return result;
}
