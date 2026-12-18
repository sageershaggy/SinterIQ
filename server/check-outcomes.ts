import type { Express } from 'express';
import { adminOnly } from './auth';
import type { DB } from './database';
import { readDealCurrencies } from './sales';
import { stageSql } from './stages';
import { positiveId } from './validation';
import {
  CHECK_OUTCOMES_MATURITY_DAYS,
  CHECK_OUTCOMES_MIN_SAMPLE,
  type CheckOutcomeRate,
  type CheckOutcomeRow,
  type CheckOutcomesReport,
} from '../shared/check-outcomes';
import type { Money } from '../shared/revenue';
import type { Project, User } from '../shared/types';

const MATURITY_MS = CHECK_OUTCOMES_MATURITY_DAYS * 24 * 60 * 60 * 1000;

const STANDARD_SCORE_BANDS: ReadonlyArray<{ key: string; label: string }> = [
  { key: '0-49', label: '0–49' },
  { key: '50-59', label: '50–59' },
  { key: '60-79', label: '60–79' },
  { key: '80-100', label: '80–100' },
];

interface CheckedLeadRow {
  id: number;
  created_at: string;
  score: number | null;
  training_version: number | null;
  service_fit: string;
  channel: string | null;
  created_via: string | null;
  intake_channel: string;
  came_to_us_at: string | null;
  campaign_channel: string | null;
  current_stage: string;
  qualified_by_person: number;
  replied: number;
  positive_reply: number;
  call_booked: number;
  deal_outcome: string | null;
  deal_monthly_value: number | null;
  deal_currency: string | null;
}

interface BucketAccumulator {
  key: string;
  label: string;
  checked: number;
  too_new: number;
  qualified_by_person: number;
  replied: number;
  positive_reply: number;
  call_booked: number;
  won: number;
  revenueByCurrency: Map<string, number>;
}

function makeBucket(key: string, label: string): BucketAccumulator {
  return {
    key,
    label,
    checked: 0,
    too_new: 0,
    qualified_by_person: 0,
    replied: 0,
    positive_reply: 0,
    call_booked: 0,
    won: 0,
    revenueByCurrency: new Map(),
  };
}

function rateOf(count: number, denominator: number): CheckOutcomeRate {
  return {
    count,
    rate: denominator > 0 ? Math.round((count / denominator) * 1000) / 10 : null,
  };
}

function finalizeBucket(
  acc: BucketAccumulator,
  currencyOrder: readonly string[],
): CheckOutcomeRow {
  const rank = new Map<string, number>();
  currencyOrder.forEach((code, idx) => rank.set(code, idx));
  const revenueWon: Money[] = [...acc.revenueByCurrency.entries()]
    .filter(([, amount]) => amount > 0)
    .sort(([a], [b]) => {
      const ra = rank.get(a) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || a.localeCompare(b);
    })
    .map(([currency, amount]) => ({ currency, amount }));

  return {
    key: acc.key,
    label: acc.label,
    checked: acc.checked,
    too_new: acc.too_new,
    too_few_to_tell: acc.checked < CHECK_OUTCOMES_MIN_SAMPLE,
    qualified_by_person: rateOf(acc.qualified_by_person, acc.checked),
    replied: rateOf(acc.replied, acc.checked),
    positive_reply: rateOf(acc.positive_reply, acc.checked),
    call_booked: rateOf(acc.call_booked, acc.checked),
    won: rateOf(acc.won, acc.checked),
    revenue_won: revenueWon,
  };
}

function scoreBandFor(score: number | null): { key: string; label: string } {
  if (score === null || !Number.isFinite(score)) return { key: 'none', label: 'No score' };
  if (score < 50) return STANDARD_SCORE_BANDS[0];
  if (score < 60) return STANDARD_SCORE_BANDS[1];
  if (score < 80) return STANDARD_SCORE_BANDS[2];
  return STANDARD_SCORE_BANDS[3];
}

function parseServices(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item.category === 'string' &&
        (item.fit === 'GOOD' || item.fit === 'POSSIBLE')
      ) {
        const name = item.category.trim();
        if (name && !seen.has(name.toLowerCase())) {
          seen.add(name.toLowerCase());
          list.push(name);
        }
      }
    }
    return list;
  } catch {
    return [];
  }
}

function classifyLeadSource(row: CheckedLeadRow): string {
  if (row.channel && row.channel.trim()) return row.channel.trim();
  if (row.campaign_channel && row.campaign_channel.trim()) return row.campaign_channel.trim();
  if (row.came_to_us_at) {
    if (row.intake_channel === 'inquiry') return 'Direct inquiry';
    return 'They came to us';
  }
  switch (row.created_via) {
    case 'import':
      return 'Database';
    case 'discovery':
      return 'Online search';
    case 'extension':
      return 'Chrome capture';
    case 'campaign':
      return 'Campaign form';
    case 'inquiry':
      return 'Direct inquiry';
    case 'manual':
      return 'Manual';
    default:
      return 'Other';
  }
}

function addLeadToBucket(acc: BucketAccumulator, row: CheckedLeadRow, isTooNew: boolean): void {
  if (isTooNew) {
    acc.too_new += 1;
    return;
  }
  acc.checked += 1;
  if (row.qualified_by_person) acc.qualified_by_person += 1;
  if (row.replied) acc.replied += 1;
  if (row.positive_reply) acc.positive_reply += 1;
  if (row.call_booked) acc.call_booked += 1;
  const isWon = row.current_stage === 'WON';
  if (isWon) {
    acc.won += 1;
    if (
      row.deal_outcome === 'WON' &&
      row.deal_monthly_value !== null &&
      row.deal_monthly_value > 0 &&
      row.deal_currency
    ) {
      const code = row.deal_currency.trim().toUpperCase();
      acc.revenueByCurrency.set(
        code,
        (acc.revenueByCurrency.get(code) ?? 0) + row.deal_monthly_value,
      );
    }
  }
}

function getOrCreate(
  map: Map<string, BucketAccumulator>,
  key: string,
  label: string,
): BucketAccumulator {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = makeBucket(key, label);
    map.set(key, bucket);
  }
  return bucket;
}

export function computeCheckOutcomes(
  db: DB,
  projectId: number,
  clock: () => number = Date.now,
): CheckOutcomesReport {
  const nowMs = clock();
  const rows = db
    .prepare(
      `SELECT
         l.id,
         l.created_at,
         l.score,
         l.training_version,
         l.service_fit,
         l.channel,
         l.created_via,
         l.intake_channel,
         l.came_to_us_at,
         c.channel AS campaign_channel,
         (${stageSql}) AS current_stage,
         EXISTS (
           SELECT 1 FROM lead_status_events e
           WHERE e.project_id = l.project_id AND e.lead_id = l.id
             AND e.to_status = 'QUALIFIED' AND e.cause = 'person'
         ) AS qualified_by_person,
         (
           EXISTS (
             SELECT 1 FROM incoming_messages i
             WHERE i.project_id = l.project_id AND i.lead_id = l.id
               AND COALESCE(i.reply_category, '') <> 'OUT_OF_OFFICE'
           )
           OR EXISTS (
             SELECT 1 FROM outreach_events o
             WHERE o.project_id = l.project_id AND o.lead_id = l.id
               AND o.outcome IN ('REPLIED', 'INTERESTED', 'CONVERTED')
           )
           OR EXISTS (
             SELECT 1 FROM lead_status_events e
             WHERE e.project_id = l.project_id AND e.lead_id = l.id
               AND e.to_status IN ('REPLIED', 'AUDIT_SENT', 'CALL_BOOKED', 'PROPOSAL', 'WON')
           )
         ) AS replied,
         (
           EXISTS (
             SELECT 1 FROM incoming_messages i
             WHERE i.project_id = l.project_id AND i.lead_id = l.id
               AND i.reply_category = 'INTERESTED'
           )
           OR EXISTS (
             SELECT 1 FROM outreach_events o
             WHERE o.project_id = l.project_id AND o.lead_id = l.id
               AND o.outcome IN ('INTERESTED', 'CONVERTED')
           )
           OR EXISTS (
             SELECT 1 FROM sales_handoffs h
             WHERE h.project_id = l.project_id AND h.lead_id = l.id
           )
           OR EXISTS (
             SELECT 1 FROM lead_status_events e
             WHERE e.project_id = l.project_id AND e.lead_id = l.id
               AND e.to_status IN ('CALL_BOOKED', 'PROPOSAL', 'WON')
           )
         ) AS positive_reply,
         (
           EXISTS (
             SELECT 1 FROM sales_calls sc
             WHERE sc.project_id = l.project_id AND sc.lead_id = l.id
           )
           OR EXISTS (
             SELECT 1 FROM call_logs cl
             WHERE cl.project_id = l.project_id AND cl.lead_id = l.id
               AND cl.outcome = 'MEETING_BOOKED'
           )
           OR EXISTS (
             SELECT 1 FROM lead_status_events e
             WHERE e.project_id = l.project_id AND e.lead_id = l.id
               AND e.to_status = 'CALL_BOOKED'
           )
         ) AS call_booked,
         d.outcome AS deal_outcome,
         d.monthly_value AS deal_monthly_value,
         d.currency AS deal_currency
       FROM leads l
       LEFT JOIN campaigns c ON c.id = l.campaign_id AND c.project_id = l.project_id
       LEFT JOIN deals d ON d.project_id = l.project_id AND d.lead_id = l.id
       WHERE l.project_id = ?
         AND (
           l.latest_run_id IS NOT NULL
           OR EXISTS (
             SELECT 1 FROM qualification_runs qr
             WHERE qr.project_id = l.project_id AND qr.lead_id = l.id
           )
         )`,
    )
    .all(projectId) as CheckedLeadRow[];

  const summary = makeBucket('all', 'All checked companies');
  const byVersion = new Map<string, BucketAccumulator>();
  const byBand = new Map<string, BucketAccumulator>();
  for (const band of STANDARD_SCORE_BANDS) {
    byBand.set(band.key, makeBucket(band.key, band.label));
  }
  const byService = new Map<string, BucketAccumulator>();
  const bySource = new Map<string, BucketAccumulator>();
  const byMonth = new Map<string, BucketAccumulator>();

  for (const row of rows) {
    const createdMs = Date.parse(row.created_at);
    const isTooNew = Number.isFinite(createdMs) && nowMs - createdMs < MATURITY_MS;

    addLeadToBucket(summary, row, isTooNew);

    const verKey = row.training_version !== null ? `v${row.training_version}` : 'unversioned';
    const verLabel = row.training_version !== null ? `Version ${row.training_version}` : 'Unversioned';
    addLeadToBucket(getOrCreate(byVersion, verKey, verLabel), row, isTooNew);

    const band = scoreBandFor(row.score);
    addLeadToBucket(getOrCreate(byBand, band.key, band.label), row, isTooNew);

    const services = parseServices(row.service_fit);
    if (services.length === 0) {
      addLeadToBucket(getOrCreate(byService, 'none', 'No service fit'), row, isTooNew);
    } else {
      for (const svc of services) {
        addLeadToBucket(getOrCreate(byService, svc.toLowerCase(), svc), row, isTooNew);
      }
    }

    const source = classifyLeadSource(row);
    addLeadToBucket(getOrCreate(bySource, source.toLowerCase(), source), row, isTooNew);

    const monthKey = /^\d{4}-\d{2}/.test(row.created_at) ? row.created_at.slice(0, 7) : 'unknown';
    addLeadToBucket(getOrCreate(byMonth, monthKey, monthKey), row, isTooNew);
  }

  const currencyOrder = readDealCurrencies(db);

  const versionRows = [...byVersion.values()]
    .sort((a, b) => {
      const na = a.key.startsWith('v') ? Number(a.key.slice(1)) : -1;
      const nb = b.key.startsWith('v') ? Number(b.key.slice(1)) : -1;
      return nb - na;
    })
    .map((b) => finalizeBucket(b, currencyOrder));

  const bandRows = [...byBand.values()].map((b) => finalizeBucket(b, currencyOrder));

  const serviceRows = [...byService.values()]
    .sort((a, b) => b.checked - a.checked || b.too_new - a.too_new || a.label.localeCompare(b.label))
    .map((b) => finalizeBucket(b, currencyOrder));

  const sourceRows = [...bySource.values()]
    .sort((a, b) => b.checked - a.checked || b.too_new - a.too_new || a.label.localeCompare(b.label))
    .map((b) => finalizeBucket(b, currencyOrder));

  const monthRows = [...byMonth.values()]
    .sort((a, b) => b.key.localeCompare(a.key))
    .map((b) => finalizeBucket(b, currencyOrder));

  return {
    as_of: new Date(nowMs).toISOString(),
    min_sample: CHECK_OUTCOMES_MIN_SAMPLE,
    maturity_days: CHECK_OUTCOMES_MATURITY_DAYS,
    summary: finalizeBucket(summary, currencyOrder),
    by_training_version: versionRows,
    by_score_band: bandRows,
    by_service: serviceRows,
    by_source: sourceRows,
    by_month: monthRows,
  };
}

export function installCheckOutcomes(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
    clock?: () => number;
  },
): void {
  const { db, getProject, clock } = deps;

  app.get('/api/projects/:projectId/reports/check-outcomes', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(computeCheckOutcomes(db, project.id, clock));
  });
}
