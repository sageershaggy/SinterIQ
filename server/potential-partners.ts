import type { DB } from './database';

// Match the rule itself, never a mention in the model's explanation or a source.
// A competitor label must end or introduce a definition, e.g. "Direct competitor: ...".
const ruleIntro = /^(?:exclude (?:if )?)?(?:(?:the )?(?:company|business|companies|businesses)(?: itself| that| which)? )?/i;
const competitorLabel = /^(?:(?:is|are) )?(?:a |our )?(?:direct )?competitors?(?:$|\.(?: |$)| *[:(–—]| - | of (?:the client|ours|us|our (?:company|business))\b)/i;
const sameServices = /^(?:sells?|offers?|provides?) (?:the )?(?:same(?:(?: or | *\/ *)similar)?|similar) services\b/i;

export function competitorOnly(result: unknown, evidence: unknown): boolean {
  if (!result || typeof result !== 'object' || !('exclusions' in result) ||
      !Array.isArray(result.exclusions) || !Array.isArray(evidence)) return false;
  // Same source kinds as validateQualification. A capture or health check alone is insufficient.
  const sources = new Set(evidence.filter((item) =>
    typeof item?.id === 'string' && item.id.trim() &&
    ['website', 'provided_list', 'job_posting'].includes(item.kind),
  ).map((item) => item.id));
  let supported = false;
  for (const rule of result.exclusions) {
    if (rule?.outcome !== 'MATCH') continue;
    if (typeof rule.criterion !== 'string') return false;
    const text = rule.criterion.trim().replace(/\s+/g, ' ').replace(ruleIntro, '');
    if (!competitorLabel.test(text) && !sameServices.test(text)) return false;
    if (Array.isArray(rule.source_ids) && rule.source_ids.some((id: unknown) => sources.has(id)))
      supported = true;
  }
  return supported;
}

// The cache describes a run. Only a current rejection can display it. A person who agrees
// with the exclusion keeps the marker, while qualifying or requesting review clears it.
export const potentialPartnerSql = `(l.partner_run_id IS NOT NULL
  AND l.partner_run_id IS l.latest_run_id AND l.status IN ('NOT_A_TARGET','DISQUALIFIED')
  AND l.score IS 0 AND l.qualified_revision IS l.revision
  AND EXISTS (SELECT 1 FROM projects pp WHERE pp.id=l.project_id
    AND pp.active_version=l.training_version AND pp.revision=pp.trained_revision))`;

/** Read each candidate once, including archived companies. Never rewrite a check or review. */
export function backfillPotentialPartners(db: DB) {
  db.transaction(() => {
    const key = 'potential_partners_v1';
    if (db.prepare('SELECT 1 FROM meta WHERE key=?').get(key)) return;
    const rows = db.prepare(`SELECT l.project_id,l.id,l.latest_run_id,r.result_json,r.evidence_json
      FROM leads l JOIN qualification_runs r ON r.project_id=l.project_id
        AND r.lead_id=l.id AND r.id=l.latest_run_id WHERE l.score=0`);
    const matches: number[][] = [];
    for (const row of rows.iterate() as Iterable<{
      project_id: number; id: number; latest_run_id: number; result_json: string; evidence_json: string;
    }>) {
      try {
        const result = JSON.parse(row.result_json);
        if (result?.decision === 'NOT_A_TARGET' && competitorOnly(result, JSON.parse(row.evidence_json)))
          matches.push([row.latest_run_id, row.project_id, row.id]);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    const mark = db.prepare('UPDATE leads SET partner_run_id=? WHERE project_id=? AND id=?');
    for (const match of matches) mark.run(...match);
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(key, '1');
  }).immediate();
}
