import { callOutcomeLabels } from '../../shared/calls';
import { dealConfidenceLabels, type DealConfidence } from '../../shared/deal-fields';
import { salesCallResultLabels, type Deal, type SalesCallResult } from '../../shared/sales';
import { stageLabel } from '../../shared/stages';
import type { CallOutcome, Lead, Project, User } from '../../shared/types';
import type { DB } from '../database';
import { quoteMatchesSource } from '../dna';
import { proofColumns, proofSource } from '../dna-proof';
import { getInternalLead } from '../lead-query';
import { HttpError } from '../validation';
import { omitPrivateText, privacy, safeCompany } from './projections';

/** Clip at a word boundary and mark the cut, so no line ends mid-word ("Unabl"). */
export function clip(text: string, max: number) {
  if (text.length <= max) return text;
  const room = text.slice(0, max - 1);
  const space = room.lastIndexOf(' ');
  return (space > max / 3 ? room.slice(0, space) : room).replace(/[\s,;:.·-]+$/, '') + '…';
}

type Rule = NonNullable<ReturnType<typeof safeCompany>['check']>['rules'][number];

/**
 * Brief lines for the check's rules. A matched rule shows its quote; rules without a saved quote
 * are counted in one line instead of repeating "No verified quote saved" on each.
 */
export function ruleFacts(rules: Rule[], runId: number | null, field: (value: string) => string) {
  const fit: Fact[] = [];
  const gaps: Fact[] = [];
  const quotes = new Map<string, string>();
  let unquoted = 0;
  const indexed = rules.map((rule, index) => ({ rule, index }));
  const matches = indexed.filter(({ rule }) => rule.outcome === 'MATCH');
  const unknown = indexed.filter(({ rule }) => rule.outcome === 'UNKNOWN');
  const selected = matches.slice(0, Math.max(3, 6 - unknown.length));
  for (const { index, rule } of [...selected, ...unknown.slice(0, 6 - selected.length)]) {
    const source = 'Check #' + runId + ' rule ' + (index + 1);
    const label = (rule.kind === 'exclude' ? 'Exclusion · ' : '') + field(rule.rule);
    if (rule.outcome === 'UNKNOWN') {
      gaps.push({ source, text: 'Unverified rule · ' + label });
      continue;
    }
    const quote = rule.quote ? ' · “' + field(rule.quote) + '”' : '';
    if (!rule.quote) unquoted++;
    if (rule.kind === 'exclude')
      gaps.push({ source, text: 'Check this exclusion · ' + field(rule.rule) + quote });
    else {
      fit.push({ source, text: 'Matched · ' + label + quote });
      if (rule.quote) quotes.set(source, '“' + field(rule.quote) + '”');
    }
  }
  if (unquoted)
    gaps.push({
      source: 'Check #' + runId,
      text:
        'No verified quote saved for ' +
        unquoted +
        (unquoted === 1 ? ' matched rule.' : ' matched rules.'),
    });
  return { fit, gaps, quotes };
}

export const whyNowStages: readonly string[] = ['NEW', 'ASSIGNED', 'QUALIFIED'];
export type BriefKind = 'prepare-call' | 'why-now';
export interface Fact {
  source: string;
  text: string;
}

function day(value: string) {
  return /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] ?? 'date unknown';
}

// Only the latest run and still-active website evidence. Recheck the excerpt in
// context so a quote ending partway through a name or phone cannot evade masking.
export function dnaFacts(db: DB, lead: Lead, clean: (value: string) => string): Fact[] {
  const rows = db
    .prepare(
      `
    SELECT s.id,${proofColumns},json_extract(e.value,'$.quote') quote
    FROM dna_runs r JOIN dna_answers a ON a.run_id=r.id
    JOIN json_each(a.evidence_json) e
    JOIN dna_sources s ON s.project_id=r.project_id AND s.lead_id=r.lead_id
      AND s.id=json_extract(e.value,'$.source_id')
    WHERE r.project_id=? AND r.lead_id=? AND r.id=(
      SELECT MAX(id) FROM dna_runs WHERE project_id=r.project_id AND lead_id=r.lead_id)
      AND a.found=1 AND a.question_key<>'tone' AND s.kind='website' AND s.superseded_at IS NULL
    ORDER BY a.id, e.key LIMIT 24`,
    )
    .all(lead.project_id, lead.id) as { id: number; text: string; quote: string; legacy_html: Buffer | null }[];
  const facts: Fact[] = [];
  for (const row of rows.map(proofSource)) {
    if (typeof row.quote !== 'string' || !quoteMatchesSource(row.quote, row.text)) continue;
    const quote = clean(row.quote.replace(/\s+/g, ' ').trim());
    if (!quote || !clean(row.text.replace(/\s+/g, ' ')).includes(quote)) continue;
    if (facts.some((f) => f.source === 'DNA #' + row.id)) continue;
    facts.push({ source: 'DNA #' + row.id, text: '“' + quote.slice(0, 300) + '”' });
    if (facts.length === 3) break;
  }
  return facts;
}

type ClosedTerms = Pick<
  Deal,
  | 'plan'
  | 'setup_fee'
  | 'monthly_value'
  | 'minimum_term_months'
  | 'currency'
  | 'lost_reason'
  | 'reason_code'
  | 'competitor_name'
>;

function callHistory(db: DB, lead: Lead, field: (value: string, max?: number) => string) {
  const ids = [lead.project_id, lead.id];
  const events = db
    .prepare(
      `SELECT to_status,created_at FROM lead_status_events
    WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 6`,
    )
    .all(...ids) as { to_status: string; created_at: string }[];
  const history: Fact[] = [];
  if (events.length)
    history.push({
      source: 'Stage history',
      text: events
        .reverse()
        .map((e) => stageLabel(e.to_status) + ' on ' + day(e.created_at))
        .join(' → '),
    });
  for (const [source, query] of [
    [
      'Emails sent',
      "SELECT count(*) n, min(created_at) first, max(created_at) last FROM email_messages WHERE project_id=? AND lead_id=? AND status='SENT'",
    ],
    [
      'Replies',
      "SELECT count(*) n, min(received_at) first, max(received_at) last FROM incoming_messages WHERE project_id=? AND lead_id=? AND notice NOT LIKE '%Delivery failure report%'",
    ],
  ] as const) {
    const { n, first, last } = db.prepare(query).get(...ids) as {
      n: number;
      first: string;
      last: string;
    };
    const dates = n
      ? ' on ' + day(first) + (day(first) !== day(last) ? ' to ' + day(last) : '')
      : '';
    history.push({ source, text: source + ' · ' + n + dates });
  }
  const last = db
    .prepare(
      `SELECT c.outcome,c.notes,c.created_at,s.result FROM call_logs c
    LEFT JOIN sales_calls s ON s.project_id=c.project_id AND s.lead_id=c.lead_id AND s.call_log_id=c.id
    WHERE c.project_id=? AND c.lead_id=? ORDER BY c.id DESC LIMIT 1`,
    )
    .get(...ids) as
    | { outcome: CallOutcome; notes: string; created_at: string; result: SalesCallResult | null }
    | undefined;
  const shareable = (value: string, max = 300) => field(omitPrivateText(value), max);
  if (last)
    history.push({
      source: 'Last call',
      text: [
        day(last.created_at),
        last.result ? salesCallResultLabels[last.result] : callOutcomeLabels[last.outcome],
        shareable(last.notes, 600),
      ]
        .filter(Boolean)
        .join(' · '),
    });
  const booked = db
    .prepare(
      `SELECT scheduled_at FROM sales_calls WHERE project_id=? AND lead_id=? AND status='SCHEDULED'`,
    )
    .pluck()
    .get(...ids);
  if (typeof booked === 'string' && Number.isFinite(Date.parse(booked)))
    history.push({
      source: 'Booking',
      text:
        'Call booked for ' + new Date(booked).toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    });
  const handoff = db
    .prepare('SELECT note FROM sales_handoffs WHERE project_id=? AND lead_id=?')
    .pluck()
    .get(...ids);
  const opportunities = db
    .prepare(
      `SELECT id, name, stage, expected_value, expected_currency, expected_close_date, confidence,
              sales_next_step, plan, setup_fee, monthly_value, minimum_term_months, currency,
              lost_reason, reason_code, competitor_name
       FROM opportunities
       WHERE project_id=? AND lead_id=?
       ORDER BY CASE WHEN stage='OPEN' THEN 0 ELSE 1 END, id ASC
       LIMIT 10`,
    )
    .all(...ids) as Array<
    ClosedTerms & {
      id: number;
      name: string;
      stage: 'OPEN' | 'WON' | 'LOST';
      expected_value: number | null;
      expected_currency: string | null;
      expected_close_date: string | null;
      confidence: DealConfidence | null;
      sales_next_step: string;
    }
  >;
  function closedTerms(outcome: Deal['outcome'], deal: ClosedTerms) {
    const reason = shareable(deal.reason_code ?? '', 120);
    const competitor = shareable(deal.competitor_name ?? '', 80);
    const currency = field(deal.currency, 10);
    return [
      stageLabel(outcome),
      shareable(deal.plan),
      deal.setup_fee !== null && 'Setup ' + deal.setup_fee + ' ' + currency,
      deal.monthly_value !== null && 'Monthly ' + deal.monthly_value + ' ' + currency,
      deal.minimum_term_months !== null && 'Minimum term ' + deal.minimum_term_months + ' months',
      reason && 'Reason ' + reason,
      competitor && 'Competitor ' + competitor,
      shareable(deal.lost_reason),
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const dealFields: Fact[] = [];
  if (opportunities.length) {
    for (const [index, opp] of opportunities.entries()) {
      const source = index === 0 ? 'Deal fields' : 'Deal #' + opp.id;
      if (opp.stage === 'OPEN') {
        const oppStep = shareable(opp.sales_next_step, 200);
        const text = [
          'Open',
          shareable(opp.name, 120),
          opp.expected_value !== null &&
            'Expected ' +
              opp.expected_value +
              (opp.expected_currency ? ' ' + field(opp.expected_currency, 10) : '') +
              '/mo',
          opp.expected_close_date && 'Close ' + day(opp.expected_close_date),
          opp.confidence && 'Confidence ' + dealConfidenceLabels[opp.confidence],
          oppStep && 'Next step ' + oppStep,
        ]
          .filter(Boolean)
          .join(' · ');
        dealFields.push({ source, text: text || 'Open deal.' });
      } else {
        dealFields.push({ source, text: closedTerms(opp.stage, opp) });
      }
    }
  } else {
    const deal = db
      .prepare(
        `SELECT outcome,plan,setup_fee,monthly_value,minimum_term_months,currency,lost_reason,reason_code,competitor_name
      FROM deals WHERE project_id=? AND lead_id=?`,
      )
      .get(...ids) as Deal | undefined;
    dealFields.push({
      source: 'Deal fields',
      text: deal ? closedTerms(deal.outcome, deal) : 'No deal recorded.',
    });
  }
  if ('sales_next_step' in lead && typeof lead.sales_next_step === 'string') {
    const step = shareable(lead.sales_next_step, 200);
    if (step) dealFields.push({ source: 'Sales next step', text: step });
  }
  return {
    'What happened so far': history,
    'Hand-off': [
      {
        source: 'Hand-off',
        text:
          typeof handoff === 'string'
            ? shareable(handoff, 600) || 'No shareable note.'
            : 'No hand-off recorded.',
      },
    ],
    Deal: dealFields,
  };
}

function timing(db: DB, lead: Lead, field: (value: string) => string, now: number) {
  const ids = [lead.project_id, lead.id];
  const signals = db
    .prepare(
      `SELECT id,title,COALESCE(posted_at,captured_at) at FROM signals
    WHERE project_id=? AND lead_id=? AND status='ACCEPTED' AND workflow_status<>'DISMISSED'
    ORDER BY at DESC LIMIT 3`,
    )
    .all(...ids) as { id: number; title: string; at: string }[];
  const changes = db
    .prepare(
      `SELECT id,quote,detected_at FROM company_changes
    WHERE project_id=? AND lead_id=? AND kind='PAGE' AND quote<>'' ORDER BY detected_at DESC LIMIT 3`,
    )
    .all(...ids) as { id: number; quote: string; detected_at: string }[];
  const facts: Fact[] = [];
  if (lead.came_to_us_at) {
    const age = now - Date.parse(lead.came_to_us_at);
    if (age >= 0 && age <= 30 * 86400000)
      facts.push({
        source: 'Inquiry date',
        text: 'Received an inquiry on ' + day(lead.came_to_us_at),
      });
  }
  for (const s of signals)
    facts.push({ source: 'Signal #' + s.id, text: day(s.at) + ' · ' + field(s.title) });
  for (const c of changes)
    facts.push({
      source: 'Website change #' + c.id,
      text: day(c.detected_at) + ' · “' + field(c.quote) + '”',
    });
  if (!facts.length)
    facts.push({
      source: 'Company activity',
      text: 'No accepted signal, quoted website change or inquiry in the last 30 days to point to.',
    });
  return facts;
}

export function companySources(
  db: DB,
  project: Project,
  user: User,
  id: number,
  kind: BriefKind,
  now: number,
) {
  if (kind === 'why-now' && user.role === 'sales')
    throw new HttpError(403, 'Only a BDA or Manager can ask why to contact a company.');
  const lead = getInternalLead(db, project, id);
  if (lead.archived_at) throw new HttpError(409, 'This company is archived.');
  const company = safeCompany(db, project, user, lead, true);
  if (kind === 'why-now' && !whyNowStages.includes(company.stage))
    throw new HttpError(409, 'Choose a New, Assigned or Qualified company.');
  const { clean } = privacy(db, lead);
  const field = (value: string, max = 300) => clip(clean(value).replace(/\s+/g, ' ').trim(), max);
  const dna = dnaFacts(db, lead, clean);
  const verifiedQuotes = new Map(dna.map(({ source, text }) => [source, text]));
  const fit: Fact[] = [];
  const gaps: Fact[] = [];
  const check = company.check;
  if (check?.current) {
    const rules = ruleFacts(check.rules, lead.latest_run_id, field);
    fit.push(...rules.fit);
    gaps.push(...rules.gaps);
    for (const [source, quote] of rules.quotes) verifiedQuotes.set(source, quote);
    if (check.score !== null)
      fit.push({ source: 'Check score', text: 'Fit score ' + check.score + '/100' });
  } else
    gaps.push({
      source: 'Qualification',
      text: check ? 'The check is out of date.' : 'No check recorded.',
    });
  if (!fit.length)
    fit.push({ source: 'Qualification', text: 'No current rule match with a verified quote.' });
  // Read the explicit buying role when available. A management title alone
  // does not establish that this person makes the decision.
  const hasBuyingRole = db
    .prepare("SELECT 1 FROM pragma_table_info('lead_contacts') WHERE name='buying_role'")
    .get();
  const decisionMaker = hasBuyingRole
    ? db
        .prepare(
          "SELECT 1 FROM lead_contacts WHERE project_id=? AND lead_id=? AND lower(replace(buying_role,'_',' '))='decision maker'",
        )
        .get(project.id, id)
    : /^decision[- ]maker$/i.test(lead.contact_role.trim()) ||
      db
        .prepare(
          "SELECT 1 FROM lead_contacts WHERE project_id=? AND lead_id=? AND lower(replace(role,'-',' '))='decision maker'",
        )
        .get(project.id, id);
  if (!decisionMaker) gaps.push({ source: 'Contact roles', text: 'No confirmed decision maker.' });
  if (!gaps.length) gaps.push({ source: 'Qualification', text: 'No unresolved rules recorded.' });
  const intro = [
    {
      source: 'Company record',
      text: field(company.name, 160) + ' · ' + stageLabel(company.stage),
    },
    ...dna,
  ];
  const sections: Record<string, Fact[]> =
    kind === 'prepare-call'
      ? {
          'Who they are': intro,
          Qualification: fit,
          ...callHistory(db, lead, field),
          'Open questions': gaps,
        }
      : {
          'Why it fits': [...intro, ...fit],
          'Why now': timing(db, lead, field, now),
          'What is missing': gaps,
          'Next step': [{ source: 'Company flow', text: field(company.next_step) }],
        };
  return {
    sections,
    verifiedQuotes,
    field,
    link: { view: 'leads' as const, company_id: id, company_created_at: lead.created_at },
  };
}
