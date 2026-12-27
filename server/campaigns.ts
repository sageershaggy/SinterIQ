import crypto from 'node:crypto';
import type { Express, Request } from 'express';
import { z } from 'zod';
import { adminOnly } from './auth';
import { getDefaultBrand, serializeBrandRow } from './brand-schema';
import { audit, hash, now, type DB, type Secrets } from './database';
import { redactContact } from './gate';
import { stageSql } from './stage-sql';
import { calendarDay, HttpError, positiveId, requiredText, text, webUrl } from './validation';
import { readDealCurrencies } from './sales';
import {
  consentWordingSchema,
  imtListsSchema,
  readChannels,
  readImtLists,
  readLanes,
  saveImtLists,
} from './workspace-lists';
import {
  campaignMemberStatuses,
  campaignTypes,
  computeCampaignAttribution,
  isAdChannel,
  type Campaign,
  type CampaignDealInput,
  type CampaignFormDayStats,
  type CampaignFormStats,
  type CampaignMember,
  type CampaignMemberStatus,
  type CampaignPayback,
  type CampaignRecentLead,
  type CampaignStatus,
  type CampaignSubmission,
  type CampaignType,
} from '../shared/campaigns';
import { defaultStage, normalizeStageParam } from '../shared/stages';
import type { Lead, Project, User } from '../shared/types';

const httpsPrivacyUrl = webUrl.refine((value) => {
  if (!value) return true;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}, 'Enter an https:// privacy URL.');

const campaignInputSchema = z
  .object({
    name: requiredText(120),
    campaign_type: z.enum(campaignTypes).default('AD'),
    channel: requiredText(40),
    brand_id: z.number().int().positive(),
    service: requiredText(120),
    lane: requiredText(40),
    start_date: calendarDay.nullable().optional().default(null),
    end_date: calendarDay.nullable().optional().default(null),
    actual_cost: z.number().min(0).max(1_000_000_000).nullable().optional().default(null),
    cost_currency: z
      .string()
      .trim()
      .transform((value) => value.toUpperCase())
      .refine((value) => /^[A-Z]{3}$/.test(value), {
        message: 'Use a 3-letter currency code such as USD or EUR.',
      })
      .optional()
      .default('USD'),
    headline: text(120).default(''),
    intro: text(300).default(''),
    consent_text: text(600).default(''),
    privacy_url: httpsPrivacyUrl.default(''),
    assign_to: z.number().int().positive().nullable().default(null),
    daily_cap: z.number().int().min(1).max(2000).default(200),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.start_date && value.end_date && value.end_date < value.start_date) {
      ctx.addIssue({
        code: 'custom',
        path: ['end_date'],
        message: 'End date cannot be earlier than start date.',
      });
    }
    if (value.campaign_type === 'AD') {
      const checked = consentWordingSchema.safeParse(value.consent_text);
      if (!checked.success) {
        ctx.addIssue({
          code: 'custom',
          path: ['consent_text'],
          message: checked.error.issues[0]?.message || 'Enter valid consent wording.',
        });
      }
    } else if (value.consent_text && /[<>]/.test(value.consent_text)) {
      ctx.addIssue({
        code: 'custom',
        path: ['consent_text'],
        message: 'Consent wording must be plain text without angle brackets.',
      });
    }
  });

const statusSchema = z
  .object({
    status: z.enum(['LIVE', 'PAUSED']),
  })
  .strict();

const laneChannelSchema = z
  .object({
    lane: z
      .string()
      .transform((value) => value.trim())
      .refine((value) => value.length >= 1 && value.length <= 40, {
        message: 'Choose a valid lane.',
      })
      .nullable(),
    channel: z
      .string()
      .transform((value) => value.trim())
      .refine((value) => value.length >= 1 && value.length <= 40, {
        message: 'Choose a valid channel.',
      })
      .nullable(),
  })
  .strict();

const INTERESTED_STAGES = ['REPLIED', 'CALL_BOOKED', 'AUDIT_SENT', 'PROPOSAL', 'WON'] as const;
const INTERESTED_SQL = INTERESTED_STAGES.map((stage) => `'${stage}'`).join(', ');

const CAMPAIGN_LIST_SQL = `
  SELECT
    c.id, c.project_id, c.name, c.campaign_type, c.channel, c.brand_id, c.service, c.lane,
    c.start_date, c.end_date, c.actual_cost, c.cost_currency,
    c.headline, c.intro, c.consent_text, c.privacy_url, c.assign_to,
    c.status, c.daily_cap, c.revision, c.created_by_id, c.created_by,
    c.created_at, c.updated_at,
    COALESCE(b.name, '') AS brand_name,
    COALESCE(b.colour, '#2f6f4e') AS brand_colour,
    a.name AS assign_to_name,
    COUNT(DISTINCT l.id) AS leads,
    COALESCE(SUM(CASE WHEN l.status = 'QUALIFIED' THEN 1 ELSE 0 END), 0) AS qualified,
    COALESCE(SUM(CASE WHEN l.id IS NOT NULL AND EXISTS (
      SELECT 1 FROM lead_status_events e
      WHERE e.project_id = l.project_id AND e.lead_id = l.id
        AND e.to_status IN (${INTERESTED_SQL})
    ) THEN 1 ELSE 0 END), 0) AS interested
  FROM campaigns c
  LEFT JOIN brands b ON b.id = c.brand_id
  LEFT JOIN accounts a ON a.id = c.assign_to
  LEFT JOIN campaign_members cm ON cm.project_id = c.project_id AND cm.campaign_id = c.id
  LEFT JOIN leads l ON l.project_id = cm.project_id AND l.id = cm.lead_id AND l.archived_at IS NULL
`;

interface RawBrandRow {
  id: number;
  name: string;
  services_json: string;
  colour: string;
  sort_order: number;
  archived_at: string | null;
}

function readActiveBrand(db: DB, brandId: number) {
  const row = db
    .prepare(
      'SELECT id,name,services_json,colour,sort_order,archived_at FROM brands WHERE id=? AND archived_at IS NULL',
    )
    .get(brandId) as RawBrandRow | undefined;
  return row ? serializeBrandRow(row) : null;
}

function buildCampaignUrl(origin: string, req: Request, token: string): string {
  const base = origin || 'http://' + (req.headers.host || '127.0.0.1:3000');
  return base.replace(/\/+$/, '') + '/c/' + token;
}

function serializeCampaign(row: Record<string, unknown>): Campaign {
  const rawType = String(row.campaign_type ?? 'AD').toUpperCase();
  const campaignType = (campaignTypes as readonly string[]).includes(rawType)
    ? (rawType as CampaignType)
    : 'AD';
  return {
    id: Number(row.id),
    project_id: Number(row.project_id),
    name: String(row.name),
    campaign_type: campaignType,
    channel: String(row.channel),
    brand_id: Number(row.brand_id),
    brand_name: String(row.brand_name ?? ''),
    brand_colour: String(row.brand_colour ?? '#2f6f4e'),
    service: String(row.service),
    lane: String(row.lane),
    start_date:
      row.start_date === null || row.start_date === undefined || row.start_date === ''
        ? null
        : String(row.start_date),
    end_date:
      row.end_date === null || row.end_date === undefined || row.end_date === ''
        ? null
        : String(row.end_date),
    actual_cost:
      row.actual_cost === null || row.actual_cost === undefined ? null : Number(row.actual_cost),
    cost_currency: String(row.cost_currency ?? 'USD') || 'USD',
    headline: String(row.headline ?? ''),
    intro: String(row.intro ?? ''),
    consent_text: String(row.consent_text ?? ''),
    privacy_url: String(row.privacy_url ?? ''),
    assign_to: row.assign_to === null || row.assign_to === undefined ? null : Number(row.assign_to),
    assign_to_name:
      row.assign_to_name === null || row.assign_to_name === undefined
        ? null
        : String(row.assign_to_name),
    status: String(row.status) as CampaignStatus,
    daily_cap: Number(row.daily_cap),
    revision: Number(row.revision),
    created_by_id: Number(row.created_by_id),
    created_by: String(row.created_by),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    leads: Number(row.leads ?? 0),
    qualified: Number(row.qualified ?? 0),
    interested: Number(row.interested ?? 0),
  };
}

function getCampaignRow(db: DB, projectId: number, campaignId: number): Campaign {
  const row = db
    .prepare(CAMPAIGN_LIST_SQL + ' WHERE c.project_id = ? AND c.id = ? GROUP BY c.id')
    .get(projectId, campaignId) as Record<string, unknown> | undefined;
  if (!row) throw new HttpError(404, 'Campaign not found in this project.');
  return serializeCampaign(row);
}

export function listProjectCampaigns(db: DB, projectId: number, focus?: unknown): Campaign[] {
  const rows = db
    .prepare(CAMPAIGN_LIST_SQL + ' WHERE c.project_id = ? GROUP BY c.id ORDER BY c.id DESC')
    .all(projectId) as Array<Record<string, unknown>>;
  return rows.map(serializeCampaign).filter((c) => focus !== 'draft_campaigns' || c.status === 'DRAFT');
}

function listRecentCampaignLeads(db: DB, projectId: number): CampaignRecentLead[] {
  const rows = db
    .prepare(
      `SELECT l.id, l.name, l.campaign_id, c.name AS campaign_name,
              l.status, l.score, l.lane, l.channel, l.intake_channel, l.intake_detail, l.created_at,
              (${stageSql}) AS stage,
              (SELECT cm.body FROM lead_comments cm
               WHERE cm.project_id = l.project_id AND cm.lead_id = l.id
               ORDER BY cm.id ASC LIMIT 1) AS first_comment,
              (SELECT cs.ask FROM campaign_submissions cs
               WHERE cs.project_id = l.project_id AND cs.lead_id = l.id
               ORDER BY cs.id DESC LIMIT 1) AS submission_ask
       FROM leads l
       JOIN campaigns c ON c.project_id = l.project_id AND c.id = l.campaign_id
       WHERE l.project_id = ? AND l.campaign_id IS NOT NULL AND l.archived_at IS NULL
       ORDER BY l.id DESC
       LIMIT 50`,
    )
    .all(projectId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: Number(row.id),
    name: String(row.name),
    campaign_id: Number(row.campaign_id),
    campaign_name: String(row.campaign_name),
    stage: normalizeStageParam(String(row.stage ?? '')) ?? defaultStage,
    status: String(row.status) as Lead['status'],
    score: row.score === null || row.score === undefined ? null : Number(row.score),
    lane: row.lane === null || row.lane === undefined ? null : String(row.lane),
    channel: row.channel === null || row.channel === undefined ? null : String(row.channel),
    ask: String(
      row.submission_ask ||
        row.first_comment ||
        (row.intake_channel === 'campaign' ? '' : row.intake_detail) ||
        '',
    ),
    created_at: String(row.created_at),
  }));
}

function checkCampaignName(db: DB, projectId: number, name: string) {
  const duplicate = db
    .prepare('SELECT 1 FROM campaigns WHERE project_id=? AND lower(name)=lower(?)')
    .get(projectId, name);
  if (duplicate) {
    throw new CampaignDraftError(409, 'A campaign with that name already exists in this project.');
  }
}

export class CampaignDraftError extends HttpError {}
export function campaignDraft(
  db: DB,
  projectId: number,
  r: { name: string; lane: string; channel?: string; brand_id?: number },
) {
  const brand = r.brand_id ? readActiveBrand(db, r.brand_id) : getDefaultBrand(db);
  if (!brand?.services.length)
    throw new CampaignDraftError(400, 'Choose an active brand with a service.');
  const channels = readChannels(db);
  const channel = r.channel ?? (channels.includes('Database') ? 'Database' : channels[0]);
  if (!channels.includes(channel) || !readLanes(db).includes(r.lane))
    throw new CampaignDraftError(400, 'Choose a lane and channel from workspace settings.');
  checkCampaignName(db, projectId, r.name);
  const input = {
    name: r.name,
    lane: r.lane,
    channel,
    brand_id: brand.id,
    service: brand.services[0],
    campaign_type: isAdChannel(channel) ? 'AD' : 'OUTBOUND_LIST',
  };
  return { input, brandName: brand.name };
}

export function installCampaigns(
  app: Express,
  deps: {
    db: DB;
    secrets: Secrets;
    getProject: (db: DB, id: number, user: User) => Project;
    getLead: (db: DB, project: Project, id: number) => Lead;
    assertAssignee: (project: Project, accountId: number) => { id: number; name: string };
    origin: string;
    clock?: () => number;
  },
) {
  const { db, secrets, getProject, getLead, assertAssignee, origin } = deps;
  const nowMs = () => (deps.clock ? deps.clock() : Date.now());

  function validateCampaignFields(project: Project, rawBody: unknown) {
    const input = campaignInputSchema.parse(rawBody);
    const channels = readChannels(db);
    if (!channels.includes(input.channel)) {
      throw new HttpError(400, 'Choose a channel from the workspace channels list.');
    }
    if (input.campaign_type === 'AD' && !isAdChannel(input.channel)) {
      throw new HttpError(400, 'Choose an ad channel from the workspace channels list.');
    }
    const lanes = readLanes(db);
    if (!lanes.includes(input.lane)) {
      throw new HttpError(400, 'Choose a lane from the workspace lanes list.');
    }
    const brand = readActiveBrand(db, input.brand_id);
    if (!brand) {
      throw new HttpError(400, 'Choose an active brand.');
    }
    if (!brand.services.includes(input.service)) {
      throw new HttpError(400, 'Choose a service that belongs to the selected brand.');
    }
    if (input.assign_to !== null) {
      assertAssignee(project, input.assign_to);
    }
    return input;
  }

  function deriveMemberStatus(row: {
    status_override: number;
    member_status: string;
    stage: string;
    outreach_status: string;
    has_positive_reply: number;
    has_reply: number;
    has_sent: number;
    has_handoff: number;
  }): CampaignMemberStatus {
    if (
      row.status_override === 1 &&
      (campaignMemberStatuses as readonly string[]).includes(row.member_status)
    ) {
      return row.member_status as CampaignMemberStatus;
    }
    const stage = normalizeStageParam(row.stage) ?? defaultStage;
    if (stage === 'WON') return 'WON';
    if (
      row.has_positive_reply ||
      row.has_handoff ||
      row.outreach_status === 'INTERESTED' ||
      row.outreach_status === 'CONVERTED' ||
      stage === 'CALL_BOOKED' ||
      stage === 'AUDIT_SENT' ||
      stage === 'PROPOSAL'
    ) {
      return 'POSITIVE';
    }
    if (row.has_reply || row.outreach_status === 'REPLIED' || stage === 'REPLIED') {
      return 'REPLIED';
    }
    if (row.has_sent || row.outreach_status === 'SENT' || stage === 'CONTACTED') {
      return 'CONTACTED';
    }
    return 'ADDED';
  }

  function listCampaignMembers(projectId: number, campaignId: number): CampaignMember[] {
    const rows = db
      .prepare(
        `SELECT cm.id, cm.campaign_id, cm.lead_id, cm.member_status, cm.status_override,
                cm.added_by, cm.added_at, cm.updated_at,
                l.name AS lead_name, l.status, l.score, l.campaign_id AS first_campaign_id,
                l.outreach_status, (${stageSql}) AS stage,
                (SELECT COUNT(*) FROM campaign_members cm2
                 WHERE cm2.project_id=cm.project_id AND cm2.lead_id=cm.lead_id) AS campaign_count,
                EXISTS (
                  SELECT 1 FROM incoming_messages i
                  WHERE i.project_id=l.project_id AND i.lead_id=l.id
                    AND i.reply_category IN ('INTERESTED','REFERRAL')
                ) AS has_positive_reply,
                EXISTS (
                  SELECT 1 FROM incoming_messages i
                  WHERE i.project_id=l.project_id AND i.lead_id=l.id
                    AND i.reply_category<>'OUT_OF_OFFICE'
                ) AS has_reply,
                (EXISTS (
                  SELECT 1 FROM email_messages m
                  WHERE m.project_id=l.project_id AND m.lead_id=l.id AND m.status='SENT'
                ) OR EXISTS (
                  SELECT 1 FROM call_logs cl
                  WHERE cl.project_id=l.project_id AND cl.lead_id=l.id
                )) AS has_sent,
                EXISTS (
                  SELECT 1 FROM sales_handoffs h
                  WHERE h.project_id=l.project_id AND h.lead_id=l.id
                ) AS has_handoff
         FROM campaign_members cm
         JOIN leads l ON l.id = cm.lead_id AND l.project_id = cm.project_id
         WHERE cm.project_id = ? AND cm.campaign_id = ? AND l.archived_at IS NULL
         ORDER BY cm.id DESC`,
      )
      .all(projectId, campaignId) as Array<{
      id: number;
      campaign_id: number;
      lead_id: number;
      member_status: string;
      status_override: number;
      added_by: string;
      added_at: string;
      updated_at: string;
      lead_name: string;
      status: Lead['status'];
      score: number | null;
      first_campaign_id: number | null;
      outreach_status: string;
      stage: string;
      campaign_count: number;
      has_positive_reply: number;
      has_reply: number;
      has_sent: number;
      has_handoff: number;
    }>;

    return rows.map((row) => ({
      id: row.id,
      campaign_id: row.campaign_id,
      lead_id: row.lead_id,
      lead_name: row.lead_name,
      stage: normalizeStageParam(row.stage) ?? defaultStage,
      status: row.status,
      score: row.score,
      member_status: deriveMemberStatus(row),
      status_override: Boolean(row.status_override),
      is_first_campaign: row.first_campaign_id === row.campaign_id,
      campaign_count: row.campaign_count,
      added_by: row.added_by,
      added_at: row.added_at,
      updated_at: row.updated_at,
    }));
  }

  function computePayback(projectId: number, campaignId: number): CampaignPayback {
    const camp = getCampaignRow(db, projectId, campaignId);
    const memberRows = db
      .prepare(
        `SELECT l.id, l.status, l.outreach_status, (${stageSql}) AS stage,
                EXISTS (
                  SELECT 1 FROM incoming_messages i
                  WHERE i.project_id=l.project_id AND i.lead_id=l.id
                    AND i.reply_category<>'OUT_OF_OFFICE'
                ) AS has_reply
         FROM campaign_members cm
         JOIN leads l ON l.id = cm.lead_id AND l.project_id = cm.project_id
         WHERE cm.project_id = ? AND cm.campaign_id = ? AND l.archived_at IS NULL`,
      )
      .all(projectId, campaignId) as Array<{
      id: number;
      status: string;
      outreach_status: string;
      stage: string;
      has_reply: number;
    }>;

    let qualified = 0;
    let replies = 0;
    const wonCompanies = new Set<number>();
    for (const row of memberRows) {
      if (row.status === 'QUALIFIED') qualified++;
      const stage = normalizeStageParam(row.stage) ?? defaultStage;
      if (stage === 'WON') wonCompanies.add(row.id);
      if (
        row.has_reply ||
        ['REPLIED', 'INTERESTED', 'CONVERTED'].includes(row.outreach_status) ||
        ['REPLIED', 'CALL_BOOKED', 'AUDIT_SENT', 'PROPOSAL', 'WON'].includes(stage)
      ) {
        replies++;
      }
    }

    const wonDealRows = db
      .prepare(
        `SELECT d.lead_id, d.currency, COALESCE(d.monthly_value, d.setup_fee, 0) AS amount,
                l.campaign_id AS first_campaign_id
         FROM opportunities d
         JOIN leads l ON l.id = d.lead_id AND l.project_id = d.project_id
         JOIN campaign_members cm ON cm.project_id = l.project_id AND cm.lead_id = l.id AND cm.campaign_id = ?
         WHERE d.project_id = ? AND d.stage = 'WON' AND l.archived_at IS NULL`,
      )
      .all(campaignId, projectId) as Array<{
      lead_id: number;
      currency: string;
      amount: number;
      first_campaign_id: number | null;
    }>;

    const leadCampaignStmt = db.prepare(
      'SELECT campaign_id FROM campaign_members WHERE project_id=? AND lead_id=? ORDER BY added_at ASC, id ASC',
    );
    const dealInputs: CampaignDealInput[] = wonDealRows.map((d) => {
      // Opportunities can close independently of the company stage.
      wonCompanies.add(d.lead_id);
      const memberships = (
        leadCampaignStmt.all(projectId, d.lead_id) as Array<{ campaign_id: number }>
      ).map((r) => r.campaign_id);
      if (d.first_campaign_id !== null && !memberships.includes(d.first_campaign_id)) {
        memberships.unshift(d.first_campaign_id);
      }
      const firstCampaignId = d.first_campaign_id ?? memberships[0] ?? campaignId;
      return {
        lead_id: d.lead_id,
        currency: d.currency || 'USD',
        amount: Number(d.amount) || 0,
        campaign_ids: memberships,
        first_campaign_id: firstCampaignId,
      };
    });

    const attribution = computeCampaignAttribution(
      campaignId,
      dealInputs,
      readDealCurrencies(db),
    );

    return {
      campaign_id: campaignId,
      cost: { amount: camp.actual_cost, currency: camp.cost_currency },
      companies: memberRows.length,
      qualified,
      replies,
      wins: wonCompanies.size,
      first_touch_wins: attribution.first_touch_wins,
      revenue_won: {
        first_touch: attribution.first_touch,
        even_split: attribution.even_split,
      },
    };
  }

  app.get('/api/settings/imt-lists', (_req, res) => {
    res.json(readImtLists(db));
  });

  app.put('/api/settings/imt-lists', adminOnly, (req, res) => {
    const parsed = imtListsSchema.parse(req.body);
    const saved = saveImtLists(db, parsed);
    audit(
      db,
      null,
      req.user.name,
      'settings.imt_lists_updated',
      `${saved.lanes.length} lanes, ${saved.channels.length} channels`,
    );
    res.json(saved);
  });

  app.get('/api/projects/:projectId/campaigns', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json({
      campaigns: listProjectCampaigns(db, project.id, req.query.focus),
      recent_leads: listRecentCampaignLeads(db, project.id),
    });
  });

  app.post('/api/projects/:projectId/campaigns', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.status(201).json(createCampaign(project, req.user, req.body));
  });
  function createCampaign(project: Project, user: User, body: unknown) {
    const input = validateCampaignFields(project, body);
    return db.transaction(() => {
      checkCampaignName(db, project.id, input.name);
      const token = crypto.randomBytes(32).toString('hex');
      const tokenHash = hash(token);
      const tokenEnc = secrets.encrypt(token);
      const stamp = now();
      const id = Number(
        db
          .prepare(
            `INSERT INTO campaigns (
              project_id, name, campaign_type, channel, brand_id, service, lane,
              start_date, end_date, actual_cost, cost_currency,
              headline, intro, consent_text, privacy_url, assign_to,
              status, daily_cap, token_hash, token_enc, revision,
              created_by_id, created_by, created_at, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'DRAFT',?,?,?,1,?,?,?,?)`,
          )
          .run(
            project.id,
            input.name,
            input.campaign_type,
            input.channel,
            input.brand_id,
            input.service,
            input.lane,
            input.start_date,
            input.end_date,
            input.actual_cost,
            input.cost_currency,
            input.headline,
            input.intro,
            input.consent_text,
            input.privacy_url,
            input.assign_to,
            input.daily_cap,
            tokenHash,
            tokenEnc,
            user.id,
            user.name,
            stamp,
            stamp,
          ).lastInsertRowid,
      );
      audit(db, project.id, user.name, 'campaign.created', input.name);
      return getCampaignRow(db, project.id, id);
    })();
  }

  app.put('/api/projects/:projectId/campaigns/:id', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const existing = db
      .prepare('SELECT id FROM campaigns WHERE project_id=? AND id=?')
      .get(project.id, campaignId) as { id: number } | undefined;
    if (!existing) throw new HttpError(404, 'Campaign not found in this project.');
    const input = validateCampaignFields(project, req.body);
    const updated = db.transaction(() => {
      const duplicate = db
        .prepare('SELECT 1 FROM campaigns WHERE project_id=? AND id<>? AND lower(name)=lower(?)')
        .get(project.id, campaignId, input.name);
      if (duplicate) {
        throw new HttpError(409, 'A campaign with that name already exists in this project.');
      }
      db.prepare(
        `UPDATE campaigns
         SET name=?, campaign_type=?, channel=?, brand_id=?, service=?, lane=?,
             start_date=?, end_date=?, actual_cost=?, cost_currency=?,
             headline=?, intro=?, consent_text=?, privacy_url=?, assign_to=?,
             daily_cap=?, revision=revision+1, updated_at=?
         WHERE project_id=? AND id=?`,
      ).run(
        input.name,
        input.campaign_type,
        input.channel,
        input.brand_id,
        input.service,
        input.lane,
        input.start_date,
        input.end_date,
        input.actual_cost,
        input.cost_currency,
        input.headline,
        input.intro,
        input.consent_text,
        input.privacy_url,
        input.assign_to,
        input.daily_cap,
        now(),
        project.id,
        campaignId,
      );
      audit(db, project.id, req.user.name, 'campaign.updated', input.name);
      return getCampaignRow(db, project.id, campaignId);
    })();
    res.json(updated);
  });

  app.post('/api/projects/:projectId/campaigns/:id/status', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const updated = setCampaignStatus(project, req.user, campaignId, req.body);
    res.json(updated);
  });

  function setCampaignStatus(project: Project, user: User, campaignId: number, body: unknown) {
    if (user.role !== 'admin') throw new HttpError(403, 'You cannot make this change.');
    const input = statusSchema.parse(body);
    const updated = db.transaction(() => {
      const row = db
        .prepare(
          'SELECT id, name, brand_id, service, lane, consent_text, status FROM campaigns WHERE project_id=? AND id=?',
        )
        .get(project.id, campaignId) as
        | {
            id: number;
            name: string;
            brand_id: number;
            service: string;
            lane: string;
            consent_text: string;
            status: CampaignStatus;
          }
        | undefined;
      if (!row) throw new HttpError(404, 'Campaign not found in this project.');

      if (input.status === 'LIVE') {
        const brand = readActiveBrand(db, row.brand_id);
        const lanes = readLanes(db);
        const consent = row.consent_text.trim();
        if (
          !brand ||
          !row.service.trim() ||
          !brand.services.includes(row.service) ||
          !row.lane.trim() ||
          !lanes.includes(row.lane) ||
          !consent
        ) {
          throw new HttpError(409, 'Add a brand service and consent text first');
        }
        if (consent.length < 20 || consent.length > 600 || /[<>]/.test(consent)) {
          throw new HttpError(409, 'Check the consent wording first');
        }
      }

      db.prepare('UPDATE campaigns SET status=?, updated_at=? WHERE project_id=? AND id=?').run(
        input.status,
        now(),
        project.id,
        campaignId,
      );
      audit(
        db,
        project.id,
        user.name,
        input.status === 'LIVE' ? 'campaign.started' : 'campaign.paused',
        row.name,
      );
      return getCampaignRow(db, project.id, campaignId);
    })();
    return updated;
  }

  app.get('/api/projects/:projectId/campaigns/:id/link', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const row = db
      .prepare('SELECT token_enc FROM campaigns WHERE project_id=? AND id=?')
      .get(project.id, campaignId) as { token_enc: string } | undefined;
    if (!row) throw new HttpError(404, 'Campaign not found in this project.');
    const token = secrets.decrypt(row.token_enc);
    res.json({ url: buildCampaignUrl(origin, req, token) });
  });

  app.post('/api/projects/:projectId/campaigns/:id/rotate-link', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const newToken = db.transaction(() => {
      const row = db
        .prepare('SELECT id, name FROM campaigns WHERE project_id=? AND id=?')
        .get(project.id, campaignId) as { id: number; name: string } | undefined;
      if (!row) throw new HttpError(404, 'Campaign not found in this project.');
      const token = crypto.randomBytes(32).toString('hex');
      db.prepare(
        'UPDATE campaigns SET token_hash=?, token_enc=?, updated_at=? WHERE project_id=? AND id=?',
      ).run(hash(token), secrets.encrypt(token), now(), project.id, campaignId);
      audit(db, project.id, req.user.name, 'campaign.link_rotated', row.name);
      return token;
    })();
    res.json({ url: buildCampaignUrl(origin, req, newToken) });
  });

  app.get('/api/projects/:projectId/campaigns/:id/leads', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const camp = db
      .prepare('SELECT id, name FROM campaigns WHERE project_id=? AND id=?')
      .get(project.id, campaignId) as { id: number; name: string } | undefined;
    if (!camp) throw new HttpError(404, 'Campaign not found in this project.');

    const paging = z
      .object({
        page: z.coerce.number().int().min(1).max(100000).default(1),
        page_size: z.coerce.number().int().min(1).max(100).default(50),
      })
      .parse(req.query);

    const { count } = db
      .prepare(`SELECT COUNT(*) count FROM campaign_members m
        JOIN leads l ON l.project_id=m.project_id AND l.id=m.lead_id
        WHERE m.project_id=? AND m.campaign_id=? AND l.archived_at IS NULL`)
      .get(project.id, campaignId) as { count: number };
    const pages = Math.max(1, Math.ceil(count / paging.page_size));
    const page = Math.min(paging.page, pages);

    const rows = db
      .prepare(
        `SELECT l.*, a.name AS assigned_to_name, (${stageSql}) AS stage,
                (SELECT cm.body FROM lead_comments cm
                 WHERE cm.project_id = l.project_id AND cm.lead_id = l.id
                 ORDER BY cm.id ASC LIMIT 1) AS first_comment,
                (SELECT cs.ask FROM campaign_submissions cs
                 WHERE cs.project_id = l.project_id AND cs.lead_id = l.id AND cs.campaign_id=m.campaign_id
                 ORDER BY cs.id DESC LIMIT 1) AS submission_ask
         FROM campaign_members m
         JOIN leads l ON l.project_id=m.project_id AND l.id=m.lead_id
         LEFT JOIN accounts a ON a.id = l.assigned_to
         WHERE m.project_id = ? AND m.campaign_id = ? AND l.archived_at IS NULL
         ORDER BY l.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(project.id, campaignId, paging.page_size, (page - 1) * paging.page_size) as Array<
      Lead & { first_comment?: string | null; submission_ask?: string | null }
    >;

    const leads = rows.map(({ first_comment, submission_ask, ...row }) => {
      const stage = normalizeStageParam(row.stage ?? '') ?? defaultStage;
      const redacted = redactContact(row, stage);
      return {
        ...redacted,
        stage,
        campaign_name: camp.name,
        ask: String(
          submission_ask ||
            first_comment ||
            (row.intake_channel === 'campaign' ? '' : row.intake_detail) ||
            '',
        ),
      };
    });

    res.json({
      leads,
      total: count,
      page,
      pages,
      page_size: paging.page_size,
    });
  });

  app.get('/api/projects/:projectId/campaigns/:id/form-stats', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const camp = db
      .prepare('SELECT id FROM campaigns WHERE project_id=? AND id=?')
      .get(project.id, campaignId) as { id: number } | undefined;
    if (!camp) throw new HttpError(404, 'Campaign not found in this project.');

    const cutoffMs = nowMs() - 13 * 24 * 60 * 60 * 1000;
    const sinceDay = new Date(cutoffMs).toISOString().slice(0, 10);
    const days = db
      .prepare(
        `SELECT day, created, duplicate, spam, invalid, refused, capped
         FROM campaign_form_stats
         WHERE project_id = ? AND campaign_id = ? AND day >= ?
         ORDER BY day DESC`,
      )
      .all(project.id, campaignId, sinceDay) as CampaignFormDayStats[];

    const totals = {
      created: 0,
      duplicate: 0,
      spam: 0,
      invalid: 0,
      refused: 0,
      capped: 0,
    };
    for (const row of days) {
      totals.created += row.created;
      totals.duplicate += row.duplicate;
      totals.spam += row.spam;
      totals.invalid += row.invalid;
      totals.refused += row.refused;
      totals.capped += row.capped;
    }

    const body: CampaignFormStats = {
      campaign_id: campaignId,
      days,
      totals,
    };
    res.json(body);
  });

  app.get('/api/projects/:projectId/campaigns/:id/submissions', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const camp = db
      .prepare('SELECT id FROM campaigns WHERE project_id=? AND id=?')
      .get(project.id, campaignId) as { id: number } | undefined;
    if (!camp) throw new HttpError(404, 'Campaign not found in this project.');

    const rows = db
      .prepare(
        `SELECT s.id, s.project_id, s.campaign_id, s.campaign_revision, s.lead_id,
                s.outcome, s.company, s.contact_name, s.contact_email, s.contact_phone,
                s.ask, s.consent_text, s.consent_at, s.erased_at, s.created_at,
                (${stageSql}) AS stage
         FROM campaign_submissions s
         JOIN leads l ON l.project_id = s.project_id AND l.id = s.lead_id
         WHERE s.project_id = ? AND s.campaign_id = ?
         ORDER BY s.id DESC
         LIMIT 100`,
      )
      .all(project.id, campaignId) as Array<CampaignSubmission & { stage?: string }>;

    const submissions: CampaignSubmission[] = rows.map(({ stage: rawStage, ...row }) => {
      const stage = normalizeStageParam(rawStage ?? '') ?? defaultStage;
      return redactContact(row, stage);
    });
    res.json({ submissions });
  });

  app.delete(
    '/api/projects/:projectId/campaigns/:id/submissions/:submissionId/personal-data',
    adminOnly,
    (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const campaignId = positiveId(req.params.id);
      const submissionId = positiveId(req.params.submissionId);
      const camp = db
        .prepare('SELECT id, name FROM campaigns WHERE project_id=? AND id=?')
        .get(project.id, campaignId) as { id: number; name: string } | undefined;
      if (!camp) throw new HttpError(404, 'Campaign not found in this project.');

      const result = db.transaction(() => {
        const sub = db
          .prepare(
            'SELECT id, erased_at FROM campaign_submissions WHERE id=? AND project_id=? AND campaign_id=?',
          )
          .get(submissionId, project.id, campaignId) as
          | { id: number; erased_at: string | null }
          | undefined;
        if (!sub) throw new HttpError(404, 'Submission not found in this campaign.');

        const stamp = sub.erased_at ?? now();
        db.prepare(
          `UPDATE campaign_submissions
           SET contact_name='', contact_email='', contact_phone='', ask='',
               erased_at = COALESCE(erased_at, ?)
           WHERE id = ? AND project_id = ? AND campaign_id = ?`,
        ).run(stamp, submissionId, project.id, campaignId);
        db.prepare(
          `UPDATE lead_intake SET detail='' WHERE project_id=? AND submission_id=?`,
        ).run(project.id, submissionId);
        audit(
          db,
          project.id,
          req.user.name,
          'campaign.submission_erased',
          `${camp.name}: submission #${submissionId}`,
        );
        return { id: submissionId, erased_at: stamp };
      })();

      res.json(result);
    },
  );

  // Sales is blocked before this handler by salesGuard (not on salesAllowlist).
  app.put('/api/projects/:projectId/leads/:leadId/lane-channel', (req, res) => {
    if (req.user.role === 'sales') {
      throw new HttpError(403, 'Sales cannot do this.');
    }
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const input = laneChannelSchema.parse(req.body);

    db.transaction(() => {
      const fresh = db
        .prepare('SELECT id, name, assigned_to, lane, channel FROM leads WHERE id=? AND project_id=?')
        .get(leadId, project.id) as
        | {
            id: number;
            name: string;
            assigned_to: number | null;
            lane: string | null;
            channel: string | null;
          }
        | undefined;
      if (!fresh) throw new HttpError(404, 'Lead not found in this project.');
      if (req.user.role !== 'admin' && fresh.assigned_to !== req.user.id) {
        throw new HttpError(
          403,
          'Only the person who has this company, or a Manager, can change lane and channel.',
        );
      }

      const lanes = readLanes(db);
      const channels = readChannels(db);
      if (input.lane !== null && input.lane !== fresh.lane && !lanes.includes(input.lane)) {
        throw new HttpError(400, 'Choose a lane from the workspace lanes list.');
      }
      if (
        input.channel !== null &&
        input.channel !== fresh.channel &&
        !channels.includes(input.channel)
      ) {
        throw new HttpError(400, 'Choose a channel from the workspace channels list.');
      }

      const stamp = now();
      db.prepare('UPDATE leads SET lane=?, channel=?, updated_at=? WHERE id=? AND project_id=?').run(
        input.lane,
        input.channel,
        stamp,
        leadId,
        project.id,
      );

      const insertHistory = db.prepare(
        `INSERT INTO lead_field_history
          (project_id, lead_id, field, previous_value, new_value, origin, evidence, source_url, changed_at, changed_by)
         VALUES (?,?,?,?,?,'person','','',?,?)`,
      );
      if ((fresh.lane ?? '') !== (input.lane ?? '')) {
        insertHistory.run(
          project.id,
          leadId,
          'lane',
          fresh.lane ?? '',
          input.lane ?? '',
          stamp,
          req.user.name,
        );
      }
      if ((fresh.channel ?? '') !== (input.channel ?? '')) {
        insertHistory.run(
          project.id,
          leadId,
          'channel',
          fresh.channel ?? '',
          input.channel ?? '',
          stamp,
          req.user.name,
        );
      }

      audit(
        db,
        project.id,
        req.user.name,
        'lead.lane_changed',
        `${fresh.name}: lane ${input.lane ?? 'No lane'}, channel ${input.channel ?? 'Not set'}`,
      );
    })();

    res.json(getLead(db, project, leadId));
  });

  app.get('/api/projects/:projectId/campaigns/:id', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const campaign = getCampaignRow(db, project.id, campaignId);
    const payback = computePayback(project.id, campaignId);
    res.json({ campaign, payback });
  });

  app.get('/api/projects/:projectId/campaigns/:id/payback', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    res.json(computePayback(project.id, campaignId));
  });

  app.get('/api/projects/:projectId/campaigns/:id/members', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    getCampaignRow(db, project.id, campaignId);
    res.json({ members: listCampaignMembers(project.id, campaignId) });
  });

  app.post('/api/projects/:projectId/campaigns/:id/members', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const camp = getCampaignRow(db, project.id, campaignId);
    const input = z
      .object({
        lead_ids: z.array(z.number().int().positive()).min(1).max(200),
      })
      .strict()
      .parse(req.body ?? {});
    const uniqueIds = [...new Set(input.lead_ids)];

    const result = db.transaction(() => {
      const stamp = now();
      let added = 0;
      let skipped = 0;
      const insertStmt = db.prepare(
        `INSERT OR IGNORE INTO campaign_members
          (project_id, campaign_id, lead_id, member_status, status_override, added_by_id, added_by, added_at, updated_at)
         VALUES (?,?,?,'ADDED',0,?,?,?,?)`,
      );
      const setFirstStmt = db.prepare(
        'UPDATE leads SET campaign_id=? WHERE id=? AND project_id=? AND campaign_id IS NULL',
      );
      for (const leadId of uniqueIds) {
        const exists = db
          .prepare('SELECT id FROM leads WHERE id=? AND project_id=?')
          .get(leadId, project.id);
        if (!exists) throw new HttpError(404, `Company #${leadId} not found in this project.`);
        const resInsert = insertStmt.run(
          project.id,
          campaignId,
          leadId,
          req.user.id,
          req.user.name,
          stamp,
          stamp,
        );
        if (resInsert.changes > 0) {
          added++;
          // Keep leads.campaign_id as "first campaign" when unset.
          setFirstStmt.run(campaignId, leadId, project.id);
        } else {
          skipped++;
        }
      }
      if (added > 0) {
        audit(
          db,
          project.id,
          req.user.name,
          'campaign.members_added',
          `${camp.name}: added ${added} ${added === 1 ? 'company' : 'companies'}.`,
          req.user.id,
        );
      }
      return { added, skipped };
    })();

    res.status(201).json({
      ...result,
      members: listCampaignMembers(project.id, campaignId),
    });
  });

  app.patch('/api/projects/:projectId/campaigns/:id/members/:leadId', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const leadId = positiveId(req.params.leadId);
    const camp = getCampaignRow(db, project.id, campaignId);
    const input = z
      .object({
        member_status: z.enum(campaignMemberStatuses),
      })
      .strict()
      .parse(req.body ?? {});

    const updated = db
      .prepare(
        `UPDATE campaign_members
         SET member_status=?, status_override=1, updated_at=?
         WHERE project_id=? AND campaign_id=? AND lead_id=?`,
      )
      .run(input.member_status, now(), project.id, campaignId, leadId);
    if (!updated.changes) {
      throw new HttpError(404, 'This company is not a member of that campaign.');
    }
    audit(
      db,
      project.id,
      req.user.name,
      'campaign.member_status_updated',
      `${camp.name}: lead #${leadId} marked ${input.member_status}.`,
      req.user.id,
    );
    const member = listCampaignMembers(project.id, campaignId).find((m) => m.lead_id === leadId);
    res.json(member);
  });

  app.delete('/api/projects/:projectId/campaigns/:id/members/:leadId', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const campaignId = positiveId(req.params.id);
    const leadId = positiveId(req.params.leadId);
    const camp = getCampaignRow(db, project.id, campaignId);

    db.transaction(() => {
      const removed = db
        .prepare('DELETE FROM campaign_members WHERE project_id=? AND campaign_id=? AND lead_id=?')
        .run(project.id, campaignId, leadId);
      if (!removed.changes) {
        throw new HttpError(404, 'This company is not a member of that campaign.');
      }
      const leadRow = db
        .prepare('SELECT campaign_id FROM leads WHERE id=? AND project_id=?')
        .get(leadId, project.id) as { campaign_id: number | null } | undefined;
      if (leadRow && leadRow.campaign_id === campaignId) {
        const nextFirst = db
          .prepare(
            'SELECT campaign_id FROM campaign_members WHERE project_id=? AND lead_id=? ORDER BY added_at ASC, id ASC LIMIT 1',
          )
          .get(project.id, leadId) as { campaign_id: number } | undefined;
        db.prepare('UPDATE leads SET campaign_id=? WHERE id=? AND project_id=?').run(
          nextFirst?.campaign_id ?? null,
          leadId,
          project.id,
        );
      }
      audit(
        db,
        project.id,
        req.user.name,
        'campaign.member_removed',
        `${camp.name}: removed lead #${leadId}.`,
        req.user.id,
      );
    })();
    res.json({ ok: true });
  });

  app.get('/api/projects/:projectId/leads/:leadId/campaigns', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    const rows = db
      .prepare(
        `SELECT cm.campaign_id, c.name, c.campaign_type, c.channel, c.status,
                cm.member_status, cm.status_override, cm.added_at,
                l.outreach_status, (${stageSql}) AS stage,
                EXISTS (
                  SELECT 1 FROM incoming_messages i
                  WHERE i.project_id=l.project_id AND i.lead_id=l.id
                    AND i.reply_category IN ('INTERESTED','REFERRAL')
                ) AS has_positive_reply,
                EXISTS (
                  SELECT 1 FROM incoming_messages i
                  WHERE i.project_id=l.project_id AND i.lead_id=l.id
                    AND i.reply_category<>'OUT_OF_OFFICE'
                ) AS has_reply,
                (EXISTS (
                  SELECT 1 FROM email_messages m
                  WHERE m.project_id=l.project_id AND m.lead_id=l.id AND m.status='SENT'
                ) OR EXISTS (
                  SELECT 1 FROM call_logs cl
                  WHERE cl.project_id=l.project_id AND cl.lead_id=l.id
                )) AS has_sent,
                EXISTS (
                  SELECT 1 FROM sales_handoffs h
                  WHERE h.project_id=l.project_id AND h.lead_id=l.id
                ) AS has_handoff
         FROM campaign_members cm
         JOIN campaigns c ON c.id = cm.campaign_id AND c.project_id = cm.project_id
         JOIN leads l ON l.id = cm.lead_id AND l.project_id = cm.project_id
         WHERE cm.project_id = ? AND cm.lead_id = ?
         ORDER BY cm.added_at ASC, cm.id ASC`,
      )
      .all(project.id, lead.id) as Array<{
      campaign_id: number;
      name: string;
      campaign_type: string;
      channel: string;
      status: string;
      member_status: string;
      status_override: number;
      added_at: string;
      outreach_status: string;
      stage: string;
      has_positive_reply: number;
      has_reply: number;
      has_sent: number;
      has_handoff: number;
    }>;

    res.json({
      campaigns: rows.map((r) => ({
        campaign_id: r.campaign_id,
        name: r.name,
        campaign_type: r.campaign_type as CampaignType,
        channel: r.channel,
        status: r.status as CampaignStatus,
        member_status: deriveMemberStatus(r),
        is_first_campaign: lead.campaign_id === r.campaign_id,
        added_at: r.added_at,
      })),
    });
  });

  return { setCampaignStatus, createCampaign };
}
