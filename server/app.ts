import express, { type ErrorRequestHandler } from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import helmet from 'helmet';
import {createCompanyImage,imageHistory,imageFacts} from './company-image';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import { openDatabase, audit, hash, nameKey, websiteKey, now, type DB } from './database';
import { readBuildInfo } from './build-info';
import { createVideoAudit, installAudits } from './audit-routes';
import { getProfile, installPublicWorkspace, installWorkspaceProfile } from './workspace-profile';
import { workspaceProductName } from './workspace-profile-schema';
import { installWorkspaceExport, maintainExports } from './workspace-export-routes';
import { installAuth, adminOnly } from './auth';
import { installGuides } from './guides';
import { salesGuard } from './roles';
import { openCheckCounts, shareEvenly } from './assign-even';
import { createOutreach, installUnsubscribe } from './outreach';
import { installOpenTracking } from './funnel-opens';
import { dispatchProjectAlert, installAlerts, type SendWebhook } from './alerts';
import { createFunnels } from './funnels';
import { createMailbox } from './mailbox';
import { countInboxWaiting, installInbox } from './inbox';
import { installMailboxes } from './mailboxes';
import { defaultResolveTxt, type ResolveTxt } from './sending-dns';
import { installSendingPolicy } from './sending-policy';
import { installContactRhythm } from './contact-rhythm';
import { installDailyProgress } from './daily-progress';
import { installSystemEmail } from './system-email';
import { installSignupDomains } from './account-links';
import type { ReadInbox } from './imap';
import { installWorkspace, notifyLead, notifyLeadAssignment } from './workspace';
import { installNotifications, notifyProject } from './notifications';
import { installResearchLog, recordResearchPass } from './research-log';
import { installCompose } from './compose';
import { installEmailFiles } from './email-files';
import { installArchive } from './archive';
import { applyFoundConflicts, installDetailConflicts } from './detail-conflicts';
import { currentOrigin, recordFieldChanges } from './field-history';
import { installProjectDeletion } from './project-delete';
import { createQualificationJobs } from './qualification-jobs';
import { fetchWebsite, checkedUrl } from './network';
import { siteHealth } from './site-health';
import { crawlLimit, pagesRead, readSite } from './crawl';
import { webSearch, type WebSearch } from './web-search';
import { titleCase } from '../shared/text-format';
import { installResearchSettings, researchSearch } from './research-settings';
import { listActiveBrands } from './brand-schema';
import { installBrands } from './brands';
import { brandContextForLead, brandContextsForLeads } from './brand-suggestion';
import { leadBrandInfo, type Brand, type BrandScoreContext } from '../shared/brands';
import { installCampaigns } from './campaigns';
import { installCampaignForm } from './campaign-form';
import { readChannels, readLanes } from './workspace-lists';
import { extractDocument } from './documents';
import { preservedRecords, previousResearchContext } from './legacy';
import {
  analyzeTraining,
  generate,
  getAiConfig,
  leadServiceFit,
  presetForBase,
  publicSettings,
  qualify,
  type Generate,
  type AiConfig,
} from './ai';
import {
  assertProviderBase,
  installAiSettings,
  listModels,
  readStatus,
  recordStatus,
  type ListModels,
} from './ai-settings';
import { cleanKey, presetInfo, providerPresetIds } from '../shared/ai-providers';
import { getJevKey, installJevSettings } from './jev';
import {
  installQuickDecisions,
  quickDecisionFor,
  quickSummarySql,
  readQuickSummary,
} from './quick-decision';
import {
  createDecision,
  healthDecisionQuestions,
  isDecisionsModel,
  isOpenRouterBase,
  DEFAULT_JEV_MODEL,
} from './decisions';
import { countCallsDueToday, installCalls, recordCall } from './calls';
import { installAnalytics } from './analytics';
import {
  installRuleSuggestions,
  recordVersionRules,
  versionRulesByVersion,
  versionRulesForVersion,
} from './rule-suggestions';
import { installScorecard } from './scorecard';
import { extensionStoreUrl, extensionUsage, recordExtensionCapture } from './extension-usage';
import { installTeamActivity } from './team-activity';
import { installToday } from './today';
import { installCrm, leadCrm } from './crm';
import { installHandoff, readHandoff } from './handoff';
import { getQualifyThreshold, runRecommendation, installCheckDecision } from './check-decision';
import { installIntakeRoutes, latestIntakeByLead, recordIntake } from './intake';
import { hasWhatsAppConsentsForContact, installWhatsAppRoutes } from './whatsapp';
import { WHATSAPP_REMAINS_NOTICE } from '../shared/whatsapp';
import type { IntakeHow, LeadIntakeSummary } from '../shared/intake';
import {
  advanceStage,
  currentStage,
  markNotAFit,
  markQualified,
  qualifiesForStage,
  retrainingChangedByLead,
  retrainingChangedForLead,
  stageSql,
} from './stages';
import { countSalesNew, installSales, readWorkingHours } from './sales';
import { redactContact, stageOpen } from './gate';
import { defaultStage, normalizeStageParam, settledStages, type Stage } from '../shared/stages';
import {
  acceptSignal,
  bulkSignalsAction,
  dismissSignal,
  generateSignalProposal,
  handleCreateSignal,
  listSignals,
  projectSignalMembers,
  signalEvidence,
  updateSignalCompany,
  updateSignalWorkflow,
} from './signals';
import { createSignalPulls } from './signal-pulls';
import { fetchJson, type FetchJson, type FetchPage, type FetchText } from './signal-sources/types';
import type { DiscoverAtsBoardsFn } from './signal-sources/ats-discover';
import {
  defaultUpworkGraphql,
  defaultUpworkTokenExchange,
  getUpworkCredentials,
  getValidUpworkAccessToken,
  installUpworkSettings,
  type UpworkGraphqlRequest,
  type UpworkTokenExchange,
} from './upwork';
import {
  installGooglePlacesSettings,
  searchGooglePlaces,
  type GooglePlacesSearchFn,
} from './google-places';
import { installApiUsageRoutes, canSpendWithinCap, recordApiUsage } from './api-usage';
import { computeCostMicros, getAiPriceTable, costByFeatureSince, meteredGenerate, type MeteredGenerateContext } from './ai-cost';
import { installAiCostRoutes } from './ai-cost-routes';
import { installApolloIndex } from './apollo-index';
import {
  getTavilyConfig,
  installTavilySettings,
  searchTavily,
  type TavilySearchFn,
} from './tavily';
import { ensureTemplates } from './discovery-plan';
import { installOnboarding, createWorkspaceProject } from './onboarding';
import { guardGeneration, reserveSearch, enabled as featureEnabled, hasPlan, limitsFor } from './limits';
import { traceGeneration, traceDecisions, tracePlaces, traceQualification, traceWebSearch, withFeature, traceSend, traceModels, traceSearch } from './operations';
import { installInspection, eraseInspection } from './inspection';
import { createRequestTelemetry, tracedJob, linkQualification } from './request-telemetry';
import { installDiscovery } from './discovery';
import {
  facetWhere,
  installLeadFilters,
  leadFacetShape,
  leadOrder,
  leadSummary,
} from './lead-filters';
import { createLeadResearch } from './lead-research';
import { installDnaRoutes } from './dna';
import { addDnaCaptures, dnaEvidenceVersion, pruneSupersededDnaSources, type RobotsRequestFn } from './dna-sources';
import { createDnaRefresh, saveSnapshot } from './dna-refresh';
import { createTrainingLibrary } from './training-library';
import {
  HttpError,
  positiveId,
  projectSchema,
  leadSchema,
  rubricSchema,
  decisionSchema,
  feedbackSchema,
  callSchema,
  emailSettingsSchema,
  requiredText,
  text,
  webUrl,
} from './validation';
import { readImportRows, mapImportRows, storedListData } from './import';
import {
  checkImportLead,
  findDuplicate,
  importLeads,
  importRowsPath,
  insertLead,
  installLeadImport,
  listNameSchema,
  requireImportable,
} from './lead-import';
import { csvCell } from '../shared/csv';
import { criteriaTemplate, listCriteriaTemplates } from './criteria-templates';
import {
  assertAddress,
  assertMailHost,
  getEmailConfig,
  publicEmailSettings,
  saveEmailConfig,
  sendMail,
  type Send,
} from './email';
import { nextStepFor, nextStepBands, leadStatusFilters } from '../shared/types';
import type {
  Lead,
  LeadServiceFit,
  Project,
  Source,
  TrainingSnapshot,
  Evidence,
  User,
} from '../shared/types';

const sourceColumns = 'id,project_id,kind,title,url,content,filename,sha256,created_at';
const projectSelect = `SELECT p.*,
  (p.id=(SELECT CAST(value AS INTEGER) FROM meta WHERE key='starter_project_id')) is_starter,
  (SELECT COUNT(*) FROM leads WHERE project_id=p.id AND legacy_id IS NOT NULL) preserved_lead_count,
  (SELECT COUNT(*) FROM preserved_research WHERE project_id=p.id AND kind='contacts') preserved_contact_count,
  (SELECT COUNT(*) FROM preserved_research WHERE project_id=p.id AND kind<>'contacts') preserved_activity_count,
  (SELECT COUNT(*) FROM sources WHERE project_id=p.id) source_count,
  (SELECT COUNT(*) FROM project_members m JOIN accounts a ON a.id=m.account_id WHERE m.project_id=p.id AND a.removed_at IS NULL) member_count,
  (SELECT COUNT(*) FROM lead_feedback WHERE project_id=p.id AND applied_version IS NULL) pending_feedback_count,
  (SELECT COUNT(*) FROM leads WHERE project_id=p.id AND archived_at IS NULL) lead_count,
  (SELECT COUNT(*) FROM leads WHERE project_id=p.id AND archived_at IS NULL AND status='QUALIFIED' AND training_version=p.active_version AND qualified_revision=revision AND p.trained_revision=p.revision) qualified_count,
  (SELECT COUNT(*) FROM leads WHERE project_id=p.id AND archived_at IS NULL AND status<>'DISQUALIFIED' AND (status IN ('UNREVIEWED','NEEDS_REVIEW') OR training_version IS NOT p.active_version OR qualified_revision IS NOT revision OR p.trained_revision IS NOT p.revision)) review_count
  FROM projects p`;
const serializeProject = (row: Record<string, unknown>) => {
  const { rubric_json, ...rest } = row;
  return {
    ...rest,
    is_starter: Boolean(rest.is_starter),
    weak_site_opportunity: Boolean(rest.weak_site_opportunity),
    archived_at: (rest.archived_at as string | null) ?? null,
    archived_by: String(rest.archived_by ?? ''),
    rubric: JSON.parse(String(rubric_json)),
  } as unknown as Project;
};
/**
 * Administrators reach every project. A researcher reaches only assigned projects, and an
 * unassigned project is reported as missing so membership cannot be probed by ID.
 */
export function getProject(db: DB, id: number, user?: User) {
  const row = db.prepare(projectSelect + ' WHERE p.id=?').get(id) as
    Record<string, unknown> | undefined;
  if (!row || (user && !canReach(db, user, id))) throw new HttpError(404, 'Project not found.');
  return { ...serializeProject(row), sales_new_count: countSalesNew(db, id) };
}
export function canReach(db: DB, user: User, projectId: number) {
  return (
    user.role === 'admin' ||
    Boolean(
      db
        .prepare('SELECT 1 FROM project_members WHERE project_id=? AND account_id=?')
        .get(projectId, user.id),
    )
  );
}
function getSources(db: DB, projectId: number) {
  return db
    .prepare('SELECT ' + sourceColumns + ' FROM sources WHERE project_id=? ORDER BY id')
    .all(projectId) as Source[];
}
function trainingSnapshot(db: DB, project: Project): TrainingSnapshot {
  return {
    project: {
      name: project.name,
      description: project.description,
      website: project.website,
    },
    rubric: project.rubric,
    sources: getSources(db, project.id),
    // Accumulated reviewer corrections travel with the snapshot, so a published
    // version keeps the exact feedback it was approved against.
    feedback: db
      .prepare(
        'SELECT l.name lead_name,f.verdict,f.expected_decision,f.notes FROM lead_feedback f JOIN leads l ON l.id=f.lead_id WHERE f.project_id=? ORDER BY f.id DESC LIMIT 50',
      )
      .all(project.id) as TrainingSnapshot['feedback'],
  };
}
function changed(db: DB, id: number) {
  db.prepare('UPDATE projects SET revision=revision+1,updated_at=? WHERE id=?').run(now(), id);
}
function assertRevision(actual: number, expected: unknown) {
  if (positiveId(expected) !== actual)
    throw new HttpError(409, 'This record changed in another session. Refresh before saving.');
}
function serializeLeadBase(
  row: Lead,
  project: Project,
  activeBrands?: Brand[],
  qualifyThreshold?: number,
  brandContext?: BrandScoreContext & { service_fit?: LeadServiceFit },
  latestIntake?: LeadIntakeSummary | null,
  resultChangedAfterRetraining?: boolean,
): Lead & { stage: Stage } {
  const stale = Boolean(
    row.latest_run_id &&
    (row.training_version !== project.active_version ||
      row.qualified_revision !== row.revision ||
      project.revision !== project.trained_revision),
  );
  const stage: Stage = normalizeStageParam(row.stage ?? '') ?? defaultStage;
  const service_fit = storedServiceFit(row.service_fit);
  const brand_id = row.brand_id ?? null;
  const brand_fixed_at = row.brand_fixed_at ?? null;
  return {
    ...row,
    stage,
    reviewed: Boolean(row.reviewed),
    stale,
    result_changed_after_retraining: Boolean(resultChangedAfterRetraining),
    // A superseded result must not keep advertising an outreach step.
    next_step: stale ? 'NONE' : nextStepFor(row.status, row.score),
    service_fit,
    brand_id,
    brand_fixed_at,
    came_to_us_at: row.came_to_us_at ?? null,
    ...(latestIntake !== undefined ? { latest_intake: latestIntake } : {}),
    campaign_id: row.campaign_id ?? null,
    lane: row.lane ?? null,
    channel: row.channel ?? null,
    ...(activeBrands
      ? {
          brand: leadBrandInfo(
            { brand_id, service_fit: brandContext?.service_fit ?? service_fit },
            activeBrands,
            brandContext,
          ),
        }
      : {}),
    ...(qualifyThreshold !== undefined ? { qualify_threshold: qualifyThreshold } : {}),
    list_data: storedListData(row.list_data),
    ...('has_handoff' in row
      ? { has_handoff: Boolean((row as { has_handoff?: unknown }).has_handoff) }
      : {}),
    ...('quick_raw' in row
      ? {
          quick: readQuickSummary((row as { quick_raw?: unknown }).quick_raw, row, project),
          quick_raw: undefined,
        }
      : {}),
  };
}
function serializeLead(
  row: Lead,
  project: Project,
  activeBrands?: Brand[],
  qualifyThreshold?: number,
  brandContext?: BrandScoreContext & { service_fit?: LeadServiceFit },
  latestIntake?: LeadIntakeSummary | null,
  resultChangedAfterRetraining?: boolean,
): Lead {
  const base = serializeLeadBase(
    row,
    project,
    activeBrands,
    qualifyThreshold,
    brandContext,
    latestIntake,
    resultChangedAfterRetraining,
  );
  return redactContact(base, base.stage);
}
/** leads.service_fit as stored (server/service-fit-schema.ts); anything unreadable is none. */
function storedServiceFit(value: unknown): LeadServiceFit {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is LeadServiceFit[number] =>
            typeof item?.category === 'string' && (item.fit === 'GOOD' || item.fit === 'POSSIBLE'),
        )
      : [];
  } catch {
    return [];
  }
}
export const leadQuerySchema = z.object({
  search: text(200).default(''),
  q: text(200).default(''),
  status: z.enum(leadStatusFilters).default('ALL'),
  assigned_to: z.enum(['any', 'me']).default('any'),
  // The Filters panel: qualification, fit score, calls, industry, location, assignee, lead
  // status, research, service fit, date added and the sort order (server/lead-filters.ts).
  ...leadFacetShape,
  // Archived leads are hidden from every default list; 'only' lists them for restoring.
  archived: z.enum(['exclude', 'only']).default('exclude'),
});
/**
 * One filter definition, shared by the lead list and the CSV export so both agree.
 * Columns are qualified with `l.` so callers can join the assignee and call count.
 */
function leadFilter(project: Project, input: z.infer<typeof leadQuerySchema>, viewerId: number) {
  let where = 'l.project_id=?';
  const params: (string | number)[] = [project.id];
  where +=
    input.archived === 'only' ? ' AND l.archived_at IS NOT NULL' : ' AND l.archived_at IS NULL';
  const searchQuery = input.search || input.q;
  if (searchQuery) {
    where +=
      " AND (l.name LIKE ? ESCAPE '\\' OR l.website LIKE ? ESCAPE '\\' OR l.industry LIKE ? ESCAPE '\\' OR l.country LIKE ? ESCAPE '\\' OR l.city LIKE ? ESCAPE '\\' OR l.contact_name LIKE ? ESCAPE '\\')";
    const q = '%' + searchQuery.replace(/[\\%_]/g, '\\$&') + '%';
    params.push(q, q, q, q, q, q);
  }
  const current = [project.active_version || 0, project.trained_revision || 0, project.revision];
  const stale =
    '(l.training_version IS NOT ? OR l.qualified_revision IS NOT l.revision OR ? IS NOT ?)';
  if(input.status==='RESEARCH_QUEUE'){
    where+=" AND ("+stageSql+") IN ('NEW','ASSIGNED') AND (SELECT r.decision FROM reviews r JOIN qualification_runs q ON q.id=r.run_id WHERE q.project_id=l.project_id AND q.lead_id=l.id ORDER BY r.id DESC LIMIT 1)='NEEDS_REVIEW'";
  }else if (input.status === 'REVIEW_QUEUE') {
    // A lead someone disqualified by hand is off the queue: the decision it was waiting for
    // has been made, and nothing a later run says puts it back without someone asking.
    where +=
      " AND l.status<>'DISQUALIFIED' AND (l.status IN ('UNREVIEWED','NEEDS_REVIEW')" +
      ' OR l.assigned_to IS NOT NULL OR (l.latest_run_id IS NOT NULL AND ' +
      stale +
      '))';
    params.push(...current);
  } else if (input.status === 'STALE') {
    where += ' AND l.latest_run_id IS NOT NULL AND ' + stale;
    params.push(...current);
  } else if (input.status === 'NO_WEBSITE') {
    where += " AND l.website=''";
  } else if (input.status === 'NEEDS_RESEARCH') {
    // The facts a qualification actually leans on. Deliberately not "any blank field": a
    // blank contact role is normal on a good record, so that would match almost everything
    // and tell nobody anything.
    where += " AND (l.website='' OR l.industry='' OR (l.city='' AND l.country=''))";
  } else if (input.status === 'ASSIGNED') {
    where += ' AND l.assigned_to IS NOT NULL';
  } else if (input.status === 'UNASSIGNED') {
    where += " AND l.assigned_to IS NULL AND (" + stageSql + ") IN ('NEW','ASSIGNED')";
  } else if (
    input.status === 'CALL_READY' ||
    input.status === 'SEND_EMAIL' ||
    input.status === 'REVIEW_WITH_CLIENT'
  ) {
    // Mirrors nextStepFor: outreach bands only describe results from the current training.
    const band =
      input.status === 'CALL_READY'
        ? " AND l.status='QUALIFIED' AND l.score>=" + nextStepBands.call
        : input.status === 'SEND_EMAIL'
          ? " AND l.status='QUALIFIED' AND l.score>=" +
            nextStepBands.email +
            ' AND l.score<' +
            nextStepBands.call
          : " AND (l.status='NEEDS_REVIEW' OR (l.status='QUALIFIED' AND l.score>=" +
            nextStepBands.review +
            ' AND l.score<' +
            nextStepBands.email +
            '))';
    where +=
      band +
      ' AND l.latest_run_id IS NOT NULL AND l.training_version IS ? AND l.qualified_revision IS l.revision AND ? IS ?';
    params.push(...current);
  } else if (input.status !== 'ALL') {
    where += ' AND l.status=?';
    params.push(input.status);
  }
  if (input.assigned_to === 'me') {
    where += ' AND l.assigned_to=?';
    params.push(viewerId);
  }
  where += facetWhere(project, input, params, { viewerId });
  return { where, params };
}
function getRawLead(db: DB, project: Project, id: number): Lead {
  const row = db
    .prepare('SELECT l.*,(' + stageSql + ') stage FROM leads l WHERE l.id=? AND l.project_id=?')
    .get(id, project.id) as Lead | undefined;
  if (!row) throw new HttpError(404, 'Lead not found in this project.');
  return row;
}
function getInternalLead(db: DB, project: Project, id: number): Lead {
  const raw = getRawLead(db, project, id);
  return serializeLeadBase(
    raw,
    project,
    listActiveBrands(db),
    getQualifyThreshold(db),
    brandContextForLead(db, raw),
    undefined,
    retrainingChangedForLead(db, project.id, raw),
  );
}
function getLead(db: DB, project: Project, id: number) {
  const raw = getRawLead(db, project, id);
  return serializeLead(
    raw,
    project,
    listActiveBrands(db),
    getQualifyThreshold(db),
    brandContextForLead(db, raw),
    undefined,
    retrainingChangedForLead(db, project.id, raw),
  );
}

export function createApp(options: {
  dataDir: string;
  legacyPath?: string;
  production?: boolean;
  origin?: string;
  generate?: Generate;
  createDecision?: typeof createDecision;
  fetchWebsite?: typeof fetchWebsite;
  /** Web search for lead research (server/web-search.ts); tests pass a stub, never OpenRouter. */
  webSearch?: WebSearch;
  fetchJson?: FetchJson;
  fetchText?: FetchText;
  fetchPage?: FetchPage;
  /** Optional publicRequest-compatible robots.txt transport seam for offline tests. */
  robotsRequest?: RobotsRequestFn;
  discoverAtsBoards?: DiscoverAtsBoardsFn;
  googlePlacesSearch?: GooglePlacesSearchFn;
  tavilySearch?: TavilySearchFn;
  upworkGraphql?: UpworkGraphqlRequest;
  upworkTokenExchange?: UpworkTokenExchange;
  extractDocument?: typeof extractDocument;
  sendMail?: Send;
  readInbox?: ReadInbox;
  /** DNS TXT lookup seam for SPF/DKIM/DMARC checks (tests pass a stub). */
  resolveTxt?: ResolveTxt;
  sendWebhook?: SendWebhook;
  /** Asks an AI provider which models a key may use (tests pass a stub). */
  listModels?: ListModels;
  /** False leaves qualification jobs to the caller, which steps them (tests). */
  runJobs?: boolean;
  /** Overrides both concurrency-pool deadlines, so a test need not wait minutes for one. */
  poolDeadlineMs?: number;
  /** How long the research pass gets before qualification goes ahead without it. */
  researchDeadlineMs?: number;
  /** How often a lead in progress re-reads the job's stop flag. Tests shorten it. */
  haltPollMs?: number;
  /** How long a stop waits for the lead in progress before leaving it. Tests shorten it. */
  stopGraceMs?: number;
  /** Interval for the scheduled DNA refresh timer (defaults to 5 minutes). Tests shorten it. */
  dnaRefreshIntervalMs?: number;
  /** Optional wall clock override used by the sales module so tests can fix "now". */
  clock?: () => number;
  /** Optional override for the sandbox guides directory (tests pass a fixture directory). */
  guidesDir?: string;
}) {
  const production = options.production || false;
  const build = readBuildInfo();
  const { db, secrets } = openDatabase(options.dataDir, options.legacyPath);
  const callAi = guardGeneration(db, traceGeneration(options.generate || generate));
  const decide = traceDecisions(options.createDecision || createDecision);
  const readWebsite = options.fetchWebsite || fetchWebsite;
  const readDocument = options.extractDocument || extractDocument;
  const deliver = traceSend(options.sendMail || sendMail);
  const app = express();
  const requestTelemetry = createRequestTelemetry(db);
  app.use(requestTelemetry.middleware);
  app.disable('x-powered-by');
  if (production && !options.origin?.startsWith('https://'))
    throw new Error('Production requires INNOVISTA_ORIGIN with an HTTPS origin.');
  if (process.env.INNOVISTA_TRUST_PROXY === '1') app.set('trust proxy', 1);
  const origin = options.origin ? new URL(options.origin).origin : '';
  const clock = options.clock ?? Date.now;
  const outreach = createOutreach(db, deliver, origin, clock, (projectId,leadId)=>{
    const project=getProject(db,projectId);
    return JSON.stringify(imageFacts(db,project,getLead(db,project,leadId)));
  });
  const funnels = createFunnels({
    db,
    secrets,
    publicOrigin: origin,
    outreach,
    getProject,
    generate: callAi,
    clock,
  });
  const mailboxAiCtx = new AsyncLocalStorage<MeteredGenerateContext>();
  const mailboxGenerate: Generate = (config, system, input, opts) => {
    const ctx = mailboxAiCtx.getStore() ?? {
      feature: system.includes('classify inbound') ? 'reply_classification' : 'drafts',
      projectId: null,
      leadId: null,
      actor: '',
    };
    return meteredGenerate(db, callAi, ctx)(config, system, input, opts);
  };
  const mailbox = createMailbox({
    db,
    secrets,
    getProject,
    readInbox: options.readInbox,
    generate: mailboxGenerate,
    onReplyAlert: (info) => {
      const subjectPart = info.subject ? ` — "${info.subject}"` : '';
      void dispatchProjectAlert(
        db,
        secrets,
        info.projectId,
        'reply',
        {
          text: `New email reply from ${info.leadName}${subjectPart}`,
          lead_id: info.leadId,
          lead_name: info.leadName,
          ...(origin ? { link: `${origin}/projects/${info.projectId}/leads/${info.leadId}` } : {}),
          details: {
            message_id: info.messageId,
            category: info.category,
          },
        },
        options.sendWebhook,
      );
    },
  });
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: production ? ["'self'"] : ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: production ? ["'self'"] : ["'self'", 'ws://localhost:*', 'ws://127.0.0.1:*'],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'self'"],
          upgradeInsecureRequests: production ? [] : null,
        },
      },
      strictTransportSecurity: production ? { maxAge: 31536000 } : false,
      xFrameOptions: { action: 'deny' },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const host = req.headers.host || '';
    const allowedHosts = origin
      ? [
          new URL(origin).host,
          'localhost:' + (process.env.PORT || 3000),
          '127.0.0.1:' + (process.env.PORT || 3000),
        ]
      : [];
    if (
      origin
        ? !allowedHosts.includes(host)
        : !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host)
    )
      return res.status(403).json({ error: 'Unrecognized host.' });
    if (/^\/api(?:\/|$)/i.test(req.path)) {
      res.setHeader('Cache-Control', 'no-store');
      const expectedOrigin = origin || 'http://' + host;
      if (req.headers.origin && req.headers.origin !== expectedOrigin)
        return res.status(403).json({ error: 'Cross-origin request refused.' });
      if (
        !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
        req.headers['x-requested-with'] !== 'Innovista'
      )
        return res.status(403).json({ error: 'Request verification header required.' });
    }
    next();
  });
  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: 240,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many requests. Retry shortly.' },
    }),
  );
  // Chosen import rows can be far above 1 MB; that route parses its own body after sign-in.
  // Public campaign forms only accept 8 KB urlencoded POSTs and handle their own parsing.
  const parseJson = express.json({ limit: '1mb' });
  const publicCampaignPath = /^\/c(?:\/|$)/i;
  app.use((req, res, next) =>
    importRowsPath.test(req.path) || publicCampaignPath.test(req.path)
      ? next()
      : parseJson(req, res, next),
  );
  installUnsubscribe(app, db);
  installCampaignForm(app, { db, secrets, origin, clock: options.clock });
  installOpenTracking(app, db, {
    onHotOpen: (event) => {
      if (!db.open) return;
      let leadRow: { name: string } | undefined;
      try {
        leadRow = db
          .prepare('SELECT name FROM leads WHERE project_id=? AND id=?')
          .get(event.projectId, event.leadId) as { name: string } | undefined;
      } catch {
        return;
      }
      const leadName = leadRow?.name || 'Lead #' + event.leadId;
      void dispatchProjectAlert(
        db,
        secrets,
        event.projectId,
        'hot_open',
        {
          text: `Hot email open: ${leadName} opened step ${event.step + 1} (${event.openCount}×)`,
          lead_id: event.leadId,
          lead_name: leadName,
          ...(origin
            ? { link: `${origin}/projects/${event.projectId}/leads/${event.leadId}` }
            : {}),
          details: {
            open_count: event.openCount,
            step: event.step + 1,
            enrollment_id: event.enrollmentId,
          },
        },
        options.sendWebhook,
      );
    },
  });
  installPublicWorkspace(app, db);
  installAuth(app, db, production, { secrets, deliver, origin });
  installWorkspaceProfile(app, db);
  requestTelemetry.install(app,()=>{
    const prices=getAiPriceTable(db);
    return (model,input,output)=>computeCostMicros(input,output,model,prices);
  });
  installWorkspaceExport(app, db, options.dataDir);
  installInspection(app, db, secrets, requestTelemetry);
  installGuides(app, { origin, guidesDir: options.guidesDir });
  app.use('/api/projects/:projectId', salesGuard);
  // Archived projects are read-only for every non-GET/HEAD project route except restore and delete.
  // Unassigned callers fall through so the route's getProject answers 404 without revealing state.
  app.use('/api/projects/:projectId', (req, _res, next) => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    // Use the same ID parser as the handlers protected by this guard.
    const projectId = positiveId(req.params.projectId);
    const rel = req.path.replace(/\/+$/, '');
    if (method === 'POST' && /^\/(restore|archive)$/i.test(rel)) return next();
    if (method === 'DELETE' && rel === '') return next();
    const row = db.prepare('SELECT archived_at FROM projects WHERE id=?').get(projectId) as
      | { archived_at: string | null }
      | undefined;
    if (!row || !canReach(db, req.user, projectId)) return next();
    if (row.archived_at) throw new HttpError(409, 'This project is archived. Restore it first.');
    next();
  });
  installAudits(app, db, canReach);
  installWorkspace(app, db, getProject);
  const imageRoute='/api/projects/:projectId/leads/:leadId/image';
  app.get(imageRoute,(req,res)=>{
    const project=getProject(db,positiveId(req.params.projectId),req.user);
    const lead=getLead(db,project,positiveId(req.params.leadId));
    const {current,history}=imageHistory(db,project.id,lead.id);
    let stale=true;
    if(current && current.revision===lead.revision) {
      try { stale=JSON.stringify(current.facts)!==JSON.stringify(imageFacts(db,project,lead)); }
      catch(error){if(!(error instanceof HttpError && error.status===409)) throw error;}
    }
    res.json({current:current?{...current,stale}:null,history});
  });
  app.post(imageRoute,rateLimit({windowMs:900000,limit:30,keyGenerator:req=>String(req.user.id),standardHeaders:'draft-8',legacyHeaders:false}),async(req,res)=>{
    const project=getProject(db,positiveId(req.params.projectId),req.user);
    const lead=getLead(db,project,positiveId(req.params.leadId));
    const {created,image}=await createCompanyImage(db,project,lead,req.user);
    res.status(created?201:200).json(image);
  });
  installLeadFilters(app, {
    db,
    getProject,
    scope: (project, user) => leadFilter(project, leadQuerySchema.parse({}), user.id),
  });
  installNotifications(app, db);
  installResearchLog(app, db, getProject);
  funnels.install(app);
  app.post(
    '/api/projects/:projectId/leads/:leadId/incoming/:messageId/analyze',
    (req, _res, next) => {
      const p = Number(req.params.projectId);
      const l = Number(req.params.leadId);
      mailboxAiCtx.run(
        {
          feature: 'reply_classification',
          projectId: Number.isInteger(p) && p > 0 ? p : null,
          leadId: Number.isInteger(l) && l > 0 ? l : null,
          actor: req.user?.name || '',
        },
        next,
      );
    },
  );
  app.post(
    '/api/projects/:projectId/leads/:leadId/incoming/:messageId/suggest-reply',
    (req, _res, next) => {
      const p = Number(req.params.projectId);
      const l = Number(req.params.leadId);
      mailboxAiCtx.run(
        {
          feature: 'drafts',
          projectId: Number.isInteger(p) && p > 0 ? p : null,
          leadId: Number.isInteger(l) && l > 0 ? l : null,
          actor: req.user?.name || '',
        },
        next,
      );
    },
  );
  mailbox.install(app);
  installInbox(app, { db, getProject, clock });
  installCalls(app, db, getProject);
  installContactRhythm(app, { db, getProject });
  installAlerts(app, { db, secrets, getProject, origin, sendWebhook: options.sendWebhook });
  installCrm(app, db, getProject);
  installCampaigns(app, {
    db,
    secrets,
    getProject,
    getLead,
    assertAssignee,
    origin,
    clock: options.clock,
  });
  installHandoff(app, db, getProject);
  installIntakeRoutes(app, { db, getProject, getLead });
  installWhatsAppRoutes(app, { db, getProject, getLead });
  installSales(app, db, getProject, options.clock);
  installAnalytics(app, { db, getProject, getFunnelCounts: funnels.counts });
  installRuleSuggestions(app, {
    db,
    getProject,
    getAiModel: () => getAiConfig(db, secrets).model,
  });
  installScorecard(app, { db, getProject, clock: options.clock });
  app.get('/api/workspace/limits', adminOnly, (_req, res) => {
    if (!hasPlan(db)) throw new HttpError(404, 'No plan configured.');
    res.json(limitsFor(db));
  });
  app.get('/api/account/extension', (_req, res) => {
    if (!featureEnabled(db,'extension')) {
      res.json({enabled:false,store_url:'',download_url:''});
      return;
    }
    res.json({
      store_url: extensionStoreUrl(),
      download_url:
        production && existsSync('dist/dist-extension.zip') ? '/dist-extension.zip' : '',
    });
  });
  app.get('/api/admin/extension/usage', adminOnly, (req, res) => {
    if (!featureEnabled(db, 'extension')) return void res.json({enabled:false, rows:[]});
    res.json({ rows: extensionUsage(db, req.query) });
  });
  installTeamActivity(app, db, options.clock);
  installToday(app, db, getProject, options.clock);
  app.post('/api/projects/:projectId/signals', async (req, res) => {
    const chromeCapture = req.get('X-Innovista-Capture') === 'chrome';
    let scopedProject: number | null = null;
    try {
      const projectId = positiveId(req.params.projectId);
      const getScopedProject = () => {
        scopedProject = null;
        const project = getProject(db, projectId, req.user);
        scopedProject = project.id;
        return project;
      };
      const signalGenerate: Generate = (config, system, input, opts) =>
        meteredGenerate(db, callAi, {
          feature: 'other',
          projectId: scopedProject,
          actor: req.user.name,
        })(config, system, input, opts);
      const result = await handleCreateSignal(
        { db, generate: signalGenerate, config: () => getAiConfig(db, secrets) },
        getScopedProject,
        req.user.name,
        req.body,
        chromeCapture
          ? ({ signal, duplicate }) =>
              recordExtensionCapture(
                db,
                req.user.id,
                signal.project_id,
                duplicate ? 'duplicate' : 'saved',
                signal.id,
              )
          : undefined,
      );
      res.status(result.status).json(result.body);
    } catch (error) {
      if (chromeCapture) recordExtensionCapture(db, req.user.id, scopedProject, 'refused');
      throw error;
    }
  });
  app.get('/api/projects/:projectId/signals', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json({ signals: listSignals(db, project, req.query), source_queries: true });
  });
  app.get('/api/projects/:projectId/signals/context', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json({
      members: projectSignalMembers(db, project.id),
      upwork_connected: Boolean(getUpworkCredentials(db, secrets).accessToken),
    });
  });
  app.post('/api/projects/:projectId/signals/:signalId/dismiss', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json({
      signal: dismissSignal(db, project, positiveId(req.params.signalId), req.user.name),
    });
  });
  app.post('/api/projects/:projectId/signals/:signalId/accept', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(acceptSignal(db, project, positiveId(req.params.signalId), req.user.name, req.user.id));
  });
  app.patch('/api/projects/:projectId/signals/:signalId/workflow', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json({
      signal: updateSignalWorkflow(
        db,
        project,
        positiveId(req.params.signalId),
        req.user.name,
        req.body,
      ),
    });
  });
  app.patch('/api/projects/:projectId/signals/:signalId/company', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json({
      signal: updateSignalCompany(
        db,
        project,
        positiveId(req.params.signalId),
        req.user.name,
        req.body,
      ),
    });
  });
  const searchWeb = traceWebSearch(input => reserveSearch(db, 1, () => (options.webSearch || webSearch)(input)));
  const upworkTokenExchange = options.upworkTokenExchange ?? defaultUpworkTokenExchange;
  const upworkGraphql = options.upworkGraphql ?? defaultUpworkGraphql;
  const upworkPullLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 60,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: 'Source pull limit reached (60 manual runs per 15 minutes). Wait and retry.',
    },
  });
  const rawTavilySearch: TavilySearchFn = params => reserveSearch(db, 1, () => (options.tavilySearch ?? searchTavily)(params));
  const tavilySearch=traceSearch(rawTavilySearch,false);
  const signalPulls = createSignalPulls({
    db,
    getProject,
    getAiConfig: () => getAiConfig(db, secrets),
    generate: meteredGenerate(db, callAi, { feature: 'other', projectId: null, actor: 'signal-pull' }),
    fetchJson: options.fetchJson ?? fetchJson,
    fetchText: options.fetchText,
    fetchPage: options.fetchPage ?? readWebsite,
    discoverAtsBoards: options.discoverAtsBoards,
    // Tavily-first waterfall for Buying Signals web pulls (falls back to OpenRouter when off/capped).
    webSearch: async ({ query }) => {
      const tKey = getTavilyConfig(db, secrets).key;
      if (tKey && canSpendWithinCap(db, 'tavily', 1)) {
        const res = await tavilySearch({ apiKey: tKey, query, maxResults: 5 });
        recordApiUsage(db, {
          provider: 'tavily',
          action: 'signals',
          units: 1,
          detail: query.slice(0, 120),
        });
        return res.map((r) => ({ url: r.url, title: r.title }));
      }
      const orKey = getJevKey(db, secrets).key;
      if (!canSpendWithinCap(db, 'openrouter_web', 1))
        throw new HttpError(409, 'Monthly search allowance reached.');
      const hits = await searchWeb({ query, apiKey: orKey });
      if (orKey) {
        recordApiUsage(db, {
          provider: 'openrouter_web',
          action: 'signals',
          units: 1,
          detail: query.slice(0, 120),
        });
      }
      return hits;
    },
    upworkGraphql: async () => ({
      accessToken: await getValidUpworkAccessToken(db, secrets, upworkTokenExchange),
      graphql: upworkGraphql,
    }),
    getDefaultUpworkInterval: () => getUpworkCredentials(db, secrets).defaultInterval,
    manualRunLimit: upworkPullLimit,
    onHighUpworkSignal: (info) => {
      void dispatchProjectAlert(
        db,
        secrets,
        info.projectId,
        'high_upwork',
        {
          text: `High-winability Upwork signal (${info.score}/100): ${info.title}`,
          signal_id: info.signalId,
          ...(origin ? { link: `${origin}/projects/${info.projectId}/signals` } : {}),
          details: {
            winability_score: info.score,
            ...(info.matchedCategory ? { category: info.matchedCategory } : {}),
            ...(info.budget !== null ? { budget: info.budget } : {}),
            job_type: info.jobType,
          },
          upwork_score: info.score,
        },
        options.sendWebhook,
      );
    },
  });
  signalPulls.install(app);
  const leadResearch = createLeadResearch({
    db,
    getProject,
    generate: callAi,
    fetchPage: readWebsite,
    search: (ctx) => researchSearch(db, secrets, searchWeb, tavilySearch, ctx),
  });
  leadResearch.install(app);
  // "Use website value" for a detail the latest qualification found stated differently.
  installDetailConflicts(app, { db, getProject });
  const trainingLibrary = createTrainingLibrary({ db, getProject });
  trainingLibrary.install(app);
  installEmailFiles(app, { db, getProject });
  installCompose(app, { db, secrets, getProject, getLead, outreach, funnels, generate: callAi, clock, videoAudit: createVideoAudit(db) });
  installArchive(app, { db, getProject });
  installProjectDeletion(app, {
    db,
    dataDir: options.dataDir,
    getProject,
    mailboxSyncing: mailbox.syncing,
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 5_000_000,
      files: 1,
      fields: 5,
      fieldSize: 4000,
      parts: 7,
    },
  });
  // Dedicated larger limit for lead CSV / multi-sheet XLSX pre-import slicing (Apollo exports).
  const importUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 50_000_000,
      files: 1,
      fields: 12,
      fieldSize: 4000,
      parts: 15,
    },
  });
  const expensiveLimit = rateLimit({
    windowMs: 15 * 60_000,
    // Raised from 100 on request: reviewers working a list by hand were hitting the ceiling and
    // reading the 429 as the qualifier being broken. Still a real cap on spend — it bounds what a
    // single account can trigger in a quarter hour, and refused requests count toward it, so
    // hammering the button does not drain the window faster.
    //
    // Bulk work should not come through here at all: the qualification job runner calls
    // qualifyLead in-process and spends none of this budget.
    limit: 500,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error:
        'Analysis limit reached (500 AI runs per 15 minutes). Wait for the window to reset, or start a qualification job instead of analysing one lead at a time.',
    },
  });
  installAiSettings(app, {
    db,
    secrets,
    list: traceModels(options.listModels || listModels),
    limit: expensiveLimit,
  });
  // Fast decisions (TypeSafe Jev): its own budget, since one call is a fraction of a cent and a
  // second, and screening a page of leads must not use up the detailed qualification's budget.
  const decisionLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 200,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: 'Fast decision limit reached (200 requests per 15 minutes). Wait, then continue.',
    },
  });
  installJevSettings(app, { db, secrets, decide, limit: decisionLimit });
  installUpworkSettings(app, {
    db,
    secrets,
    limit: upworkPullLimit,
    graphql: upworkGraphql,
    tokenExchange: upworkTokenExchange,
  });
  app.post(
    '/api/projects/:projectId/signals/:signalId/proposal',
    expensiveLimit,
    async (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      res.json({
        signal: await generateSignalProposal(
          {
            db,
            generate: meteredGenerate(db, callAi, {
              feature: 'drafts',
              projectId: project.id,
              actor: req.user.name,
            }),
            config: () => getAiConfig(db, secrets),
          },
          project,
          positiveId(req.params.signalId),
          req.user.name,
        ),
      });
    },
  );
  installResearchSettings(app, { db, secrets });
  installBrands(app, { db, getProject, getLead });
  const quickDecisions = installQuickDecisions(app, {
    db,
    secrets,
    getProject,
    decide,
    readWebsite,
    limit: decisionLimit,
  });
  const mailLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 60,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Email send limit reached. Please retry in 15 minutes.' },
  });
  const dnsCheckLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'DNS check limit reached. Please retry in 15 minutes.' },
  });
  const fileLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 40,
    keyGenerator: (req) => String(req.user.id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Upload limit reached. Please retry in 15 minutes.' },
  });
  /**
   * Bounded concurrency, one pool per kind of work.
   *
   * Remote work (AI analysis, website reads, SMTP tests) shares a pool so a slow or unreachable
   * provider cannot be piled onto. Reading an uploaded document is LOCAL CPU work — unzipping a
   * DOCX, parsing a PDF — and gets its own pool, because it has no reason to queue behind a
   * remote call.
   *
   * They were one pool of three. When the provider became unreachable each AI call held a slot
   * for its full 90s timeout, so three of them locked out document uploads entirely: users saw
   * "Three analyses are already running" while trying to attach a file, and concluded the upload
   * was broken. A network outage must not present as a broken uploader.
   */
  /*
   * Which step each slot's work is on, and how long the steps before it took. A reclaimed slot
   * used to log only its key and 900s, which says that a lead stalled but not where: every step
   * of a qualification is bounded, so a stall is many bounded steps adding up, and only the
   * timeline tells which ones.
   */
  const workStages = new Map<string, { stage: string; since: number; done: string[] }>();
  function markStage(key: string, stage: string) {
    const entry = workStages.get(key);
    if (!entry) return;
    entry.done.push(entry.stage + ' ' + Math.round((Date.now() - entry.since) / 1000) + 's');
    entry.stage = stage;
    entry.since = Date.now();
  }
  function describeStage(key: string) {
    const entry = workStages.get(key);
    if (!entry) return '';
    return (
      ' — stuck in ' +
      entry.stage +
      ' for ' +
      Math.round((Date.now() - entry.since) / 1000) +
      's' +
      (entry.done.length ? ' after ' + entry.done.join(', ') : '')
    );
  }
  function pool(limit: number, sameKey: string, atCapacity: string, deadlineMs: number) {
    const busy = new Set<string>();
    return async function run<T>(key: string, work: () => Promise<T>) {
      if (busy.has(key)) throw new HttpError(409, sameKey);
      if (busy.size >= limit) throw new HttpError(429, atCapacity);
      busy.add(key);
      const started = Date.now();
      workStages.set(key, { stage: 'start', since: started, done: [] });
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The slot is released when the work settles — so work that never settles held it for
      // ever. Three of those and the pool was shut permanently: every later request got "Three
      // analyses are already running" until someone restarted the container, with nothing in
      // the log to say why. Per-request timeouts did not cover it, because a request is only
      // one step of a qualification (research, crawl, then the model).
      //
      // So the slot itself carries a deadline. Whatever hangs underneath, the slot comes back.
      try {
        // Inside the try: work() that throws synchronously must still release the slot, which is
        // the very failure this pool exists to prevent.
        const running = work();
        // Past the deadline nothing awaits `running` any more, and an unhandled rejection from it
        // would take the process down. The outcome is already reported, so it is swallowed here.
        running.catch(() => {});
        return await Promise.race([
          running,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              const held = Math.round((Date.now() - started) / 1000);
              console.error(
                '[pool] Reclaimed a slot held ' + held + 's by ' + key + describeStage(key),
              );
              reject(
                new HttpError(
                  504,
                  'This took longer than ' +
                    Math.round(deadlineMs / 60000) +
                    ' minutes and was abandoned so other work can continue. Nothing was saved — please retry.',
                ),
              );
            }, deadlineMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        busy.delete(key);
        workStages.delete(key);
      }
    };
  }
  /*
   * A qualification is research, crawling and then the model. Most take 20 to 90 seconds, and
   * five minutes was set as a ceiling on that basis. It was too low: on a run of 78 leads, 14 of
   * them — about one in six — were abandoned at exactly five minutes, counted as failures and
   * left unqualified while the job reported itself finished.
   *
   * The honest ceiling is the sum of what a lead may legitimately do, and every part of it is
   * already bounded: up to six model calls at 90 seconds each (website discovery, facts,
   * opportunity, the person record, the qualification itself and one repair pass) and up to
   * eight page fetches at 12 seconds. That is about eleven minutes in the worst case, so fifteen
   * is a ceiling that catches work which has genuinely stopped and never interrupts work that
   * has not. A lead that reaches it is now put back and tried again rather than written off.
   */
  const single = pool(
    3,
    'Analysis is already running for this item.',
    'Three analyses are already running. Please retry when one finishes.',
    options.poolDeadlineMs ?? 15 * 60_000,
  );
  installSendingPolicy(app, { db });
  installDailyProgress(app, { db, clock });
  installMailboxes(app, {
    db,
    secrets,
    getProject,
    deliver,
    mailbox,
    mailLimit,
    dnsCheckLimit,
    resolveTxt: options.resolveTxt ?? defaultResolveTxt,
    single,
    clock,
  });
  const readUpload = pool(
    3,
    'Your previous document is still being read. Upload the next one when it has finished.',
    'Three documents are being read already. Please retry when one finishes.',
    options.poolDeadlineMs ?? 2 * 60_000,
  );
  app.get('/api/health', (_req, res) => {
    try {
      const initialized = db.prepare("SELECT 1 FROM meta WHERE key='initialized'").get();
      if (!initialized) throw new Error('Database is not initialized.');
      res.json({ ok: true, application: 'IMT', database: 'connected', build });
    } catch {
      res
        .status(503)
        .json({ ok: false, application: 'IMT', database: 'unavailable', build });
    }
  });
  app.get('/api/projects', (req, res) => {
    const hours = readWorkingHours(db);
    const includeArchived = req.user.role === 'admin' && req.query.include_archived === '1';
    const archiveClause = includeArchived ? '' : ' WHERE p.archived_at IS NULL';
    res.json(
      (
        db
          .prepare(
            projectSelect +
              (req.user.role === 'admin'
                ? ''
                : ' JOIN project_members m ON m.project_id=p.id AND m.account_id=?') +
              archiveClause +
              ' ORDER BY p.id',
          )
          .all(...(req.user.role === 'admin' ? [] : [req.user.id])) as Record<string, unknown>[]
      ).map((row) => {
        const project = serializeProject(row);
        return {
          ...project,
          sales_new_count: countSalesNew(db, project.id, options.clock),
          inbox_waiting_count: countInboxWaiting(db, project.id, req.user),
          calls_due_count: countCallsDueToday(db, project.id, req.user, hours, options.clock),
        };
      }),
    );
  });
  app.post('/api/projects', adminOnly, (req, res) => {
    res.status(201).json(createWorkspaceProject(db, req.body, req.user.name, getProject));
  });
  app.get('/api/projects/:projectId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const rulesByVersion = versionRulesByVersion(db, project.id);
    const versions = (
      db
        .prepare(
          'SELECT version,revision,created_at,created_by FROM training_versions WHERE project_id=? ORDER BY version DESC',
        )
        .all(project.id) as Array<{
        version: number;
        revision: number;
        created_at: string;
        created_by: string;
      }>
    ).map((row) => ({
      ...row,
      added_rules: rulesByVersion.get(row.version) ?? [],
    }));
    res.json({
      project,
      sources: getSources(db, project.id),
      versions,
    });
  });
  app.get('/api/projects/:projectId/usage', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const days = z.coerce.number().int().min(1).max(365).default(30).parse(req.query.days);
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS runs, COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens
          FROM qualification_runs WHERE project_id=? AND created_at>=?`,
      )
      .get(project.id, cutoff) as { runs: number; input_tokens: number; output_tokens: number };
    res.json({ days, ...totals, by_feature: costByFeatureSince(db, project.id, cutoff) });
  });
  app.put('/api/projects/:projectId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const { revision, ...body } = req.body;
    assertRevision(project.revision, revision);
    const input = projectSchema.parse(body);
    if (input.weak_site_opportunity !== undefined && req.user.role !== 'admin')
      throw new HttpError(
        403,
        'Administrator access is required to change the website opportunity setting.',
      );
    if (input.website) checkedUrl(input.website);
    db.prepare(
      'UPDATE projects SET name=?,description=?,website=?,weak_site_opportunity=?,revision=revision+1,updated_at=? WHERE id=?',
    ).run(
      input.name,
      input.description,
      input.website,
      Number(input.weak_site_opportunity ?? project.weak_site_opportunity),
      now(),
      project.id,
    );
    audit(
      db,
      project.id,
      req.user.name,
      'project.updated',
      'Project context changed; training requires publishing again.',
    );
    res.json(getProject(db, project.id));
  });
  app.post('/api/projects/:projectId/archive', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (req.user.role !== 'admin') throw new HttpError(403, 'Administrator access required.');
    if (project.archived_at) throw new HttpError(409, 'This project is already archived.');
    db.transaction(() => {
      const stamp = now();
      db.prepare('UPDATE projects SET archived_at=?, archived_by=?, updated_at=? WHERE id=?').run(
        stamp,
        req.user.name,
        stamp,
        project.id,
      );
      audit(db, project.id, req.user.name, 'project.archived', project.name);
    })();
    res.json(getProject(db, project.id));
  });
  app.post('/api/projects/:projectId/restore', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (req.user.role !== 'admin') throw new HttpError(403, 'Administrator access required.');
    if (!project.archived_at) throw new HttpError(409, 'This project is not archived.');
    db.transaction(() => {
      const stamp = now();
      db.prepare("UPDATE projects SET archived_at=NULL, archived_by='', updated_at=? WHERE id=?").run(
        stamp,
        project.id,
      );
      audit(db, project.id, req.user.name, 'project.restored', project.name);
    })();
    res.json(getProject(db, project.id));
  });

  function addSource(
    project: Project,
    source: {
      kind: Source['kind'];
      title: string;
      url?: string;
      content: string;
      filename?: string;
      original?: Buffer;
      mime?: string;
      /** SHA-256 of the uploaded file's bytes, so the same file is refused before it is read. */
      fileHash?: string;
    },
    actor: string,
  ) {
    return db.transaction(() => {
      const current = getProject(db, project.id);
      assertRevision(current.revision, project.revision);
      const existing = getSources(db, project.id);
      if (
        existing.length >= 30 ||
        existing.reduce((total, item) => total + item.content.length, 0) + source.content.length >
          120000
      )
        throw new HttpError(
          413,
          'A project supports 30 sources and 120,000 characters of training text. Remove or shorten a source first.',
        );
      const digest = hash(source.content);
      // The same file or the same text is refused, naming the copy already in the library.
      trainingLibrary.refuseCopy(project.id, {
        content: source.content,
        fileHash: source.fileHash,
      });
      const id = Number(
        db
          .prepare(
            'INSERT INTO sources (project_id,kind,title,url,content,filename,original,mime,sha256,created_at,file_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          )
          .run(
            project.id,
            source.kind,
            source.title,
            source.url || '',
            source.content,
            source.filename || '',
            source.original || null,
            source.mime || 'text/plain',
            digest,
            now(),
            source.fileHash || '',
          ).lastInsertRowid,
      );
      changed(db, project.id);
      audit(db, project.id, actor, 'source.added', source.title);
      return db.prepare('SELECT ' + sourceColumns + ' FROM sources WHERE id=?').get(id);
    })();
  }
  installOnboarding(app, { db, getProject, addSource, trainingLibrary });
  app.post('/api/projects/:projectId/sources', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = z
      .object({
        title: requiredText(200),
        content: requiredText(60000).min(40),
        revision: z.number().int().positive(),
      })
      .strict()
      .parse(req.body);
    assertRevision(project.revision, input.revision);
    res
      .status(201)
      .json(
        addSource(
          project,
          { kind: 'note', title: input.title, content: input.content },
          req.user.name,
        ),
      );
  });
  /** The qualification criteria documents a project can start from (docs/qualification-criteria). */
  app.get('/api/criteria-templates', (_req, res) => {
    res.json(listCriteriaTemplates());
  });
  /**
   * Adds a criteria template to the library as an ordinary training document, logged like an
   * upload. It proposes nothing by itself: Train AI turns it into draft rules to publish.
   */
  app.post('/api/projects/:projectId/sources/template', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = z
      .object({ template: z.string().trim().max(80), revision: z.number().int().positive() })
      .strict()
      .parse(req.body);
    assertRevision(project.revision, input.revision);
    const template = criteriaTemplate(input.template);
    if (!template) throw new HttpError(404, 'That criteria template does not exist.');
    const filename = template.id + '.md';
    const source = addSource(
      project,
      {
        kind: 'document',
        title: 'Qualification criteria · ' + template.title,
        filename,
        original: Buffer.from(template.content, 'utf8'),
        content: template.content,
        mime: 'text/markdown',
      },
      req.user.name,
    ) as { id: number };
    trainingLibrary.recordUpload({
      projectId: project.id,
      filename,
      size: Buffer.byteLength(template.content),
      actor: req.user.name,
      sourceId: source.id,
      content: template.content,
    });
    res.status(201).json(source);
  });
  app.post(
    '/api/projects/:projectId/sources/upload',
    fileLimit,
    upload.single('file'),
    async (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      assertRevision(project.revision, req.body.revision);
      if (!req.file) throw new HttpError(400, 'Select a training document.');
      const filename = req.file.originalname.replace(/[^\p{L}\p{N} ._-]/gu, '_').slice(0, 180);
      // Every attempt is logged, read or refused, so the library can show what happened to it.
      const attempt = {
        projectId: project.id,
        filename,
        size: req.file.size,
        actor: req.user.name,
        fileHash: hash(req.file.buffer),
      };
      let content: string;
      let source: { id: number };
      try {
        // A file already in the library is refused before it is read again, and so is a copy of
        // one still being read (readOnce): neither takes a reading slot.
        trainingLibrary.refuseCopy(project.id, { fileHash: attempt.fileHash });
        // Local extraction pool: a provider outage must never block attaching a document.
        content = await trainingLibrary.readOnce(project.id, attempt, () =>
          readUpload('document:' + req.user.id, () => readDocument(req.file!)),
        );
        source = addSource(
          project,
          {
            kind: 'document',
            title: filename,
            filename,
            original: req.file.buffer,
            content,
            mime: 'application/octet-stream',
            fileHash: attempt.fileHash,
          },
          req.user.name,
        ) as { id: number };
      } catch (error) {
        trainingLibrary.recordUpload({ ...attempt, error });
        throw error;
      }
      trainingLibrary.recordUpload({ ...attempt, sourceId: source.id, content });
      res.status(201).json(source);
    },
  );
  app.post('/api/projects/:projectId/sources/website', expensiveLimit, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = z
      .object({ url: webUrl.min(1), revision: z.number().int().positive() })
      .strict()
      .parse(req.body);
    assertRevision(project.revision, input.revision);
    const page = await single('website:' + project.id, () => readWebsite(input.url));
    const source = addSource(
      project,
      {
        kind: 'website',
        title: new URL(page.url).hostname + (page.truncated ? ' · excerpt' : ''),
        url: page.url,
        content: page.content,
      },
      req.user.name,
    );
    res.status(201).json({ source, truncated: page.truncated });
  });
  app.get('/api/projects/:projectId/sources/:sourceId/download', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const source = db
      .prepare('SELECT * FROM sources WHERE id=? AND project_id=?')
      .get(positiveId(req.params.sourceId), project.id) as
      (Source & { original: Buffer | null }) | undefined;
    if (!source) throw new HttpError(404, 'Source not found in this project.');
    const filename = (source.filename || source.title + '.txt').replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"');
    res.type('application/octet-stream').send(source.original || Buffer.from(source.content));
  });
  app.delete('/api/projects/:projectId/sources/:sourceId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    assertRevision(project.revision, req.body.revision);
    const result = db
      .prepare('DELETE FROM sources WHERE id=? AND project_id=?')
      .run(positiveId(req.params.sourceId), project.id);
    if (!result.changes) throw new HttpError(404, 'Source not found in this project.');
    changed(db, project.id);
    audit(
      db,
      project.id,
      req.user.name,
      'source.removed',
      String(req.params.sourceId) + '. Published snapshots retain their source text.',
    );
    res.json({ ok: true });
  });
  app.put('/api/projects/:projectId/training/rubric', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    assertRevision(project.revision, req.body.revision);
    const rubric = rubricSchema.parse(req.body.rubric);
    db.prepare('UPDATE projects SET rubric_json=?,revision=revision+1,updated_at=? WHERE id=?').run(
      JSON.stringify(rubric),
      now(),
      project.id,
    );
    audit(
      db,
      project.id,
      req.user.name,
      'training.rubric_saved',
      'Draft qualification rules updated.',
    );
    res.json(getProject(db, project.id));
  });
  app.post('/api/projects/:projectId/training/analyze', expensiveLimit, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    assertRevision(project.revision, req.body.revision);
    const snapshot = trainingSnapshot(db, project);
    if (!snapshot.sources.length)
      throw new HttpError(400, 'Attach at least one source before analyzing training.');
    const config = getAiConfig(db, secrets);
    // One Train AI per project: a second request is refused before it can take a remote slot.
    const result = await trainingLibrary.analysisOnce(project.id, req.user.name, () =>
      single('training:' + project.id, () =>
        analyzeTraining(
          config,
          snapshot,
          meteredGenerate(db, callAi, {
            feature: 'training_analysis',
            projectId: project.id,
            actor: req.user.name,
          }),
        ),
      ),
    );
    assertRevision(getProject(db, project.id).revision, project.revision);
    db.prepare(
      'INSERT INTO training_analyses (project_id,revision,result_json,model,created_at,created_by) VALUES (?,?,?,?,?,?)',
    ).run(project.id, project.revision, JSON.stringify(result), config.model, now(), req.user.name);
    audit(
      db,
      project.id,
      req.user.name,
      'training.analyzed',
      'Proposed rules generated; approval required before use.',
    );
    notifyProject(db, project.id, 'training_draft', 'New training draft ready for review');
    res.json({ rubric: result, revision: project.revision });
  });
  app.get('/api/projects/:projectId/training/analyses', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(
      (
        db
          .prepare('SELECT * FROM training_analyses WHERE project_id=? ORDER BY id DESC LIMIT 20')
          .all(project.id) as Array<Record<string, unknown>>
      ).map(({ result_json, ...row }) => ({
        ...row,
        rubric: JSON.parse(String(result_json)),
      })),
    );
  });
  app.post('/api/projects/:projectId/training/publish', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    assertRevision(project.revision, req.body.revision);
    const snapshot = trainingSnapshot(db, project);
    rubricSchema.parse(snapshot.rubric);
    if (
      !snapshot.project.website ||
      !snapshot.sources.some(
        (s) => s.kind === 'website' && websiteKey(s.url) === websiteKey(snapshot.project.website),
      ) ||
      !snapshot.sources.some((s) => s.kind === 'note' || s.kind === 'document')
    )
      throw new HttpError(
        400,
        'Attach a training document or note and capture the business website before publishing. The captured website must match the domain in Project settings.',
      );
    if (snapshot.rubric.questions.length)
      throw new HttpError(
        400,
        'Resolve and remove the open questions in the rubric before publishing.',
      );
    if (project.trained_revision === project.revision)
      throw new HttpError(409, 'This training revision is already published.');
    const version = (project.active_version || 0) + 1;
    db.transaction(() => {
      db.prepare(
        'INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,?,?,?,?,?)',
      ).run(project.id, version, project.revision, JSON.stringify(snapshot), now(), req.user.name);
      db.prepare(
        'UPDATE projects SET active_version=?,trained_revision=?,updated_at=? WHERE id=?',
      ).run(version, project.revision, now(), project.id);
      recordVersionRules(db, project.id, version, project.revision);
      db.prepare(
        'UPDATE lead_feedback SET applied_version=? WHERE project_id=? AND applied_version IS NULL',
      ).run(version, project.id);
      audit(
        db,
        project.id,
        req.user.name,
        'training.published',
        'Version ' + version + ' approved for qualification.',
      );
      notifyProject(db, project.id, 'training_published', 'Training v' + version + ' published');
    })();
    if (snapshot.rubric.categories?.length) {
      // Publication is complete. A failed generation can be retried explicitly in Discover.
      void Promise.resolve()
        .then(() => {
          const config = getAiConfig(db, secrets);
          if (config.api_key)
            return ensureTemplates({
              db,
              projectId: project.id,
              version,
              actor: req.user.name,
              config,
              generate: callAi,
            });
        })
        .catch(() => {
          /* Never fail publication for an optional template request. */
        });
    }
    res.json(getProject(db, project.id));
  });
  app.get('/api/projects/:projectId/training/versions/:version', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const row = db
      .prepare('SELECT * FROM training_versions WHERE project_id=? AND version=?')
      .get(project.id, positiveId(req.params.version)) as Record<string, unknown> | undefined;
    if (!row) throw new HttpError(404, 'Training version not found.');
    const { snapshot_json, ...rest } = row;
    res.json({
      ...rest,
      snapshot: JSON.parse(String(snapshot_json)),
      added_rules: versionRulesForVersion(db, project.id, Number(rest.version)),
    });
  });

  app.get('/api/projects/:projectId/leads', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = leadQuerySchema
      .extend({
        page: z.coerce.number().int().min(1).max(100000).default(1),
        page_size: z.coerce.number().int().min(1).max(100).default(50),
      })
      .parse(req.query);
    const { where, params } = leadFilter(project, input, req.user.id);
    const { count } = db
      .prepare('SELECT COUNT(*) count FROM leads l WHERE ' + where)
      .get(...params) as { count: number };
    const { came_to_us } = db
      .prepare(
        'SELECT COUNT(*) came_to_us FROM leads l WHERE ' + where + ' AND l.came_to_us_at IS NOT NULL',
      )
      .get(...params) as { came_to_us: number };
    // A page past the end (a filter narrowed the list, or a lead was deleted) shows the last one.
    const pages = Math.max(1, Math.ceil(count / input.page_size));
    const page = Math.min(input.page, pages);
    const rows = db
      .prepare(
        'SELECT l.*,a.name assigned_to_name,(SELECT COUNT(*) FROM call_logs c WHERE c.lead_id=l.id) call_count,(' +
          stageSql +
          ') stage,EXISTS (SELECT 1 FROM sales_handoffs h WHERE h.project_id=l.project_id AND h.lead_id=l.id) has_handoff,' +
          quickSummarySql +
          ' quick_raw' +
          ' FROM leads l LEFT JOIN accounts a ON a.id=l.assigned_to WHERE ' +
          where +
          ' ORDER BY ' +
          leadOrder(input.sort) +
          ' LIMIT ? OFFSET ?',
      )
      .all(...params, input.page_size, (page - 1) * input.page_size) as Lead[];
    const activeBrands = listActiveBrands(db);
    const qualifyThreshold = getQualifyThreshold(db);
    const brandContexts = brandContextsForLeads(db, project, rows);
    const latestIntakes = latestIntakeByLead(
      db,
      project.id,
      rows.map((row) => row.id),
    );
    const retrainingChanged = retrainingChangedByLead(db, project.id, rows);
    res.json({
      leads: rows.map((row) =>
        serializeLead(
          row,
          project,
          activeBrands,
          qualifyThreshold,
          brandContexts.get(row.id),
          latestIntakes.get(row.id) ?? null,
          retrainingChanged.has(row.id),
        ),
      ),
      total: count,
      came_to_us,
      page,
      pages,
      page_size: input.page_size,
      summary: leadSummary(
        db,
        project,
        leadFilter(project, leadQuerySchema.parse({}), req.user.id),
      ),
    });
  });
  app.get('/api/projects/:projectId/leads/check-duplicate', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const name = typeof req.query.name === 'string' ? req.query.name.trim().slice(0, 160) : '';
    const websiteRaw =
      typeof req.query.website === 'string' ? req.query.website.trim().slice(0, 500) : '';
    const parsedSite = webUrl.safeParse(websiteRaw);
    const website = parsedSite.success ? parsedSite.data : '';
    if (!name && !website) return res.json({ duplicate: false, lead: null });
    const match = findDuplicate(db, project.id, { name, website });
    if (!match) return res.json({ duplicate: false, lead: null });
    const row = db
      .prepare('SELECT id, name, status, score FROM leads WHERE id=? AND project_id=?')
      .get(match.id, project.id) as
      { id: number; name: string; status: string; score: number | null } | undefined;
    if (!row) return res.json({ duplicate: false, lead: null });
    res.json({ duplicate: true, lead: row });
  });
  const inquiryWayLabels = {
    phone: 'Phone call',
    email: 'Email',
    hand: 'By hand',
  } as const;
  const inquiryHowMap: Record<'phone' | 'email' | 'hand', IntakeHow> = {
    phone: 'PHONE',
    email: 'EMAIL',
    hand: 'TYPED',
  };
  const createLeadSchema = leadSchema
    .extend({
      intake: z
        .object({
          channel: z.literal('inquiry'),
          way: z.enum(['phone', 'email', 'hand']),
          ask: text(2000).default(''),
        })
        .strict()
        .optional(),
      assign_to: z.number().int().positive().nullable().optional(),
    })
    .strict();
  app.post('/api/projects/:projectId/leads', (req, res) => {
    const chromeCapture = req.get('X-Innovista-Capture') === 'chrome';
    let scopedProject: number | null = null;
    try {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      scopedProject = project.id;
      const { intake, assign_to: assignTo, ...input } = createLeadSchema.parse(req.body);
      if (input.website) checkedUrl(input.website);
      if (intake && !input.contact_phone && !input.contact_email) {
        throw new HttpError(400, 'Write a phone number or an email address.');
      }
      if (assignTo !== undefined && assignTo !== null) {
        if (req.user.role === 'sales') {
          throw new HttpError(403, 'Sales cannot assign companies.');
        }
        if (req.user.role !== 'admin' && assignTo !== req.user.id) {
          throw new HttpError(403, 'Only a Manager can assign a company to someone else.');
        }
        assertAssignee(project, assignTo);
      }
      // Typed by a person, so research never replaces these values on its own.
      const outcome = db.transaction(() => {
        const result = insertLead(db, project.id, input, {
          origin: 'person',
          actor: req.user.name,
          actorId: req.user.id,
          via: intake ? 'inquiry' : chromeCapture ? 'extension' : 'manual',
          intake: intake
            ? { channel: 'inquiry', detail: inquiryWayLabels[intake.way] }
            : undefined,
        });
        if (result.duplicate) return { duplicate: result.duplicate };
        const id = result.id!;
        if (intake) {
          recordIntake(db, {
            projectId: project.id,
            leadId: id,
            how: inquiryHowMap[intake.way],
            detail: intake.ask,
            actorId: req.user.id,
          });
          if (intake.ask) {
            // "What do they want?" lives in lead_comments so it stays erasable and out of audit_events.
            db.prepare(
              'INSERT INTO lead_comments (project_id,lead_id,author_id,author,body,created_at) VALUES (?,?,?,?,?,?)',
            ).run(project.id, id, req.user.id, req.user.name, intake.ask, now());
          }
        }
        if (assignTo !== undefined && assignTo !== null) {
          const stamp = now();
          db.prepare(
            'UPDATE leads SET assigned_to=?,assigned_at=?,updated_at=? WHERE id=? AND project_id=?',
          ).run(assignTo, stamp, stamp, id, project.id);
          advanceStage(db, { projectId: project.id, leadId: id, to: 'ASSIGNED' });
          notifyLeadAssignment(db, project, id, 1, assignTo, req.user.name);
        }
        audit(db, project.id, req.user.name, 'lead.created', input.name);
        notifyLead(db, project.id, id, 'created', input.name + ' was added.');
        return { id };
      })();
      if (outcome.duplicate) {
        if (chromeCapture)
          recordExtensionCapture(
            db,
            req.user.id,
            project.id,
            'duplicate',
            null,
            outcome.duplicate.id,
          );
        return res.status(409).json({
          error: 'This lead already exists in this project: ' + outcome.duplicate.name,
          existing_id: outcome.duplicate.id,
        });
      }
      if (chromeCapture)
        recordExtensionCapture(db, req.user.id, project.id, 'saved', null, outcome.id!);
      res.status(201).json(getLead(db, project, outcome.id!));
    } catch (error) {
      if (chromeCapture) recordExtensionCapture(db, req.user.id, scopedProject, 'refused');
      throw error;
    }
  });
  /** Verifies an active account exists and can already reach the project (never widens access). */
  function assertAssignee(project: Project, accountId: number) {
    const account = db
      .prepare('SELECT id,name,role,active,removed_at FROM accounts WHERE id=?')
      .get(accountId) as
      | { id: number; name: string; role: User['role']; active: number; removed_at: string | null }
      | undefined;
    if (!account || !account.active || account.removed_at)
      throw new HttpError(404, 'That team member was not found.');
    if (account.role === 'sales')
      throw new HttpError(400, 'Sales people take companies from Sales leads, not by assignment.');
    if (!canReach(db, { ...account, username: '' } as User, project.id))
      throw new HttpError(
        400,
        account.name + ' is not assigned to this project. Grant project access first.',
      );
    return account;
  }
  function resolveImportAssign(
    project: Project,
    user: User,
    assignTo: number | null | undefined,
    reassignExisting: boolean | undefined,
    assignMode?: 'even',
  ) {
    if (assignTo !== undefined || reassignExisting !== undefined || assignMode !== undefined) {
      if (user.role !== 'admin')
        throw new HttpError(403, 'Only an administrator can assign imported leads.');
    }
    const target = assignTo ?? null;
    if (assignMode === 'even' && target !== null) {
      throw new HttpError(400, 'Choose either one person or share evenly, not both.');
    }
    if (target !== null) assertAssignee(project, target);
    return {
      assignTo: target,
      assignMode: assignMode ?? null,
      reassignExisting: Boolean(reassignExisting),
    };
  }
  // Preview, quick screen and chosen-row import (server/lead-import.ts). The one-shot file
  // import below stays for API callers and writes through the same importLeads.
  installLeadImport(app, {
    db,
    secrets,
    getProject,
    resolveImportAssign,
    generate: callAi,
    aiReady: () => Boolean(options.generate || getAiConfig(db, secrets).api_key),
    screenWithJev: quickDecisions.screenWithJev,
    upload: importUpload.single('file'),
    fileLimit,
  });
  app.post(
    '/api/projects/:projectId/leads/import',
    fileLimit,
    upload.single('file'),
    async (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const hasAssignField =
        req.body?.assign_to !== undefined &&
        req.body?.assign_to !== null &&
        String(req.body.assign_to).trim() !== '';
      const hasReassignField =
        req.body?.reassign_existing !== undefined &&
        req.body?.reassign_existing !== null &&
        String(req.body.reassign_existing).trim() !== '';
      const hasAssignModeField =
        req.body?.assign_mode !== undefined &&
        req.body?.assign_mode !== null &&
        String(req.body.assign_mode).trim() !== '';
      if ((hasAssignField || hasReassignField || hasAssignModeField) && req.user.role !== 'admin')
        throw new HttpError(403, 'Only an administrator can assign imported leads.');
      let assignTo: number | null | undefined;
      if (hasAssignField) {
        const raw = String(req.body.assign_to).trim();
        if (raw === 'null') assignTo = null;
        else {
          const n = Number(raw);
          if (!Number.isInteger(n) || n <= 0)
            throw new HttpError(400, 'assign_to must be a valid team member ID.');
          assignTo = n;
        }
      }
      let assignMode: 'even' | undefined;
      if (hasAssignModeField) {
        const raw = String(req.body.assign_mode).trim();
        if (raw === 'even') assignMode = 'even';
        else throw new HttpError(400, 'assign_mode must be even.');
      }
      let reassignExisting: boolean | undefined;
      if (hasReassignField) {
        const raw = String(req.body.reassign_existing).trim().toLowerCase();
        if (raw === 'true' || raw === '1') reassignExisting = true;
        else if (raw === 'false' || raw === '0') reassignExisting = false;
        else throw new HttpError(400, 'reassign_existing must be true or false.');
      }
      let listName: string | undefined;
      if (req.body?.list_name !== undefined && req.body?.list_name !== null && String(req.body.list_name) !== '') {
        listName = listNameSchema.parse(String(req.body.list_name));
      }
      let lane: string | null | undefined;
      if (req.body?.lane !== undefined && req.body?.lane !== null && String(req.body.lane).trim() !== '') {
        const rawLane = String(req.body.lane).trim();
        if (!readLanes(db).includes(rawLane)) {
          throw new HttpError(400, 'Choose a lane from the workspace lanes list.');
        }
        lane = rawLane;
      }
      let channel: string | null | undefined;
      if (
        req.body?.channel !== undefined &&
        req.body?.channel !== null &&
        String(req.body.channel).trim() !== ''
      ) {
        const rawChannel = String(req.body.channel).trim();
        if (!readChannels(db).includes(rawChannel)) {
          throw new HttpError(400, 'Choose a channel from the workspace channels list.');
        }
        channel = rawChannel;
      }
      const assignment = resolveImportAssign(
        project,
        req.user,
        assignTo,
        reassignExisting,
        assignMode,
      );
      if (!req.file) throw new HttpError(400, 'Choose a file to import.');
      // 'update' refreshes the leads that already exist instead of skipping them.
      const onDuplicate = req.body.on_duplicate === 'update' ? 'update' : 'skip';
      const rows = await readImportRows(req.file.originalname, req.file.buffer);
      const { leads, problems, warnings } = mapImportRows(rows, checkImportLead);
      requireImportable(leads.length, problems);
      const results = {
        total: rows.length,
        ...importLeads(db, {
          project,
          actor: req.user.name,
          actorId: req.user.id,
          via: 'import',
          listName,
          leads,
          onDuplicate,
          assignTo: assignment.assignTo,
          assignMode: assignment.assignMode,
          reassignExisting: assignment.reassignExisting,
          lane,
          channel,
          notes: [
            warnings.length + ' imported without a usable website',
            problems.length + ' rows could not be read',
          ],
        }),
      };
      // Rows that could not be read are reported, never silently dropped.
      res.json({
        ...results,
        invalid: problems.length,
        problems: problems.slice(0, 50),
        warned: warnings.length,
        warnings: warnings.slice(0, 50),
      });
    },
  );
  /**
   * The people research found for a lead, as five aligned columns: names, roles, addresses, phone
   * numbers and profile links, each a semicolon-separated list in the same order. A contact with no
   * address still takes its place in the email column, so the lists line up and the third name is
   * always the third email. Empty strings where nothing was found.
   */
  function contactColumns(db: DB, projectId: number, leadId: number, locked = false) {
    const rows = db
      .prepare(
        'SELECT name,role,email,phone,profile_url FROM lead_contacts WHERE project_id=? AND lead_id=? ORDER BY id',
      )
      .all(projectId, leadId) as Array<{
      name: string;
      role: string;
      email: string;
      phone: string;
      profile_url: string;
    }>;
    const column = (pick: (row: (typeof rows)[number]) => string) =>
      rows.length ? rows.map((row) => (pick(row) || '').replace(/;/g, ',')).join('; ') : '';
    return [
      column((row) => row.name),
      column((row) => row.role),
      locked ? '' : column((row) => row.email),
      locked ? '' : column((row) => row.phone),
      column((row) => row.profile_url),
    ];
  }

  app.get('/api/projects/:projectId/leads/export', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    // Export follows the same filter as the table, so "export what I am looking at" holds.
    // ?lead=<id> narrows it to one, which is the lead page's own Export: the same columns and
    // the same code, so a single lead's file and the list's file can never disagree.
    const { lead: one, mode: rawMode, ...query } = req.query as Record<string, unknown>;
    const exportMode = rawMode === 'contacts' ? 'contacts' : 'leads';
    const single = one === undefined ? null : positiveId(one);
    const input = leadQuerySchema.parse(query);
    // One lead is asked for by id and nothing else: the page it is exported from has no filters,
    // and an archived lead must still export from its own page rather than come back empty.
    const filter =
      single === null
        ? leadFilter(project, input, req.user.id)
        : {
            where: 'l.project_id=? AND l.id=?',
            params: [project.id, getLead(db, project, single).id],
          };
    const { where, params } = filter;
    const rows = db
      .prepare(
        'SELECT l.*,a.name assigned_to_name,(' +
          stageSql +
          ') stage FROM leads l LEFT JOIN accounts a ON a.id=l.assigned_to WHERE ' +
          where +
          ' ORDER BY ' +
          leadOrder(input.sort),
      )
      .all(...params) as Lead[];
    // Formulas are neutralized by the one rule the import dialog's download uses too.
    const cell = csvCell;
    const slug = (value: string) =>
      value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 60);

    if (exportMode === 'contacts') {
      const contactRows: unknown[][] = [
        [
          'company_name',
          'company_website',
          'industry',
          'city',
          'country',
          'company_phone',
          'full_name',
          'designation',
          'role_category',
          'email',
          'direct_phone',
          'linkedin_url',
          'contact_source',
          'stage',
          'decision',
          'score',
          'service_fit',
          'outreach_status',
          'why_qualified',
        ],
      ];
      for (const row of rows) {
        const run = row.latest_run_id
          ? (db
              .prepare('SELECT result_json FROM qualification_runs WHERE id=? AND project_id=?')
              .get(row.latest_run_id, project.id) as { result_json: string } | undefined)
          : undefined;
        const result = run ? JSON.parse(run.result_json) : undefined;
        const serialized = serializeLead(row, project);
        const serviceFitText = (serialized.service_fit || [])
          .map((item) => item.category + ' (' + item.fit.toLowerCase() + ')')
          .join('; ');
        const people = db
          .prepare(
            'SELECT name,name_key,role,role_category,email,phone,profile_url,source_kind FROM lead_contacts WHERE project_id=? AND lead_id=? ORDER BY id',
          )
          .all(project.id, row.id) as Array<{
          name: string;
          name_key: string;
          role: string;
          role_category: string;
          email: string;
          phone: string;
          profile_url: string;
          source_kind?: string;
        }>;
        const seenKeys = new Set<string>();
        const combined: Array<{
          name: string;
          role: string;
          role_category: string;
          email: string;
          phone: string;
          profile_url: string;
          source_kind: string;
        }> = [];
        const normKey = (s: string) =>
          s
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, ' ')
            .trim();

        for (const p of people) {
          const k = p.email.trim().toLowerCase() || p.name_key || normKey(p.name);
          if (k) seenKeys.add(k);
          combined.push({
            name: p.name,
            role: p.role,
            role_category: p.role_category,
            email: p.email,
            phone: p.phone,
            profile_url: p.profile_url,
            source_kind: p.source_kind || 'website',
          });
        }

        const primaryName = (row.contact_name || '').trim();
        const primaryEmail = (row.contact_email || '').trim();
        if (primaryName || primaryEmail) {
          const pKey = primaryEmail.toLowerCase() || normKey(primaryName);
          const matchByName = combined.find(
            (c) =>
              (primaryEmail && c.email.trim().toLowerCase() === primaryEmail.toLowerCase()) ||
              (primaryName && normKey(c.name) === normKey(primaryName)),
          );
          if (matchByName) {
            if (!matchByName.email && primaryEmail) matchByName.email = primaryEmail;
            if (!matchByName.phone && row.contact_phone) matchByName.phone = row.contact_phone;
            if (!matchByName.role && row.contact_role) matchByName.role = row.contact_role;
          } else if (!seenKeys.has(pKey)) {
            combined.unshift({
              name: primaryName,
              role: row.contact_role || '',
              role_category: '',
              email: primaryEmail,
              phone: row.contact_phone || '',
              profile_url: '',
              source_kind: 'primary',
            });
          }
        }

        if (!combined.length) {
          combined.push({
            name: '',
            role: '',
            role_category: '',
            email: '',
            phone: '',
            profile_url: '',
            source_kind: '',
          });
        }

        const locked = Boolean(serialized.contact_locked);
        for (const person of combined) {
          contactRows.push([
            titleCase(row.name),
            row.website,
            titleCase(row.industry),
            titleCase(row.city),
            titleCase(row.country),
            serialized.contact_phone,
            titleCase(person.name),
            titleCase(person.role),
            person.role_category,
            locked ? '' : person.email,
            locked ? '' : person.phone,
            person.profile_url,
            person.source_kind,
            row.stage || 'NEW',
            row.status,
            row.score,
            serviceFitText,
            serialized.outreach_status || 'NOT_CONTACTED',
            result?.outreach?.why_qualified || result?.summary || '',
          ]);
        }
      }
      const contactCsv = contactRows.map((r) => r.map(cell).join(',')).join('\r\n');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="innovista-' +
          (single === null
            ? input.status.toLowerCase() + '-contacts'
            : (slug(rows[0]?.name || 'lead') || 'lead') + '-contacts') +
          '.csv"',
      );
      return void res.type('text/csv').send('\uFEFF' + contactCsv);
    }

    const labels = getProfile(db).stage_labels;
    const csv = [
      [
        'name',
        'website',
        'contact_name',
        'contact_role',
        'contact_email',
        'contact_phone',
        'country',
        'city',
        'industry',
        'employee_count',
        'assigned_to',
        'stage',
        'stage_label',
        'calls_logged',
        'last_call_outcome',
        'last_call_notes',
        'decision',
        'score',
        'confidence',
        'service_fit',
        'next_step',
        'training_version',
        'needs_requalification',
        'human_reviewed',
        'ai_decision',
        'ai_qualified_at',
        'ai_reasoning',
        'why_qualified',
        'call_script',
        'human_review_reasoning',
        'reviewer',
        'reviewed_at',
        // Everyone research found on the company's own site, so the file a researcher works from
        // carries the people as well as the company. One row per lead still: the contacts are
        // listed in one cell each, in the same order, so the n-th name goes with the n-th email.
        'researched_contacts',
        'researched_contact_roles',
        'researched_contact_emails',
        'researched_contact_phones',
        'researched_contact_profiles',
        'research_summary',
      ] as unknown[],
      ...rows.map((row) => {
        const run = row.latest_run_id
          ? (db
              .prepare(
                'SELECT result_json,created_at FROM qualification_runs WHERE id=? AND project_id=?',
              )
              .get(row.latest_run_id, project.id) as
              { result_json: string; created_at: string } | undefined)
          : undefined;
        const review = row.latest_run_id
          ? (db
              .prepare(
                'SELECT notes,created_by,created_at FROM reviews WHERE run_id=? ORDER BY id DESC LIMIT 1',
              )
              .get(row.latest_run_id) as
              { notes: string; created_by: string; created_at: string } | undefined)
          : undefined;
        const result = run ? JSON.parse(run.result_json) : undefined;
        const serialized = serializeLead(row, project);
        const calls = {
          total: (
            db.prepare('SELECT COUNT(*) n FROM call_logs WHERE lead_id=?').get(row.id) as {
              n: number;
            }
          ).n,
          last: db
            .prepare('SELECT outcome,notes FROM call_logs WHERE lead_id=? ORDER BY id DESC LIMIT 1')
            .get(row.id) as { outcome: string; notes: string } | undefined,
        };
        return [
          // Capitalised the same way the import capitalises what it stores, so a lead that was
          // already in the project before that started still exports as a reader expects.
          titleCase(row.name),
          row.website,
          titleCase(row.contact_name),
          titleCase(row.contact_role),
          serialized.contact_email,
          serialized.contact_phone,
          titleCase(row.country),
          titleCase(row.city),
          titleCase(row.industry),
          row.employee_count,
          row.assigned_to_name || '',
          row.stage || 'NEW',
          labels[row.stage || 'NEW'],
          calls.total,
          calls.last?.outcome || '',
          calls.last?.notes || '',
          row.status,
          row.score,
          row.confidence,
          // "Website development (good); App development (possible)", from the same run as the score.
          (serialized.service_fit || [])
            .map((item) => item.category + ' (' + item.fit.toLowerCase() + ')')
            .join('; '),
          serialized.next_step,
          row.training_version,
          serialized.stale,
          Boolean(row.reviewed),
          result?.decision || '',
          // When the AI last qualified this lead, which is not when the record last changed.
          run?.created_at || '',
          result?.summary || '',
          result?.outreach?.why_qualified || '',
          result?.outreach?.call_script || '',
          review?.notes || '',
          review?.created_by || '',
          review?.created_at || '',
          ...contactColumns(db, project.id, row.id, Boolean(serialized.contact_locked)),
          // What the research pass itself concluded, as the lead page shows it.
          result?.summary || '',
        ];
      }),
    ]
      .map((row) => row.map(cell).join(','))
      .join('\r\n');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="innovista-' +
        (single === null
          ? input.status.toLowerCase() + '-leads'
          : slug(rows[0]?.name || 'lead') || 'lead') +
        '.csv"',
    );
    res.type('text/csv').send('\uFEFF' + csv);
  });
  app.get('/api/projects/:projectId/leads/:leadId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    const runs = (
      db
        .prepare(
          'SELECT * FROM qualification_runs WHERE lead_id=? AND project_id=? ORDER BY id DESC',
        )
        .all(lead.id, project.id) as Array<Record<string, unknown>>
    ).map(({ result_json, evidence_json, ...row }) => ({
      ...row,
      result: JSON.parse(String(result_json)),
      evidence: JSON.parse(String(evidence_json)),
    }));
    const reviews = db
      .prepare(
        'SELECT r.* FROM reviews r JOIN qualification_runs q ON q.id=r.run_id WHERE q.lead_id=? AND q.project_id=? ORDER BY r.id DESC',
      )
      .all(lead.id, project.id);
    res.json({
      ...lead,
      runs,
      reviews,
      quick_decision: quickDecisionFor(db, project, lead),
      preserved_records: preservedRecords(db, project.id, lead.id),
      feedback: db
        .prepare(
          'SELECT f.*,l.name lead_name FROM lead_feedback f JOIN leads l ON l.id=f.lead_id WHERE f.lead_id=? AND f.project_id=? ORDER BY f.id DESC',
        )
        .all(lead.id, project.id),
      calls: db
        .prepare(
          'SELECT * FROM call_logs WHERE lead_id=? AND project_id=? ORDER BY id DESC LIMIT 100',
        )
        .all(lead.id, project.id),
      ...leadCrm(db, project.id, lead.id, req.user),
      handoff: readHandoff(db, project.id, lead.id),
      emails: db
        .prepare(
          'SELECT * FROM email_messages WHERE lead_id=? AND project_id=? ORDER BY id DESC LIMIT 100',
        )
        .all(lead.id, project.id),
      outreach_events: db
        .prepare(
          'SELECT * FROM outreach_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 100',
        )
        .all(project.id, lead.id),
      campaigns: db
        .prepare(
          `SELECT e.*,f.name funnel_name,f.status funnel_status,json_array_length(f.steps_json) step_count
        FROM funnel_enrollments e JOIN funnels f ON f.id=e.funnel_id AND f.project_id=e.project_id
        WHERE e.project_id=? AND e.lead_id=? ORDER BY e.id DESC LIMIT 100`,
        )
        .all(project.id, lead.id),
      assigned_to_name: lead.assigned_to
        ? ((
            db.prepare('SELECT name FROM accounts WHERE id=?').get(lead.assigned_to) as
              { name: string } | undefined
          )?.name ?? null)
        : null,
    });
  });
  app.put('/api/projects/:projectId/leads/:leadId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const { revision, ...body } = req.body;
    db.transaction(() => {
      const lead = getInternalLead(db, project, leadId);
      assertRevision(lead.revision, revision);
      const input = leadSchema.parse(body);
      if (input.website) checkedUrl(input.website);
      const duplicate = db
        .prepare(
          "SELECT id FROM leads WHERE project_id=? AND id<>? AND ((name_key=? AND name_key<>'') OR (website_key=? AND website_key<>''))",
        )
        .get(project.id, lead.id, nameKey(input.name), websiteKey(input.website));
      if (duplicate)
        throw new HttpError(409, 'A lead with that name or website already exists in this project.');
      // On a locked company the edit form receives '' for hidden email/phone; keep stored values
      // on empty input while still allowing a non-empty replacement. Erasing stays DELETE /contact.
      const locked = !stageOpen(currentStage(db, project.id, lead.id));
      const contactEmail =
        locked && input.contact_email === '' ? lead.contact_email : input.contact_email;
      const contactPhone =
        locked && input.contact_phone === '' ? lead.contact_phone : input.contact_phone;
      /*
       * A lead someone already decided keeps its decision when its details are corrected. The
       * revision still moves, so a second session editing the same lead is caught; what follows it
       * is qualified_revision, which is what makes a result read as out of date. Carrying that
       * forward means a Qualified lead stays Qualified with its score and next step, instead of
       * returning to the review queue because an address was fixed. Requalifying is still a button.
       *
       * Only for a lead whose verdict is settled: a Needs review lead is edited precisely so it can
       * be judged again, and for it the staleness is the point ("fill the gaps, then analyze again").
       */
      const keepsVerdict = lead.status === 'QUALIFIED' || lead.status === 'DISQUALIFIED';
      db.prepare(
        'UPDATE leads SET name=?,name_key=?,website=?,website_key=?,country=?,city=?,industry=?,employee_count=?,contact_name=?,contact_role=?,contact_email=?,contact_phone=?,notes=?,revision=revision+1,' +
          (keepsVerdict
            ? 'qualified_revision=CASE WHEN qualified_revision=revision THEN revision+1 ELSE qualified_revision END,'
            : 'reviewed=0,') +
          'updated_at=? WHERE id=? AND project_id=?',
      ).run(
        input.name,
        nameKey(input.name),
        input.website,
        websiteKey(input.website),
        input.country,
        input.city,
        input.industry,
        input.employee_count,
        input.contact_name,
        input.contact_role,
        contactEmail,
        contactPhone,
        input.notes,
        now(),
        lead.id,
        project.id,
      );
      // The details this person changed are theirs now: research never replaces them on its own.
      // Synchronous with the update above, so no other request can run between the two.
      recordFieldChanges(db, {
        projectId: project.id,
        leadId: lead.id,
        before: lead,
        // End derived-name provenance on rename without copying a potentially personal name.
        after: {
          ...input,
          name:
            lead.name !== input.name &&
            currentOrigin(db, project.id, lead.id, 'name', lead.name) === 'import'
              ? ''
              : undefined,
        },
        origin: 'person',
        actor: req.user.name,
      });
      audit(
        db,
        project.id,
        req.user.name,
        'lead.updated',
        input.name +
          (keepsVerdict
            ? '. The lead keeps its qualification: only the details changed.'
            : '. Previous qualification retained for comparison.'),
      );
    })();
    res.json(getLead(db, project, leadId));
  });
  /**
   * Researches what a lead record is missing, from the company's own website. Values arrive
   * with a citation that has been checked against the fetched page, so writing them is an
   * ordinary recorded edit: the lead revision moves and any previous qualification becomes
   * stale. That is what makes "fill the gaps, then analyze again" a safe sequence rather than
   * a way to quietly rewrite a record under an old verdict.
   */
  app.post('/api/projects/:projectId/leads/:leadId/research', expensiveLimit, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getInternalLead(db, project, positiveId(req.params.leadId));
    const outcome = await single('lead-research:' + lead.id, async () => {
      const config = getAiConfig(db, secrets);
      if (!config.api_key && !options.generate)
        throw new HttpError(409, 'Configure an AI provider in Settings first.');
      // The pass, the gap-only write-back and the research log live in server/lead-research.ts.
      return leadResearch.run({
        project,
        lead,
        actor: req.user.name,
        origin: 'manual',
        config,
        generate: meteredGenerate(db, callAi, {
          feature: 'research',
          projectId: project.id,
          leadId: lead.id,
          actor: req.user.name,
        }),
      });
    });
    res.json(outcome);
  });
  /**
   * One lead's qualification: research what the record is missing, read the company's own site,
   * evaluate against the published training and store the run. The single-lead endpoint and the
   * project-wide qualification job both come through here, so they can never judge differently.
   */
  async function qualifyLead(project: Project, leadId: number, actor: string, dnaCollected = false) {
    const before = getInternalLead(db, project, leadId);
    if (!project.active_version || project.revision !== project.trained_revision)
      throw new HttpError(409, 'Publish the current project training before qualifying leads.');
    const version = db
      .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
      .get(project.id, project.active_version) as { snapshot_json: string };
    const snapshot = JSON.parse(version.snapshot_json) as TrainingSnapshot;
    return single('lead:' + before.id, async () => {
      const dnaVersion = dnaEvidenceVersion(db, project.id, before.id);
      const config = getAiConfig(db, secrets);
      if (!config.api_key && !options.generate)
        throw new HttpError(409, 'Configure an AI provider in Settings first.');
      const tokens = { input_tokens: null as number | null, output_tokens: null as number | null };
      const meteredGenerate: Generate = (config, system, input, options) =>
        withFeature('qualification',()=>callAi(config, system, input, {
          ...options,
          onUsage: (usage) => {
            tokens.input_tokens = (tokens.input_tokens ?? 0) + usage.input_tokens;
            tokens.output_tokens = (tokens.output_tokens ?? 0) + usage.output_tokens;
            options?.onUsage?.(usage);
          },
        }));
      /*
       * Research before judging: a blank field is a reason to look, never evidence that the fact
       * does not exist. The pass writes only what it proves, so the record is re-read.
       *
       * It gets its own budget, because it is the open-ended half. Every step inside it is
       * bounded — a 45s search, 12s a page, 90s a model call — but a lead with nothing on it
       * runs a long chain of them: search, candidate pages, a model call to propose a domain,
       * more pages, a crawl, then extraction, opportunity and person passes. In production three
       * such leads (bare personal names, no website, no country) each ran past the whole
       * fifteen-minute ceiling, and because they held every slot in the pool, every other lead
       * failed at once with "three analyses are already running".
       *
       * So research is given a share of the time and no more. Past it, qualification goes ahead
       * on the record as it stands and says that research ran out of time, which is a fair
       * account: research adds evidence, it is not the judgement. The pass itself is left to
       * finish in the background — its writes are transactional and additive — so the next run
       * on this lead starts from what it found.
       */
      const stageKey = 'lead:' + before.id;
      markStage(stageKey, 'research');
      const researched = await Promise.race([
        leadResearch
          .beforeQualification({ project, lead: before, actor, config, generate: meteredGenerate, dnaCollected })
          .then((outcome) => ({ outcome, ranOut: false })),
        new Promise<{ outcome: null; ranOut: true }>((resolve) => {
          const timer = setTimeout(
            () => resolve({ outcome: null, ranOut: true }),
            options.researchDeadlineMs ?? 5 * 60_000,
          );
          timer.unref?.();
        }),
      ]);
      const { research, facts, opportunities, pages } = researched.outcome ?? {
        research: null,
        facts: [],
        opportunities: [],
        pages: [],
      };
      const lead = getInternalLead(db, project, before.id);
      const found = leadResearch.qualificationContext(
        project,
        lead,
        research,
        facts,
        'E0',
        opportunities,
      );
      const evidence: Evidence[] = [
        {
          id: 'E1',
          kind: 'lead_record',
          title: 'User-provided lead record (unverified)',
          url: '',
          captured_at: now(),
          // Only what was entered in the record. Details research found arrive separately,
          // with the sentence and page each came from.
          content: JSON.stringify({ name: lead.name, ...found.recordOnly, notes: lead.notes }),
        },
      ];
      // The imported list's other columns are a source of their own: the team's data, citable
      // for exactly what they state (an event, a funding round) but never checked on the web.
      const listed = Object.entries(lead.list_data ?? {});
      if (listed.length)
        evidence.push({
          id: 'E' + (evidence.length + 1),
          kind: 'provided_list',
          title: 'Your lead list (provided data)',
          url: '',
          captured_at: now(),
          content: listed.map(([label, value]) => label + ': ' + value).join('\n'),
        });
      // The company's own site: the home page and up to seven about, services, products,
      // industries, careers, news, case-study and contact pages (server/crawl.ts). The pages the
      // research pass just read are used as they are rather than fetched a second time.
      markStage(stageKey, researched.ranOut ? 'website read (research ran out)' : 'website read');
      const fetchFailures: string[] = [];
      let oversizedHome = false;
      const readForQualification = async (url: string) => {
        // The DNA crawler already applied robots and site limits. Never retry a rejected page.
        if (dnaCollected) throw new HttpError(422, 'No stored website evidence.');
        if (!project.weak_site_opportunity || url !== lead.website) return readWebsite(url);
        try {
          return await readWebsite(url, { measureHealth: true });
        } catch (error) {
          oversizedHome = error instanceof HttpError && error.status === 413;
          throw error;
        }
      };
      const reading = !lead.website
        ? null
        : pages.length && websiteKey(pages[0].page.url) === websiteKey(lead.website)
          ? { pages, failures: [], notes: [] }
          : await readSite(lead.website, readForQualification, {
              limit: crawlLimit,
              reuseStored: {
                db,
                projectId: project.id,
                leadId: lead.id,
                measureHealth: project.weak_site_opportunity,
              },
            });
      fetchFailures.push(...(reading?.failures || []));
      for (const [index, { page }] of (reading?.pages || []).entries())
        if (!evidence.some((item) => item.content === page.content))
          evidence.push({
            id: 'E' + (evidence.length + 1),
            kind: 'website',
            title: new URL(page.url).hostname + new URL(page.url).pathname,
            url: page.url,
            // The home page in full, the others shorter: eight pages cost about what four did.
            content: page.content.slice(0, index === 0 ? 15000 : 7000),
            captured_at: now(),
          });
      const read = reading ? pagesRead(reading) : [];
      if (project.weak_site_opportunity) {
        const home = reading?.pages[0]?.page ?? null;
        const findings = home
          ? siteHealth(home).findings.map(({ text }) => text)
          : oversizedHome
            ? ['The home page response exceeded 3 MB and could not be read within the limit.']
            : lead.website
              ? ['The website on record could not be read during this qualification.']
              : siteHealth(null).findings.map(({ text }) => text);
        if (findings.length)
          evidence.push({
            id: 'E' + (evidence.length + 1),
            kind: 'site_health',
            title: 'Website health',
            url: home?.url ?? lead.website,
            captured_at: now(),
            content: findings.join('\n'),
          });
      }
      // Without the website opportunity setting, a rerun that cannot reach the website keeps
      // the prior verdict. An opted-in project can judge the result of the fetch as a condition.
      if (
        lead.website &&
        lead.latest_run_id &&
        (lead.status === 'QUALIFIED' || lead.status === 'NOT_A_TARGET') &&
        !evidence.some((item) => item.kind === 'website' || item.kind === 'site_health')
      )
        throw new HttpError(
          503,
          'The website ' +
            lead.website +
            ' could not be read just now, so the previous result was kept. Try again later.',
        );
      const previous = previousResearchContext(
        lead.legacy_json,
        preservedRecords(db, project.id, lead.id),
      );
      if (previous)
        evidence.push({
          id: 'E' + (evidence.length + 1),
          kind: 'lead_record',
          title: 'Earlier company research (historical, unverified)',
          url: '',
          captured_at: now(),
          content: previous,
        });
      if (found.evidence) evidence.push({ ...found.evidence, id: 'E' + (evidence.length + 1) });
      await addDnaCaptures(db, project.id, lead, evidence, read, {
        fetchWebsite: readWebsite, fetchText: options.fetchText, robotsRequest: options.robotsRequest,
      });
      const posts = signalEvidence(db, project.id, lead.id);
      for (const post of posts)
        evidence.push({ ...post.evidence, id: 'E' + (evidence.length + 1) });
      markStage(stageKey, 'AI qualification');
      const qualified = await qualify(config, snapshot, lead, evidence, meteredGenerate, {
        research: found.context,
        origin: found.origin,
        // A website on record that could not be read is a blocker, not a low score.
        unreadable: fetchFailures,
        // Nothing found at all is a blocker too; it says what research searched and checked.
        searched: leadResearch.searchedSummary(research),
        researchRanOut: researched.ranOut,
      });
      if (fetchFailures.length)
        qualified.next_steps.push('Some pages were unavailable: ' + fetchFailures.join(', '));
      // Which pages this verdict rests on, each with the kind of page it was read as.
      if (read.length) qualified.pages_read = read;
      if (research) {
        qualified.research = research;
        // "Impossible to assess" is not an answer when nobody looked. When the website could
        // not be verified, the result says what was checked, whatever the model wrote.
        if (!research.website_found) {
          const checked = research.checked.slice(0, 4).join(' ');
          qualified.summary +=
            ' Research before this evaluation could not verify a company website. ' + checked;
          qualified.gaps.push('Research checked: ' + checked);
        }
      }
      const committed = db.transaction(() => {
        const current = getProject(db, project.id),
          currentLead = getInternalLead(db, current, lead.id);
        if (dnaVersion !== dnaEvidenceVersion(db, project.id, lead.id))
          throw new HttpError(409, 'Company DNA changed during this check. Run qualification again to include the new evidence.');
        const currentPosts = signalEvidence(db, project.id, lead.id);
        if (
          current.revision !== project.revision ||
          current.active_version !== project.active_version ||
          currentLead.revision !== lead.revision ||
          currentLead.latest_run_id !== lead.latest_run_id ||
          currentLead.updated_at !== lead.updated_at ||
          currentPosts.length !== posts.length ||
          currentPosts.some((post, index) => post.signalId !== posts[index].signalId)
        )
          throw new HttpError(
            409,
            'Training, lead data or a review changed during analysis. Retry against the latest version.',
          );
        // Research wins over imported data: what the website states replaces an imported detail
        // now, in this transaction, and the run is saved as current against the new revision.
        const found = applyFoundConflicts(db, {
          project,
          lead: currentLead,
          conflicts: qualified.conflicts ?? [],
          evidence,
          actor,
        });
        qualified.conflicts = found.conflicts;
        const id = Number(
          db
            .prepare(
              `INSERT INTO qualification_runs (project_id,lead_id,training_version,lead_revision,
                result_json,evidence_json,provider,model,created_at,created_by,input_tokens,output_tokens)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              project.id,
              lead.id,
              project.active_version,
              lead.revision,
              JSON.stringify(qualified),
              JSON.stringify(evidence),
              config.provider,
              config.model,
              now(),
              actor,
              tokens.input_tokens,
              tokens.output_tokens,
            ).lastInsertRowid,
        );
        // A run that found no contact must not erase one that is already on the record: the
        // panel invites a re-run straight after research, and that would undo it.
        // service_fit is the list's copy of this run's GOOD and POSSIBLE services, replaced with
        // the status and score so the two never describe different runs.
        db.prepare(
          `UPDATE leads SET status=?,score=?,confidence=?,latest_run_id=?,training_version=?,qualified_revision=?,
            service_fit=?,
            contact_name=CASE WHEN ?<>'' THEN ? ELSE contact_name END,
            contact_role=CASE WHEN ?<>'' THEN ? ELSE contact_role END,
            reviewed=0,updated_at=? WHERE id=? AND project_id=?`,
        ).run(
          qualified.decision,
          qualified.score,
          qualified.confidence,
          id,
          project.active_version,
          found.revision,
          JSON.stringify(leadServiceFit(qualified.service_fit)),
          qualified.outreach.contact_name,
          qualified.outreach.contact_name,
          qualified.outreach.contact_role,
          qualified.outreach.contact_role,
          now(),
          lead.id,
          project.id,
        );
        if (reading?.pages.length) {
          const alreadySnapshotted = Boolean(
            dnaCollected &&
              db
                .prepare('SELECT 1 FROM company_page_snapshots WHERE project_id=? AND lead_id=? LIMIT 1')
                .get(project.id, lead.id),
          );
          if (!alreadySnapshotted) {
            saveSnapshot(db, project.id, lead.id, reading.pages);
          }
        }
        audit(
          db,
          project.id,
          actor,
          'lead.qualified',
          lead.name + ': ' + qualified.decision + ' against training v' + project.active_version,
        );
        notifyLead(
          db,
          project.id,
          lead.id,
          'qualification',
          lead.name + ': ' + qualified.decision.replaceAll('_', ' ').toLowerCase(),
        );
        return { run_id: id, result: qualified };
      })();
      linkQualification(committed.run_id);
      await traceQualification(qualified);
      return committed;
    });
  }
  const dnaRoutes = installDnaRoutes(app, {
    db,
    secrets,
    getProject,
    getLead,
    generate: callAi,
    hasFakeAi: Boolean(options.generate),
    fetchWebsite: readWebsite,
    fetchText: options.fetchText,
    robotsRequest: options.robotsRequest,
    findWebsite: async (project, lead, actor, config) => {
      await leadResearch.run({ project, lead, actor, origin: 'manual', config });
    },
    single,
    limit: expensiveLimit,
  });
  // Scheduled DNA refresh & "What changed" (Task 3.5): starts disabled by default,
  // never queues or runs automatic requalification, and enforces daily/monthly caps.
  const dnaRefresh = createDnaRefresh({
    db,
    getProject,
    generate: callAi,
    wrapGenerate: (ctx) => {
      const metered = meteredGenerate(db, callAi, {
        feature: ctx.feature,
        get projectId() {
          if (!db.open || ctx.projectId === null) return null;
          return db.prepare('SELECT 1 FROM projects WHERE id=?').get(ctx.projectId)
            ? ctx.projectId
            : null;
        },
        get leadId() {
          if (!db.open || ctx.projectId === null || ctx.leadId === null) return null;
          return db
            .prepare('SELECT 1 FROM leads WHERE id=? AND project_id=?')
            .get(ctx.leadId, ctx.projectId)
            ? ctx.leadId
            : null;
        },
        actor: ctx.actor,
      });
      return async (config, system, input, genOpts) => {
        if (!db.open) throw new Error('Workspace closed.');
        return metered(config, system, input, genOpts);
      };
    },
    getAiConfig: () => getAiConfig(db, secrets),
    hasFakeAi: Boolean(options.generate),
    fetchPage: readWebsite,
    fetchText: options.fetchText,
    robotsRequest: options.robotsRequest,
    now: clock,
    limit: expensiveLimit,
    timerIntervalMs: options.dnaRefreshIntervalMs,
  });
  dnaRefresh.install(app);
  installCheckDecision(app, {
    db,
    getProject,
    getLead,
    runLeadDna: dnaRoutes.runLeadDna,
    qualifyLead: (project, id, actor) => qualifyLead(project, id, actor, true),
    limit: expensiveLimit,
  });
  app.post('/api/projects/:projectId/leads/:leadId/qualify', expensiveLimit, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const includeDna = Boolean((req.body as { include_dna?: unknown } | undefined)?.include_dna);
    if (includeDna) {
      const lead = getLead(db, project, leadId);
      if (!project.active_version || project.revision !== project.trained_revision)
        throw new HttpError(409, 'Publish the current project training before qualifying leads.');
      const dna = await dnaRoutes.runLeadDna(project, lead, req.user);
      const qualified = await qualifyLead(project, leadId, req.user.name, true);
      return res.json({ ...qualified, dna });
    }
    res.json(await qualifyLead(project, leadId, req.user.name));
  });
  // Requalifying many leads runs on the server, one lead at a time, through qualifyLead itself.
  const qualificationJobs = createQualificationJobs({
    db,
    getProject,
    qualifyLead,
    aiReady: () => Boolean(getAiConfig(db, secrets).api_key || options.generate),
    limit: expensiveLimit,
    autoRun: options.runJobs !== false,
    haltPollMs: options.haltPollMs,
    stopGraceMs: options.stopGraceMs,
  });
  qualificationJobs.install(app);
  const googlePlacesSearch: GooglePlacesSearchFn =
    tracePlaces(params => reserveSearch(db, Math.ceil(params.maxResults / 20), () => (options.googlePlacesSearch ?? searchGooglePlaces)(params)));
  installApiUsageRoutes(app, { db });
  installAiCostRoutes(app, { db, getProject });
  installTavilySettings(app, {
    db,
    secrets,
    search: tavilySearch,
    limit: upworkPullLimit,
  });
  installApolloIndex(app, {
    db,
    getProject,
    upload: importUpload.single('file'),
    fileLimit,
  });
  installGooglePlacesSettings(app, {
    db,
    secrets,
    search: googlePlacesSearch,
    limit: upworkPullLimit,
  });
  installDiscovery(app, {
    screeningConfig: () => {
      const config = getAiConfig(db, secrets);
      return config.api_key || options.generate ? config : null;
    },
    generate: callAi,
    db,
    secrets,
    getProject,
    searchPlaces: googlePlacesSearch,
    searchTavily: rawTavilySearch,
    fetchPage: options.fetchPage ?? readWebsite,
    startQualificationJob: (project, user, leadIds) =>
      qualificationJobs.start(project, user, {
        scope: 'ids',
        lead_ids: leadIds,
        include_qualified: false,
      }),
    limit: upworkPullLimit,
  });
  app.post('/api/projects/:projectId/signals/bulk', expensiveLimit, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(
      bulkSignalsAction(
        db,
        project,
        req.user.name,
        req.body,
        (leadIds) =>
          qualificationJobs.start(project, req.user, {
            scope: 'ids',
            lead_ids: leadIds,
            include_qualified: false,
          }),
        req.user.id,
      ),
    );
  });
  app.post('/api/projects/:projectId/leads/:leadId/review', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    const input = z
      .object({
        run_id: z.number().int().positive(),
        decision: decisionSchema,
        notes: requiredText(6000).min(15),
      })
      .strict()
      .parse(req.body);
    if (!lead.latest_run_id || input.run_id !== lead.latest_run_id || lead.stale)
      throw new HttpError(
        409,
        'Qualify this lead against the current training before reviewing it.',
      );
    db.transaction(() => {
      db.prepare(
        'INSERT INTO reviews (run_id,decision,notes,created_by,created_at) VALUES (?,?,?,?,?)',
      ).run(input.run_id, input.decision, input.notes, req.user.name, now());
      db.prepare(
        'UPDATE leads SET status=?,reviewed=1,updated_at=? WHERE id=? AND project_id=?',
      ).run(input.decision, now(), lead.id, project.id);
      if (input.decision === 'QUALIFIED') {
        markQualified(db, { projectId: project.id, leadId: lead.id, user: req.user });
      } else if (input.decision === 'NOT_A_TARGET') {
        markNotAFit(db, {
          projectId: project.id,
          leadId: lead.id,
          user: req.user,
          reason: input.notes,
        });
      }
      audit(db, project.id, req.user.name, 'lead.reviewed', lead.name + ': ' + input.decision);
      notifyLead(db, project.id, lead.id, 'qualification', 'Review recorded for ' + lead.name);
    })();
    res.json(getLead(db, project, lead.id));
  });
  /**
   * Lead-level training feedback. A correction is project knowledge, so it does not
   * change the stored run or the lead's decision; publishing the next training version
   * folds it into that version's snapshot.
   */
  app.post('/api/projects/:projectId/leads/:leadId/feedback', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    const input = feedbackSchema.parse(req.body);
    if (input.run_id !== null) {
      const run = db
        .prepare('SELECT 1 FROM qualification_runs WHERE id=? AND lead_id=? AND project_id=?')
        .get(input.run_id, lead.id, project.id);
      if (!run) throw new HttpError(404, 'That analysis does not belong to this lead.');
    }
    if (input.verdict === 'INCORRECT' && !input.expected_decision)
      throw new HttpError(400, 'Say which decision the lead should have received.');
    const id = Number(
      db
        .prepare(
          'INSERT INTO lead_feedback (project_id,lead_id,run_id,verdict,expected_decision,notes,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
        )
        .run(
          project.id,
          lead.id,
          input.run_id,
          input.verdict,
          input.verdict === 'INCORRECT' ? input.expected_decision : null,
          input.notes,
          req.user.name,
          now(),
        ).lastInsertRowid,
    );
    // Feedback is new project knowledge, so the training needs publishing again before it applies.
    changed(db, project.id);
    audit(
      db,
      project.id,
      req.user.name,
      'training.feedback_added',
      lead.name +
        ': ' +
        input.verdict.toLowerCase() +
        '. Publish a training version to apply it to future research.',
    );
    res.status(201).json({ id, project: getProject(db, project.id) });
  });
  app.get('/api/projects/:projectId/feedback', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(
      db
        .prepare(
          'SELECT f.*,l.name lead_name FROM lead_feedback f JOIN leads l ON l.id=f.lead_id WHERE f.project_id=? ORDER BY f.id DESC LIMIT 200',
        )
        .all(project.id),
    );
  });
  /**
   * Assignment hands a lead to one person in the project. Only accounts that can already
   * reach the project may be assigned, so assignment never widens access.
   */
  function applyAssignment(
    project: Project,
    ids: number[],
    accountId: number | null,
    user: User,
    opts?: { skipAudit?: boolean; requireAll?: boolean },
  ) {
    if (user.role === 'sales') throw new HttpError(403, 'Sales does not assign companies.');
    if (user.role !== 'admin' && accountId !== null && accountId !== user.id)
      throw new HttpError(403, 'Only an administrator can reassign a lead someone else owns.');
    const targetAccount = accountId !== null ? assertAssignee(project, accountId) : null;
    const found = db
      .prepare(
        'SELECT id,name,assigned_to FROM leads WHERE project_id=? AND id IN (' +
          ids.map(() => '?').join(',') +
          ')',
      )
      .all(project.id, ...ids) as Array<{ id: number; name: string; assigned_to: number | null }>;
    if (opts?.requireAll && found.length !== ids.length)
      throw new HttpError(409, 'A company changed during assignment. Try again.');
    if (found.length > 0 && user.role !== 'admin') {
      const taking = accountId === user.id && found.every((l) => l.assigned_to === null);
      const releasing = accountId === null && found.every((l) => l.assigned_to === user.id);
      if (!taking && !releasing)
        throw new HttpError(403, 'Only an administrator can reassign a lead someone else owns.');
    }
    const update = db.prepare(
      'UPDATE leads SET assigned_to=?,assigned_at=?,updated_at=? WHERE id=? AND project_id=?',
    );
    for (const lead of found) {
      const info = update.run(
        accountId,
        accountId === null ? null : now(),
        now(),
        lead.id,
        project.id,
      );
      if (info.changes !== 1)
        throw new HttpError(409, 'A company changed during assignment. Try again.');
      if (accountId !== null) {
        advanceStage(db, { projectId: project.id, leadId: lead.id, to: 'ASSIGNED' });
      }
    }
    if (accountId !== null && found.length > 0 && accountId !== user.id) {
      if (found.length === 1)
        notifyLead(
          db,
          project.id,
          found[0].id,
          'assignment',
          found[0].name + ' was assigned to you for calling.',
          accountId,
        );
      else notifyLeadAssignment(db, project, found[0].id, found.length, accountId, user.name);
    }
    if (!opts?.skipAudit) {
      audit(
        db,
        project.id,
        user.name,
        accountId === null ? 'leads.unassigned' : 'leads.assigned',
        found.length + ' lead(s)' + (accountId === null ? ' returned to the pool.' : ' assigned.'),
      );
    }
    return { count: found.length, name: targetAccount?.name ?? null };
  }
  function assign(project: Project, ids: number[], accountId: number | null, user: User) {
    if (user.role === 'sales') throw new HttpError(403, 'Sales does not assign companies.');
    if (user.role !== 'admin' && accountId !== null && accountId !== user.id)
      throw new HttpError(403, 'Only an administrator can reassign a lead someone else owns.');
    if (accountId !== null) assertAssignee(project, accountId);
    return db.transaction(() => applyAssignment(project, ids, accountId, user))();
  }
  function assignEvenly(project: Project, ids: number[], user: User) {
    if (user.role === 'sales') throw new HttpError(403, 'Sales does not assign companies.');
    if (user.role !== 'admin') throw new HttpError(403, 'Only a Manager can share companies evenly.');
    return db.transaction(() => {
      const foundRows = db
        .prepare(
          'SELECT id FROM leads WHERE project_id=? AND id IN (' +
            ids.map(() => '?').join(',') +
            ')',
        )
        .all(project.id, ...ids) as Array<{ id: number }>;
      if (!foundRows.length) throw new HttpError(404, 'No matching leads in this project.');
      const plan = shareEvenly(
        db,
        project.id,
        foundRows.map((row) => row.id),
      );
      const groups = new Map<number, number[]>();
      for (const step of plan) {
        const list = groups.get(step.accountId);
        if (list) list.push(step.leadId);
        else groups.set(step.accountId, [step.leadId]);
      }
      const byPerson: Array<{ account_id: number; name: string; count: number }> = [];
      for (const [accountId, groupIds] of groups) {
        const { count, name } = applyAssignment(project, groupIds, accountId, user, {
          skipAudit: true,
          requireAll: true,
        });
        byPerson.push({ account_id: accountId, name: name ?? '', count });
      }
      const total = byPerson.reduce((sum, item) => sum + item.count, 0);
      audit(
        db,
        project.id,
        user.name,
        'leads.assigned',
        total +
          ' lead(s) shared evenly: ' +
          byPerson.map((item) => item.name + ' ' + item.count).join(', ') +
          '.',
      );
      return { assigned: total, by_person: byPerson };
    })();
  }
  app.get('/api/projects/:projectId/no-person-yet', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const where =
      "l.project_id=? AND l.assigned_to IS NULL AND l.archived_at IS NULL AND (" +
      stageSql +
      ") IN ('NEW','ASSIGNED')";
    const { count } = db
      .prepare('SELECT COUNT(*) count FROM leads l WHERE ' + where)
      .get(project.id) as { count: number };
    const { came_to_us } = db
      .prepare(
        'SELECT COUNT(*) came_to_us FROM leads l WHERE ' + where + ' AND l.came_to_us_at IS NOT NULL',
      )
      .get(project.id) as { came_to_us: number };
    const rows = db
      .prepare(
        'SELECT l.*,a.name assigned_to_name,(SELECT COUNT(*) FROM call_logs c WHERE c.lead_id=l.id) call_count,(' +
          stageSql +
          ') stage,' +
          quickSummarySql +
          ' quick_raw' +
          ' FROM leads l LEFT JOIN accounts a ON a.id=l.assigned_to WHERE ' +
          where +
          ' ORDER BY ' +
          leadOrder('queue') +
          ' LIMIT 500',
      )
      .all(project.id) as Lead[];
    const latestIntakes = latestIntakeByLead(
      db,
      project.id,
      rows.map((row) => row.id),
    );
    const retrainingChanged = retrainingChangedByLead(db, project.id, rows);
    res.json({
      leads: rows.map((row) =>
        serializeLead(
          row,
          project,
          undefined,
          undefined,
          undefined,
          latestIntakes.get(row.id) ?? null,
          retrainingChanged.has(row.id),
        ),
      ),
      count,
      total: count,
      came_to_us,
    });
  });
  app.put('/api/projects/:projectId/leads/:leadId/assignment', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    const input = z
      .object({ account_id: z.number().int().positive().nullable() })
      .strict()
      .parse(req.body);
    assign(project, [lead.id], input.account_id, req.user);
    res.json(getLead(db, project, lead.id));
  });
  app.post('/api/projects/:projectId/leads/assign', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = z
      .union([
        z
          .object({
            ids: z.array(z.number().int().positive()).min(1).max(500),
            account_id: z.number().int().positive().nullable(),
          })
          .strict(),
        z
          .object({
            ids: z.array(z.number().int().positive()).min(1).max(500),
            mode: z.literal('even'),
          })
          .strict(),
      ])
      .parse(req.body);
    const uniqueIds = [...new Set(input.ids)];
    if ('mode' in input) {
      res.json(assignEvenly(project, uniqueIds, req.user));
      return;
    }
    const { count, name } = assign(project, uniqueIds, input.account_id, req.user);
    if (!count) throw new HttpError(404, 'No matching leads in this project.');
    res.json({
      assigned: count,
      by_person:
        input.account_id !== null && name
          ? [{ account_id: input.account_id, name, count }]
          : [],
    });
  });
  /**
   * Moves leads to a decision a person made: Qualified, or Disqualified for one they have
   * rejected by hand. This is the Needs review queue's way out — pick the leads, say which way
   * they go — so it takes a selection and is deliberately lighter than a recorded review
   * (/leads/:leadId/review), which argues a case against a specific analysis and needs one.
   *
   * It changes the status and nothing else: no run is written, no score moves, no revision
   * changes, so no result goes stale and nothing is re-qualified behind anybody's back. The
   * lead is marked reviewed, because a person has now looked at it. Every move is audited by
   * name, and moving a lead that is already there is not an error — it just is not counted.
   */
  app.post('/api/projects/:projectId/leads/decision', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = z
      .object({
        ids: z.array(z.number().int().positive()).min(1).max(500),
        decision: z.enum(['QUALIFIED', 'DISQUALIFIED']),
      })
      .strict()
      .parse(req.body);
    const ids = [...new Set(input.ids)];
    const result = db.transaction(() => {
      const freshProject = db
        .prepare('SELECT active_version,revision,trained_revision FROM projects WHERE id=?')
        .get(project.id) as
        | { active_version: number | null; revision: number; trained_revision: number | null }
        | undefined;
      if (!freshProject) throw new HttpError(404, 'Project not found.');
      const rows = db
        .prepare(
          'SELECT id,name,status,reviewed,latest_run_id,training_version,qualified_revision,revision FROM leads WHERE project_id=? AND archived_at IS NULL AND id IN (' +
            ids.map(() => '?').join(',') +
            ')',
        )
        .all(project.id, ...ids) as Array<{
        id: number;
        name: string;
        status: string;
        reviewed: number;
        latest_run_id: number | null;
        training_version: number | null;
        qualified_revision: number | null;
        revision: number;
      }>;
      if (!rows.length) throw new HttpError(404, 'No matching leads in this project.');
      const stamp = now();
      const update = db.prepare(
        'UPDATE leads SET status=?,reviewed=1,updated_at=? WHERE id=? AND project_id=?',
      );
      const changing: Array<{ id: number; name: string; status: string }> = [];
      let skipped = ids.length - rows.length;
      for (const row of rows) {
        const stage = currentStage(db, project.id, row.id);
        // A disagreement must be reviewed individually with an explanation.
        if(row.latest_run_id && runRecommendation(db,project.id,row.id,row.latest_run_id)!==(input.decision==='QUALIFIED'?'QUALIFIED':'NOT_A_TARGET')){
          skipped++; continue;
        }
        if (input.decision === 'QUALIFIED') {
          const stale = Boolean(
            row.latest_run_id &&
              (freshProject.active_version === null ||
                row.training_version !== freshProject.active_version ||
                row.qualified_revision !== row.revision ||
                freshProject.revision !== freshProject.trained_revision),
          );
          if (stage === 'NEW' || stage === 'ASSIGNED') {
            if (!qualifiesForStage({ latest_run_id: row.latest_run_id, stale, stage })) {
              skipped++;
              continue;
            }
            update.run('QUALIFIED', stamp, row.id, project.id);
            markQualified(db, { projectId: project.id, leadId: row.id, user: req.user });
            changing.push(row);
          } else if (settledStages.includes(stage)) {
            skipped++;
            continue;
          } else {
            if (row.status === 'QUALIFIED' && row.reviewed) {
              skipped++;
              continue;
            }
            update.run('QUALIFIED', stamp, row.id, project.id);
            markQualified(db, { projectId: project.id, leadId: row.id, user: req.user });
            changing.push(row);
          }
        } else {
          if (stage !== 'NEW' && stage !== 'ASSIGNED' && stage !== 'QUALIFIED') {
            skipped++;
            continue;
          }
          if (row.status !== 'DISQUALIFIED' || !row.reviewed) {
            update.run('DISQUALIFIED', stamp, row.id, project.id);
          }
          markNotAFit(db, { projectId: project.id, leadId: row.id, user: req.user, reason: '' });
          changing.push(row);
        }
      }
      if (!changing.length) return { moved: 0, skipped };
      audit(
        db,
        project.id,
        req.user.name,
        'lead.decision',
        changing.length === 1
          ? changing[0].name +
              ': ' +
              input.decision +
              ' (moved by hand, was ' +
              changing[0].status +
              ')'
          : changing.length + ' leads moved to ' + input.decision + ' by hand',
      );
      const said = input.decision === 'QUALIFIED' ? 'Qualified' : 'Disqualified';
      for (const row of changing)
        notifyLead(db, project.id, row.id, 'qualification', said + ': ' + row.name);
      return { moved: changing.length, skipped };
    })();
    res.json(result);
  });
  /** Team members who may hold an assignment in this project, with open check load. */
  app.get('/api/projects/:projectId/assignees', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const counts = openCheckCounts(db, project.id);
    const rows = db
      .prepare(
        "SELECT DISTINCT a.id,a.name,a.username,a.role FROM accounts a LEFT JOIN project_members m ON m.account_id=a.id AND m.project_id=? WHERE a.active=1 AND a.removed_at IS NULL AND a.role<>'sales' AND (a.role='admin' OR m.project_id IS NOT NULL) ORDER BY a.name",
      )
      .all(project.id) as Array<{ id: number; name: string; username: string; role: User['role'] }>;
    res.json(rows.map((row) => ({ ...row, open_count: counts.get(row.id) ?? 0 })));
  });
  /** Append-only call log. Calling never changes the qualification or the decision. */
  app.post('/api/projects/:projectId/leads/:leadId/calls', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    const input = callSchema.parse(req.body);
    const id = recordCall(db, project, lead, input, req.user.name, req.user.id);
    res.status(201).json({ id });
  });
  /**
   * Removing a lead removes its research with it: runs, reviews, feedback and any
   * preserved reference records. Training versions are unaffected.
   */
  function removeLeads(project: Project, ids: number[], actor: string) {
    return db.transaction(() => {
      const found = db
        .prepare(
          'SELECT id,name FROM leads WHERE project_id=? AND id IN (' +
            ids.map(() => '?').join(',') +
            ')',
        )
        .all(project.id, ...ids) as Array<{ id: number; name: string }>;
      for (const lead of found) {
        if (
          db
            .prepare(
              "SELECT 1 FROM email_deliveries WHERE project_id=? AND lead_id=? AND status='SENDING'",
            )
            .get(project.id, lead.id)
        )
          throw new HttpError(
            409,
            'A message is being sent for this lead. Wait for delivery to finish before deleting it.',
          );
        db.prepare(
          `INSERT INTO email_deliveries (delivery_key,project_id,lead_id,recipient,status,message_id,started_at)
          SELECT 'legacy:' || m.id || ':' || m.created_at,m.project_id,m.lead_id,lower(trim(m.to_email)),'SENT',m.id,0
          FROM email_messages m WHERE m.project_id=? AND m.lead_id=? AND m.status='SENT'
          AND NOT EXISTS (SELECT 1 FROM email_deliveries d WHERE d.message_id=m.id)`,
        ).run(project.id, lead.id);
        db.prepare(
          'UPDATE email_deliveries SET message_id=NULL WHERE project_id=? AND lead_id=?',
        ).run(project.id, lead.id);
        db.prepare('DELETE FROM funnel_enrollments WHERE project_id=? AND lead_id=?').run(
          project.id,
          lead.id,
        );
        db.prepare('DELETE FROM outreach_events WHERE project_id=? AND lead_id=?').run(
          project.id,
          lead.id,
        );
        db.prepare(
          'DELETE FROM reviews WHERE run_id IN (SELECT id FROM qualification_runs WHERE lead_id=? AND project_id=?)',
        ).run(lead.id, project.id);
        db.prepare('DELETE FROM lead_feedback WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        db.prepare('DELETE FROM whatsapp_chats WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        db.prepare('DELETE FROM whatsapp_consents WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        db.prepare('DELETE FROM call_logs WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        db.prepare('DELETE FROM lead_audits WHERE lead_id=? AND project_id=?').run(lead.id,project.id);
        db.prepare('DELETE FROM lead_videos WHERE lead_id=? AND project_id=?').run(lead.id, project.id);
        db.prepare('DELETE FROM company_images WHERE project_id=? AND lead_id=?').run(project.id,lead.id);
        db.prepare('DELETE FROM email_messages WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        // Detach the lead's last run before deleting the runs it points at.
        db.prepare('UPDATE leads SET latest_run_id=NULL WHERE id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        db.prepare('DELETE FROM qualification_runs WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        db.prepare('DELETE FROM preserved_research WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        db.prepare('DELETE FROM lead_research_citations WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        // A signal accepted into this lead goes back to New: it stays as evidence and can be
        // accepted again, instead of showing as accepted into a lead that no longer exists.
        db.prepare(
          "UPDATE signals SET status='NEW', lead_id=NULL WHERE project_id=? AND lead_id=? AND status='ACCEPTED'",
        ).run(project.id, lead.id);
        db.prepare('DELETE FROM leads WHERE id=? AND project_id=?').run(lead.id, project.id);
      }
      audit(
        db,
        project.id,
        actor,
        'leads.deleted',
        found.length +
          ' lead(s) removed: ' +
          found
            .map((l) => l.name)
            .join(', ')
            .slice(0, 500),
      );
      return found.length;
    })();
  }
  app.delete('/api/projects/:projectId/leads/:leadId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    removeLeads(project, [lead.id], req.user.name);
    res.json({ deleted: 1 });
  });
  app.post('/api/projects/:projectId/leads/delete', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = z
      .object({ ids: z.array(z.number().int().positive()).min(1).max(500) })
      .strict()
      .parse(req.body);
    const deleted = removeLeads(project, [...new Set(input.ids)], req.user.name);
    if (!deleted) throw new HttpError(404, 'No matching leads in this project.');
    res.json({ deleted });
  });
  // Erasure for a contact captured from a public website or campaign form.
  app.delete('/api/projects/:projectId/leads/:leadId/contact', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    const hadWhatsApp = hasWhatsAppConsentsForContact(db, project.id, lead.id, [
      lead.contact_phone,
    ]);
    const stamp = now();
    db.transaction(() => {
      db.prepare(
        `UPDATE leads SET contact_name='',contact_role='',contact_email='',contact_phone='',
          updated_at=? WHERE id=? AND project_id=?`,
      ).run(stamp, lead.id, project.id);
      eraseInspection(db,project.id);
      // The stored citation usually contains the personal detail itself, so removing the
      // contact removes its provenance rows too rather than leaving the quote behind.
      db.prepare(
        "DELETE FROM lead_research_citations WHERE project_id=? AND lead_id=? AND field LIKE 'contact_%'",
      ).run(project.id, lead.id);
      db.prepare(
        `UPDATE campaign_submissions
         SET contact_name='',contact_email='',contact_phone='',ask='',erased_at=COALESCE(erased_at,?)
         WHERE project_id=? AND lead_id=?`,
      ).run(stamp, project.id, lead.id);
      db.prepare("UPDATE lead_intake SET detail='' WHERE project_id=? AND lead_id=?").run(
        project.id,
        lead.id,
      );
      audit(db, project.id, req.user.name, 'lead.contact_removed', lead.name);
    })();
    const freshLead = getLead(db, project, lead.id);
    if (hadWhatsApp) {
      res.setHeader('X-WhatsApp-Notice', WHATSAPP_REMAINS_NOTICE);
      res.json({ ...freshLead, whatsapp_notice: WHATSAPP_REMAINS_NOTICE });
      return;
    }
    res.json(freshLead);
  });
  app.get('/api/projects/:projectId/activity', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const current = db
      .prepare('SELECT * FROM audit_events WHERE project_id=? ORDER BY id DESC LIMIT 100')
      .all(project.id) as Array<{ id: number | string; created_at: string }>;
    const previous = preservedRecords(db, project.id)
      .filter((record) => record.kind !== 'contacts')
      .map((record) => ({
        id: 'preserved-' + record.id,
        project_id: project.id,
        action:
          'previous research.' +
          (record.kind === 'notes'
            ? 'note'
            : record.kind === 'research_history'
              ? 'research session'
              : 'activity'),
        actor: String(record.data.performed_by || record.data.author || 'Previous workspace'),
        detail: [
          record.data.subject || record.data.company_name,
          record.data.details || record.data.message || record.data.results_json,
        ]
          .filter(Boolean)
          .join(' — '),
        created_at: String(
          record.data.activity_date || record.data.created_at || record.imported_at,
        ),
      }));
    res.json(
      [...current, ...previous]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 100),
    );
  });

  app.get('/api/settings/llm', adminOnly, (_req, res) => {
    const config = getAiConfig(db, secrets);
    res.json(publicSettings(config, readStatus(db, config)));
  });
  app.put('/api/settings/llm', adminOnly, (req, res) => {
    const input = z
      .object({
        provider: z.enum(['gemini', 'openai_compatible']),
        /** Which listed provider (shared/ai-providers.ts); older clients omit it. */
        preset: z.enum(providerPresetIds).optional(),
        model: requiredText(200),
        base_url: webUrl.default(''),
        // Not trimmed by the schema: cleanKey removes every space and line break a paste adds.
        api_key: z.string().max(1000).default(''),
        clear_api_key: z.boolean().default(false),
      })
      .strict()
      .parse(req.body);
    const current = getAiConfig(db, secrets);
    const preset =
      input.provider === 'gemini'
        ? 'gemini'
        : input.preset && input.preset !== 'gemini'
          ? input.preset
          : presetForBase(input.base_url);
    // A listed provider always uses its own endpoint; only "Other" takes a typed base URL.
    const base_url =
      input.provider === 'gemini'
        ? current.base_url
        : preset === 'custom'
          ? assertProviderBase(input.base_url)
          : presetInfo(preset).base_url;
    const api_key = cleanKey(input.api_key);
    if (
      current.api_key &&
      !api_key &&
      !input.clear_api_key &&
      (input.provider !== current.provider ||
        new URL(base_url).origin !== new URL(current.base_url).origin)
    )
      throw new HttpError(
        400,
        'Paste the API key for ' +
          presetInfo(preset).label +
          ': the saved key belongs to ' +
          presetInfo(current.preset).label +
          ' and is never sent to another provider.',
      );
    db.transaction(() => {
      const save = db.prepare(
        'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      );
      save.run('provider', input.provider);
      save.run('preset', preset);
      save.run('model', input.model);
      save.run('base_url', base_url);
      if (input.clear_api_key) save.run('api_key', '');
      else if (api_key) save.run('api_key', secrets.encrypt(api_key));
      audit(
        db,
        null,
        req.user.name,
        'settings.updated',
        'AI provider set to ' + presetInfo(preset).label + ' · ' + input.model + '.',
      );
    })();
    const saved = getAiConfig(db, secrets);
    res.json(publicSettings(saved, readStatus(db, saved)));
  });
  app.post('/api/settings/llm/test', adminOnly, async (req, res) => {
    const input = z
      .object({
        provider: z.enum(['gemini', 'openai_compatible']).optional(),
        model: text(200).optional(),
        base_url: text(2000).optional(),
        api_key: text(1000).optional(),
        /** Use OpenRouter Decisions / TypeSafe Jev instead of chat/completions. */
        mode: z.enum(['chat', 'decisions']).optional(),
      })
      .strict()
      .parse(req.body);
    const current = getAiConfig(db, secrets);
    const provider = input.provider || current.provider;
    const model = input.model?.trim() || current.model;
    const base_url = input.base_url?.trim() || current.base_url;
    const useDecisions =
      input.mode === 'decisions' || (input.mode !== 'chat' && isDecisionsModel(model));
    // Decisions go to OpenRouter only. Never forward a Gemini/OpenAI chat key there: a typed
    // key, else the Jev key (saved, OPENROUTER_API_KEY, or a saved OpenRouter chat key).
    const api_key = useDecisions
      ? cleanKey(input.api_key || '') || getJevKey(db, secrets).key
      : input.api_key
        ? cleanKey(input.api_key)
        : current.api_key;
    if (!api_key && !(useDecisions ? options.createDecision : options.generate))
      throw new HttpError(
        400,
        useDecisions
          ? 'Enter an OpenRouter API key to test Jev decisions (or set OPENROUTER_API_KEY).'
          : 'Enter an API key to test the connection.',
      );
    if (useDecisions) {
      const decisionModel = isDecisionsModel(model) ? model : DEFAULT_JEV_MODEL;
      const result = await decide({
        apiKey: api_key || 'fixture',
        model: decisionModel,
        state: 'IMT health check ping.',
        questions: healthDecisionQuestions(),
      });
      res.json({
        ok: true,
        mode: 'decisions',
        model: result.model,
        latency_ms: result.latency_ms,
        answers: result.answers,
      });
      return;
    }
    if (provider === 'openai_compatible') assertProviderBase(base_url);
    // The saved key only ever goes to the provider and endpoint it was saved for.
    if (
      !input.api_key &&
      (provider !== current.provider ||
        (provider === 'openai_compatible' &&
          new URL(base_url).origin !== new URL(current.base_url).origin))
    )
      throw new HttpError(400, 'Paste the API key for this provider to test it.');
    const testConfig: AiConfig = {
      provider,
      preset: provider === 'gemini' ? 'gemini' : presetForBase(base_url),
      model,
      base_url,
      api_key,
      source: input.api_key ? 'test' : current.source,
    };
    // Testing exactly what is saved is what the status on the settings page reports.
    const savedSetup =
      !input.api_key &&
      provider === current.provider &&
      model === current.model &&
      base_url === current.base_url;
    const start = Date.now();
    try {
      await meteredGenerate(db, callAi, {projectId:null, actor:req.user.name, feature:'other'})(
        testConfig,
        'You are a health check assistant. Return only strict JSON: {"ok":true}',
        { ping: true },
      );
    } catch (error) {
      if (savedSetup)
        recordStatus(db, current, {
          ok: false,
          message:
            error instanceof HttpError ? error.message : 'The provider could not be reached.',
          latency_ms: null,
        });
      throw error;
    }
    const latency_ms = Date.now() - start;
    if (savedSetup) recordStatus(db, current, { ok: true, message: 'Connected', latency_ms });
    res.json({
      ok: true,
      mode: 'chat',
      model,
      latency_ms,
      status: savedSetup ? readStatus(db, current) : null,
    });
  });
  // Deprecated aliases for the project's primary mailbox (lowest id); remove in Phase 6.
  app.get('/api/projects/:projectId/mailbox/email', adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(publicEmailSettings(getEmailConfig(db, secrets, project.id)));
  });
  // Deprecated alias for the project's primary mailbox (lowest id); remove in Phase 6.
  app.put('/api/projects/:projectId/mailbox/email', adminOnly, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const input = emailSettingsSchema.parse(req.body);
    // Keeping the stored password while pointing the host elsewhere would hand the mailbox
    // credential to whatever host was just typed in.
    const current = getEmailConfig(db, secrets, project.id);
    if (
      (input.host.trim().toLowerCase() !== current.host.trim().toLowerCase() ||
        input.username !== current.username) &&
      current.has_password &&
      !input.password &&
      !input.clear_password
    )
      throw new HttpError(400, 'Enter a new password when changing the host or account.');
    if (input.host) await assertMailHost(input.host, input.port);
    if (input.from_email) assertAddress(input.from_email, 'The sender address');
    if (input.reply_to) assertAddress(input.reply_to, 'The reply-to address');
    if (input.copy_to) assertAddress(input.copy_to, 'The copy address');
    if (input.booking_link) {
      const url = checkedUrl(input.booking_link);
      const host = url.hostname.replace(/\.$/, '');
      if (url.protocol !== 'https:' || !/^[^.]+\.[^.]+/.test(host))
        throw new HttpError(400, 'The booking link must be a public https:// URL.');
    }
    if (input.host && !input.from_email)
      throw new HttpError(400, 'A sender address is required — recipients must see who sent it.');
    db.transaction(() => {
      saveEmailConfig(
        db,
        project.id,
        {
          host: input.host,
          port: input.port,
          secure: input.secure,
          username: input.username,
          from_name: input.from_name,
          from_email: input.from_email,
          reply_to: input.reply_to,
          copy_to: input.copy_to,
          signature: input.signature,
          booking_link: input.booking_link,
          outreach_proof: input.outreach_proof,
          // Undefined keeps the stored secret; null clears it.
          password: input.clear_password
            ? null
            : input.password
              ? secrets.encrypt(input.password)
              : undefined,
        },
        req.user.name,
      );
      audit(db, project.id, req.user.name, 'settings.email_updated', 'Project mailbox updated.');
    })();
    res.json(publicEmailSettings(getEmailConfig(db, secrets, project.id)));
  });
  // Deprecated alias for the project's primary mailbox (lowest id); remove in Phase 6.
  app.post(
    '/api/projects/:projectId/mailbox/email/test',
    adminOnly,
    mailLimit,
    async (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const config = getEmailConfig(db, secrets, project.id);
      if (!config.configured) throw new HttpError(409, 'Save this mailbox with a password first.');
      await single('email-test:' + project.id, () =>
        deliver(config, {
          to: config.from_email,
          subject: workspaceProductName(db) + ' — mailbox test',
          text: 'The mailbox for ' + project.name + ' is configured correctly.',
          html: '<p>This project mailbox is configured correctly.</p>',
          replyTo: config.reply_to || config.from_email,
        }),
      );
      audit(db, project.id, req.user.name, 'settings.email_tested', 'Test message sent.');
      res.json({ ok: true, sent_to: config.from_email });
    },
  );
  installSystemEmail(app, { db, secrets, deliver, limit: mailLimit });
  installSignupDomains(app, { db });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));
  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) return;
    if (error instanceof HttpError)
      return void res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError)
      return void res.status(400).json({
        error: error.issues
          .map((issue) => issue.path.join('.') + ': ' + issue.message)
          .join('; ')
          .slice(0, 1000),
      });
    if (error instanceof multer.MulterError)
      return void res.status(400).json({
        error: 'Upload rejected. Choose one supported file smaller than 5 MB.',
      });
    if (error?.type === 'entity.too.large')
      return void res.status(413).json({ error: 'Request exceeds the size limit.' });
    if (error instanceof SyntaxError && 'body' in error)
      return void res.status(400).json({ error: 'Invalid JSON request.' });
    console.error('[server] Request failed:', error?.code || error?.name || 'UnknownError');
    res.status(500).json({ error: 'The request could not be completed. Please retry.' });
  };
  app.use(errorHandler);
  // A job that was running when the server stopped carries on from where it was.
  qualificationJobs.resume();
  if (options.runJobs !== false) {
    signalPulls.resume();
    dnaRefresh.resume();
    const dnaRetentionTimer = setInterval(() => {
      if (db.open) {
        try {
          maintainExports(db, options.dataDir);
        } catch {
          // Retry cleanup on the next maintenance cycle.
        }
        void tracedJob(db,{name:'dna-retention',project:null},async()=>pruneSupersededDnaSources(db))
          .catch(()=>{ /* ignore transient lock */ });
      } else {
        clearInterval(dnaRetentionTimer);
      }
    }, 24 * 60 * 60_000);
    dnaRetentionTimer.unref?.();
  }
  return {
    app,
    db,
    secrets,
    errorHandler,
    outreach,
    funnels,
    mailbox,
    qualificationJobs,
    signalPulls,
    dnaRefresh,
  };
}
