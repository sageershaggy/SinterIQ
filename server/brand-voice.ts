import { z } from 'zod';
import { contactCitationSql } from './contact-privacy';
import type { DB } from './database';
import { currentQualificationContext } from './email-blocks';
import { latestAcceptedSignal } from './signals';
import { getProjectMailSettings } from './email';
import {
  emptyVoiceKit,
  enforceVoiceKitOnEmail,
  hasVoiceKitContent,
  MAX_BANNED_PHRASES,
  MAX_PROOF_POINTS,
  MAX_TONE_RULES,
  parseVoiceKitJson,
  type BrandVoiceKit,
  type VoiceKitFlags,
} from '../shared/brand-voice';
import type { Lead, Project } from '../shared/types';

export { emptyVoiceKit, enforceVoiceKitOnEmail, hasVoiceKitContent, parseVoiceKitJson };
export type { BrandVoiceKit, VoiceKitFlags };

export const brandVoiceKitSchema = z
  .object({
    tone_rules: z
      .array(
        z
          .string()
          .transform((v) => v.trim())
          .refine((v) => v.length >= 1 && v.length <= 200, {
            message: 'Each tone rule must be 1–200 characters.',
          }),
      )
      .max(MAX_TONE_RULES, `Use at most ${MAX_TONE_RULES} tone rules.`)
      .default([]),
    proof_points: z
      .array(
        z
          .object({
            claim: z
              .string()
              .transform((v) => v.trim())
              .refine((v) => v.length >= 1 && v.length <= 300, {
                message: 'Each proof point must be 1–300 characters.',
              }),
            source_note: z
              .string()
              .transform((v) => v.trim())
              .refine((v) => v.length >= 1 && v.length <= 200, {
                message: 'Each proof point needs a source note (1–200 characters).',
              }),
          })
          .strict(),
      )
      .max(MAX_PROOF_POINTS, `Use at most ${MAX_PROOF_POINTS} approved proof points.`)
      .default([]),
    banned_phrases: z
      .array(
        z
          .string()
          .transform((v) => v.trim())
          .refine((v) => v.length >= 1 && v.length <= 100, {
            message: 'Each banned phrase must be 1–100 characters.',
          }),
      )
      .max(MAX_BANNED_PHRASES, `Use at most ${MAX_BANNED_PHRASES} banned phrases.`)
      .default([]),
  })
  .strict();

export function readBrandVoiceKit(db: DB, brandId: number | null | undefined): BrandVoiceKit {
  if (!brandId) return emptyVoiceKit();
  const row = db
    .prepare('SELECT voice_kit_json FROM brands WHERE id=?')
    .get(brandId) as { voice_kit_json: string } | undefined;
  return parseVoiceKitJson(row?.voice_kit_json);
}

/** Prompt instruction lines appended to every AI drafting system prompt. */
export const voiceKitSystemRule = [
  'If brand_voice_kit is supplied:',
  '- Follow every line in brand_voice_kit.tone_rules.',
  '- Only use proof claims from brand_voice_kit.proof_points (copy numbers verbatim; never invent new metrics).',
  '- Never use any phrase listed in brand_voice_kit.banned_phrases.',
  '- Only include numbers that appear in brand_voice_kit.proof_points or the supplied verified facts.',
].join(' ');

/**
 * Gathers strictly non-PII verified fact texts for a company (lead company fields, current
 * qualification evidence, accepted buying signal, verified DNA answers, non-contact research
 * citations, and project outreach proof) so draft number checks know which numbers are grounded.
 */
export function verifiedFactsForLead(db: DB, project: Project, lead: Lead): string[] {
  const facts: string[] = [];
  if (lead.name) facts.push(lead.name);
  if (lead.employee_count) facts.push(lead.employee_count);
  if (lead.city) facts.push(lead.city);
  if (lead.country) facts.push(lead.country);
  if (lead.industry) facts.push(lead.industry);

  const qual = currentQualificationContext(db, lead);
  if (qual.why_qualified) facts.push(qual.why_qualified);
  if (qual.opportunity_summary) facts.push(qual.opportunity_summary);
  if (qual.best_service) facts.push(qual.best_service);
  for (const finding of qual.site_health_findings) facts.push(finding);

  const signal = latestAcceptedSignal(db, project.id, lead.id);
  if (signal) {
    if (signal.title) facts.push(signal.title);
    if (signal.quote) facts.push(signal.quote);
  }

  const mail = getProjectMailSettings(db, project.id);
  if (mail?.outreach_proof) facts.push(mail.outreach_proof);

  // Verified DNA answers (latest DNA run, found=1 only).
  const latestDnaRun = db
    .prepare('SELECT id FROM dna_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
    .get(project.id, lead.id) as { id: number } | undefined;
  if (latestDnaRun) {
    const answers = db
      .prepare("SELECT answer FROM dna_answers WHERE run_id=? AND found=1 AND question_key<>'tone'")
      .all(latestDnaRun.id) as Array<{ answer: string }>;
    for (const a of answers) {
      if (a.answer) facts.push(a.answer);
    }
  }

  // Verified non-contact research citations.
  const citations = db
    .prepare(
      `SELECT value, evidence FROM lead_research_citations
       WHERE project_id=? AND lead_id=?
         AND NOT ${contactCitationSql}`,
    )
    .all(project.id, lead.id) as Array<{ value: string; evidence: string }>;
  for (const c of citations) {
    if (c.value) facts.push(c.value);
    if (c.evidence) facts.push(c.evidence);
  }

  return facts;
}

/**
 * Verified project-level facts (for project-level sequence drafting where no single lead is chosen).
 */
export function verifiedFactsForProject(db: DB, project: Project): string[] {
  const facts: string[] = [project.name, project.description];
  const mail = getProjectMailSettings(db, project.id);
  if (mail?.outreach_proof) facts.push(mail.outreach_proof);
  if (project.rubric?.summary) facts.push(project.rubric.summary);
  for (const cat of project.rubric?.categories || []) {
    facts.push(cat.name, cat.description);
  }
  return facts.filter(Boolean);
}
