import type { DB } from './database';
import { contactRedactListForLead, scrubContactDetails } from './dna-sources';
import { leadFieldHistory } from './field-history';
import { stageOpen } from './gate';
import { currentStage } from './stages';
import { storedListData } from './import';
import type { CompanyDnaSections, CompanyDnaSummary, DnaFact } from '../shared/dna';
import type { FieldChange, TrackedField } from '../shared/field-history';
import { roleCategoryLabels, rolesSought } from '../shared/research';
import type { Evidence, Lead, Project, Qualification, ServiceFit, TrainingSnapshot } from '../shared/types';

const FIELD_LABELS: Record<string, string> = {
  name: 'Company name',
  website: 'Website',
  industry: 'Industry',
  country: 'Country',
  city: 'City',
  employee_count: 'Company size',
};

function validIsoDate(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return '';
  return Number.isNaN(Date.parse(trimmed)) ? '' : trimmed;
}

function safePublicUrl(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function isValidChangeRow(row: {
  summary?: string;
  text?: string;
  source_url?: string;
  detected_at?: string;
}): boolean {
  const text = (row.summary ?? row.text ?? '').trim();
  return Boolean(text && validIsoDate(row.detected_at));
}

function evidenceByIdMap(evidence: Evidence[]): Map<string, Evidence> {
  return new Map(evidence.map((item) => [item.id, item]));
}

function firstCitedEvidence(
  sourceIds: string[] | undefined,
  byId: Map<string, Evidence>,
): Evidence | undefined {
  if (!sourceIds?.length) return undefined;
  for (const id of sourceIds) {
    const found = byId.get(id);
    if (found) return found;
  }
  return undefined;
}

function evidenceSourceLabel(ev: Evidence | undefined, fallback: string): string {
  if (!ev) return fallback;
  if (ev.kind === 'provided_list') return 'Your lead list';
  return ev.title.trim() || fallback;
}

function projectTrainingRubric(db: DB, project: Project) {
  if (project.active_version) {
    const row = db
      .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
      .get(project.id, project.active_version) as { snapshot_json: string } | undefined;
    if (row) {
      try {
        const snap = JSON.parse(row.snapshot_json) as TrainingSnapshot;
        if (snap?.rubric) return snap.rubric;
      } catch {
        // Fall back to project.rubric below.
      }
    }
  }
  return project.rubric;
}

/**
 * Builds the structured 5-section Company DNA view purely from stored data (no AI call, no
 * network, no database write). Every returned fact carries a non-empty source_label and a valid
 * ISO date, and contact emails and phone numbers are never included at any stage.
 */
export function buildDna(
  db: DB,
  project: Project,
  lead: Lead,
  nowMs = Date.now(),
): CompanyDnaSummary {
  const stage = lead.stage ?? currentStage(db, project.id, lead.id);
  const ready = stageOpen(stage);

  // Read unredacted contact email/phone strictly to build the scrubbing list so locked values
  // cannot slip through quoted evidence, signals, or run summaries. Never returned.
  const rawContact = db
    .prepare(
      'SELECT contact_name, contact_role, contact_email, contact_phone FROM leads WHERE id=? AND project_id=?',
    )
    .get(lead.id, project.id) as
    | {
        contact_name: string;
        contact_role: string;
        contact_email: string;
        contact_phone: string;
      }
    | undefined;
  const redact = contactRedactListForLead(db, project.id, {
    id: lead.id,
    contact_email: rawContact?.contact_email ?? lead.contact_email,
    contact_phone: rawContact?.contact_phone ?? lead.contact_phone,
  });

  const pushFact = (
    target: DnaFact[],
    candidate: {
      text: string;
      source_label: string;
      source_url?: string;
      date: string;
      quote?: string;
      stale?: boolean;
    },
  ) => {
    const text = scrubContactDetails(candidate.text, redact).replace(/\s+/g, ' ').trim();
    const source_label = candidate.source_label.replace(/\s+/g, ' ').trim();
    const date = validIsoDate(candidate.date);
    if (!text || !source_label || !date) return;
    const source_url = safePublicUrl(candidate.source_url);
    const quote = candidate.quote
      ? scrubContactDetails(candidate.quote, redact).replace(/\s+/g, ' ').trim()
      : '';
    const fact: DnaFact = {
      text,
      source_label,
      source_url,
      date,
      ...(quote ? { quote } : {}),
      ...(candidate.stale ? { stale: true } : {}),
    };
    target.push(fact);
  };

  const facts: CompanyDnaSections = {
    who_they_are: [],
    how_they_sell: [],
    what_is_weak: [],
    what_changed: [],
    what_to_offer: [],
  };

  // Load field history and research citations scoped to (project.id, lead.id).
  const history = leadFieldHistory(db, project.id, lead.id);
  const citations = db
    .prepare(
      `SELECT field, value, evidence, source_url, created_at
       FROM lead_research_citations
       WHERE project_id=? AND lead_id=?
       ORDER BY id DESC LIMIT 100`,
    )
    .all(project.id, lead.id) as Array<{
    field: string;
    value: string;
    evidence: string;
    source_url: string;
    created_at: string;
  }>;

  const latestHistoryFor = (field: TrackedField): FieldChange | undefined =>
    history.find((item) => item.field === field);
  const latestCitationFor = (field: string, value: string) =>
    citations.find((item) => item.field === field && item.value.trim() === value.trim());

  const provenanceFor = (field: TrackedField, value: string, fallbackUrl = '') => {
    const row = latestHistoryFor(field);
    const citation = latestCitationFor(field, value);
    if (row) {
      if (row.origin === 'research') {
        return {
          source_label: 'Verified by research',
          source_url: row.source_url || citation?.source_url || fallbackUrl,
          date: row.changed_at,
          quote: row.evidence || citation?.evidence || undefined,
        };
      }
      if (row.origin === 'person') {
        return {
          source_label: row.changed_by ? 'Entered by ' + row.changed_by : 'Entered by team',
          source_url: fallbackUrl,
          date: row.changed_at,
        };
      }
      return {
        source_label: 'From your list',
        source_url: fallbackUrl,
        date: row.changed_at,
      };
    }
    if (citation) {
      return {
        source_label: 'Verified by research',
        source_url: citation.source_url || fallbackUrl,
        date: citation.created_at,
        quote: citation.evidence || undefined,
      };
    }
    return {
      source_label: lead.created_via === 'import' ? 'From your list' : 'Lead record',
      source_url: fallbackUrl,
      date: lead.created_at,
    };
  };

  // --- 1. Who they are ---
  if (lead.industry?.trim()) {
    const prov = provenanceFor('industry', lead.industry);
    pushFact(facts.who_they_are, {
      text: `Industry: ${lead.industry.trim()}`,
      ...prov,
    });
  }

  const city = lead.city?.trim() || '';
  const country = lead.country?.trim() || '';
  const location = [city, country].filter(Boolean).join(', ');
  if (location) {
    const cityProv = city ? provenanceFor('city', city) : null;
    const countryProv = country ? provenanceFor('country', country) : null;
    // Prefer a researched provenance if present; otherwise the newest recorded change.
    const chosen =
      cityProv?.source_label === 'Verified by research'
        ? cityProv
        : countryProv?.source_label === 'Verified by research'
          ? countryProv
          : cityProv && countryProv
            ? cityProv.date >= countryProv.date
              ? cityProv
              : countryProv
            : (cityProv ?? countryProv)!;
    pushFact(facts.who_they_are, {
      text: `Location: ${location}`,
      ...chosen,
    });
  }

  if (lead.employee_count?.trim()) {
    const prov = provenanceFor('employee_count', lead.employee_count);
    pushFact(facts.who_they_are, {
      text: `Company size: ${lead.employee_count.trim()}`,
      ...prov,
    });
  }

  if (lead.website?.trim()) {
    const prov = provenanceFor('website', lead.website, lead.website);
    pushFact(facts.who_they_are, {
      text: `Website: ${lead.website.trim()}`,
      ...prov,
    });
  }

  const listData = storedListData(lead.list_data);
  for (const [key, value] of Object.entries(listData)) {
    const cleanKey = key.trim();
    const cleanVal = String(value ?? '').trim();
    if (!cleanKey || !cleanVal) continue;
    pushFact(facts.who_they_are, {
      text: `${cleanKey}: ${cleanVal}`,
      source_label: 'Your lead list',
      source_url: '',
      date: lead.created_at,
    });
  }

  // --- Latest qualification run (scoped to project + lead) ---
  const runRow = lead.latest_run_id
    ? (db
        .prepare(
          `SELECT id, training_version, result_json, evidence_json, created_at, created_by
           FROM qualification_runs
           WHERE id=? AND project_id=? AND lead_id=?`,
        )
        .get(lead.latest_run_id, project.id, lead.id) as
        | {
            id: number;
            training_version: number;
            result_json: string;
            evidence_json: string;
            created_at: string;
            created_by: string;
          }
        | undefined)
    : undefined;

  let runResult: Qualification | null = null;
  let runEvidence: Evidence[] = [];
  if (runRow) {
    try {
      runResult = JSON.parse(runRow.result_json) as Qualification;
    } catch {
      runResult = null;
    }
    try {
      const parsed = JSON.parse(runRow.evidence_json);
      runEvidence = Array.isArray(parsed) ? (parsed as Evidence[]) : [];
    } catch {
      runEvidence = [];
    }
  }

  const isStale = Boolean(runRow && runResult && lead.stale);
  const runLabel = runRow ? `Qualification run #${runRow.id}` : '';
  const evMap = evidenceByIdMap(runEvidence);

  // --- 2. How they sell ---
  if (runRow && runResult) {
    for (const item of runResult.criteria ?? []) {
      if (item.outcome !== 'MATCH') continue;
      const ev = firstCitedEvidence(item.source_ids, evMap);
      const detail = item.evidence?.trim()
        ? `${item.criterion.trim()} — ${item.evidence.trim()}`
        : item.criterion.trim();
      pushFact(facts.how_they_sell, {
        text: detail,
        source_label: evidenceSourceLabel(ev, runLabel),
        source_url: ev?.url || '',
        date: ev?.captured_at || runRow.created_at,
        quote: item.evidence?.trim() || undefined,
        stale: isStale,
      });
    }

    const rubric = projectTrainingRubric(db, project);
    const sought = rolesSought([rubric.summary || '', ...(rubric.criteria ?? [])]);
    const soughtNames = [
      ...sought.phrases,
      ...sought.categories
        .filter((cat) => !sought.phrases.some((p) => p.includes(cat.slice(0, 6))))
        .map((cat) => roleCategoryLabels[cat].toLowerCase()),
    ];
    if (soughtNames.length > 0) {
      pushFact(facts.how_they_sell, {
        text: `Roles sought: ${soughtNames.join(', ')}`,
        source_label: `Training v${runRow.training_version}`,
        source_url: '',
        date: runRow.created_at,
        stale: isStale,
      });
    }
  }

  // Accepted signals linked to this lead (scoped to project + lead)
  const acceptedSignals = db
    .prepare(
      `SELECT id, source, url, title, posted_at, captured_at, quote
       FROM signals
       WHERE project_id=? AND lead_id=? AND status='ACCEPTED'
       ORDER BY COALESCE(posted_at, captured_at) DESC, id DESC
       LIMIT 10`,
    )
    .all(project.id, lead.id) as Array<{
    id: number;
    source: string;
    url: string;
    title: string;
    posted_at: string | null;
    captured_at: string;
    quote: string;
  }>;
  for (const sig of acceptedSignals) {
    const text = sig.quote?.trim()
      ? `${sig.title.trim()} — ${sig.quote.trim()}`
      : sig.title.trim();
    pushFact(facts.how_they_sell, {
      text,
      source_label: sig.title.trim() || `Signal (${sig.source})`,
      source_url: sig.url,
      date: validIsoDate(sig.posted_at) || sig.captured_at,
      quote: sig.quote?.trim() || undefined,
    });
  }

  // --- 3. What is weak ---
  if (runRow && runResult) {
    for (const blocker of runResult.blockers ?? []) {
      pushFact(facts.what_is_weak, {
        text: blocker,
        source_label: runLabel,
        source_url: '',
        date: runRow.created_at,
        stale: isStale,
      });
    }
    for (const gap of runResult.gaps ?? []) {
      pushFact(facts.what_is_weak, {
        text: gap,
        source_label: runLabel,
        source_url: '',
        date: runRow.created_at,
        stale: isStale,
      });
    }
    for (const ev of runEvidence) {
      if (ev.kind !== 'site_health') continue;
      const observations = ev.content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      for (const line of observations) {
        pushFact(facts.what_is_weak, {
          text: line,
          source_label: ev.title.trim() || 'Website health',
          source_url: ev.url || '',
          date: ev.captured_at || runRow.created_at,
          quote: line,
          stale: isStale,
        });
      }
    }
  }

  // --- 4. What changed ---
  const hasCompanyChangesTable = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='company_changes'")
      .get(),
  );
  if (hasCompanyChangesTable) {
    try {
      const changeRows = db
        .prepare(
          `SELECT * FROM company_changes
           WHERE project_id=? AND lead_id=?
           ORDER BY detected_at DESC, id DESC LIMIT 4`,
        )
        .all(project.id, lead.id) as Array<{
        summary?: string;
        text?: string;
        source_label?: string;
        source_url?: string;
        detected_at?: string;
        quote?: string;
      }>;
      for (const row of changeRows) {
        if (!isValidChangeRow(row)) continue;
        pushFact(facts.what_changed, {
          text: String(row.summary ?? row.text ?? ''),
          source_label: (row.source_label || 'Company monitor').trim(),
          source_url: row.source_url || '',
          date: row.detected_at || '',
          quote: row.quote,
        });
      }
    } catch {
      // Fall through cleanly if schema differs.
    }
  }

  if (facts.what_changed.length === 0) {
    const cutoffIso = new Date(nowMs - 90 * 86_400_000).toISOString();
    const recentChanges = history
      .filter(
        (row) =>
          (row.origin === 'research' || row.origin === 'person') && row.changed_at >= cutoffIso,
      )
      .slice(0, 10);
    for (const row of recentChanges) {
      const label = FIELD_LABELS[row.field] || row.field;
      const text = row.previous_value
        ? `${label} changed from “${row.previous_value}” to “${row.new_value}”`
        : `${label} set to “${row.new_value}”`;
      pushFact(facts.what_changed, {
        text,
        source_label:
          row.origin === 'research'
            ? 'Verified by research'
            : row.changed_by
              ? 'Entered by ' + row.changed_by
              : 'Updated by team',
        source_url: row.source_url || '',
        date: row.changed_at,
        quote: row.evidence || undefined,
      });
    }
  }

  // --- 5. What to offer ---
  if (runRow && runResult) {
    if (runResult.opportunity?.summary?.trim()) {
      const ev = firstCitedEvidence(runResult.opportunity.source_ids, evMap);
      pushFact(facts.what_to_offer, {
        text: runResult.opportunity.summary,
        source_label: evidenceSourceLabel(ev, runLabel),
        source_url: ev?.url || '',
        date: ev?.captured_at || runRow.created_at,
        stale: isStale,
      });
    }

    const fitOrder: Record<ServiceFit['fit'], number> = { GOOD: 0, POSSIBLE: 1, NONE: 2 };
    const serviceFits = [...(runResult.service_fit ?? [])]
      .filter((item) => item.fit === 'GOOD' || item.fit === 'POSSIBLE')
      .sort((a, b) => fitOrder[a.fit] - fitOrder[b.fit]);
    for (const item of serviceFits) {
      const ev = firstCitedEvidence(item.source_ids, evMap);
      const level = item.fit === 'GOOD' ? 'Good fit' : 'Possible fit';
      const text = item.reason?.trim()
        ? `${item.category.trim()} (${level}) — ${item.reason.trim()}`
        : `${item.category.trim()} (${level})`;
      pushFact(facts.what_to_offer, {
        text,
        source_label: evidenceSourceLabel(ev, runLabel),
        source_url: ev?.url || '',
        date: ev?.captured_at || runRow.created_at,
        quote: item.reason?.trim() || undefined,
        stale: isStale,
      });
    }

    if (runResult.outreach?.why_qualified?.trim()) {
      pushFact(facts.what_to_offer, {
        text: runResult.outreach.why_qualified,
        source_label: runLabel,
        source_url: '',
        date: runRow.created_at,
        stale: isStale,
      });
    }

    // Person to speak to: names and role ONLY (never email or phone), read against the live lead
    // record so erasing the contact immediately removes them from DNA.
    const liveContactName = (rawContact?.contact_name ?? lead.contact_name ?? '').trim();
    if (liveContactName) {
      const liveContactRole = (rawContact?.contact_role ?? lead.contact_role ?? '').trim();
      const runRole =
        runResult.outreach?.contact_name?.trim().toLowerCase() === liveContactName.toLowerCase()
          ? (runResult.outreach?.contact_role ?? '').trim()
          : '';
      const role = liveContactRole || runRole;
      const ev = firstCitedEvidence(runResult.outreach?.contact_source_ids, evMap);
      const citation = latestCitationFor('contact_name', liveContactName);
      pushFact(facts.what_to_offer, {
        text: role ? `Speak to ${liveContactName} (${role})` : `Speak to ${liveContactName}`,
        source_label: ev
          ? evidenceSourceLabel(ev, runLabel)
          : citation
            ? 'Verified by research'
            : runLabel,
        source_url: ev?.url || citation?.source_url || '',
        date: ev?.captured_at || citation?.created_at || runRow.created_at,
        quote: citation?.evidence || undefined,
        stale: isStale,
      });
    }
  }

  return {
    ready,
    score: lead.score ?? null,
    stale: isStale,
    facts,
  };
}
