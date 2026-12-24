/**
 * Read-only audit report of companies whose filled country was replaced by research.
 *
 *   node scripts/country-report.mjs <database> [--out <file>]
 *
 * Opens the SQLite database strictly read-only and never modifies it.
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { provesCompanyLocation, sameCountry } from '../server/country-proof.mjs';

const USAGE = 'Usage: node scripts/country-report.mjs <database> [--out <file>]';

const same = (a, b) =>
  String(a ?? '')
    .trim()
    .toLowerCase() ===
  String(b ?? '')
    .trim()
    .toLowerCase();

function parseArgs(argv) {
  let dbPath = '';
  let outPath = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out') {
      const next = argv[++i];
      if (!next || next.startsWith('-') || outPath) throw new Error(USAGE);
      outPath = next;
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length);
      if (!value || outPath) throw new Error(USAGE);
      outPath = value;
    } else if (arg.startsWith('-')) {
      throw new Error(USAGE);
    } else if (!dbPath) {
      dbPath = arg;
    } else {
      throw new Error(USAGE);
    }
  }
  if (!dbPath) throw new Error(USAGE);
  return { dbPath, outPath };
}

/**
 * Inspects stored `lead_field_history` and `audit_events` (with fallback quote lookup in
 * `lead_research_citations` and `qualification_runs`) to list companies whose non-empty
 * country was replaced by research.
 */
export function collectCountryReport(db) {
  const hasTable = (name) =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));

  const leadsById = new Map();
  const leadsByProjectName = new Map();
  if (hasTable('leads')) {
    const rows = db
      .prepare('SELECT id, project_id, name, country FROM leads ORDER BY id ASC')
      .all();
    for (const row of rows) {
      leadsById.set(`${row.project_id}:${row.id}`, row);
      const nameKey = `${row.project_id}:${String(row.name ?? '').trim()}`;
      if (!leadsByProjectName.has(nameKey)) leadsByProjectName.set(nameKey, []);
      leadsByProjectName.get(nameKey).push(row);
    }
  }

  // Read one company at a time: a whole table of saved checks can be hundreds of megabytes.
  const citations = hasTable('lead_research_citations')
    ? db.prepare(
        "SELECT value, evidence FROM lead_research_citations WHERE project_id=? AND lead_id=? AND field='country' ORDER BY id DESC",
      )
    : null;
  const citedFor = (projectId, leadId) => (citations ? citations.all(projectId, leadId) : []);
  const runs = hasTable('qualification_runs')
    ? db.prepare(
        'SELECT result_json FROM qualification_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC',
      )
    : null;
  const conflictsFor = (projectId, leadId) => {
    const found = [];
    for (const row of runs ? runs.iterate(projectId, leadId) : []) {
      try {
        const list = JSON.parse(String(row.result_json ?? '{}'))?.conflicts;
        for (const item of Array.isArray(list) ? list : [])
          if (item?.field === 'country' && typeof item.quote === 'string') found.push(item);
      } catch {
        // An unreadable check has no quote to offer.
      }
    }
    return found;
  };

  const findQuote = (projectId, leadId, newValue, directQuote) => {
    const direct = String(directQuote ?? '').trim();
    if (direct) return direct;
    const cited = citedFor(projectId, leadId).find((c) => same(c.value, newValue));
    if (cited && String(cited.evidence ?? '').trim()) return String(cited.evidence).trim();
    const conflict = conflictsFor(projectId, leadId).find((c) => same(c.found_value, newValue));
    if (conflict && String(conflict.quote ?? '').trim()) return String(conflict.quote).trim();
    return '';
  };

  // Audit events: automatic replacements and manual edits/conflict resolutions.
  const auditEvents = hasTable('audit_events')
    ? db
        .prepare(
          `SELECT id, project_id, action, detail, created_at FROM audit_events
           WHERE action IN ('lead.research_applied','lead.researched','lead.conflict_resolved','lead.updated')
           ORDER BY id ASC`,
        )
        .all()
    : [];

  const manualResolutions = [];
  const manualUpdatesByProject = new Map();
  for (const ev of auditEvents) {
    if (ev.action === 'lead.conflict_resolved') {
      const m =
        /^([\s\S]+): Country changed from "([^"]*)" to "([^"]*)", as the company website states \(([^)]*)\)\.$/.exec(
          String(ev.detail ?? ''),
        );
      if (m) {
        manualResolutions.push({
          id: ev.id,
          project_id: ev.project_id,
          lead_name: m[1],
          old_value: m[2],
          new_value: m[3],
          created_at: ev.created_at,
        });
      }
    } else if (ev.action === 'lead.updated') {
      if (!manualUpdatesByProject.has(ev.project_id)) manualUpdatesByProject.set(ev.project_id, []);
      manualUpdatesByProject.get(ev.project_id).push(ev);
    }
  }

  const isManualResolutionRow = (projectId, leadName, row) =>
    manualResolutions.some(
      (res) =>
        res.project_id === projectId &&
        res.lead_name === leadName &&
        same(res.old_value, row.previous_value) &&
        same(res.new_value, row.new_value) &&
        res.created_at === row.changed_at,
    );

  const historyByLead = new Map();
  if (hasTable('lead_field_history')) {
    const rows = db
      .prepare(
        `SELECT id, project_id, lead_id, previous_value, new_value, origin, evidence, changed_at
         FROM lead_field_history
         WHERE field = 'country'
         ORDER BY project_id ASC, lead_id ASC, id ASC`,
      )
      .all();
    for (const row of rows) {
      const key = `${row.project_id}:${row.lead_id}`;
      if (!historyByLead.has(key)) historyByLead.set(key, []);
      historyByLead.get(key).push(row);
    }

    // Also index historical imported names so renamed leads can still match legacy audit lines.
    const nameRows = db
      .prepare(
        `SELECT project_id, lead_id, previous_value, new_value
         FROM lead_field_history
         WHERE field = 'name'`,
      )
      .all();
    for (const row of nameRows) {
      const lead = leadsById.get(`${row.project_id}:${row.lead_id}`);
      if (!lead) continue;
      for (const candidate of [row.previous_value, row.new_value]) {
        const trimmed = String(candidate ?? '').trim();
        if (!trimmed) continue;
        const nameKey = `${row.project_id}:${trimmed}`;
        if (!leadsByProjectName.has(nameKey)) leadsByProjectName.set(nameKey, []);
        const list = leadsByProjectName.get(nameKey);
        if (!list.some((item) => item.id === lead.id)) list.push(lead);
      }
    }
  }

  const resultsByKey = new Map();

  // 1. Primary source: lead_field_history
  for (const [key, rows] of historyByLead.entries()) {
    const lead = leadsById.get(key);
    const leadName = lead ? String(lead.name ?? '') : '';
    const replacements = rows.filter(
      (r) =>
        r.origin === 'research' &&
        String(r.previous_value ?? '').trim() !== '' &&
        !same(r.previous_value, r.new_value) &&
        !sameCountry(r.previous_value, r.new_value) &&
        !(leadName && isManualResolutionRow(r.project_id, leadName, r)),
    );
    if (!replacements.length) continue;

    const lastRep = replacements[replacements.length - 1];
    // Walk back contiguous research replacements to recover the pre-research filled value.
    let oldVal = String(lastRep.previous_value);
    let lastIdx = rows.indexOf(lastRep);
    while (lastIdx > 0) {
      const prev = rows[lastIdx - 1];
      if (
        prev.origin === 'research' &&
        String(prev.previous_value ?? '').trim() !== '' &&
        same(prev.new_value, oldVal) &&
        !(leadName && isManualResolutionRow(prev.project_id, leadName, prev))
      ) {
        oldVal = String(prev.previous_value);
        lastIdx--;
      } else {
        break;
      }
    }

    const newVal = String(lastRep.new_value);
    if (same(oldVal, newVal) || sameCountry(oldVal, newVal)) continue;
    const quote = findQuote(lastRep.project_id, lastRep.lead_id, newVal, lastRep.evidence);
    const passes = Boolean(quote) && provesCompanyLocation('country', newVal, quote);

    const laterRows = rows.filter((r) => r.id > lastRep.id);
    const editedInHistory = laterRows.some(
      (r) =>
        r.origin === 'person' ||
        (leadName && r.origin === 'research' && isManualResolutionRow(r.project_id, leadName, r)),
    );
    const editedOutsideHistory =
      !editedInHistory &&
      !laterRows.length &&
      Boolean(lead) &&
      !same(lead.country, newVal) &&
      (manualUpdatesByProject.get(lastRep.project_id) ?? []).some(
        (ev) =>
          ev.created_at >= lastRep.changed_at && String(ev.detail ?? '').startsWith(leadName + '.'),
      );

    resultsByKey.set(key, {
      lead_id: Number(lastRep.lead_id),
      old: oldVal,
      new: newVal,
      passes_new_rule: passes,
      person_edited_later: editedInHistory || editedOutsideHistory,
    });
  }

  // 2. Fallback source: audit_events (when lead_field_history has no replacement entry for that lead)
  for (const ev of auditEvents) {
    if (ev.action !== 'lead.research_applied' && ev.action !== 'lead.researched') continue;
    const detail = String(ev.detail ?? '');
    let leadName = '';
    let oldVal = '';
    let newVal = '';

    if (ev.action === 'lead.research_applied') {
      const m =
        /^([\s\S]+): Country changed from "([^"]*)" to "([^"]*)", as the company website states \(([^)]*)\); the imported value was replaced by the qualification\.$/.exec(
          detail,
        );
      if (!m) continue;
      leadName = m[1];
      oldVal = m[2];
      newVal = m[3];
    } else {
      const m =
        /^Filled [^\n]+ for ([\s\S]+) from (\S+)\. Imported value replaced: ([\s\S]+)\.$/.exec(
          detail,
        );
      if (!m) continue;
      const cm = /\bcountry \(was "([^"]+)"\)/i.exec(m[3]);
      if (!cm) continue;
      leadName = m[1];
      oldVal = cm[1];
    }

    if (!oldVal.trim()) continue;
    const candidates = leadsByProjectName.get(`${ev.project_id}:${leadName.trim()}`) ?? [];
    if (candidates.length !== 1) continue;
    const lead = candidates[0];
    const key = `${ev.project_id}:${lead.id}`;
    if (
      (historyByLead.get(key) ?? []).some((r) => r.origin === 'research' && r.previous_value.trim())
    )
      continue;

    if (!newVal) {
      const cited = citedFor(ev.project_id, lead.id)[0];
      newVal = cited ? String(cited.value) : String(lead.country ?? '');
    }
    if (!newVal.trim() || same(oldVal, newVal) || sameCountry(oldVal, newVal)) continue;

    const quote = findQuote(ev.project_id, lead.id, newVal, '');
    const passes = Boolean(quote) && provesCompanyLocation('country', newVal, quote);
    const historyRows = historyByLead.get(key) ?? [];
    const editedInHistory = historyRows.some(
      (r) => r.origin === 'person' && r.changed_at >= ev.created_at,
    );
    const editedInAudit =
      !same(lead.country, newVal) &&
      (manualResolutions.some(
        (res) => res.project_id === ev.project_id && res.lead_name === leadName && res.id > ev.id,
      ) ||
        (manualUpdatesByProject.get(ev.project_id) ?? []).some(
          (u) => u.id > ev.id && String(u.detail ?? '').startsWith(leadName + '.'),
        ));

    const previousEntry = resultsByKey.get(key);
    resultsByKey.set(key, {
      lead_id: Number(lead.id),
      old: previousEntry ? previousEntry.old : oldVal,
      new: newVal,
      passes_new_rule: passes,
      person_edited_later: editedInHistory || editedInAudit,
    });
  }

  const rows = [...resultsByKey.values()].sort((a, b) => a.lead_id - b.lead_id);
  const totals = {
    replaced: rows.length,
    passes_new_rule: rows.filter((r) => r.passes_new_rule).length,
    fails_new_rule: rows.filter((r) => !r.passes_new_rule).length,
    person_edited_later: rows.filter((r) => r.person_edited_later).length,
    needs_attention: rows.filter((r) => !r.passes_new_rule && !r.person_edited_later).length,
  };
  return { rows, totals };
}

export function formatCountryReport({ rows, totals }) {
  const lines = ['lead_id\told\tnew\tpasses_new_rule\tperson_edited_later'];
  for (const row of rows) {
    lines.push(
      [
        row.lead_id,
        row.old,
        row.new,
        row.passes_new_rule ? 'yes' : 'no',
        row.person_edited_later ? 'yes' : 'no',
      ].join('\t'),
    );
  }
  lines.push(
    `Totals: replaced=${totals.replaced}, passes_new_rule=${totals.passes_new_rule}, fails_new_rule=${totals.fails_new_rule}, person_edited_later=${totals.person_edited_later}, needs_attention=${totals.needs_attention}`,
  );
  return lines.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let db;
  try {
    const { dbPath, outPath } = parseArgs(process.argv.slice(2));
    db = new Database(path.resolve(dbPath), { readonly: true, fileMustExist: true });
    const report = collectCountryReport(db);
    process.stdout.write(formatCountryReport(report));
    if (outPath) {
      const body =
        report.rows.map((row) => String(row.lead_id)).join('\n') + (report.rows.length ? '\n' : '');
      fs.writeFileSync(path.resolve(outPath), body, 'utf8');
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : USAGE);
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
