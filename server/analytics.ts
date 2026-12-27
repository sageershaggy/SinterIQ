import type { Express } from 'express';
import type { DB } from './database';
import { positiveId } from './validation';
import { stageOpen } from './gate';
import { stageSql } from './stage-sql';
import { defaultStage, normalizeStageParam } from '../shared/stages';
import { latestCallSql } from './calls';
import { storedListData } from './import';
import type { FunnelCounts, FunnelStatus } from '../shared/funnels';
import type {
  ConversionAnalytics,
  MissingContactItem,
  OverdueCallbackItem,
  ServiceAttributionRow,
  SourceAttributionRow,
  TopFunnelRow,
  UnansweredReplyItem,
  UncontactedHighFitItem,
} from '../shared/analytics';
import type { LeadServiceFit, Project, User } from '../shared/types';

type GetProject = (db: DB, id: number, user?: User) => Project;

const ACTION_CAP = 10;
const GOOGLE_PLACES_KEYS = ['Google rating', 'Google reviews', 'Google category', 'Google maps'];

interface LeadAnalyticsRow {
  id: number;
  name: string;
  website: string;
  status: string;
  score: number | null;
  revision: number;
  latest_run_id: number | null;
  training_version: number | null;
  qualified_revision: number | null;
  outreach_status: string;
  contact_email: string;
  contact_phone: string;
  assigned_to: number | null;
  assigned_to_name: string | null;
  service_fit: string;
  list_data: string;
  pipeline_status: string;
  latest_call_outcome: string | null;
  latest_call_next_action: string | null;
  has_call: number;
  has_sent_delivery: number;
  has_sent_message: number;
  has_open: number;
  has_reachable_contact: number;
  has_non_ooo_reply: number;
  signal_source: string | null;
  has_google_citation: number;
}

function parseTimestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function isNewerTimestamp(a: string, b: string): boolean {
  const ta = parseTimestamp(a);
  const tb = parseTimestamp(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta > tb;
  return a > b;
}

function parseServiceFit(raw: string): LeadServiceFit {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is LeadServiceFit[number] =>
            typeof item?.category === 'string' &&
            item.category.trim().length > 0 &&
            (item.fit === 'GOOD' || item.fit === 'POSSIBLE'),
        )
      : [];
  } catch {
    return [];
  }
}

function classifySource(row: LeadAnalyticsRow): string {
  if (row.signal_source) return `Signals (${row.signal_source})`;
  if (row.has_google_citation) return 'Google Places';
  const listData = storedListData(row.list_data);
  if (GOOGLE_PLACES_KEYS.some((key) => Boolean(listData[key]))) return 'Google Places';
  return 'Imported / Manual';
}

function computeTopFunnelsFallback(db: DB, projectId: number): TopFunnelRow[] {
  const funnels = db
    .prepare(
      `SELECT f.id, f.name, f.status,
        (SELECT COUNT(*) FROM funnel_enrollments e WHERE e.funnel_id=f.id AND e.project_id=f.project_id AND e.status='CONVERTED') converted
       FROM funnels f
       WHERE f.project_id=?
       ORDER BY f.id DESC`,
    )
    .all(projectId) as Array<{ id: number; name: string; status: FunnelStatus; converted: number }>;

  if (!funnels.length) return [];

  const enrollmentRows = db
    .prepare(
      `SELECT e.funnel_id,
        e.schedule_json<>'' OR EXISTS (SELECT 1 FROM email_deliveries d WHERE d.status='SENT'
          AND d.delivery_key LIKE 'funnel:'||e.id||':%') sent,
        EXISTS (SELECT 1 FROM funnel_message_opens o
          WHERE o.project_id=e.project_id AND o.enrollment_id=e.id AND o.open_count>0) opened,
        e.status IN ('REPLIED','INTERESTED','CONVERTED') OR EXISTS (SELECT 1 FROM incoming_messages i
          WHERE i.project_id=e.project_id AND i.lead_id=e.lead_id
            AND lower(trim(i.from_email))=e.recipient AND i.received_at>=e.created_at
            AND i.reply_category<>'OUT_OF_OFFICE') replied
      FROM funnel_enrollments e WHERE e.project_id=?`,
    )
    .all(projectId) as Array<{ funnel_id: number; sent: number; opened: number; replied: number }>;

  const byFunnel = new Map<number, { sent: number; sent_opened: number; sent_replied: number }>();
  for (const row of enrollmentRows) {
    const agg = byFunnel.get(row.funnel_id) || { sent: 0, sent_opened: 0, sent_replied: 0 };
    agg.sent += row.sent;
    agg.sent_opened += row.sent && row.opened ? 1 : 0;
    agg.sent_replied += row.sent && row.replied ? 1 : 0;
    byFunnel.set(row.funnel_id, agg);
  }

  return funnels
    .map((f) => {
      const agg = byFunnel.get(f.id) || { sent: 0, sent_opened: 0, sent_replied: 0 };
      return {
        id: f.id,
        name: f.name,
        status: f.status,
        sent: agg.sent,
        open_rate: agg.sent ? agg.sent_opened / agg.sent : null,
        reply_rate: agg.sent ? agg.sent_replied / agg.sent : null,
        converted: f.converted,
      };
    })
    .sort((a, b) => b.sent - a.sent || b.converted - a.converted || b.id - a.id)
    .slice(0, ACTION_CAP);
}

export function computeConversionAnalytics(
  db: DB,
  project: Project,
  getFunnelCounts?: (projectId: number) => Map<number, FunnelCounts>,
): ConversionAnalytics {
  const projectId = project.id;
  const trainingReady =
    project.active_version !== null &&
    project.active_version !== undefined &&
    project.trained_revision !== null &&
    project.trained_revision === project.revision;

  const leads = db
    .prepare(
      `SELECT l.id, l.name, l.website, l.status, l.score, l.revision,
        l.latest_run_id, l.training_version, l.qualified_revision,
        l.outreach_status, l.contact_email, l.contact_phone,
        l.assigned_to, a.name assigned_to_name,
        l.service_fit, l.list_data,
        (${stageSql}) pipeline_status,
        lc.outcome latest_call_outcome,
        lc.next_action_at latest_call_next_action,
        EXISTS (SELECT 1 FROM call_logs cl WHERE cl.project_id=l.project_id AND cl.lead_id=l.id) has_call,
        EXISTS (SELECT 1 FROM email_deliveries d WHERE d.project_id=l.project_id AND d.lead_id=l.id AND d.status='SENT') has_sent_delivery,
        EXISTS (SELECT 1 FROM email_messages m WHERE m.project_id=l.project_id AND m.lead_id=l.id AND m.status='SENT') has_sent_message,
        EXISTS (SELECT 1 FROM funnel_message_opens o WHERE o.project_id=l.project_id AND o.lead_id=l.id AND o.open_count>0) has_open,
        EXISTS (SELECT 1 FROM lead_contacts c WHERE c.project_id=l.project_id AND c.lead_id=l.id AND (trim(c.email)<>'' OR trim(c.phone)<>'')) has_reachable_contact,
        EXISTS (SELECT 1 FROM incoming_messages i WHERE i.project_id=l.project_id AND i.lead_id=l.id AND i.reply_category<>'OUT_OF_OFFICE') has_non_ooo_reply,
        (SELECT s.source FROM signals s WHERE s.project_id=l.project_id AND s.lead_id=l.id ORDER BY s.id ASC LIMIT 1) signal_source,
        EXISTS (SELECT 1 FROM lead_research_citations r WHERE r.project_id=l.project_id AND r.lead_id=l.id AND r.source_kind='google_places') has_google_citation
      FROM leads l
      LEFT JOIN accounts a ON a.id=l.assigned_to
      LEFT JOIN call_logs lc ON lc.id=${latestCallSql}
      WHERE l.project_id=? AND l.archived_at IS NULL`,
    )
    .all(projectId) as LeadAnalyticsRow[];

  const funnel = {
    total: leads.length,
    qualified: 0,
    reachable: 0,
    contacted: 0,
    opened: 0,
    replied: 0,
    interested: 0,
    converted: 0,
  };

  const today = new Date().toISOString().slice(0, 10);
  const overdueAll: OverdueCallbackItem[] = [];
  const highFitAll: UncontactedHighFitItem[] = [];
  const missingContactsAll: MissingContactItem[] = [];
  const sourceMap = new Map<string, SourceAttributionRow>();
  const serviceMap = new Map<string, ServiceAttributionRow>();
  const activeLeads = new Map<number, { name: string; open: boolean }>();

  for (const lead of leads) {
    const open = stageOpen(normalizeStageParam(lead.pipeline_status) ?? defaultStage);
    activeLeads.set(lead.id, { name: lead.name, open });

    const isCurrent =
      trainingReady &&
      lead.latest_run_id !== null &&
      lead.training_version === project.active_version &&
      lead.qualified_revision === lead.revision;

    const isQualified = lead.status === 'QUALIFIED';
    const hasContact =
      lead.contact_email.trim().length > 0 ||
      lead.contact_phone.trim().length > 0 ||
      Boolean(lead.has_reachable_contact);
    const isContacted =
      lead.outreach_status !== 'NOT_CONTACTED' ||
      Boolean(lead.has_call) ||
      Boolean(lead.has_sent_delivery) ||
      Boolean(lead.has_sent_message);
    const isOpened = Boolean(lead.has_open);
    const isReplied =
      lead.outreach_status === 'REPLIED' ||
      lead.outreach_status === 'INTERESTED' ||
      lead.outreach_status === 'CONVERTED' ||
      Boolean(lead.has_non_ooo_reply);
    const isInterested =
      lead.outreach_status === 'INTERESTED' ||
      lead.outreach_status === 'CONVERTED' ||
      lead.latest_call_outcome === 'INTERESTED' ||
      lead.latest_call_outcome === 'MEETING_BOOKED';
    const isConverted = lead.outreach_status === 'CONVERTED' || lead.pipeline_status === 'WON';

    if (isQualified) funnel.qualified++;
    if (isQualified && hasContact) funnel.reachable++;
    if (isContacted) funnel.contacted++;
    if (isOpened) funnel.opened++;
    if (isReplied) funnel.replied++;
    if (isInterested) funnel.interested++;
    if (isConverted) funnel.converted++;

    // Action bucket: overdue_callbacks
    if (
      lead.assigned_to !== null &&
      lead.latest_call_next_action &&
      lead.latest_call_next_action <= today
    ) {
      overdueAll.push({
        lead_id: lead.id,
        lead_name: lead.name,
        next_action_at: lead.latest_call_next_action,
        outcome: lead.latest_call_outcome || 'CALLBACK',
        assigned_to_name: lead.assigned_to_name || '',
      });
    }

    // Action buckets requiring current qualification
    if (isCurrent && isQualified) {
      if (
        lead.score !== null &&
        lead.score >= 80 &&
        lead.outreach_status === 'NOT_CONTACTED' &&
        hasContact
      ) {
        highFitAll.push({
          lead_id: lead.id,
          lead_name: lead.name,
          score: lead.score,
          contact_email: open ? lead.contact_email : '',
          contact_phone: open ? lead.contact_phone : '',
        });
      }
      if (!hasContact) {
        missingContactsAll.push({
          lead_id: lead.id,
          lead_name: lead.name,
          score: lead.score,
          website: lead.website,
        });
      }
    }

    // Attribution: by_source
    const source = classifySource(lead);
    const srcRow = sourceMap.get(source) || {
      source,
      total: 0,
      qualified: 0,
      contacted: 0,
      replied: 0,
      converted: 0,
    };
    srcRow.total++;
    if (isQualified) srcRow.qualified++;
    if (isContacted) srcRow.contacted++;
    if (isReplied) srcRow.replied++;
    if (isConverted) srcRow.converted++;
    sourceMap.set(source, srcRow);

    // Attribution: by_service (current runs only)
    if (isCurrent) {
      const seenCategories = new Set<string>();
      for (const item of parseServiceFit(lead.service_fit)) {
        const key = item.category.trim();
        if (!key || seenCategories.has(key)) continue;
        seenCategories.add(key);
        const svcRow = serviceMap.get(key) || {
          category: key,
          qualified: 0,
          contacted: 0,
          replied: 0,
          converted: 0,
        };
        if (isQualified) svcRow.qualified++;
        if (isContacted) svcRow.contacted++;
        if (isReplied) svcRow.replied++;
        if (isConverted) svcRow.converted++;
        serviceMap.set(key, svcRow);
      }
    }
  }

  // Action bucket: unanswered_replies (non-archived leads with newest non-OOO incoming newer than newest SENT outbound)
  const incomingRows = db
    .prepare(
      `SELECT i.id, i.lead_id, i.from_email, i.subject, i.received_at, i.reply_category
       FROM incoming_messages i
       JOIN leads l ON l.id=i.lead_id AND l.project_id=i.project_id
       WHERE i.project_id=? AND l.archived_at IS NULL AND i.reply_category<>'OUT_OF_OFFICE'`,
    )
    .all(projectId) as Array<{
    id: number;
    lead_id: number;
    from_email: string;
    subject: string;
    received_at: string;
    reply_category: string;
  }>;

  const latestIncoming = new Map<
    number,
    { id: number; from_email: string; subject: string; received_at: string; reply_category: string }
  >();
  for (const row of incomingRows) {
    const prev = latestIncoming.get(row.lead_id);
    if (
      !prev ||
      isNewerTimestamp(row.received_at, prev.received_at) ||
      (row.received_at === prev.received_at && row.id > prev.id)
    ) {
      latestIncoming.set(row.lead_id, row);
    }
  }

  const unansweredAll: UnansweredReplyItem[] = [];
  if (latestIncoming.size > 0) {
    const sentRows = db
      .prepare(
        `SELECT m.id, m.lead_id, m.created_at
         FROM email_messages m
         JOIN leads l ON l.id=m.lead_id AND l.project_id=m.project_id
         WHERE m.project_id=? AND l.archived_at IS NULL AND m.status='SENT'`,
      )
      .all(projectId) as Array<{ id: number; lead_id: number; created_at: string }>;

    const latestSent = new Map<number, string>();
    for (const row of sentRows) {
      const prev = latestSent.get(row.lead_id);
      if (!prev || isNewerTimestamp(row.created_at, prev)) {
        latestSent.set(row.lead_id, row.created_at);
      }
    }

    for (const [leadId, incoming] of latestIncoming) {
      const sentAt = latestSent.get(leadId);
      if (!sentAt || isNewerTimestamp(incoming.received_at, sentAt)) {
        const lead = activeLeads.get(leadId);
        unansweredAll.push({
          lead_id: leadId,
          lead_name: lead?.name || '',
          contact_locked: !lead?.open,
          from_email: lead?.open ? incoming.from_email : '',
          subject: incoming.subject,
          received_at: incoming.received_at,
          reply_category: incoming.reply_category,
        });
      }
    }
  }

  unansweredAll.sort((a, b) =>
    isNewerTimestamp(b.received_at, a.received_at)
      ? 1
      : isNewerTimestamp(a.received_at, b.received_at)
        ? -1
        : b.lead_id - a.lead_id,
  );
  overdueAll.sort((a, b) => a.next_action_at.localeCompare(b.next_action_at) || a.lead_id - b.lead_id);
  highFitAll.sort((a, b) => b.score - a.score || b.lead_id - a.lead_id);
  missingContactsAll.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.lead_id - a.lead_id);

  const by_source = [...sourceMap.values()].sort(
    (a, b) => b.total - a.total || a.source.localeCompare(b.source),
  );
  const by_service = [...serviceMap.values()].sort(
    (a, b) =>
      b.converted - a.converted ||
      b.replied - a.replied ||
      b.qualified - a.qualified ||
      a.category.localeCompare(b.category),
  );

  let top_funnels: TopFunnelRow[];
  if (getFunnelCounts) {
    const countsMap = getFunnelCounts(projectId);
    const funnels = db
      .prepare(
        `SELECT f.id, f.name, f.status,
          (SELECT COUNT(*) FROM funnel_enrollments e WHERE e.funnel_id=f.id AND e.project_id=f.project_id AND e.status='CONVERTED') converted
         FROM funnels f
         WHERE f.project_id=?
         ORDER BY f.id DESC`,
      )
      .all(projectId) as Array<{ id: number; name: string; status: FunnelStatus; converted: number }>;
    top_funnels = funnels
      .map((f) => {
        const c = countsMap.get(f.id);
        return {
          id: f.id,
          name: f.name,
          status: f.status,
          sent: c?.sent ?? 0,
          open_rate: c?.open_rate ?? null,
          reply_rate: c?.reply_rate ?? null,
          converted: f.converted,
          ...(c && 'variants' in c && c.variants ? { variants: c.variants } : {}),
        } as TopFunnelRow;
      })
      .sort((a, b) => b.sent - a.sent || b.converted - a.converted || b.id - a.id)
      .slice(0, ACTION_CAP);
  } else {
    top_funnels = computeTopFunnelsFallback(db, projectId);
  }

  return {
    funnel,
    actions_today: {
      unanswered_replies: {
        total: unansweredAll.length,
        items: unansweredAll.slice(0, ACTION_CAP),
      },
      overdue_callbacks: {
        total: overdueAll.length,
        items: overdueAll.slice(0, ACTION_CAP),
      },
      uncontacted_high_fit: {
        total: highFitAll.length,
        items: highFitAll.slice(0, ACTION_CAP),
      },
      missing_contacts: {
        total: missingContactsAll.length,
        items: missingContactsAll.slice(0, ACTION_CAP),
      },
    },
    by_source,
    by_service,
    top_funnels,
  };
}

export function installAnalytics(
  app: Express,
  deps: {
    db: DB;
    getProject: GetProject;
    getFunnelCounts?: (projectId: number) => Map<number, FunnelCounts>;
  },
) {
  const { db, getProject, getFunnelCounts } = deps;
  app.get('/api/projects/:projectId/analytics/conversion', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(computeConversionAnalytics(db, project, getFunnelCounts));
  });
}
