import { auditReadings, auditRepairNote, currentCheck, identityVersion } from './company-check';
import { checkByPerson } from './record-company-check';
import { retryChecks, ProviderBusy } from './provider-retry';
import { canRunAgain } from './agy';
import { mailboxTestBody } from './signature';
import { companyLogo } from './company-brand-store';
import { agyProjects, installAgyQuota, startQuotaPoller } from './agy-quota';
import { allBridgeSlots, allClaudeSlots } from './bridge-slots';
import { projectSearch, missingTavily } from './project-search';
import {
  actualModel,
  fundingOf,
  checkQualificationResult,
  contextOf,
  withDeadline,
  bindConfig,
  dispatchContext,
  withDispatch,
  AiUnavailable,
} from './ai-dispatch';
import { eraseScheduledContact } from './send-later-schema';
import { sameNumber, saveSiteDetails } from './website-details';
import { eraseWebsiteEmails, saveCrawledWebsiteEmails } from './website-emails';
import { setImmediate } from 'node:timers/promises';
import express, { type ErrorRequestHandler } from 'express';
import {
  aiConfigForTask,
  availableConfig,
  optionalGenerationConfig,
  projectConfig,
  registerGenerationFixture,
  qualificationModelHint,
  resolveProjectAi,
} from './ai-task-config';
import { assertDecisionModel, assertSafeModel } from './ai-model';
import { clearIncompatibleTasks, installAiTaskSettings } from './ai-task-settings';
import { existsSync } from 'node:fs';
import helmet from 'helmet';
import { createCompanyImage, imageHistory, imageFacts } from './company-image';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import type { BrandRequest } from './company-brand';
import { openDatabase, audit, hash, nameKey, websiteKey, now, type DB } from './database';
import { readBuildInfo } from './build-info';
import { createVideoAudit, installAdminAuditRoutes, installAudits } from './audit-routes';
import { getProfile, installPublicWorkspace, installWorkspaceProfile } from './workspace-profile';
import { workspaceProductName } from './workspace-profile-schema';
import { installProjectBranding } from './project-branding';
import { installWorkspaceExport, maintainExports } from './workspace-export-routes';
import { installAuth, adminOnly } from './auth';
import { installCalendar, integrationRequest, type IntegrationRequest } from './calendar-sync';
import { installSlack } from './slack';
import { createContactFinder } from './contact-finder';
import { resolveContactSearch } from './contact-resolution';
import { installBulkImports } from './bulk-import';
import { installLeadLibrarySettings } from './lead-library-settings';
import type { DriveTransport } from './lead-library-drive';
import { installExtensionStatus } from './extension-status';
import { installAssistant } from './assistant/audit-routes';
import { createConverse, type Converse } from './assistant/converse';
import { installAssistantQuality, observeAssistantConverse } from './assistant-quality';
import { guideBookEnabled, installGuides } from './guides';
import { focusedCompanyListFilter, installPipelineBoard } from './pipeline-board';
import { salesGuard } from './roles';
import { applyAssignment, applyShares, assertAssignee } from './assign';
import { applyAssignmentRulesOnCreate, installAssignmentRules } from './assign-rules';
import { installDailyShare, runDailyShares } from './daily-share';
import { installDailyList } from './daily-list';
import { findCrossProjectDomains, installDuplicates } from './duplicates';
import { installCheckOutcomes } from './check-outcomes';
import { escalateOverdueInquiries, installInboundEscalation } from './inbound-escalation';
import { openCheckCounts, shareEvenly } from './assign-even';
import { competitorOnly, potentialPartnerSql } from './potential-partners';
import { createOutreach, installUnsubscribe } from './outreach';
import { cachedMailDomain, type MailDomainCheck } from './mail-domain';
import { isFirstEmail } from './first-email-guards';
import { installOpenTracking } from './funnel-opens';
import { installLinkTracking } from './email-tracking';
import { dispatchProjectAlert, installAlerts, type SendWebhook } from './alerts';
import { createReminders } from './reminders';
import { createFunnels, serializeEnrollment, stopContactSequences } from './funnels';
import { createMailbox } from './mailbox';
import { countInboxWaiting, installInbox } from './inbox';
import { installMailboxes } from './mailboxes';
import { defaultResolveTxt, type ResolveTxt } from './sending-dns';
import { installSendingPolicy } from './sending-policy';
import { startSendingChecks } from './sending-checks';
import { installContactRhythm, readContactPlan } from './contact-rhythm';
import { installDailyProgress } from './daily-progress';
import { installSavedViews } from './saved-views';
import { installPipelineSummary } from './pipeline-summary';
import { installMondayPreferences, startMondayJob } from './monday-summary';
import { installSystemEmail } from './system-email';
import { installSignupDomains } from './account-links';
import type { ReadInbox } from './imap';
import { installWorkspace, notifyLead, notifyLeadAssignment } from './workspace';
import { installNotifications, notifyProject } from './notifications';
import { installResearchLog, recordResearchPass } from './research-log';
import { bestEmailColumns } from './outreach-address';
import { createFirstEmailWriter } from './first-email-drafts';
import { installCompose } from './compose';
import { installTemplateLibrary } from './template-library';
import { createSendLater } from './send-later';
import { resolveNbaEngine } from './nba/rank';
import { startNbaWorker } from './nba/worker';
import { installNba } from './nba/routes';
import { readDailyLimit, readWorkspaceLimit } from './nba/queue';
import { assistantReady } from './assistant/settings';
import { assistantAllowed } from './assistant/access';
import type { Role } from '../shared/roles';
import { installEmailReports } from './email-reports';
import { installEmailFiles } from './email-files';
import { installArchive } from './archive';
import { applyFoundConflicts, installDetailConflicts } from './detail-conflicts';
import { keepsMainContact, saveNamedPerson, saveSiteCompanyEmail, withoutContact } from './contact-owner';
import { currentOrigin, recordFieldChanges } from './field-history';
import { installProjectDeletion } from './project-delete';
import { installPublicVideos } from './intro-video-share';
import { companyMovies } from './intro-video-render';
import {
  installQualificationLimits,
  requireQualificationBudget,
  requireQualificationPrice,
  budgetedQualification,
  requireActiveProject,
  releaseCompanyCheck,
  reserveCompanyCheck,
  runSingleCheck,
} from './qualification-limits';
import { createQualificationJobs } from './qualification-jobs';
import { fetchWebsite, checkedUrl } from './network';
import { sameCompanyDomain } from './company-domain';
import { installWebsiteMoves, latestReviewId, sameLeadVersion } from './website-moves';
import { siteHealth, siteHealthByteLimit } from './site-health';
import { crawlLimit, pagesRead, readSite } from './crawl';
import { budgetWebsiteText, ruleTerms } from './rule-search';
import { webSearch, type WebSearch } from './web-search';
import { titleCase } from '../shared/text-format';
import { installResearchSettings, researchSearch } from './research-settings';
import { listActiveBrands } from './brand-schema';
import { installBrands } from './brands';
import { brandContextsForLeads } from './brand-suggestion';
import { installCampaigns } from './campaigns';
import { installCampaignForm, installWebsiteFormRoutes } from './campaign-form';
import { readChannels, readLanes } from './workspace-lists';
import { extractDocument } from './documents';
import { preservedRecords, previousResearchContext } from './legacy';
import {
  analyzeTraining,
  generateData,
  getAiConfig,
  leadServiceFit,
  presetForBase,
  publicSettings,
  qualify,
  type Generate,
  type AiConfig,
  type GenerationConfig,
} from './ai';
import {
  workspaceProviderBase,
  installAiSettings,
  listModels,
  readStatus,
  recordStatus,
  type ListModels,
} from './ai-settings';
import { installProjectAiRoutes } from './project-ai-routes';
import { cleanKey, presetInfo, providerPresetIds } from '../shared/ai-providers';
import { getJevKey, installJevSettings } from './jev';
import { installQuickDecisions, quickDecisionFor, quickSummarySql } from './quick-decision';
import {
  createDecision,
  healthDecisionQuestions,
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
import { installCrm } from './crm';
import { screenSalesResponses } from './contact-responses';
import { companyContactScreen, exportProfile, screenContactText } from './email-projection';
import { companyActivityRows } from './company-activity';
import { installHandoff, readHandoff } from './handoff';
import { getQualifyThreshold, runRecommendation, installCheckDecision } from './check-decision';
import { checkProgress } from './check-progress';
import { installIntakeRoutes, latestIntakeByLead, recordIntake } from './intake';
import { hasWhatsAppConsentsForContact, installWhatsAppRoutes } from './whatsapp';
import { WHATSAPP_REMAINS_NOTICE } from '../shared/whatsapp';
import type { IntakeHow } from '../shared/intake';
import { advanceStage, currentStage, moveStage, retrainingFlagStages, markNotAFit, markQualified, qualifiesForStage, retrainingChangedByLead } from './stages';
import { stageSql } from './stage-sql';
import { countSalesNew, installSales, readScheduledCall, readWorkingHours } from './sales';
import { installOpportunityProjections } from './opportunities';
import { installDealFields } from './deal-fields';
import { installTasks } from './tasks';
import { installCallInvite } from './ics';
import { contactCitationSql, leadForViewer, privateContactFields, seesHiddenContacts, stageOpen } from './contact-privacy';
import { companyContactFields, companyContactLabels } from '../shared/company-contact';
import { settledStages, type Stage } from '../shared/stages';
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
import { installApiUsageRoutes, canSpendWithinCap, withApiReservation } from './api-usage';
import { installFlowUsage } from './flow-usage';
import {
  checkModelCredentials,
  computeCostMicros,
  getAiPriceTable,
  costByFeatureSince,
  meteredGenerate,
  qualificationUsage,
} from './ai-cost';
import { installAiCostRoutes } from './ai-cost-routes';
import { installApolloIndex } from './apollo-index';
import { installTavilySettings, searchTavily, type TavilySearchFn } from './tavily';
import { ensureTemplates } from './discovery-plan';
import { installOnboarding, createWorkspaceProject } from './onboarding';
import { guardGeneration, enabled as featureEnabled, hasPlan, limitsFor } from './limits';
import {
  traceGeneration,
  traceDecisions,
  tracePlaces,
  traceQualification,
  traceWebSearch,
  traceSend,
  traceModels,
  traceSearch,
} from './operations';
import { installInspection, eraseInspection } from './inspection';
import { installServiceLog } from './ai-service-log';
import { installAiWorkers } from './ai-workers';
import { installAuditRunner } from './audit-runner';
import { createRequestTelemetry, tracedJob, linkQualification } from './request-telemetry';
import { installDiscovery } from './discovery';
import { installLeadFilters, enteredSql, leadOrder, leadSummary } from './lead-filters';
import {
  canReach,
  contactReasonSql,
  contactedAgainSql,
  getInternalLead,
  getLead,
  getProject,
  leadFilter,
  leadQuerySchema,
  projectForWork,
  projectSelect,
  serializeLead,
  serializeProject,
} from './lead-query';
import { createLeadResearch } from './lead-research';
import { installDnaRoutes, type LeadDnaExecutionResult } from './dna';
import {
  addDnaCaptures,
  companyLanding,
  contactRedactListForLead,
  createGuardedCompanyFetch,
  discoverCompanyPages,
  dnaEvidenceVersion,
  getDnaLimits,
  pruneSupersededDnaSources,
  safeUnreadLinks,
  type RobotsRequestFn,
} from './dna-sources';
import { safeWebsiteUrl } from './enrich';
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
import { readImportRows, mapImportRows } from './import';
import {
  checkImportLead,
  findDuplicate,
  importLeads,
  resolveImportAssign,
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
import type {
  Decision,
  Lead,
  LeadServiceFit,
  Project,
  Source,
  TrainingSnapshot,
  Evidence,
  User,
} from '../shared/types';

export { canReach, getProject, leadQuerySchema } from './lead-query';

const sourceColumns = 'id,project_id,kind,title,url,content,filename,sha256,created_at';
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

const fieldLabels: Record<string, string> = {
  contact_email: 'Contact email',
  contact_phone: 'Contact phone',
  ...companyContactLabels,
  assigned_to: 'Assigned person',
  project_ids: 'Projects',
  lead_ids: 'Companies',
  lead_id: 'Company',
  owner_id: 'Owner',
  sort: 'Sort order',
  from_email: 'Sender email',
  url: 'Website address',
  targets: 'Target',
  rows: 'Companies',
};

/** Only application-authored refinements can supply text. Never echo unknown keys or input. */
export function validationMessage(error: z.ZodError) {
  const messages = error.issues.slice(0, 5).map((issue) => {
    const label =
      issue.path
        .map((part) => {
          if (typeof part === 'number') return String(part + 1);
          const key = String(part);
          if (Object.hasOwn(fieldLabels, key)) return fieldLabels[key];
          return key
            .replace(/_/g, ' ')
            .replace(/([a-z])([A-Z])/g, '$1 $2')
            .replace(/^./, (c) => c.toUpperCase());
        })
        .join(' ') || 'This field';
    switch (issue.code) {
      case 'unrecognized_keys':
        return 'Some fields are no longer supported. Refresh the page and try again.';
      case 'invalid_type':
        if (issue.expected === 'number' || issue.expected === 'int')
          return label + ' must be a ' + (issue.expected === 'int' ? 'whole ' : '') + 'number.';
        if (issue.expected === 'boolean') return label + ' must be yes or no.';
        return label + ' is missing or invalid.';
      case 'invalid_value':
        return 'Choose a valid option for ' + label + '.';
      case 'too_small':
      case 'too_big': {
        const min = issue.code === 'too_small';
        const value = min ? issue.minimum : issue.maximum;
        if (min && value === 1 && issue.inclusive && issue.origin === 'string')
          return label + ' is required.';
        const limit = min
          ? issue.inclusive
            ? 'at least'
            : 'more than'
          : issue.inclusive
            ? 'at most'
            : 'less than';
        const unit =
          issue.origin === 'string' ? 'character' : issue.origin === 'array' ? 'item' : '';
        return (
          label +
          (unit ? ' must contain ' : ' must be ') +
          limit +
          ' ' +
          value +
          (unit ? ' ' + unit + (value === 1 ? '' : 's') : '') +
          '.'
        );
      }
      case 'custom':
        if (issue.message && !/^Invalid input|^:/.test(issue.message)) return issue.message;
    }
    return 'Check ' + label + ' and try again.';
  });
  return [...new Set(messages)].join(' ').slice(0, 1000) || 'Check the form and try again.';
}

export function createApp(options: {
  driveTransport?: DriveTransport;
  dataDir: string;
  legacyPath?: string;
  production?: boolean;
  origin?: string;
  generate?: Generate;
  assistantConfig?: () => AiConfig;
  converse?: Converse;
  /** Test-only observer of Assistant chat requests and replies (scripts/assistant-eval.ts). */
  assistantObserve?: import('./assistant/routes').AssistantDeps['observe'];
  assistantBusy?: (projectId: number) => boolean;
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
  integrationRequest?: IntegrationRequest;
  /** Reads a company's own website for its video (tests pass a stub). */
  brandRequest?: BrandRequest;
  /** Whether a recipient's domain accepts mail (tests pass a stub, never real DNS). */
  mailDomain?: MailDomainCheck;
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
  workerPollMs?: number;
  busyPatienceMs?: number;
  workerPauseMs?: number;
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
  if (options.generate) registerGenerationFixture(db);
  const traced = traceGeneration(options.generate || generateData);
  const tracedAi = retryChecks(traced);
  const callAi = guardGeneration(db, tracedAi);
  const decide = traceDecisions(options.createDecision || createDecision);
  const readWebsite = options.fetchWebsite || fetchWebsite;
  /** With the page itself: an address is often only in a link. */
  const readCompanyPage: typeof fetchWebsite = (url, how) =>
    readWebsite(url, { ...how, includeHtml: true });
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
  // A caller that supplies its own transport (tests, QA) sends no real mail, so DNS is asked only
  // when it supplies a resolver too.
  const mailDomain = cachedMailDomain(
    options.mailDomain ?? (options.sendMail ? async () => 'unknown' : undefined),
    clock,
  );
  const outreach = createOutreach(
    db,
    deliver,
    origin,
    clock,
    (projectId, leadId) => {
      const project = getProject(db, projectId);
      return JSON.stringify(imageFacts(db, project, getLead(db, project, leadId)));
    },
    mailDomain,
  );
  outreach.recover(clock(), true);
  const funnels = createFunnels({
    db,
    secrets,
    publicOrigin: origin,
    outreach,
    getProject,
    generate: callAi,
    clock,
  });
  const mailbox = createMailbox({
    db,
    clock,
    secrets,
    getProject,
    readInbox: options.readInbox,
    generate: callAi,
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
      // Counted per address, and a whole office shares one. Opening a company is about 17 requests.
      limit: 1200,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many requests. Retry shortly.' },
    }),
  );
  // Chosen import rows can be far above 1 MB; that route parses its own body after sign-in.
  // Public campaign forms only accept 8 KB urlencoded POSTs and handle their own parsing.
  const parseJson = express.json({ limit: '1mb' });
  const parseVideoSender = express.json({ limit: '1450kb' });
  installPublicVideos(app, db, secrets);
  const publicCampaignPath = /^\/(?:c|f)(?:\/|$)/i;
  app.use((req, res, next) =>
    importRowsPath.test(req.path) || publicCampaignPath.test(req.path)
      ? next()
      : /^\/api\/projects\/\d+\/video-sender\/?$/i.test(req.path)
        ? parseVideoSender(req, res, next)
        : parseJson(req, res, next),
  );
  installUnsubscribe(app, db);
  installCampaignForm(app, { db, secrets, origin, clock: options.clock });
  installLinkTracking(app, db, options.clock);
  installOpenTracking(app, db, {
    clock: options.clock,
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
          text: `Hot email open: ${leadName} opened ${event.enrollmentId ? `step ${event.step + 1}` : 'your email'} (${event.openCount}×)`,
          lead_id: event.leadId,
          lead_name: leadName,
          ...(origin
            ? { link: `${origin}/projects/${event.projectId}/leads/${event.leadId}` }
            : {}),
          details: {
            open_count: event.openCount,
            ...(event.enrollmentId
              ? { step: event.step + 1, enrollment_id: event.enrollmentId }
              : {}),
          },
        },
        options.sendWebhook,
      );
    },
  });
  installPublicWorkspace(app, db);
  installAuth(app, db, production, { secrets, deliver, origin });
  const integrationOptions = {
    db,
    secrets,
    origin,
    clock,
    request: options.integrationRequest ?? integrationRequest,
  };
  const integrations = {
    calendar: installCalendar(app, integrationOptions),
    slack: installSlack(app, integrationOptions),
  };
  installExtensionStatus(app, db, origin, clock);
  installWorkspaceProfile(app, db);
  installAgyQuota(app, db);
  installServiceLog(app, db);
  requestTelemetry.install(app, () => {
    const prices = getAiPriceTable(db);
    return (model, input, output) => computeCostMicros(input, output, model, prices);
  });
  installWorkspaceExport(app, db, options.dataDir);
  installInspection(app, db, secrets, requestTelemetry);
  installGuides(app, { db, origin, guidesDir: options.guidesDir });
  app.get('/api/settings/guide-book', adminOnly, (_req, res) => {
    res.json({ enabled: guideBookEnabled(db) });
  });
  app.put('/api/settings/guide-book', adminOnly, (req, res) => {
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    db.transaction(() => {
      if (guideBookEnabled(db) === enabled) return;
      db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('guide_book_enabled',?)").run(
        enabled ? '1' : '0',
      );
      audit(
        db,
        null,
        req.user.name,
        'settings.guide_book_toggled',
        enabled ? 'Team guide book switched on.' : 'Team guide book switched off.',
      );
    })();
    res.json({ enabled });
  });
  app.use('/api/projects/:projectId', salesGuard, screenSalesResponses(db));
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
      { archived_at: string | null } | undefined;
    if (!row || !canReach(db, req.user, projectId)) return next();
    if (row.archived_at) throw new HttpError(409, 'This project is archived. Restore it first.');
    next();
  });
  const library = installLeadLibrarySettings(
    app,
    db,
    secrets,
    clock,
    options.driveTransport,
    options.runJobs !== false,
  );
  installAudits(app, db, canReach);
  installProjectBranding(app, db);
  installAdminAuditRoutes(app, db);
  installWorkspace(app, db, getProject);
  const imageRoute = '/api/projects/:projectId/leads/:leadId/image';
  app.get(imageRoute, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    const { current, history } = imageHistory(db, project.id, lead.id);
    let stale = true;
    // A logo that cannot be read counts as changed.
    let logo: string | null = null;
    try {
      logo = companyLogo(db, lead)?.sha ?? '';
    } catch {
      console.error('[company-brand] Could not read the logo of a company image.');
    }
    if (current && current.revision === lead.revision) {
      try {
        stale =
          current.company_logo !== logo ||
          JSON.stringify(current.facts) !== JSON.stringify(imageFacts(db, project, lead));
      } catch (error) {
        if (!(error instanceof HttpError && error.status === 409)) throw error;
      }
    }
    res.json({ current: current ? { ...current, stale } : null, history });
  });
  app.post(
    imageRoute,
    rateLimit({
      windowMs: 900000,
      limit: 30,
      keyGenerator: (req) => String(req.user.id),
      standardHeaders: 'draft-8',
      legacyHeaders: false,
    }),
    async (req, res) => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const lead = getLead(db, project, positiveId(req.params.leadId));
      const { created, image } = await createCompanyImage(db, project, lead, req.user);
      res.status(created ? 201 : 200).json(image);
    },
  );
  installSavedViews(app, db, clock);
  installMondayPreferences(app, db);
  installPipelineSummary(app, db, clock);
  installPipelineBoard(app, db, clock);
  installLeadFilters(app, {
    db,
    getProject,
    scope: (project, user) => leadFilter(project, leadQuerySchema.parse({}), user.id),
  });
  installNotifications(app, db);
  installResearchLog(app, db, getProject);
  const {
    generateFunnelDraft,
    createFunnel,
    duplicateFunnel,
    getFunnel,
    previewEnrollment,
    enrollPrimary,
    pauseEnrollment,
    resumeEnrollment,
  } = funnels.install(app);
  mailbox.install(app);
  const { classifyIncoming } = installInbox(app, { db, getProject, clock });
  installCalls(app, db, getProject);
  installContactRhythm(app, { db, getProject, clock });
  installAlerts(app, { db, secrets, getProject, origin, sendWebhook: options.sendWebhook });
  const reminders = createReminders({
    db,
    secrets,
    origin,
    sendWebhook: options.sendWebhook,
    clock,
  });
  const { addComment } = installCrm(app, db, getProject);
  const { setCampaignStatus, createCampaign } = installCampaigns(app, {
    db,
    secrets,
    getProject,
    getLead,
    assertAssignee: (project, accountId) => assertAssignee(db, project, accountId),
    origin,
    clock: options.clock,
  });
  installWebsiteFormRoutes(app, { db, secrets, getProject, origin });
  installOpportunityProjections(app, db);
  const { giveToSales } = installHandoff(app, db, getProject);
  installIntakeRoutes(app, { db, getProject, getLead });
  installWhatsAppRoutes(app, { db, getProject, getLead });
  const salesOps = installSales(app, db, getProject, options.clock, {
    onCallBooked: (callId) => {
      reminders.alertCallIfSoon(callId);
    },
  });
  installCallInvite(app, { db, getProject, origin, clock });
  const { setNextStep } = installDealFields(app, db, getProject, options.clock);
  const taskOps = installTasks(app, db, getProject, options.clock);
  installAnalytics(app, { db, getProject, getFunnelCounts: funnels.counts });
  installRuleSuggestions(app, {
    db,
    getProject,
    getAiModel: (id) => qualificationModelHint(db, secrets, id),
  });
  installScorecard(app, { db, getProject, clock: options.clock });
  installDailyShare(app, db, clock, checkingLeads);
  installDailyList(app, db, clock);
  installAssignmentRules(app, { db, getProject });
  installDuplicates(app, { db, getProject });
  installCheckOutcomes(app, { db, getProject, clock: options.clock });
  installInboundEscalation(app, { db, getProject, clock: options.clock });
  app.get('/api/workspace/limits', adminOnly, (_req, res) => {
    if (!hasPlan(db)) throw new HttpError(404, 'No plan configured.');
    res.json(limitsFor(db));
  });
  app.get('/api/account/extension', (_req, res) => {
    if (!featureEnabled(db, 'extension')) {
      res.json({ enabled: false, store_url: '', download_url: '' });
      return;
    }
    res.json({
      store_url: extensionStoreUrl(),
      download_url:
        production && existsSync('dist/dist-extension.zip') ? '/dist-extension.zip' : '',
    });
  });
  app.get('/api/admin/extension/usage', adminOnly, (req, res) => {
    if (!featureEnabled(db, 'extension')) return void res.json({ enabled: false, rows: [] });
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
          op: 'screening',
          task: 'screening',
          feature: 'other',
          projectId: scopedProject,
          actor: req.user.name,
        })(config, system, input, opts);
      const result = await handleCreateSignal(
        {
          db,
          generate: signalGenerate,
          config: () => projectConfig(db, secrets, 'screening', scopedProject, 'screening'),
        },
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
    res.json(
      acceptSignal(db, project, positiveId(req.params.signalId), req.user.name, req.user.id),
    );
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
  const searchWeb = traceWebSearch(options.webSearch || webSearch);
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
  const rawTavilySearch: TavilySearchFn = options.tavilySearch ?? searchTavily;
  const tavilySearch = traceSearch(rawTavilySearch, false);
  const signalPulls = createSignalPulls({
    db,
    getProject,
    getAiConfig: (id) => projectConfig(db, secrets, 'screening', id, 'screening'),
    generate: (projectId) =>
      meteredGenerate(db, callAi, {
        op: 'screening',
        task: 'screening',
        feature: 'other',
        projectId,
        actor: 'signal-pull',
      }),
    fetchJson: options.fetchJson ?? fetchJson,
    fetchText: options.fetchText,
    fetchPage: options.fetchPage ?? readWebsite,
    discoverAtsBoards: options.discoverAtsBoards,
    // Tavily-first waterfall for Buying Signals web pulls (falls back to OpenRouter when off/capped).
    webSearch: async ({ query, projectId }) => {
      const keys = projectSearch(db, secrets, projectId);
      const { tavilyKey: tKey, dispatch, client, funding } = keys;
      if (tKey && canSpendWithinCap(db, 'tavily', 1, funding)) {
        const res = await withApiReservation(
          db,
          {
            provider: 'tavily',
            action: 'signals',
            projectId,
            funding,
            units: 1,
            detail: query.slice(0, 120),
          },
          () => tavilySearch({ dispatch, apiKey: tKey, query, maxResults: 5 }),
        );
        return res.map((r) => ({ url: r.url, title: r.title }));
      }
      const orKey = keys.openRouterKey();
      if (!orKey)
        throw new AiUnavailable(
          'no_project_key',
          client ? missingTavily : 'Configure a web search key in Settings.',
        );
      if (!canSpendWithinCap(db, 'openrouter_web', 1))
        throw new HttpError(409, 'Monthly search allowance reached.');
      return withApiReservation(
        db,
        {
          provider: 'openrouter_web',
          action: 'signals',
          projectId,
          funding,
          units: 1,
          detail: query.slice(0, 120),
        },
        () => searchWeb({ dispatch, query, apiKey: orKey }),
      );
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
    fetchText: options.fetchText,
    robotsRequest: options.robotsRequest,
    search: (ctx) => researchSearch(db, secrets, searchWeb, tavilySearch, ctx),
  });
  leadResearch.install(app);
  // "Use website value" for a detail the latest qualification found stated differently.
  installDetailConflicts(app, { db, getProject });
  installWebsiteMoves(app, db);
  const trainingLibrary = createTrainingLibrary({ db, getProject });
  trainingLibrary.install(app);
  installEmailFiles(app, { db, getProject });
  const introVideos = installCompose(app, {
    deliver,
    origin,
    db,
    secrets,
    getProject,
    getLead,
    outreach,
    funnels,
    generate: callAi,
    clock,
    videoAudit: createVideoAudit(db),
    brandRequest: options.brandRequest,
    mailDomain,
  });
  installTemplateLibrary(app, { db, getProject, getLead });
  const sendLater = createSendLater({ db, secrets, getProject, getLead, outreach, funnels, clock });
  sendLater.install(app);
  installEmailReports(app, { db, getProject, clock: options.clock });
  const archiveOps = installArchive(app, { db, getProject });
  installAssistantQuality(app, { db, clock });
  // Assistant chat configs, shared by chat and the Next box (which offers chat prompts only when chat is ready).
  const assistantConfigFor = (id: number | undefined) => {
      const config =
        id === undefined
          ? (options.assistantConfig?.() ?? aiConfigForTask(db, secrets, 'assistant'))
          : availableConfig(
              db,
              secrets,
              'assistant',
              id,
              'assistant',
              undefined,
              options.assistantConfig,
            );
      // The agy route never reaches a key: it chats on the live engines (liveConfig) instead.
      return config?.provider === 'agy' ? null : config;
    };
  const assistantLiveConfig = (id: number) => {
      const result = resolveProjectAi(db, secrets, 'assistant', id, 'assistant');
      return result.ok && result.route.kind === 'agy' ? result.route.config : null;
    };
  const chatReady = (projectId: number, user: { id: number; role: Role }) => {
    if (!assistantAllowed(db, projectId, user)) return false;
    try {
      return assistantReady(
        db,
        assistantLiveConfig(projectId) ?? assistantConfigFor(projectId),
        projectId,
      ).ready;
    } catch {
      return false;
    }
  };
  const nbaEngine = (id: number) => resolveNbaEngine(db, secrets, callAi, id, clock);
  installNba(app, {
    db,
    clock,
    // A saved AI order shows only while that project could still be ranked.
    eligible: (id) =>
      readDailyLimit(db, id) > 0 && readWorkspaceLimit(db) > 0 && nbaEngine(id) !== null,
    chat: chatReady,
  });
  const assistant = installAssistant(app, {
    discovery: () => discovery,
    fetchWebsite: readWebsite,
    operations: () => ({
      ...salesOps,
      reopenCompany,
      decideCompany,
      setCampaignStatus,
      createCampaign,
      scheduleEmail: sendLater.scheduleEmail,
      cancelScheduled: sendLater.cancelScheduled,
      previewEmail: sendLater.previewEmail,
      setNextStep,
      classifyIncoming,
      giveToSales,
      generateFunnelDraft,
      createFunnel,
      duplicateFunnel,
      enrollPrimary,
      saveTraining,
      ...taskOps,
      createLead,
      addComment,
      ...archiveOps,
      updateLead,
      pauseEnrollment,
      resumeEnrollment,
    }),
    funnels: { getFunnel, previewEnrollment },
    previewEmail: sendLater.previewEmail,
    db,
    getConfig: (id) => assistantConfigFor(id),
    liveConfig: (id) => assistantLiveConfig(id),
    // Fill details on an agy project: the same agy job route (agy, then the fallback list) as lead research.
    agyJob: (id, actor) => {
      const result = resolveProjectAi(db, secrets, 'qualification', id, 'research');
      if (!result.ok || result.route.kind !== 'agy') return null;
      return {
        config: result.route.config,
        generate: meteredGenerate(db, callAi, {
          op: 'research',
          task: 'qualification',
          feature: 'research',
          projectId: id,
          actor,
        }),
      };
    },
    converse: observeAssistantConverse(options.converse ?? createConverse()),
    observe: options.assistantObserve,
    clock,
  });
  installProjectDeletion(app, {
    db,
    dataDir: options.dataDir,
    getProject,
    mailboxSyncing: mailbox.syncing,
    recoverDeliveries: outreach.recover,
    assistantBusy: (id) => assistant.busy(id) || !!options.assistantBusy?.(id),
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
  installProjectAiRoutes(app, {
    db,
    secrets,
    getProject,
    generate: callAi,
    clock,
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
              op: 'writing',
              task: 'writing',
              feature: 'drafts',
              projectId: project.id,
              actor: req.user.name,
            }),
            config: () => projectConfig(db, secrets, 'writing', project.id, 'writing'),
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
  function checkingLeads() {
    return [...workStages.keys()].flatMap((key) => {
      const lead = /^lead(?:-research)?:(\d+)$/.exec(key);
      return lead ? [Number(lead[1])] : [];
    });
  }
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
  function pool(limit: number | (() => number), sameKey: string, atCapacity: string, deadlineMs: number) {
    const busy = new Set<string>();
    return async function run<T>(key: string, work: () => Promise<T>, ms = deadlineMs) {
      if (busy.has(key)) throw new HttpError(409, sameKey);
      if (busy.size >= (typeof limit === 'number' ? limit : limit())) throw new HttpError(429, atCapacity);
      busy.add(key);
      const started = Date.now();
      workStages.set(key, { stage: 'start', since: started, done: [] });
      try {
        return await withDeadline(ms, work, () => {
          const held = Math.round((Date.now() - started) / 1000);
          console.error(
            '[pool] Reclaimed a slot held ' + held + 's by ' + key + describeStage(key),
          );
          throw new HttpError(
            504,
            'This took longer than ' +
              Math.round(ms / 60000) +
              ' minutes and was abandoned so other work can continue. Nothing was saved — please retry.',
          );
        });
      } finally {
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
   * The honest ceiling is the sum of what a lead may legitimately do. Research stops at five
   * minutes. One AI request can wait 130 seconds for agy and 300 for its reply. After a failure
   * agy is tried once more: 14 minutes 25 with the short wait. A repair pass adds 7 minutes 10,
   * and reading the website a few more. So a lead in a job gets 30 minutes. A repair that also
   * needs a second try may run past it, and no try starts in the last minute. A check
   * someone waits for on the page keeps 15, because the web server closes the request at 16.
   * Stop still ends a job without waiting. A lead that reaches the limit is put back once.
   */
  const single = pool(
    // One for each check a bulk job can have on the bridges, and one for a person. Checks on
    // Claude accounts come on top, so they never take a person's slot.
    () => 1 + allBridgeSlots() + allClaudeSlots(),
    'Analysis is already running for this item.',
    'Three analyses are already running. Please retry when one finishes.',
    options.poolDeadlineMs ?? 15 * 60_000,
  );
  const jobLeadDeadlineMs = options.poolDeadlineMs ?? 30 * 60_000;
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
      res.status(503).json({ ok: false, application: 'IMT', database: 'unavailable', build });
    }
  });
  app.get('/api/projects', (req, res) => {
    const hours = readWorkingHours(db);
    const includeArchived = req.user.role === 'admin' && req.query.include_archived === '1';
    const viewer = req.viewAs ?? req.user;
    const agyIds = new Set(
      agyProjects(db, viewer.role === 'admin' ? undefined : viewer.id).map((p) => p.id),
    );
    const archiveClause =
      req.query.archived_only === '1'
        ? ' WHERE p.archived_at IS NOT NULL'
        : includeArchived
          ? ''
          : ' WHERE p.archived_at IS NULL';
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
          ...(agyIds.has(project.id) && { uses_agy: true }),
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
    const input = projectSchema
      .extend({
        first_email_max_words: z.number().int().min(20).max(500).optional(),
        subject_max_length: z.number().int().min(20).max(200).optional(),
        first_email_allow_links: z.boolean().optional(),
        first_email_plain_text: z.boolean().optional(),
        market_countries: z.array(z.string().trim().min(1).max(120)).max(250).optional(),
        track_email_opens: z.boolean().optional(),
        track_email_clicks: z.boolean().optional(),
      })
      .parse(body);
    const editsEmailRules =
      input.market_countries !== undefined ||
      input.first_email_max_words !== undefined ||
      input.subject_max_length !== undefined ||
      input.first_email_allow_links !== undefined ||
      input.first_email_plain_text !== undefined;
    if (req.user.role !== 'admin' && editsEmailRules)
      throw new HttpError(403, 'Only Managers can change first email rules.');
    const editsCounting =
      input.track_email_opens !== undefined || input.track_email_clicks !== undefined;
    if (req.user.role !== 'admin' && editsCounting)
      throw new HttpError(403, 'Only Managers can change email tracking.');
    if (input.weak_site_opportunity !== undefined && req.user.role !== 'admin')
      throw new HttpError(
        403,
        'Administrator access is required to change the website opportunity setting.',
      );
    if (input.website) checkedUrl(input.website);
    // Keep optimistic locking without making a current qualification stale for email edits.
    const weakSite = input.weak_site_opportunity ?? project.weak_site_opportunity;
    const emailOnly =
      (editsEmailRules || editsCounting) &&
      input.name === project.name &&
      input.description === project.description &&
      input.website === project.website &&
      weakSite === project.weak_site_opportunity;
    db.prepare(
      `UPDATE projects SET name=?,description=?,website=?,weak_site_opportunity=?,
       first_email_max_words=?,subject_max_length=?,first_email_allow_links=?,first_email_plain_text=?,
       market_countries=?,track_email_opens=?,track_email_clicks=?,
       trained_revision=CASE WHEN ? AND trained_revision=revision THEN revision+1 ELSE trained_revision END,
       revision=revision+1,updated_at=? WHERE id=?`,
    ).run(
      input.name,
      input.description,
      input.website,
      Number(weakSite),
      input.first_email_max_words ?? project.first_email_max_words,
      input.subject_max_length ?? project.subject_max_length,
      Number(input.first_email_allow_links ?? project.first_email_allow_links),
      Number(input.first_email_plain_text ?? project.first_email_plain_text),
      JSON.stringify(input.market_countries ?? project.market_countries ?? []),
      Number(input.track_email_opens ?? project.track_email_opens),
      Number(input.track_email_clicks ?? project.track_email_clicks),
      Number(emailOnly),
      now(),
      project.id,
    );
    audit(
      db,
      project.id,
      req.user.name,
      'project.updated',
      emailOnly
        ? editsCounting
          ? 'Email rules and tracking updated.'
          : 'First email rules updated.'
        : 'Project context changed; training requires publishing again.',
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
      db.prepare(
        "UPDATE projects SET archived_at=NULL, archived_by='', updated_at=? WHERE id=?",
      ).run(stamp, project.id);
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
  installOnboarding(app, {
    db,
    trainingReady: (id) => resolveProjectAi(db, secrets, 'dna', id, 'training').ok,
    getProject,
    addSource,
    trainingLibrary,
  });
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
  function saveTraining(
    project: Project,
    actor: string,
    body: { revision: unknown; rubric: unknown },
  ) {
    assertRevision(project.revision, body.revision);
    const rubric = rubricSchema.parse(body.rubric);
    db.transaction(() => {
      db.prepare(
        'UPDATE projects SET rubric_json=?,revision=revision+1,updated_at=? WHERE id=?',
      ).run(JSON.stringify(rubric), now(), project.id);
      const flags = db
        .prepare('SELECT rule_number, rule_hash FROM training_flags WHERE project_id=?')
        .all(project.id) as { rule_number: number; rule_hash: string }[];
      const drop = db.prepare('DELETE FROM training_flags WHERE project_id=? AND rule_number=?');
      for (const flag of flags) {
        const text = rubric.criteria[flag.rule_number - 1];
        if (text === undefined || hash(text) !== flag.rule_hash) {
          drop.run(project.id, flag.rule_number);
        }
      }
      audit(db, project.id, actor, 'training.rubric_saved', 'Draft qualification rules updated.');
    })();
  }
  app.put('/api/projects/:projectId/training/rubric', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const rubric = rubricSchema.parse(req.body.rubric);
    if (req.user.role !== 'admin') {
      const required = project.rubric.required_criteria ?? [];
      if (required.some(c => !rubric.criteria.includes(c)) ||
          (rubric.required_criteria && JSON.stringify([...rubric.required_criteria].sort()) !== JSON.stringify([...required].sort())))
        throw new HttpError(403, 'Only Managers can change required criteria.');
      if (required.length) rubric.required_criteria = required;
    }
    saveTraining(project, req.user.name, { revision: req.body.revision, rubric });
    res.json(getProject(db, project.id));
  });
  app.post('/api/projects/:projectId/training/analyze', expensiveLimit, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    assertRevision(project.revision, req.body.revision);
    const snapshot = trainingSnapshot(db, project);
    if (!snapshot.sources.length)
      throw new HttpError(400, 'Attach at least one source before analyzing training.');
    const config = projectConfig(db, secrets, 'dna', project.id, 'training');
    // One Train AI per project: a second request is refused before it can take a remote slot.
    const result = await trainingLibrary.analysisOnce(project.id, req.user.name, () =>
      single('training:' + project.id, () =>
        analyzeTraining(
          config,
          snapshot,
          meteredGenerate(db, callAi, {
            op: 'training',
            task: 'dna',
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
    ).run(
      project.id,
      project.revision,
      JSON.stringify(result),
      actualModel(config),
      now(),
      req.user.name,
    );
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
          const resolution = resolveProjectAi(db, secrets, 'screening', project.id, 'discovery');
          const config = optionalGenerationConfig(resolution);
          if (config && config.source !== 'unconfigured')
            return ensureTemplates({
              db,
              projectId: project.id,
              version,
              actor: req.user.name,
              resolution,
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
    const { where, params } = focusedCompanyListFilter(
      db,
      project,
      input,
      req.user,
      clock(),
      req.viewAs,
    );
    const { count } = db
      .prepare('SELECT COUNT(*) count FROM leads l WHERE ' + where)
      .get(...params) as { count: number };
    const { came_to_us } = db
      .prepare(
        'SELECT COUNT(*) came_to_us FROM leads l WHERE ' +
          where +
          ' AND l.came_to_us_at IS NOT NULL',
      )
      .get(...params) as { came_to_us: number };
    // A page past the end (a filter narrowed the list, or a lead was deleted) shows the last one.
    const pages = Math.max(1, Math.ceil(count / input.page_size));
    const page = Math.min(input.page, pages);
    const rows = db
      .prepare(
        `SELECT l.*,${potentialPartnerSql} potential_partner,` +
          contactReasonSql +
          ' contact_reason,' +
          enteredSql +
          ' entered_at,a.name assigned_to_name,(SELECT COUNT(*) FROM call_logs c WHERE c.project_id=l.project_id AND c.lead_id=l.id) call_count,(' +
          stageSql +
          ') stage,(' +
          contactedAgainSql +
          ') contacted_again_at,EXISTS (SELECT 1 FROM sales_handoffs h WHERE h.project_id=l.project_id AND h.lead_id=l.id) has_handoff,' +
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
        leadForViewer(db, req, serializeLead(
          row,
          project,
          activeBrands,
          qualifyThreshold,
          brandContexts.get(row.id),
          latestIntakes.get(row.id) ?? null,
          retrainingChanged.has(row.id),
        )),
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
    const wKey = website ? websiteKey(website) : '';
    const otherProjects = wKey
      ? (findCrossProjectDomains(db, req.user, project.id, [wKey]).get(wKey) ?? [])
      : [];
    const match = findDuplicate(db, project.id, { name, website });
    if (!match) return res.json({ duplicate: false, lead: null, other_projects: otherProjects });
    const row = db
      .prepare('SELECT id, name, status, score FROM leads WHERE id=? AND project_id=?')
      .get(match.id, project.id) as
      { id: number; name: string; status: string; score: number | null } | undefined;
    if (!row) return res.json({ duplicate: false, lead: null, other_projects: otherProjects });
    res.json({ duplicate: true, lead: row, other_projects: otherProjects });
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
  function createLead(project: Project, user: User, body: unknown, chromeCapture = false) {
    const { intake, assign_to: assignTo, ...input } = createLeadSchema.parse(body);
    if (input.website) checkedUrl(input.website);
    if (intake && !input.contact_phone && !input.contact_email) {
      throw new HttpError(400, 'Write a phone number or an email address.');
    }
    if (assignTo !== undefined && assignTo !== null) {
      if (user.role === 'sales') {
        throw new HttpError(403, 'Sales cannot assign companies.');
      }
      if (user.role !== 'admin' && assignTo !== user.id) {
        throw new HttpError(403, 'Only a Manager can assign a company to someone else.');
      }
      assertAssignee(db, project, assignTo);
    }
    // Typed by a person, so research never replaces these values on its own.
    const outcome = db.transaction(() => {
      const result = insertLead(db, project.id, input, {
        origin: 'person',
        actor: user.name,
        actorId: user.id,
        via: intake ? 'inquiry' : chromeCapture ? 'extension' : 'manual',
        intake: intake ? { channel: 'inquiry', detail: inquiryWayLabels[intake.way] } : undefined,
      });
      if (result.duplicate) return { duplicate: result.duplicate };
      const id = result.id!;
      if (intake) {
        recordIntake(db, {
          projectId: project.id,
          leadId: id,
          how: inquiryHowMap[intake.way],
          detail: intake.ask,
          actorId: user.id,
        });
        if (intake.ask) {
          // "What do they want?" lives in lead_comments so it stays erasable and out of audit_events.
          db.prepare(
            'INSERT INTO lead_comments (project_id,lead_id,author_id,author,body,created_at) VALUES (?,?,?,?,?,?)',
          ).run(project.id, id, user.id, user.name, intake.ask, now());
        }
      }
      if (assignTo !== undefined && assignTo !== null) {
        const stamp = now();
        db.prepare(
          'UPDATE leads SET assigned_to=?,assigned_at=?,updated_at=? WHERE id=? AND project_id=?',
        ).run(assignTo, stamp, stamp, id, project.id);
        advanceStage(db, { projectId: project.id, leadId: id, to: 'ASSIGNED' });
        notifyLeadAssignment(db, project, id, 1, assignTo, user.name);
      } else if (assignTo === undefined) {
        applyAssignmentRulesOnCreate(db, project, [id]);
      }
      audit(db, project.id, user.name, 'lead.created', input.name);
      notifyLead(db, project.id, id, 'created', input.name + ' was added.');
      return { id };
    })();
    return outcome;
  }
  app.post('/api/projects/:projectId/leads', (req, res) => {
    const chromeCapture = req.get('X-Innovista-Capture') === 'chrome';
    let scopedProject: number | null = null;
    try {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      scopedProject = project.id;
      const outcome = createLead(project, req.user, req.body, chromeCapture);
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
      res.status(201).json(leadForViewer(db, req, getLead(db, project, outcome.id!)));
    } catch (error) {
      if (chromeCapture) recordExtensionCapture(db, req.user.id, scopedProject, 'refused');
      throw error;
    }
  });
  // Preview, quick screen and chosen-row import (server/lead-import.ts). The one-shot file
  // import below stays for API callers and writes through the same importLeads.
  installLeadImport(app, {
    db,
    secrets,
    getProject,
    generate: callAi,
    aiReady: (id) => resolveProjectAi(db, secrets, 'screening', id, 'screening').ok,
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
      if (
        req.body?.list_name !== undefined &&
        req.body?.list_name !== null &&
        String(req.body.list_name) !== ''
      ) {
        listName = listNameSchema.parse(String(req.body.list_name));
      }
      let lane: string | null | undefined;
      if (
        req.body?.lane !== undefined &&
        req.body?.lane !== null &&
        String(req.body.lane).trim() !== ''
      ) {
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
        db,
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
      const { outcomes: _outcomes, ...results } = {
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
  function contactColumns(
    db: DB, projectId: number, leadId: number, screen?: ReturnType<typeof companyContactScreen>,
  ) {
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
      screen ? '' : column((row) => row.email),
      screen ? '' : column((row) => row.phone),
      column((row) => screen ? exportProfile(row.profile_url, screen) : row.profile_url),
    ];
  }

  app.get('/api/projects/:projectId/leads/export', async (req, res) => {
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
        ? focusedCompanyListFilter(db, project, input, req.user, clock(), req.viewAs)
        : {
            where: 'l.project_id=? AND l.id=?',
            params: [project.id, getLead(db, project, single).id],
          };
    const { where, params } = filter;
    const ids = db
      .prepare(
        `SELECT l.id,(` +
          stageSql +
          ') stage FROM leads l LEFT JOIN accounts a ON a.id=l.assigned_to WHERE ' +
          where +
          ' ORDER BY ' +
          leadOrder(input.sort),
      )
      .pluck()
      .all(...params) as number[];
    const load = db.prepare(
      `SELECT l.*,${potentialPartnerSql} potential_partner,a.name assigned_to_name,(` +
        stageSql +
        `) stage FROM leads l LEFT JOIN accounts a ON a.id=l.assigned_to
         WHERE +l.project_id=? AND l.id IN (SELECT value FROM json_each(?))`,
    );
    const contactPhones = db.prepare(
      "SELECT DISTINCT phone FROM lead_contacts WHERE project_id=? AND lead_id=? AND phone<>''",
    ).pluck();
    let firstName = '';
    // The + makes SQLite find each company by id instead of walking the whole project.
    // A large list takes a while. Other requests get their turn between small groups of companies.
    async function* companies() {
      for (let at = 0; at < ids.length; at += 50) {
        if (at) await setImmediate();
        if (!db.open || res.destroyed) return;
        const group = ids.slice(at, at + 50);
        const found = new Map(
          (load.all(project.id, JSON.stringify(group)) as Lead[]).map((row) => [row.id, row]),
        );
        for (const id of group) {
          const row = found.get(id);
          if (!row) continue;
          const serialized = serializeLead(row, project);
          const screen = serialized.contact_locked ? companyContactScreen(row, [
            row.contact_phone, row.company_phone, ...contactPhones.all(project.id, row.id) as string[],
          ]) : undefined;
          firstName ||= screen ? screen(row.name) : row.name;
          yield { row, serialized, screen };
        }
      }
    }
    // Formulas are neutralized by the one rule the import dialog's download uses too.
    const cell = csvCell;
    const slug = (value: string) =>
      value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 60);

    if (exportMode === 'contacts') {
      const headers = [
          'company_name',
          'company_website',
          'best_email',
          'best_email_source',
          'industry',
          'city',
          'country',
          'company_phone',
          'company_email',
          'company_linkedin',
          'address',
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
      ];
      const contactRows = [headers.map(cell).join(',')];
      for await (const { row, serialized, screen } of companies()) {
        const run = row.latest_run_id
          ? (db
              .prepare('SELECT result_json FROM qualification_runs WHERE id=? AND project_id=?')
              .get(row.latest_run_id, project.id) as { result_json: string } | undefined)
          : undefined;
        const result = run ? JSON.parse(run.result_json) : undefined;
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
        if (primaryName || primaryEmail || row.contact_phone) {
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
        const best = bestEmailColumns(db, row, locked);
        for (const person of combined) {
          const values: unknown[] = [
            titleCase(row.name),
            row.website,
            ...best,
            titleCase(row.industry),
            titleCase(row.city),
            titleCase(row.country),
            serialized.company_phone,
            serialized.company_email,
            serialized.company_linkedin,
            serialized.address,
            titleCase(person.name),
            titleCase(person.role),
            person.role_category,
            locked ? '' : person.email,
            locked ? '' : person.phone,
            person.profile_url,
            person.source_kind,
            row.stage || 'NEW',
            serialized.status,
            row.score,
            serviceFitText,
            serialized.outreach_status || 'NOT_CONTACTED',
            result?.outreach?.why_qualified || result?.summary || '',
          ];
          contactRows.push(values.map((value, i) => {
            if (!locked) return cell(value);
            return cell(headers[i] === 'linkedin_url'
              ? exportProfile(person.profile_url, screen)
              : screenContactText(value, screen));
          }).join(','));
        }
      }
      if (res.destroyed) return;
      const contactCsv = contactRows.join('\r\n');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="innovista-' +
          (single === null
            ? input.status.toLowerCase() + '-contacts'
            : (slug(firstName || 'lead') || 'lead') + '-contacts') +
          '.csv"',
      );
      return void res.type('text/csv').send('\uFEFF' + contactCsv);
    }

    const labels = getProfile(db).stage_labels;
    const headers = [
        'name',
        'website',
        // Where IMT itself would write: their website before a bought list, never one that bounced.
        'best_email',
        'best_email_source',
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
        ...companyContactFields,
        'potential_partner',
    ];
    const csvRows = [headers.map(cell).join(',')];
    for await (const { row, serialized, screen } of companies()) {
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
                'SELECT r.notes,r.created_by,r.created_at FROM reviews r JOIN qualification_runs q ON q.id=r.run_id WHERE q.project_id=? AND q.lead_id=? AND r.run_id=? ORDER BY r.id DESC LIMIT 1',
              )
              .get(project.id, row.id, row.latest_run_id) as
              { notes: string; created_by: string; created_at: string } | undefined)
          : undefined;
        const result = run ? JSON.parse(run.result_json) : undefined;
        const calls = {
          total: (
            db.prepare('SELECT COUNT(*) n FROM call_logs WHERE project_id=? AND lead_id=?').get(project.id, row.id) as {
              n: number;
            }
          ).n,
          last: db
            .prepare('SELECT outcome,notes FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
            .get(project.id, row.id) as { outcome: string; notes: string } | undefined,
        };
        const values: unknown[] = [
          // Capitalised the same way the import capitalises what it stores, so a lead that was
          // already in the project before that started still exports as a reader expects.
          titleCase(row.name),
          row.website,
          ...bestEmailColumns(db, row, Boolean(serialized.contact_locked)),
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
          serialized.status,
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
          ...contactColumns(db, project.id, row.id, screen),
          // What the research pass itself concluded, as the lead page shows it.
          result?.summary || '',
          ...companyContactFields.map((field) => serialized[field]),
          serialized.potential_partner,
        ];
        // Profiles were screened separately before joining the aligned contact columns.
        csvRows.push(values.map((value, i) => cell(serialized.contact_locked && headers[i] !== 'researched_contact_profiles'
          ? screenContactText(value, screen) : value)).join(','));
    }
    if (res.destroyed) return;
    const csv = csvRows.join('\r\n');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="innovista-' +
        (single === null
          ? input.status.toLowerCase() + '-leads'
          : slug(firstName || 'lead') || 'lead') +
        '.csv"',
    );
    res.type('text/csv').send('\uFEFF' + csv);
  });
  app.post('/api/projects/:projectId/leads/:leadId/company-check', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const company = { project_id: project.id, id: positiveId(req.params.leadId) };
    res.status(201).json(checkByPerson(db, company, req.user, req.body));
  });
  app.get('/api/projects/:projectId/leads/:leadId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = leadForViewer(db, req, getLead(db, project, positiveId(req.params.leadId)));
    const { runs, campaigns, ...history } = companyActivityRows(
      db,
      project,
      lead.id,
      req.user,
      'detail',
    );
    const check = currentCheck(db, lead);
    const canReview = seesHiddenContacts(req);
    const repair = canReview ? auditRepairNote(db, lead) : undefined;
    const detail = {
      ...lead,
      ...history,
      company_check: {
        ...check,
        ...(canReview && check.method === 'reader' && { readings: auditReadings(db, lead) }),
        ...(lead.contact_locked && { recipients: [], evidence: [] }),
        reason: repair ?? (lead.contact_locked && !check.checked ? 'Review required.' : check.reason),
      },
      runs: runs.map(({ result_json, evidence_json, ...row }) => ({
        ...row,
        result: JSON.parse(String(result_json)),
        evidence: JSON.parse(String(evidence_json)),
      })),
      campaigns: campaigns.map(serializeEnrollment),
      quick_decision: quickDecisionFor(db, project, lead),
      preserved_records: preservedRecords(db, project.id, lead.id),
      handoff: readHandoff(db, project.id, lead.id),
      scheduled_call: readScheduledCall(db, project.id, lead.id),
      is_first_email: isFirstEmail(db, project.id, lead.id),
      ...(lead.stage === 'CONTACTED' && {
        follow_up_due: readContactPlan(db, project.id, lead, clock()).due ?? null,
      }),
      assigned_to_name: lead.assigned_to
        ? ((
            db.prepare('SELECT name FROM accounts WHERE id=?').get(lead.assigned_to) as
              { name: string } | undefined
          )?.name ?? null)
        : null,
    };
    res.json(detail);
  });
  app.put('/api/projects/:projectId/leads/:leadId', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const { revision, shown, ...body } = req.body;
    updateLead(project, req.user, leadId, revision, body, 'form', shown);
    res.json(leadForViewer(db, req, getLead(db, project, leadId)));
  });

  function updateLead(
    project: Project,
    user: User,
    leadId: number,
    revision: unknown,
    body: Record<string, unknown>,
    mode: 'form' | 'company' = 'company',
    shown: Record<string, unknown> | null = null,
  ) {
    db.transaction(() => {
      const lead = getInternalLead(db, project, leadId);
      assertRevision(lead.revision, revision);
      const input = leadSchema.parse(
        mode === 'form'
          ? body
          : {
              name: lead.name,
              website: lead.website,
              industry: lead.industry,
              city: lead.city,
              country: lead.country,
              employee_count: lead.employee_count,
              ...body,
            },
      );
      if (mode === 'company') {
        input.contact_name = lead.contact_name;
        input.contact_role = lead.contact_role;
        input.notes = lead.notes;
      }
      // The website may have filled a blank while the form was open, without moving the revision.
      // A field the person left as it was shown keeps it.
      const untouched = companyContactFields.filter(
        (field) =>
          // Null is one the form kept hidden, so its empty box says nothing.
          (shown?.[field] === null || typeof shown?.[field] === 'string') &&
          String(body[field] ?? '').trim() === String(shown[field] ?? '').trim(),
      );
      for (const field of untouched) input[field] = lead[field] ?? '';
      for (const field of ['contact_email', 'contact_phone'] as const)
        if (typeof shown?.[field] === 'string' && String(body[field] ?? '').trim() === shown[field].trim())
          input[field] = lead[field];
      if (input.website) checkedUrl(input.website);
      const wantedName = nameKey(input.name);
      const duplicate = db
        .prepare(
          "SELECT id,name,name_key FROM leads WHERE project_id=? AND id<>? AND ((name_key=? AND name_key<>'') OR (website_key=? AND website_key<>'')) ORDER BY name_key=? DESC, id LIMIT 1",
        )
        .get(project.id, lead.id, wantedName, websiteKey(input.website), wantedName) as
        | { id: number; name: string; name_key: string }
        | undefined;
      if (duplicate) {
        const clash = duplicate.name_key && duplicate.name_key === wantedName ? 'name' : 'website';
        const fix = clash === 'name' ? 'Use a different name' : 'Check the website';
        // Managers and BDAs work the whole project; only Managers can merge two companies.
        const message =
          user.role === 'admin'
            ? `Another company in this project already has this ${clash}: ${duplicate.name}. ${fix}, or merge the two companies.`
            : user.role === 'researcher'
              ? `Another company in this project already has this ${clash}: ${duplicate.name}. ${fix}, or ask a Manager to merge the two companies.`
              : `Another company in this project already has this ${clash}. Ask a Manager to check it.`;
        throw new HttpError(409, message);
      }
      // Older forms omit company contacts. A locked form posts blanks for hidden fields.
      // Keep the effective values in input so an unrelated edit creates no contact history.
      // An emptied box counts only from someone the form showed the value to.
      const locked = !stageOpen(currentStage(db, project.id, lead.id)) &&
        !(shown?.contacts_visible === true && seesHiddenContacts({ user }));
      for (const field of privateContactFields) {
        if (!Object.hasOwn(body, field) || (locked && !input[field])) input[field] = lead[field];
      }
      // What a website filled unseen goes with it when that website turns out to be the wrong one.
      const sameSite = websiteKey(input.website) === websiteKey(lead.website);
      const gone = untouched.filter(
        (field) =>
          !sameSite &&
          shown?.[field]?.toString().trim() === '' &&
          currentOrigin(db, project.id, lead.id, field, lead[field] ?? '') === 'website',
      );
      for (const field of gone) input[field] = '';
      /*
       * Keep a settled score through ordinary corrections. A different identity needs a
       * fresh score, as does a company whose details were edited during review.
       * The database trigger applies the same boundary to other writers.
       */
      const normalized = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
      const keepsVerdict =
        (lead.status === 'QUALIFIED' || lead.status === 'DISQUALIFIED') &&
        normalized(input.name) === normalized(lead.name) &&
        input.website === lead.website &&
        input.country === lead.country;
      db.prepare(
        'UPDATE leads SET name=?,name_key=?,website=?,website_key=?,country=?,city=?,industry=?,employee_count=?,contact_name=?,contact_role=?,contact_email=?,contact_phone=?,company_email=?,company_phone=?,company_linkedin=?,address=?,notes=?,revision=revision+1,' +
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
        input.contact_email,
        input.contact_phone,
        input.company_email,
        input.company_phone,
        input.company_linkedin,
        input.address,
        input.notes,
        now(),
        lead.id,
        project.id,
      );
      resolveContactSearch(db, project.id, lead.id, input);
      // The details this person changed are theirs now: research never replaces them on its own.
      // Synchronous with the update above, so no other request can run between the two.
      recordFieldChanges(db, {
        projectId: project.id,
        leadId: lead.id,
        // Emptied with the wrong website, not by the person, so the right one may fill it.
        before: {
          ...lead,
          ...Object.fromEntries(gone.map((field) => [field, ''])),
          // The same number written differently is still the one the list or the website gave.
          ...(input.company_phone &&
          sameNumber(lead.company_phone ?? '', input.company_phone, lead.country)
            ? { company_phone: input.company_phone }
            : {}),
        },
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
        actor: user.name,
      });
      audit(
        db,
        project.id,
        user.name,
        'lead.updated',
        input.name +
          (keepsVerdict
            ? '. The lead keeps its qualification: only the details changed.'
            : '. Previous qualification retained for comparison.'),
      );
    })();
  }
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
      const config = projectConfig(db, secrets, 'qualification', project.id, 'research');
      // The pass, the gap-only write-back and the research log live in server/lead-research.ts.
      return leadResearch.run({
        project,
        lead,
        actor: req.user.name,
        origin: 'manual',
        config,
        generate: meteredGenerate(db, callAi, {
          op: 'research',
          task: 'qualification',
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
  async function qualifyLead(
    project: Project,
    leadId: number,
    actor: string,
    dnaCrawl?: LeadDnaExecutionResult['crawl'],
    starter?: User,
    pricing?: string,
    onQualified?: (decision: Decision) => void,
  ) {
    const dnaCollected = dnaCrawl !== undefined;
    const before = getInternalLead(db, project, leadId);
    if (!project.active_version || project.revision !== project.trained_revision)
      throw new HttpError(409, 'Publish the current project training before qualifying leads.');
    const version = db
      .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
      .get(project.id, project.active_version) as { snapshot_json: string };
    const snapshot = JSON.parse(version.snapshot_json) as TrainingSnapshot;
    let usage: ReturnType<typeof qualificationUsage> | undefined;
    return single('lead:' + before.id, async () => {
      requireQualificationBudget(db, project.id);
      const config = projectConfig(db, secrets, 'qualification', project.id, 'qualification');
      requireQualificationPrice(db, config, !!pricing);
      const guarded = guardGeneration(db, budgetedQualification(db, project.id, tracedAi, pricing));
      usage = qualificationUsage(db, guarded, config, project.id, before.id, actor);
      const start = starter && reserveCompanyCheck(db, starter);
      try {
        return await runCheck(config, usage);
      } catch (error) {
        const pending = contextOf(config)?.jobToken?.engine && canRunAgain(error);
        if (start && (error instanceof ProviderBusy || pending)) releaseCompanyCheck(db, start);
        throw error;
      }
    }, onQualified ? jobLeadDeadlineMs : undefined).catch((error) => {
      // The pool can abandon a call that never returns. Keep usage from earlier
      // calls immediately. Late reports are counted separately after settlement.
      usage?.settle(false);
      throw error;
    });

    async function runCheck(
      config: GenerationConfig,
      usage: ReturnType<typeof qualificationUsage>,
    ) {
      let dnaVersion = dnaEvidenceVersion(db, project.id, before.id);
      const { tokens, generate: meteredGenerate } = usage;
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
       * account: research adds evidence, it is not the judgement. A call already in
       * flight may finish, but the expired pass cannot dispatch another one.
       */
      // Only this pass's own write may change the starting version. A second review
      // can have the same status and timestamp, so also track the append-only review ID.
      const initialReview = latestReviewId(db, before);
      function assertVersion(current: Lead, expected = before) {
        requireActiveProject(db, project.id);
        if (
          !sameLeadVersion(current, expected) ||
          latestReviewId(db, current) !== initialReview
        )
          throw new HttpError(
            409,
            'Training, lead data or a review changed during analysis. Retry against the latest version.',
          );
      }
      // Research may read the homepage first. Both passes use one policy cache and
      // only the website write made by this reader may advance the expected version.
      let checking = before;
      let guarded: ReturnType<typeof createGuardedCompanyFetch> | undefined;
      let oversizedHome = false;
      const readForQualification = async (url: string) => {
        if (dnaCollected) throw new HttpError(422, 'No stored website evidence.');
        if (!checking.website) return readCompanyPage(url);
        const expected = checking;
        guarded ??= createGuardedCompanyFetch(expected.website, {
          skipSavedHostRobots: true,
          fetchWebsite: readWebsite,
          fetchText: options.fetchText,
          robotsRequest: options.robotsRequest,
          includeHtml: true,
          measureHealth: project.weak_site_opportunity,
          maxBytes: project.weak_site_opportunity ? siteHealthByteLimit : 1_000_000,
          landing: companyLanding(db, expected, actor, () => {
            // A transient home failure can leave the retry to the second pass.
            Object.assign(checking, getInternalLead(db, project, expected.id));
            dnaVersion = dnaEvidenceVersion(db, project.id, expected.id);
          }, () => {
            assertVersion(getInternalLead(db, project, expected.id), checking);
            if (dnaVersion !== dnaEvidenceVersion(db, project.id, expected.id))
              throw new HttpError(409, 'Company DNA changed during this check.');
          }),
        });
        try {
          return await (await guarded).fetchPage(url);
        } catch (error) {
          if (url === expected.website && error instanceof HttpError && error.status === 413) oversizedHome = true;
          throw error;
        }
      };
      const stageKey = 'lead:' + before.id;
      markStage(stageKey, 'research');
      const progress = checkProgress(db);
      progress.step(before.id, 'research');
      const researched = await withDeadline(
        options.researchDeadlineMs ?? 5 * 60_000,
        async () => ({
          outcome: await leadResearch.beforeQualification({
            project,
            lead: before,
            actor,
            config,
            generate: meteredGenerate,
            dnaCollected,
            beforeWrite: assertVersion,
            fetchPage: readForQualification,
          }),
          ranOut: false,
        }),
        () => ({ outcome: null, ranOut: true }),
      );
      const { research, facts, opportunities, pages } = researched.outcome ?? {
        research: null,
        facts: [],
        opportunities: [],
        pages: [],
      };
      const lead = getInternalLead(db, project, before.id);
      const appliedAt = researched.outcome?.appliedAt;
      assertVersion(
        lead,
        appliedAt
          ? { ...before, revision: before.revision + 1, reviewed: false, updated_at: appliedAt }
          : before,
      );
      checking = lead;
      // The company's own site: the home page and up to seven about, services, products,
      // industries, careers, news, case-study and contact pages (server/crawl.ts). The pages the
      // research pass just read are used as they are rather than fetched a second time.
      markStage(stageKey, researched.ranOut ? 'website read (research ran out)' : 'website read');
      const terms = ruleTerms(snapshot.rubric.criteria);
      const limits = getDnaLimits(db);
      const reading = !lead.website
        ? null
        : pages.length &&
            !pages[0].storedUrls &&
            sameCompanyDomain(websiteKey(pages[0].page.url), websiteKey(lead.website))
          ? { pages, failures: pages[0].failedUrls ?? [], notes: [] }
          : await readSite(lead.website, readForQualification, {
              limit: crawlLimit,
              reuseStored: {
                companySite: true,
                db,
                projectId: project.id,
                leadId: lead.id,
                measureHealth: project.weak_site_opportunity,
                terms,
                limit: Math.min(crawlLimit + 4, limits.pageLimit - 1),
              },
            });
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
          content: JSON.stringify({ name: lead.name, ...found.recordOnly }),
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
      const fetchFailures = [
        ...new Set([...(dnaCrawl?.failedUrls ?? []), ...(reading?.failures ?? [])]),
      ];
      const attempted = [
        ...(dnaCrawl?.attemptedUrls ?? []),
        ...(reading?.pages[0]?.attemptedUrls ?? []),
      ];
      let unread = dnaCrawl?.unread ?? [];
      if (reading && !dnaCollected) {
        const extra = await discoverCompanyPages(reading.pages[0]?.page.url ?? lead.website, reading.pages, terms, limits, {
          // The reader itself, not a copy: anything else counts as a test's and skips robots.txt.
          fetchWebsite: readWebsite,
          includeHtml: true,
          fetchText: options.fetchText,
          robotsRequest: options.robotsRequest,
        });
        reading.pages.push(...extra.pages);
        attempted.push(...extra.attemptedUrls);
        unread = extra.unread;
        try {
          const pages = reading.pages.map(({ page }) => ({ url: page.url, html: page.html ?? page.content }));
          saveCrawledWebsiteEmails(db, project.id, leadId, reading.pages);
          saveSiteDetails(db, project.id, leadId, pages);
        } catch {
          // More addresses are an extra. The check matters more.
        }
      }
      for (const { page } of reading?.pages ?? [])
        if (!evidence.some((item) => item.content === page.content))
          evidence.push({
            id: 'E' + (evidence.length + 1),
            kind: 'website',
            title: new URL(page.url).hostname + new URL(page.url).pathname,
            url: page.url,
            content: page.content,
            captured_at: now(),
          });
      const read = reading ? pagesRead(reading) : [];
      if (project.weak_site_opportunity) {
        const home = reading?.pages.find((item) => item.category === 'home')?.page ?? null;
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
      const findings = found.evidence
        ? { ...found.evidence, id: 'E' + (evidence.length + 1) }
        : null;
      if (findings) evidence.push(findings);
      const truncated = new Set(
        reading?.pages.filter((item) => item.page.truncated).map((item) => item.page.content),
      );
      await addDnaCaptures(
        db,
        project.id,
        lead,
        evidence,
        read,
        {
          fetchWebsite: readWebsite,
          fetchText: options.fetchText,
          robotsRequest: options.robotsRequest,
        },
        [
          ...(reading?.pages[0]?.storedUrls ?? []),
          ...attempted,
          ...fetchFailures,
          ...unread.map((link) => link.url),
        ],
        truncated,
      );
      // Only the evidence copies are shortened. Snapshot and health inputs keep their original text.
      const website = evidence.filter((item) => item.kind === 'website' && item !== findings);
      const homeUrl = reading?.pages.find((item) => item.category === 'home')?.page.url;
      budgetWebsiteText(
        website,
        terms,
        truncated,
        64_000 - (findings?.content.length ?? 0),
        homeUrl,
      );
      unread = safeUnreadLinks(
        unread.filter((link) => !website.some((item) => item.url === link.url)),
      ).slice(0, 10);
      for (const item of evidence) {
        if (!item.url) continue;
        const safe = safeWebsiteUrl(item.url);
        if (safe !== item.url.split('#')[0] && item.kind === 'website' && item !== findings)
          item.title = new URL(item.url).hostname;
        item.url = safe;
      }
      const posts = signalEvidence(db, project.id, lead.id);
      for (const post of posts)
        evidence.push({ ...post.evidence, id: 'E' + (evidence.length + 1) });
      markStage(stageKey, 'AI qualification');
      progress.step(before.id, 'scoring');
      const onPhase = progress.phase(before.id, 'scoring');
      const scored: Generate = (c, system, input, o) => meteredGenerate(c, system, input, { ...o, onPhase });
      const qualified = await qualify(config, snapshot, lead, evidence, scored, {
        research: found.context,
        origin: found.origin,
        // A website on record that could not be read is a blocker, not a low score.
        unreadable: fetchFailures,
        // Nothing found at all is a blocker too; it says what research searched and checked.
        searched: leadResearch.searchedSummary(research),
        researchRanOut: researched.ranOut,
        linksNotRead: unread,
        contacts: contactRedactListForLead(db, project.id, lead),
      });
      for (const link of unread.slice(0, 3))
        qualified.gaps.push(
          'Check by hand: ' + (link.text ? link.text + ' (' + link.url + ')' : link.url),
        );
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
        // Without the project's counts: they scan every company, and this runs for each one checked.
        const current = projectForWork(db, project.id),
          currentLead = getInternalLead(db, current, lead.id);
        if (dnaVersion !== dnaEvidenceVersion(db, project.id, lead.id))
          throw new HttpError(
            409,
            'Company DNA changed during this check. Run qualification again to include the new evidence.',
          );
        assertVersion(currentLead, lead);
        checkQualificationResult(db, project.id);
        const currentPosts = signalEvidence(db, project.id, lead.id);
        if (
          identityVersion(currentLead) !== identityVersion(lead) ||
          current.revision !== project.revision ||
          current.active_version !== project.active_version ||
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
        // Once a person's details were erased, a check does not bring a name back, in the lead or
        // in the saved result.
        if (db.prepare('SELECT contacts_erased_at FROM leads WHERE id=? AND project_id=?').pluck().get(lead.id, project.id))
          qualified.outreach = withoutContact(qualified.outreach);
        const id = Number(
          db
            .prepare(
              `INSERT INTO qualification_runs (project_id,lead_id,training_version,lead_revision,
                result_json,evidence_json,provider,model,created_at,created_by,input_tokens,output_tokens,funding)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              project.id,
              lead.id,
              project.active_version,
              lead.revision,
              JSON.stringify(qualified),
              JSON.stringify(evidence),
              fundingOf(config) === 'agy' ? 'agy' : config.provider,
              actualModel(config),
              now(),
              actor,
              tokens.input_tokens,
              tokens.output_tokens,
              fundingOf(config),
            ).lastInsertRowid,
        );
        // A run that found no contact must not erase one that is already on the record: the
        // panel invites a re-run straight after research, and that would undo it.
        // Nor may the name it found land on somebody else's email or phone: that person is listed
        // as another contact instead.
        const named = qualified.outreach;
        const keepContact = keepsMainContact(currentLead, named.contact_name);
        if (keepContact)
          saveNamedPerson(db, {
            projectId: project.id,
            leadId: lead.id,
            name: named.contact_name,
            role: named.contact_role,
            url: evidence.find((item) => named.contact_source_ids.includes(item.id) && item.url)?.url ?? '',
          });
        const newName = keepContact ? '' : named.contact_name;
        const newRole = keepContact ? '' : named.contact_role;
        // Cached text has lost HTML boundaries. Use its already extracted addresses instead.
        const stored = new Set(reading?.pages[0]?.storedUrls);
        saveSiteCompanyEmail(db, project.id, lead.id, (reading?.pages ?? [])
          .filter(({ page }) => page.html || !stored.has(page.url))
          .map(({ page }) => ({ kind: 'website', url: page.url, content: page.html ?? page.content })));
        // service_fit is the list's copy of this run's GOOD and POSSIBLE services, replaced with
        // the status and score so the two never describe different runs.
        db.prepare(
          `UPDATE leads SET status=?,score=?,confidence=?,outreach_hold=?,latest_run_id=?,training_version=?,qualified_revision=?,
            service_fit=?,partner_run_id=?,
            contact_name=CASE WHEN ?<>'' THEN ? ELSE contact_name END,
            contact_role=CASE WHEN ?<>'' THEN ? ELSE contact_role END,
            reviewed=0,updated_at=? WHERE id=? AND project_id=?`,
        ).run(
          qualified.decision,
          qualified.score,
          qualified.confidence,
          qualified.decision !== 'QUALIFIED' && retrainingFlagStages.has(currentStage(db, project.id, lead.id))
            ? qualified.decision : null,
          id,
          project.active_version,
          found.revision,
          JSON.stringify(leadServiceFit(qualified.service_fit)),
          qualified.decision === 'NOT_A_TARGET' && qualified.score === 0 &&
            competitorOnly(qualified, evidence) ? id : null,
          newName,
          newName,
          newRole,
          newRole,
          now(),
          lead.id,
          project.id,
        );
        if (reading?.pages.length) {
          const alreadySnapshotted = Boolean(
            dnaCollected &&
            db
              .prepare(
                'SELECT 1 FROM company_page_snapshots WHERE project_id=? AND lead_id=? LIMIT 1',
              )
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
        // A restart must never find a saved verdict with its job item still pending.
        onQualified?.(qualified.decision);
        return { run_id: id, result: qualified };
      })();
      usage.settle(true);
      linkQualification(committed.run_id);
      await traceQualification(qualified);
      return committed;
    }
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
    findWebsite: async (project, lead, actor) => {
      const config = projectConfig(db, secrets, 'qualification', project.id, 'research');
      await leadResearch.run({
        project,
        lead,
        actor,
        origin: 'manual',
        config,
        generate: meteredGenerate(db, retryChecks(traced, true), {
          op: 'research',
          task: 'qualification',
          feature: 'research',
          projectId: project.id,
          leadId: lead.id,
          actor,
        }),
      });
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
        op: 'dna',
        task: 'dna',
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
    resolveProjectAi: (id, token) => resolveProjectAi(db, secrets, 'dna', id, 'dna', token),
    hasFakeAi: Boolean(options.generate),
    fetchPage: readWebsite,
    fetchText: options.fetchText,
    robotsRequest: options.robotsRequest,
    now: clock,
    limit: expensiveLimit,
    timerIntervalMs: options.dnaRefreshIntervalMs,
  });
  dnaRefresh.install(app);
  const { reopenCompany, decideCompany } = installCheckDecision(app, {
    db,
    getProject,
    getLead,
    runLeadDna: dnaRoutes.runLeadDna,
    qualifyLead,
    limit: expensiveLimit,
  });
  installQualificationLimits(app, db);
  app.post('/api/projects/:projectId/leads/:leadId/qualify', expensiveLimit, async (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const leadId = positiveId(req.params.leadId);
    const includeDna = Boolean((req.body as { include_dna?: unknown } | undefined)?.include_dna);
    const result = await runSingleCheck(db, req.user.id, () =>
      withDispatch(dispatchContext(db, project.id, 'qualification'), async () => {
        if (!includeDna) return qualifyLead(project, leadId, req.user.name, undefined, req.user);
        const lead = getLead(db, project, leadId);
        if (!project.active_version || project.revision !== project.trained_revision)
          throw new HttpError(409, 'Publish the current project training before qualifying leads.');
        requireQualificationBudget(db, project.id);
        const { crawl, ...dna } = await dnaRoutes.runLeadDna(project, lead, req.user, true);
        const qualified = await qualifyLead(project, leadId, req.user.name, crawl);
        return { ...qualified, dna };
      }),
    );
    res.json(result);
  });
  // Bulk checks use the same research and judgement as an interactive check.
  const qualificationJobs = createQualificationJobs({
    db,
    secrets,
    deliver,
    getProject,
    qualifyLead: (project, id, actor, starter, pricing, onQualified) =>
      qualifyLead(project, id, actor, undefined, starter, pricing, onQualified),
    runDna: (project, id, starter) =>
      dnaRoutes.runLeadDna(project, getLead(db, project, id), starter, false, true),
    resolveProjectAi: (id) => resolveProjectAi(db, secrets, 'qualification', id, 'qualification'),
    limit: expensiveLimit,
    autoRun: options.runJobs !== false,
    clock,
    haltPollMs: options.haltPollMs,
    stopGraceMs: options.stopGraceMs,
    workerPollMs: options.workerPollMs,
    busyPatienceMs: options.busyPatienceMs,
    workerPauseMs: options.workerPauseMs,
  });
  qualificationJobs.install(app);
  const stopAuditRunner = installAuditRunner(app, db, secrets, options.runJobs !== false);
  const bulkImports = installBulkImports(app, db, clock, library, qualificationJobs, options.runJobs !== false);
  installAiWorkers(app, { db, load: qualificationJobs.workerLoad, bulkWorkers: qualificationJobs.bulkWorkers, watch: options.runJobs !== false, limit: expensiveLimit, pollMs: options.workerPollMs });
  const googlePlacesSearch: GooglePlacesSearchFn = tracePlaces(
    options.googlePlacesSearch ?? searchGooglePlaces,
  );
  installApiUsageRoutes(app, { db });
  installFlowUsage(app, db);
  installAiCostRoutes(app, { db, getProject });
  installAiTaskSettings(app, db, secrets);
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
  const discovery = installDiscovery(app, {
    resolveProjectAi: (id) => resolveProjectAi(db, secrets, 'screening', id, 'discovery'),
    generate: callAi,
    db,
    secrets,
    getProject,
    searchPlaces: googlePlacesSearch,
    searchTavily: rawTavilySearch,
    fetchPage: options.fetchPage ?? readWebsite,
    confirmQualification: qualificationJobs.confirm,
    startQualificationJob: (project, user, leadIds, input, context) =>
      qualificationJobs.start(
        project,
        user,
        {
          scope: 'ids',
          lead_ids: leadIds,
          confirmation_token: input.confirmation_token,
          verification_code: input.verification_code,
          include_qualified: false,
        },
        context,
      ),
    limit: upworkPullLimit,
  });
  app.post('/api/projects/:projectId/signals/bulk', expensiveLimit, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    res.json(
      bulkSignalsAction(
        db,
        project,
        req.user,
        req.body,
        qualificationJobs.confirm,
        (leadIds, input, context) =>
          qualificationJobs.start(
            project,
            req.user,
            {
              scope: 'ids',
              lead_ids: leadIds,
              confirmation_token: input.confirmation_token,
              verification_code: input.verification_code,
              include_qualified: false,
            },
            context,
          ),
      ),
    );
  });
  app.post('/api/projects/:projectId/leads/:leadId/outreach-hold', (req, res) => {
    db.transaction(() => {
      const project = getProject(db, positiveId(req.params.projectId), req.user);
      const input = z.object({
        run_id: z.number().int().positive(),
        action: z.enum(['keep', 'move']),
      }).strict().parse(req.body);
      const lead = getLead(db, project, positiveId(req.params.leadId));
      if (req.user.role !== 'admin' && !(req.user.role === 'researcher' && lead.assigned_to === req.user.id))
        throw new HttpError(403, 'Only a Manager or the company owner can resolve this hold.');
      if (!lead.outreach_hold || lead.latest_run_id !== input.run_id || lead.stale ||
          lead.archived_at || !lead.stage || !retrainingFlagStages.has(lead.stage))
        throw new HttpError(409, 'The hold or check has changed. Refresh and check the company again.');
      const keep = input.action === 'keep';
      const target = lead.outreach_hold === 'NOT_A_TARGET' ? 'NOT_A_FIT' : lead.assigned_to ? 'ASSIGNED' : 'NEW';
      if (!keep) moveStage(db, {
        projectId: project.id, leadId: lead.id, from: lead.stage, to: target,
        reason: 'Accepted the latest check', user: req.user,
      });
      const decision = keep ? 'QUALIFIED' : lead.outreach_hold;
      db.prepare('INSERT INTO reviews (run_id,decision,notes,created_by,created_at) VALUES (?,?,?,?,?)')
        .run(input.run_id, decision, keep ? 'Kept qualified after review.' : 'Accepted the latest check.', req.user.name, now());
      db.prepare('UPDATE leads SET outreach_hold=NULL,status=?,reviewed=1,updated_at=? WHERE project_id=? AND id=?')
        .run(decision, now(), project.id, lead.id);
      audit(db, project.id, req.user.name, 'lead.outreach_hold_resolved',
        'Lead #' + lead.id + ', run #' + input.run_id + (keep ? ', kept qualified.' : ', moved to ' + target + '.'), req.user.id);
    }).immediate();
    res.json({ ok: true });
  });

  app.post('/api/projects/:projectId/leads/:leadId/review', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    if (lead.outreach_hold)
      throw new HttpError(409, 'Review the outreach hold before recording another decision.');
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
  function assign(project: Project, ids: number[], accountId: number | null, user: User) {
    if (user.role === 'sales') throw new HttpError(403, 'Sales does not assign companies.');
    if (user.role !== 'admin' && accountId !== null && accountId !== user.id)
      throw new HttpError(403, 'Only an administrator can reassign a lead someone else owns.');
    if (accountId !== null) assertAssignee(db, project, accountId);
    return db.transaction(() => applyAssignment(db, project, ids, accountId, user))();
  }
  function assignEvenly(project: Project, ids: number[], user: User) {
    if (user.role === 'sales') throw new HttpError(403, 'Sales does not assign companies.');
    if (user.role !== 'admin')
      throw new HttpError(403, 'Only a Manager can share companies evenly.');
    return db.transaction(() => {
      const foundRows = db
        .prepare(
          `SELECT l.id FROM leads l WHERE l.project_id=? AND NOT ${potentialPartnerSql} AND l.id IN (` +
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
      return applyShares(db, project, plan, user);
    })();
  }
  app.get('/api/projects/:projectId/no-person-yet', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const where =
      'l.project_id=? AND l.assigned_to IS NULL AND l.archived_at IS NULL AND (' +
      stageSql +
      `) IN ('NEW','ASSIGNED') AND NOT ${potentialPartnerSql}`;
    const { count } = db
      .prepare('SELECT COUNT(*) count FROM leads l WHERE ' + where)
      .get(project.id) as { count: number };
    const { came_to_us } = db
      .prepare(
        'SELECT COUNT(*) came_to_us FROM leads l WHERE ' +
          where +
          ' AND l.came_to_us_at IS NOT NULL',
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
          req,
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
    res.json(leadForViewer(db, req, getLead(db, project, lead.id)));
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
        input.account_id !== null && name ? [{ account_id: input.account_id, name, count }] : [],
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
          'SELECT id,name,status,reviewed,latest_run_id,training_version,qualified_revision,revision FROM leads WHERE project_id=? AND archived_at IS NULL AND outreach_hold IS NULL AND id IN (' +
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
        if (
          row.latest_run_id &&
          runRecommendation(db, project.id, row.id, row.latest_run_id) !==
            (input.decision === 'QUALIFIED' ? 'QUALIFIED' : 'NOT_A_TARGET')
        ) {
          skipped++;
          continue;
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
    const cleanup = companyMovies(db, project.id, ids);
    const removed = db.transaction(() => {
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
          SELECT 'legacy:' || m.id || ':' || m.created_at,m.project_id,m.lead_id,lower(trim(m.to_email)),'SENT',m.id,
            coalesce(round(unixepoch(m.created_at,'subsec')*1000),0)
          FROM email_messages m WHERE m.project_id=? AND m.lead_id=? AND m.status='SENT'
          AND NOT EXISTS (SELECT 1 FROM email_deliveries d WHERE d.message_id=m.id)`,
        ).run(project.id, lead.id);
        db.prepare(
          'UPDATE email_deliveries SET message_id=NULL,draft_hash=NULL,resolution_note=NULL,resolved_by=NULL,resolved_at=NULL WHERE project_id=? AND lead_id=?',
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
        db.prepare('DELETE FROM lead_audits WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        db.prepare('DELETE FROM lead_videos WHERE lead_id=? AND project_id=?').run(
          lead.id,
          project.id,
        );
        db.prepare('DELETE FROM company_images WHERE project_id=? AND lead_id=?').run(
          project.id,
          lead.id,
        );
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
    cleanup();
    return removed;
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
      // The displayed lead may already have a locked contact.
      const { contact_email: erasedEmail, company_email: erasedCompany } = db
        .prepare('SELECT contact_email,company_email FROM leads WHERE project_id=? AND id=?')
        .get(project.id, lead.id) as { contact_email: string; company_email: string };
      eraseScheduledContact(db, project.id, lead.id, erasedEmail);
      // The company's own address is cleared below too, so nothing may stay queued for it.
      if (erasedCompany.trim()) eraseScheduledContact(db, project.id, lead.id, erasedCompany);
      const published = eraseWebsiteEmails(db, project.id, lead.id);
      // The same person may also be in the contact list.
      const listed = db
        .prepare(
          "SELECT id FROM lead_contacts WHERE project_id=? AND lead_id=? AND trim(email)<>'' AND lower(trim(email))=lower(trim(?))",
        )
        .pluck()
        .all(project.id, lead.id, erasedEmail) as number[];
      for (const id of listed)
        db.prepare('DELETE FROM lead_contacts WHERE project_id=? AND lead_id=? AND id=?').run(project.id, lead.id, id);
      db.prepare('DELETE FROM contact_find_tasks WHERE project_id=? AND lead_id=?').run(
        project.id,
        lead.id,
      );
      db.prepare(
        `UPDATE leads SET contact_name='',contact_role='',contact_email='',contact_phone='',
          company_email='',company_phone='',company_linkedin='',address='',contact_status='',
          contacts_erased_at=?,revision=revision+1,updated_at=? WHERE id=? AND project_id=?`,
      ).run(stamp, stamp, lead.id, project.id);
      stopContactSequences(db, project.id, lead.id, listed, [erasedEmail, erasedCompany, ...published]);
      eraseInspection(db, project.id);
      // The stored citation usually contains the personal detail itself, so removing the
      // contact removes its provenance rows too rather than leaving the quote behind.
      db.prepare(
        `DELETE FROM lead_research_citations WHERE project_id=? AND lead_id=?
         AND ${contactCitationSql}`,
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
        model: z.string().max(120),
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
    const api_key = cleanKey(input.api_key);
    const base_url =
      input.provider === 'gemini'
        ? current.base_url
        : preset === 'custom'
          ? workspaceProviderBase(db, input.base_url, api_key)
          : presetInfo(preset).base_url;
    assertSafeModel(input.model, current.api_key, api_key);
    checkModelCredentials(db, input.model);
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
      save.run(
        'llm_revision',
        String(
          Number(
            db.prepare("SELECT value FROM settings WHERE key='llm_revision'").pluck().get() ?? 0,
          ) + 1,
        ),
      );
      save.run('provider', input.provider);
      save.run('preset', preset);
      save.run('model', input.model);
      save.run('base_url', base_url);
      clearIncompatibleTasks(
        db,
        current,
        { ...current, provider: input.provider, preset, base_url },
        req.user.name,
      );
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
        model: z.string().max(120).optional(),
        base_url: text(2000).optional(),
        api_key: text(1000).optional(),
        /** Use OpenRouter Decisions / TypeSafe Jev instead of chat/completions. */
        mode: z.enum(['chat', 'decisions']).optional(),
      })
      .strict()
      .parse(req.body);
    const current = getAiConfig(db, secrets);
    const provider = input.provider || current.provider;
    const useDecisions = input.mode === 'decisions';
    const model = input.model ?? (useDecisions ? DEFAULT_JEV_MODEL : current.model);
    const base_url = input.base_url?.trim() || current.base_url;
    // Decisions go to OpenRouter only. Never forward a Gemini/OpenAI chat key there: a typed
    // key, else the Jev key (saved, OPENROUTER_API_KEY, or a saved OpenRouter chat key).
    const api_key = useDecisions
      ? cleanKey(input.api_key || '') || getJevKey(db, secrets).key
      : input.api_key
        ? cleanKey(input.api_key)
        : current.api_key;
    if (useDecisions) assertDecisionModel(model, current.api_key, api_key);
    else assertSafeModel(model, current.api_key, api_key);
    checkModelCredentials(db, model);
    if (!api_key && !(useDecisions ? options.createDecision : options.generate))
      throw new HttpError(
        400,
        useDecisions
          ? 'Enter an OpenRouter API key to test Jev decisions (or set OPENROUTER_API_KEY).'
          : 'Enter an API key to test the connection.',
      );
    if (useDecisions) {
      const result = await decide({
        dispatch: dispatchContext(db, null, 'diagnostic'),
        apiKey: api_key || 'fixture',
        model,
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
    if (provider === 'openai_compatible') workspaceProviderBase(db, base_url, api_key);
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
      await meteredGenerate(db, callAi, {
        op: 'diagnostic',
        projectId: null,
        actor: req.user.name,
        feature: 'other',
      })(
        bindConfig(testConfig, dispatchContext(db, null, 'diagnostic')),
        'You are a health check assistant. Return only strict JSON: {"ok":true}',
        { ping: true },
        { op: 'diagnostic' },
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
          ...mailboxTestBody(config, project.name),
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
    if (error instanceof ProviderBusy)
      return void res.status(429).json({ error: error.message, provider_reset_at: error.reset });
    if (error instanceof HttpError)
      return void res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError)
      return void res.status(400).json({ error: validationMessage(error) });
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
  const contactFinder = createContactFinder(db, clock, {
    fetchWebsite: readWebsite,
    fetchText: options.fetchText,
    robotsRequest: options.robotsRequest,
  });
  qualificationJobs.resume();
  void introVideos.resume().catch(() => undefined);
  const firstEmails = createFirstEmailWriter({ db, secrets, generate: callAi, mailDomain, clock });
  if (options.runJobs !== false) {
    startSendingChecks(db, clock);
    firstEmails.start();
    // Also pick up a job that was queued by a maintenance script. resume() joins a running loop.
    const jobTimer = setInterval(() => {
      if (db.open) {
        qualificationJobs.resume();
        void introVideos.resume().catch(() => undefined);
      } else clearInterval(jobTimer);
    }, 60_000);
    jobTimer.unref();
    contactFinder.resume();
    startMondayJob(db, secrets, deliver, clock, origin);
    signalPulls.resume();
    dnaRefresh.resume();
    reminders.resume();
    const integrationTimer = setInterval(() => {
      if (!db.open) return clearInterval(integrationTimer);
      for (const worker of Object.values(integrations)) void worker.tick().catch(() => undefined);
    }, 15_000);
    integrationTimer.unref();
    const dnaRetentionTimer = setInterval(
      () => {
        if (db.open) {
          try {
            maintainExports(db, options.dataDir);
          } catch {
            // Retry cleanup on the next maintenance cycle.
          }
          void tracedJob(db, { name: 'dna-retention', project: null }, async () =>
            pruneSupersededDnaSources(db),
          ).catch(() => {
            /* ignore transient lock */
          });
        } else {
          clearInterval(dnaRetentionTimer);
        }
      },
      24 * 60 * 60_000,
    );
    dnaRetentionTimer.unref?.();
    const escalationTimer = setInterval(() => {
      if (db.open) {
        try {
          escalateOverdueInquiries(db, { clock: options.clock });
        } catch {
          // Retry escalation check on the next cycle.
        }
      } else {
        clearInterval(escalationTimer);
      }
    }, 5 * 60_000);
    escalationTimer.unref?.();
    const shareTimer = setInterval(() => {
      if (!db.open) return clearInterval(shareTimer);
      try {
        runDailyShares(db, clock, checkingLeads);
      } catch {
        // Retry on the next minute, using the committed totals.
      }
    }, 60_000);
    shareTimer.unref?.();
    const sendLaterTimer = setInterval(() => {
      if (db.open) {
        void sendLater.tick().catch(() => {
          // Retry on next cycle.
        });
      } else {
        clearInterval(sendLaterTimer);
      }
    }, 30_000);
    sendLaterTimer.unref?.();
    // Next best action: rank changed companies on the project's own route (agy for
    // in-house agy projects, the client's key with Assistant on), else rules only.
    startNbaWorker({ db, clock, engine: nbaEngine });
  }
  return {
    app,
    db,
    secrets,
    errorHandler,
    stopQuotaPoller: options.runJobs !== false ? startQuotaPoller(db) : undefined,
    stopAuditRunner,
    outreach,
    funnels,
    sendLater,
    mailbox,
    qualificationJobs,
    introVideos,
    firstEmails,
    bulkImports,
    contactFinder,
    signalPulls,
    dnaRefresh,
    reminders,
    integrations,
  };
}
