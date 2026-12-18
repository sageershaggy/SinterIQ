import type { Express } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { audit, now, type DB } from './database';
import {
  getDefaultBrand,
  listActiveBrands,
  serializeBrandRow,
} from './brand-schema';
import { brandVoiceKitSchema } from './brand-voice';
import { HttpError, positiveId } from './validation';
import {
  brandScores,
  defaultBrandColour,
  effectiveBrand,
  hexColourPattern,
  leadBrandInfo,
  suggestedBrand,
  type Brand,
} from '../shared/brands';
import {
  installBrandSuggestion,
  resolveBrand,
  scoreBrands,
  suggestBrandsForLead,
  type BrandSuggestionLeadRow,
} from './brand-suggestion';
import type { Lead, Project, User } from '../shared/types';

export {
  brandScores,
  effectiveBrand,
  leadBrandInfo,
  resolveBrand,
  scoreBrands,
  suggestBrandsForLead,
  suggestedBrand,
};

const brandNameSchema = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => v.length >= 1 && v.length <= 80, {
    message: 'Use a brand name of 1–80 characters.',
  });

const serviceItemSchema = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => v.length >= 1 && v.length <= 80, {
    message: 'Each service must be 1–80 characters.',
  });

const servicesSchema = z
  .array(serviceItemSchema)
  .max(12, 'Use at most 12 services per brand.')
  .refine(
    (items) => {
      const seen = new Set<string>();
      for (const item of items) {
        const key = item.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
      }
      return true;
    },
    { message: 'Service names must be unique within a brand.' },
  );

const colourSchema = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .refine((v) => hexColourPattern.test(v), {
    message: 'Choose a six-digit hex colour such as #2f6f4e.',
  });

const createBrandSchema = z
  .object({
    name: brandNameSchema,
    services: servicesSchema.default([]),
    colour: colourSchema.optional(),
  })
  .strict();

const updateBrandSchema = z
  .object({
    name: brandNameSchema,
    services: servicesSchema,
    colour: colourSchema.optional(),
  })
  .strict();

const reorderBrandsSchema = z
  .object({
    ids: z.array(z.number().int().positive()).min(1),
  })
  .strict();

const chooseLeadBrandSchema = z
  .object({
    brand_id: z.number().int().positive(),
  })
  .strict();

type RawBrandRow = {
  id: number;
  name: string;
  services_json: string;
  colour: string;
  sort_order: number;
  archived_at: string | null;
  voice_kit_json: string;
};

function readBrandById(db: DB, id: number): Brand | null {
  const row = db
    .prepare(
      'SELECT id,name,services_json,colour,sort_order,archived_at,voice_kit_json FROM brands WHERE id=?',
    )
    .get(id) as RawBrandRow | undefined;
  return row ? serializeBrandRow(row) : null;
}

export function readBrandName(db: DB, id: number): string {
  return readBrandById(db, id)?.name || 'this brand';
}

/**
 * Effective brand id for a company: chosen/fixed `brand_id` if set, otherwise the highest-scoring
 * suggestion (falling back to the default brand).
 */
export function leadEffectiveBrandId(
  db: DB,
  lead: { id: number; project_id: number; brand_id?: number | null },
): number {
  if (lead.brand_id != null) return lead.brand_id;
  // One rule for "which brand is this company on": task 2.4's scored suggestion.
  const suggested = resolveBrand(db, { id: lead.id, project_id: lead.project_id });
  if (suggested !== null) return suggested;
  const def = getDefaultBrand(db);
  if (!def) throw new HttpError(409, 'Create an active brand before sending.');
  return def.id;
}

/**
 * Checks brand/mailbox alignment and fixes the company's brand at the first email attempt.
 * Must be called inside `server/outreach.ts`'s reservation transaction right after pre-send checks:
 * - For outreach sends, refuses with 409 if the company's brand differs from the mailbox's brand
 *   ("There is no mailbox for <brand> yet." when the project truly has none for that brand).
 * - Sets `leads.brand_id = COALESCE(brand_id, brand)` and `leads.brand_fixed_at = now()` once
 *   when `brand_fixed_at IS NULL`.
 * - Never changes a brand that is already fixed (`brand_fixed_at` set).
 */
export function assertBrandMailboxAndFix(
  db: DB,
  projectId: number,
  leadId: number,
  mailboxBrandId?: number,
  kind: 'outreach' | 'reply' = 'outreach',
) {
  const lead = db
    .prepare(
      `SELECT id, project_id, brand_id, brand_fixed_at, latest_run_id, revision,
              qualified_revision, training_version, score, service_fit
       FROM leads WHERE id=? AND project_id=?`,
    )
    .get(leadId, projectId) as BrandSuggestionLeadRow | undefined;
  if (!lead) return;

  const def = getDefaultBrand(db);
  const inUse = lead.brand_fixed_at ? (lead.brand_id ?? null) : resolveBrand(db, lead);

  if (kind === 'outreach' && inUse !== null && mailboxBrandId !== undefined && inUse !== mailboxBrandId) {
    const brandName = readBrandName(db, inUse);
    const hasForBrand = db
      .prepare('SELECT 1 FROM mailboxes WHERE project_id=? AND brand_id=? LIMIT 1')
      .get(projectId, inUse);
    throw new HttpError(
      409,
      hasForBrand
        ? 'No mailbox for ' +
            brandName +
            ' is ready to send. An administrator can add or resume one under Settings, Mailboxes.'
        : 'There is no mailbox for ' + brandName + ' yet.',
    );
  }

  fixBrand(db, projectId, leadId, lead.brand_id ?? mailboxBrandId ?? inUse);
}

/**
 * Fixes `leads.brand_id` and `leads.brand_fixed_at` once, at the first email attempt.
 * Never overwrites an already-fixed brand and never bumps `leads.revision`.
 */
export function fixBrand(db: DB, projectId: number, leadId: number, inUseOverride?: number | null) {
  let inUse = inUseOverride;
  if (inUse === undefined) {
    const lead = db
      .prepare(
        `SELECT id, project_id, brand_id, brand_fixed_at, latest_run_id, revision,
                qualified_revision, training_version, score, service_fit
         FROM leads WHERE id=? AND project_id=?`,
      )
      .get(leadId, projectId) as BrandSuggestionLeadRow | undefined;
    if (!lead || lead.brand_fixed_at) return;
    inUse = resolveBrand(db, lead);
  }
  db.prepare(
    `UPDATE leads SET brand_id=COALESCE(brand_id, ?), brand_fixed_at=?
     WHERE id=? AND project_id=? AND brand_fixed_at IS NULL`,
  ).run(inUse, now(), leadId, projectId);
}

export function installBrands(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user: User) => Project;
    getLead: (db: DB, project: Project, id: number) => Lead;
  },
) {
  const { db, getProject, getLead } = deps;

  app.get('/api/brands', (req, res) => {
    const includeArchived = req.query.archived === '1';
    if (includeArchived && req.user.role !== 'admin') {
      throw new HttpError(403, 'Only a Manager can view archived brands.');
    }
    const rows = db
      .prepare(
        includeArchived
          ? 'SELECT id,name,services_json,colour,sort_order,archived_at,voice_kit_json FROM brands ORDER BY (archived_at IS NOT NULL) ASC, sort_order ASC, id ASC'
          : 'SELECT id,name,services_json,colour,sort_order,archived_at,voice_kit_json FROM brands WHERE archived_at IS NULL ORDER BY sort_order ASC, id ASC',
      )
      .all() as RawBrandRow[];
    res.json(rows.map(serializeBrandRow));
  });

  app.post('/api/brands', adminOnly, (req, res) => {
    const input = createBrandSchema.parse(req.body);
    const created = db.transaction(() => {
      const dup = db
        .prepare(
          'SELECT 1 FROM brands WHERE archived_at IS NULL AND lower(trim(name))=lower(trim(?))',
        )
        .get(input.name);
      if (dup) throw new HttpError(409, 'A brand called ' + input.name + ' already exists.');
      const nextOrder = (
        db
          .prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM brands WHERE archived_at IS NULL')
          .get() as { next: number }
      ).next;
      const stamp = now();
      const id = Number(
        db
          .prepare(
            `INSERT INTO brands (name,services_json,colour,sort_order,archived_at,created_by,created_at,updated_at)
             VALUES (?,?,?,?,NULL,?,?,?)`,
          )
          .run(
            input.name,
            JSON.stringify(input.services),
            input.colour ?? defaultBrandColour,
            nextOrder,
            req.user.name,
            stamp,
            stamp,
          ).lastInsertRowid,
      );
      audit(db, null, req.user.name, 'brand.created', 'Brand added: ' + input.name);
      return readBrandById(db, id)!;
    })();
    res.status(201).json(created);
  });

  // POST under its own name so it can never be read as PUT /api/brands/:brandId.
  app.post('/api/brands/reorder', adminOnly, (req, res) => {
    const input = reorderBrandsSchema.parse(req.body);
    const updated = db.transaction(() => {
      const active = listActiveBrands(db);
      const activeIds = new Set(active.map((b) => b.id));
      const givenIds = new Set(input.ids);
      if (
        input.ids.length !== active.length ||
        givenIds.size !== active.length ||
        input.ids.some((id) => !activeIds.has(id))
      ) {
        throw new HttpError(400, 'Send every active brand once in the new order.');
      }
      const stamp = now();
      const stmt = db.prepare('UPDATE brands SET sort_order=?, updated_at=? WHERE id=?');
      input.ids.forEach((id, index) => stmt.run(index, stamp, id));
      audit(db, null, req.user.name, 'brand.reordered', 'Brand order updated.');
      return listActiveBrands(db);
    })();
    res.json(updated);
  });

  app.put('/api/brands/:brandId', adminOnly, (req, res) => {
    const brandId = positiveId(req.params.brandId);
    const input = updateBrandSchema.parse(req.body);
    const updated = db.transaction(() => {
      const existing = readBrandById(db, brandId);
      if (!existing) throw new HttpError(404, 'Brand not found.');
      if (!existing.archived_at) {
        const dup = db
          .prepare(
            'SELECT 1 FROM brands WHERE archived_at IS NULL AND id<>? AND lower(trim(name))=lower(trim(?))',
          )
          .get(brandId, input.name);
        if (dup) throw new HttpError(409, 'A brand called ' + input.name + ' already exists.');
      }
      const colour = input.colour ?? existing.colour;
      const stamp = now();
      db.prepare(
        'UPDATE brands SET name=?, services_json=?, colour=?, updated_at=? WHERE id=?',
      ).run(input.name, JSON.stringify(input.services), colour, stamp, brandId);

      const renamed = existing.name !== input.name;
      const servicesChanged =
        JSON.stringify(existing.services) !== JSON.stringify(input.services);
      if (renamed) {
        audit(
          db,
          null,
          req.user.name,
          'brand.updated',
          'Brand renamed: ' + existing.name + ' → ' + input.name,
        );
      }
      if (servicesChanged) {
        audit(
          db,
          null,
          req.user.name,
          'brand.updated',
          'Brand services changed: ' + input.name,
        );
      }
      if (!renamed && !servicesChanged && colour !== existing.colour) {
        audit(db, null, req.user.name, 'brand.updated', 'Brand colour changed: ' + input.name);
      }
      return readBrandById(db, brandId)!;
    })();
    res.json(updated);
  });

  app.post('/api/brands/:brandId/archive', adminOnly, (req, res) => {
    const brandId = positiveId(req.params.brandId);
    const archived = db.transaction(() => {
      const existing = readBrandById(db, brandId);
      if (!existing) throw new HttpError(404, 'Brand not found.');
      if (!existing.archived_at) {
        const activeCount = (
          db.prepare('SELECT COUNT(*) n FROM brands WHERE archived_at IS NULL').get() as {
            n: number;
          }
        ).n;
        if (activeCount <= 1) throw new HttpError(409, 'Keep at least one brand.');
        const stamp = now();
        db.prepare('UPDATE brands SET archived_at=?, updated_at=? WHERE id=?').run(
          stamp,
          stamp,
          brandId,
        );
        audit(db, null, req.user.name, 'brand.archived', 'Brand archived: ' + existing.name);
      }
      return readBrandById(db, brandId)!;
    })();
    res.json(archived);
  });

  app.get('/api/brands/:brandId/voice-kit', (req, res) => {
    const brandId = positiveId(req.params.brandId);
    const brand = readBrandById(db, brandId);
    if (!brand || (brand.archived_at && req.user.role !== 'admin')) {
      throw new HttpError(404, 'Brand not found.');
    }
    res.json(brand.voice_kit ?? { tone_rules: [], proof_points: [], banned_phrases: [] });
  });

  app.put('/api/brands/:brandId/voice-kit', adminOnly, (req, res) => {
    const brandId = positiveId(req.params.brandId);
    const existing = readBrandById(db, brandId);
    if (!existing) throw new HttpError(404, 'Brand not found.');
    const input = brandVoiceKitSchema.parse(req.body ?? {});
    const stamp = now();
    db.transaction(() => {
      db.prepare('UPDATE brands SET voice_kit_json=?, updated_at=? WHERE id=?').run(
        JSON.stringify(input),
        stamp,
        brandId,
      );
      audit(
        db,
        null,
        req.user.name,
        'brand.voice_kit_updated',
        `Brand voice kit updated: ${existing.name} (${input.tone_rules.length} tone rules, ${input.proof_points.length} proof points, ${input.banned_phrases.length} banned phrases)`,
      );
    })();
    res.json(input);
  });

  installBrandSuggestion(app, deps);

  // Sales is blocked before this handler by salesGuard (not on salesAllowlist).
  app.put('/api/projects/:projectId/leads/:leadId/brand', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const lead = getLead(db, project, leadId);
    if (req.user.role !== 'admin' && lead.assigned_to !== req.user.id) {
      throw new HttpError(
        403,
        'Only the person who has this company, or a Manager, can choose the brand.',
      );
    }
    const input = chooseLeadBrandSchema.parse(req.body);
    db.transaction(() => {
      const fresh = db
        .prepare(
          'SELECT id, name, assigned_to, brand_fixed_at FROM leads WHERE id=? AND project_id=?',
        )
        .get(leadId, project.id) as
        | { id: number; name: string; assigned_to: number | null; brand_fixed_at: string | null }
        | undefined;
      if (!fresh) throw new HttpError(404, 'Lead not found in this project.');
      if (req.user.role !== 'admin' && fresh.assigned_to !== req.user.id) {
        throw new HttpError(
          403,
          'Only the person who has this company, or a Manager, can choose the brand.',
        );
      }
      if (fresh.brand_fixed_at) {
        throw new HttpError(
          409,
          'The brand is fixed after the first email, so replies stay in one thread.',
        );
      }
      const brand = db
        .prepare('SELECT id, name FROM brands WHERE id=? AND archived_at IS NULL')
        .get(input.brand_id) as { id: number; name: string } | undefined;
      if (!brand) throw new HttpError(404, 'Brand not found.');
      db.prepare('UPDATE leads SET brand_id=?, updated_at=? WHERE id=? AND project_id=?').run(
        brand.id,
        now(),
        leadId,
        project.id,
      );
      audit(
        db,
        project.id,
        req.user.name,
        'lead.brand_chosen',
        fresh.name + ': emails go out as ' + brand.name,
      );
    })();
    res.json(getLead(db, project, leadId));
  });
}
