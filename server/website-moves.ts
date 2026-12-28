import type { Express } from 'express';
import { z } from 'zod';
import type { Lead } from '../shared/types';
import { audit, now, websiteKey, type DB } from './database';
import { safeWebsiteUrl } from './enrich';
import { recordFieldChanges, researchMayReplace } from './field-history';
import { projectForWork } from './lead-query';
import { checkedUrl, type WebsitePage } from './network';
import { HttpError, leadSchema, positiveId } from './validation';
import { websiteDecision } from './website-decision';

type Company = Pick<Lead, 'id' | 'project_id' | 'website' | 'revision' | 'name'>;
type Move = { website: string; source_url: string; evidence: string };

// Two reviews can share both a timestamp and a status. Compare their append-only IDs too.
export function latestReviewId(db: DB, lead: Lead) {
  if (!lead.latest_run_id) return null;
  return db
    .prepare(
      `SELECT MAX(r.id) FROM reviews r JOIN qualification_runs q ON q.id=r.run_id
     WHERE q.project_id=? AND q.lead_id=? AND q.id=?`,
    )
    .pluck()
    .get(lead.project_id, lead.id, lead.latest_run_id) as number | null;
}

export function sameLeadVersion(current: Lead, expected: Lead) {
  return (
    current.revision === expected.revision &&
    current.latest_run_id === expected.latest_run_id &&
    current.updated_at === expected.updated_at &&
    Boolean(current.reviewed) === Boolean(expected.reviewed) &&
    current.status === expected.status
  );
}

function duplicate(db: DB, lead: Company, website: string) {
  return db
    .prepare('SELECT name FROM leads WHERE project_id=? AND website_key=? AND id<>? LIMIT 1')
    .pluck()
    .get(lead.project_id, websiteKey(website), lead.id) as string | undefined;
}

export function pendingWebsiteMove(db: DB, lead: Company) {
  const move = db
    .prepare(
      `SELECT website, source_url, evidence FROM website_moves
    WHERE project_id=? AND lead_id=? AND previous=? AND kept=0`,
    )
    .get(lead.project_id, lead.id, lead.website) as Move | undefined;
  if (move) return { ...move, duplicate: duplicate(db, lead, move.website) };
}

function clearPending(db: DB, lead: Company) {
  db.prepare('DELETE FROM website_moves WHERE project_id=? AND lead_id=? AND kept=0').run(
    lead.project_id,
    lead.id,
  );
}

// Called only in the same immediate transaction as the provenance and duplicate checks.
function applyMove(
  db: DB,
  lead: Company,
  move: Move,
  actor: string,
  origin: 'research' | 'person',
) {
  const { project_id: projectId, id: leadId } = lead;
  const website = leadSchema.shape.website.parse(checkedUrl(move.website).origin);
  const stamp = now();
  // Updating website_key also requeues an active contact search through contact_find_cancelled.
  const updated = db
    .prepare(
      `UPDATE leads SET website=?,website_key=?,revision=revision+1,reviewed=0,updated_at=?
    WHERE project_id=? AND id=? AND revision=? AND website=? AND archived_at IS NULL`,
    )
    .run(website, websiteKey(website), stamp, projectId, leadId, lead.revision, lead.website);
  if (!updated.changes) throw new HttpError(409, 'The company changed. Refresh and try again.');
  db.prepare(
    `UPDATE dna_sources SET superseded_at=? WHERE project_id=? AND lead_id=?
    AND kind='website' AND superseded_at IS NULL`,
  ).run(stamp, projectId, leadId);
  db.prepare('DELETE FROM company_brands WHERE project_id=? AND lead_id=?').run(projectId, leadId);
  db.prepare('DELETE FROM lead_website_emails WHERE project_id=? AND lead_id=?').run(
    projectId,
    leadId,
  );
  clearPending(db, lead);
  if (origin === 'research') {
    db.prepare(
      `INSERT INTO lead_research_citations
        (project_id,lead_id,field,value,evidence,source_url,created_at,created_by)
       VALUES(?,?,'website',?,'',?,?,?)`,
    ).run(projectId, leadId, website, move.source_url, stamp, actor);
  }
  recordFieldChanges(db, {
    projectId,
    leadId,
    before: lead,
    after: { website },
    origin,
    actor,
    evidence: move.evidence,
    sourceUrl: move.source_url,
  });
  audit(
    db,
    projectId,
    actor,
    origin === 'research' ? 'lead.research_applied' : 'lead.conflict_resolved',
    'Updated the website for company #' + leadId + ' to ' + website + '.',
  );
}

export const websiteIssues = {
  ask: 'The website moved. Review the new address in Company details and run DNA again.',
  kept: 'The website still redirects to an address you declined. Edit the website to check a different address.',
  changed: 'The company or its review changed during the check. Run DNA again.',
  robots:
    'The site blocked access or its robots.txt could not be read. Try again later or save a public page with the extension.',
  unreachable: 'The website could not be reached. Check the address and try again.',
  short: 'The website had too little readable text. Save a public company page with the extension.',
  refuse:
    'The page looks parked, for sale, unfinished or unsafe. Check the company website address.',
};

/** Decide before admitting the landing page or following any of its links. */
export function acceptLanding(
  db: DB,
  lead: Lead,
  initialReview: number | null,
  page: WebsitePage,
  actor: string,
  beforeMove?: () => void,
) {
  const decision = websiteDecision(lead.website, page.url, lead.name, page.content);
  if (decision === 'same' || decision === 'refuse') {
    db.prepare(
      'DELETE FROM website_moves WHERE project_id=? AND lead_id=? AND previous=? AND kept=0',
    ).run(lead.project_id, lead.id, lead.website);
    return decision;
  }
  const source = checkedUrl(page.url);
  const website = source.origin;
  source.search = '';
  const source_url = safeWebsiteUrl(source.href).slice(0, 2000);
  const evidence =
    decision === 'moved'
      ? `The saved website redirected here. The domain matches and the page names ${lead.name}.`
      : 'The saved website redirected here. The page did not establish that both sites belong to the same company.';
  return db
    .transaction(() => {
      const args = [lead.project_id, lead.id, lead.website] as const;
      const current = db
        .prepare(
          `SELECT l.* FROM leads l JOIN projects p ON p.id=l.project_id
         WHERE l.project_id=? AND l.id=? AND l.website=? AND l.archived_at IS NULL AND p.archived_at IS NULL`,
        )
        .get(...args) as Lead | undefined;
      if (
        !current ||
        !sameLeadVersion(current, lead) ||
        latestReviewId(db, current) !== initialReview
      )
        return 'changed';
      clearPending(db, lead);
      if (
        db
          .prepare(
            'SELECT 1 FROM website_moves WHERE project_id=? AND lead_id=? AND previous=? AND website=? AND kept=1',
          )
          .get(...args, website)
      )
        return 'kept';
      if (
        decision === 'ask' ||
        !researchMayReplace(db, lead.project_id, lead.id, 'website', lead.website) ||
        duplicate(db, lead, website) !== undefined
      ) {
        db.prepare(
          'INSERT INTO website_moves(project_id,lead_id,previous,website,source_url,evidence) VALUES(?,?,?,?,?,?)',
        ).run(...args, website, source_url, evidence);
        return 'ask';
      }
      beforeMove?.();
      applyMove(db, lead, { website, source_url, evidence }, actor, 'research');
      return 'moved';
    })
    .immediate();
}

/** Auditing never applies a redirect, clears another suggestion or reverses a person's choice. */
export function suggestAuditMove(db: DB, lead: Company, landing: string) {
  const url = checkedUrl(landing);
  url.search = '';
  const saved = db.prepare(`INSERT OR IGNORE INTO website_moves
    (project_id,lead_id,previous,website,source_url,evidence) VALUES(?,?,?,?,?,?)`)
    .run(lead.project_id, lead.id, lead.website, url.origin, safeWebsiteUrl(url.href).slice(0,2000),
      'The saved website redirected here during the data audit. Confirm the company before changing it.');
  return saved.changes ? url.origin : null;
}

export function installWebsiteMoves(app: Express, db: DB) {
  app.post('/api/projects/:projectId/leads/:leadId/website-move', (req, res) => {
    db.transaction(() => {
      const project = projectForWork(db, positiveId(req.params.projectId), req.user);
      const input = z
        .object({
          revision: z.number().int().positive(),
          website: z.string().max(2000),
          choice: z.enum(['use', 'keep']),
        })
        .strict()
        .parse(req.body);
      const lead = db
        .prepare('SELECT * FROM leads WHERE project_id=? AND id=?')
        .get(project.id, positiveId(req.params.leadId)) as Lead | undefined;
      if (!lead) throw new HttpError(404, 'Company not found.');
      if (project.archived_at || lead.archived_at)
        throw new HttpError(409, 'Restore the company and project before editing.');
      const move = pendingWebsiteMove(db, lead);
      if (!move || move.website !== input.website || input.revision !== lead.revision)
        throw new HttpError(
          409,
          'The company or suggested website changed. Refresh and try again.',
        );
      if (input.choice === 'keep') {
        db.prepare(
          'UPDATE website_moves SET kept=1 WHERE project_id=? AND lead_id=? AND previous=? AND website=?',
        ).run(project.id, lead.id, lead.website, move.website);
        audit(
          db,
          project.id,
          req.user.name,
          'lead.website_kept',
          'Kept the saved website for company #' + lead.id + '.',
        );
      } else {
        if (move.duplicate !== undefined)
          throw new HttpError(409, 'That website already belongs to ' + move.duplicate + '.');
        applyMove(db, lead, move, req.user.name, 'person');
      }
    }).immediate();
    res.json({ ok: true });
  });
}
