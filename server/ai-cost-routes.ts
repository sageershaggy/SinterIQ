import type { Express } from 'express';
import { z } from 'zod';
import type { AiPriceTable } from '../shared/ai-cost';
import type { Project, User } from '../shared/types';
import {
  aiCostSummary,
  costForLead,
  builtInPrices,
  getSavedAiPriceTable,
  recordAiUsage,
  saveAiPriceTable,
} from './ai-cost';
import { currentUsageMonth } from './api-usage';
import { adminOnly } from './auth';
import { audit, type DB } from './database';
import { HttpError, positiveId } from './validation';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_PRICE_MODELS = 50;
const MAX_MODEL_NAME_LENGTH = 120;
const MAX_TOKEN_PRICE = 1_000_000;

const modelPriceSchema = z
  .object({
    in_per_m: z.number().finite().min(0).max(MAX_TOKEN_PRICE),
    out_per_m: z.number().finite().min(0).max(MAX_TOKEN_PRICE),
  })
  .strict();

const priceTablePayloadSchema = z
  .object({
    prices: z.record(z.string(), modelPriceSchema),
  })
  .strict();

const videoCostSchema = z
  .object({
    cost_usd: z.number().finite().min(0).max(10_000),
    units: z.number().int().min(1).max(100).optional().default(1),
    model: z.string().trim().max(MAX_MODEL_NAME_LENGTH).optional().default(''),
  })
  .strict();

export function parsePriceTable(body: unknown): AiPriceTable {
  const parsed = priceTablePayloadSchema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, 'Enter valid non-negative numbers for each model price.');
  }
  const entries = Object.entries(parsed.data.prices);
  if (entries.length > MAX_PRICE_MODELS) {
    throw new HttpError(400, 'At most 50 models may be priced at once.');
  }
  const cleaned: AiPriceTable = {};
  for (const [rawModel, price] of entries) {
    const model = rawModel.trim();
    if (/^agy\//i.test(model)) throw new HttpError(400, 'Model names starting with agy/ are reserved.');
    if (!model || model.length > MAX_MODEL_NAME_LENGTH) {
      throw new HttpError(400, 'Each model name must be between 1 and 120 characters.');
    }
    if (Object.prototype.hasOwnProperty.call(cleaned, model)) {
      throw new HttpError(400, 'Each model may appear only once in the price table.');
    }
    cleaned[model] = {
      in_per_m: price.in_per_m,
      out_per_m: price.out_per_m,
    };
  }
  return cleaned;
}

export function installAiCostRoutes(
  app: Express,
  deps: {
    db: DB;
    getProject: (db: DB, id: number, user?: User) => Project;
  },
) {
  const { db, getProject } = deps;

  app.get('/api/settings/ai-cost', adminOnly, (req, res) => {
    const rawMonth = typeof req.query.month === 'string' ? req.query.month.trim() : '';
    let month: string;
    if (!rawMonth) {
      month = currentUsageMonth();
    } else if (MONTH_RE.test(rawMonth)) {
      month = rawMonth;
    } else {
      throw new HttpError(400, 'Month must be YYYY-MM.');
    }
    res.json(aiCostSummary(db, month));
  });

  app.get('/api/settings/ai-cost/prices', adminOnly, (_req, res) => {
    res.json({ prices: getSavedAiPriceTable(db), built_in: builtInPrices });
  });

  app.put('/api/settings/ai-cost/prices', adminOnly, (req, res) => {
    const prices = parsePriceTable(req.body);
    db.transaction(() => {
      saveAiPriceTable(db, prices);
      audit(
        db,
        null,
        req.user.name,
        'settings.ai_prices_updated',
        'Updated AI model price table.',
      );
    })();
    res.json({ prices });
  });

  app.get('/api/projects/:projectId/leads/:leadId/ai-cost', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const lead = db
      .prepare('SELECT id FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as { id: number } | undefined;
    if (!lead) throw new HttpError(404, 'Lead not found in this project.');
    res.json(costForLead(db, project.id, lead.id));
  });

  app.post('/api/projects/:projectId/leads/:leadId/video/cost', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const lead = db
      .prepare('SELECT id, assigned_to FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as { id: number; assigned_to: number | null } | undefined;
    if (!lead) throw new HttpError(404, 'Lead not found in this project.');
    if (req.user.role !== 'admin' && lead.assigned_to !== req.user.id) {
      throw new HttpError(403, 'Only a Manager or the company owner can record video cost.');
    }
    const input = videoCostSchema.parse(req.body ?? {});
    const id = recordAiUsage(db, {
      feature: 'video',
      projectId: project.id,
      leadId: lead.id,
      provider: '',
      model: input.model,
      inputTokens: null,
      outputTokens: null,
      units: input.units,
      costMicros: Math.round(input.cost_usd * 1_000_000),
      costSource: 'manual',
      actor: req.user.name,
    });
    res.json({ id, ...costForLead(db, project.id, lead.id) });
  });
}
