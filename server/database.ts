import { canonicalHostname } from '../shared/public-url';
import { parseLimits, installLimits } from './limits';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Rubric } from '../shared/types';
import { decryptWithKey, secretStore } from './secrets';
import { preserveLegacyResearch } from './legacy';
import { installOutreachSchema } from './outreach-schema';
import { installWorkspaceSchema } from './workspace-schema';
import {
  adoptWorkspaceMailbox,
  backfillBounceMailboxes,
  installMailboxesSchema,
  installMailboxSchema,
  migrateToMailboxes,
} from './mailbox-schema';
import { installResearchSchema } from './research-schema';
import { installResearchSearchSchema } from './research-search-schema';
import { installQuickDecisionSchema } from './quick-decision-schema';
import { installCrmSchema, installStageSchema } from './crm-schema';
import { installHandoffSchema } from './handoff-schema';
import { installSalesSchema } from './sales-schema';
import { installOpportunitiesSchema } from './opportunities-schema';
import { installDealFieldsSchema } from './deal-fields-schema';
import { assertStageMigrationAllowed, runStageMigration } from './stage-migration';
import { installActivitySchema } from './activity-schema';
import { installIntelSchema } from './intel-schema';
import { installAuditSchema } from './audit-schema';
import { installCompanyImageSchema } from './company-image-schema';
import { installEmailSchema } from './email-schema';
import { installVideoSchema } from './video-schema';
import { installContactOutreachSchema } from './contact-outreach-schema';
import { installFunnelTrackingSchema } from './funnel-tracking-schema';
import { installQualificationJobSchema } from './qualification-job-schema';
import { installServiceFitSchema } from './service-fit-schema';
import { installRuleSuggestionsSchema } from './rule-suggestions-schema';
import { installBrandSchema } from './brand-schema';
import { installListDataSchema } from './list-data-schema';
import { installDedupeSchema } from './dedupe-schema';
import { installFieldHistorySchema } from './field-history-schema';
import { installAiUsageSchema } from './ai-usage-schema';
import { installWorkspaceProfileSchema } from './workspace-profile-schema';
import { installExportSchema } from './export-schema';
import { installAiCostSchema } from './ai-cost';
import { installSignalsSchema } from './signals-schema';
import { installSiteHealthSchema } from './site-health-schema';
import { installExtensionUsageSchema } from './extension-usage';
import { installAccountSchema } from './account-schema';
import { installSignalPullsSchema } from './signal-pulls-schema';
import { installAlertsSchema } from './alerts-schema';
import { installIcsSchema } from './ics-schema';
import { installSuppressionSchema } from './suppression-schema';
import { installApiUsageSchema } from './api-usage';
import { installApolloIndexSchema } from './apollo-index';
import { applyCameToUsBackfill, installIntakeSchema } from './intake-schema';
import { applyLaneChannelBackfill, installCampaignSchema } from './campaign-schema';
import { installContactRhythmSchema } from './contact-rhythm';
import { backfillIncomingHandled, installInboxSchema } from './inbox-schema';
import { installWhatsAppSchema } from './whatsapp-schema';
import { installDnaSchema } from './dna-schema';
import { installDnaRefreshSchema } from './dna-refresh-schema';
import { installScorecardSchema } from './scorecard-schema';
import { installSavedViewsSchema } from './saved-views-schema';
import { installTasksSchema } from './tasks-schema';
import { installProjectArchiveSchema } from './project-archive-schema';
import { installProjectBrandingSchema } from './project-branding-schema';
import { installAssistantSchema } from './assistant/schema';
import { installAssistantFeedbackSchema } from './assistant-feedback-schema';
import { installAnswersSchema } from './answers-schema';
import { installAssignRulesSchema } from './assign-rules-schema';
import { installDuplicatesSchema, preventLeadIdReuse } from './duplicates-schema';
import { installWebsiteFormsSchema } from './website-forms-schema';
import { installInboundEscalationSchema } from './inbound-escalation-schema';
import { installCalendarSchema } from './calendar-sync-schema';
import { installSlackSchema } from './slack-schema';
import { installLeadLibrarySchema } from './lead-library-schema';
import { installExtensionStatusSchema } from './extension-status';
import { installTemplateLibrarySchema } from './template-library-schema';
import { installSendLaterSchema } from './send-later-schema';
import { installSequencePauseSchema } from './sequence-pause-schema';

export const now = () => new Date().toISOString();
export const hash = (value: string | Buffer) =>
  crypto.createHash('sha256').update(value).digest('hex');
export function nameKey(name: string) {
  return name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/\b(gmbh|co|kg|ag|ltd|limited|inc|llc|mbh)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}
export function websiteKey(website: string) {
  try {
    return canonicalHostname(new URL(website).hostname).replace(/^www\./, '');
  } catch {
    return '';
  }
}
export type DB = Database.Database;
export type Secrets = ReturnType<typeof secretStore>;
export function openDatabase(dataDir: string, legacyPath?: string) {
  const limits = parseLimits(process.env.INNOVISTA_LIMITS);
  if (limits) legacyPath = undefined; // A new customer must never adopt the operator's legacy database.
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const secrets = secretStore(dataDir);
  const db = new Database(path.join(dataDir, 'innovista.db'));
  try {
    assertStageMigrationAllowed(db);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    installLimits(db, limits);
    db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','researcher','sales')),
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
      csrf_token TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1, trained_revision INTEGER, active_version INTEGER,
      rubric_json TEXT NOT NULL DEFAULT '{"summary":"","criteria":[],"exclusions":[],"questions":[]}',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sources (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
      kind TEXT NOT NULL CHECK(kind IN ('document','website','note')), title TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '', content TEXT NOT NULL, filename TEXT NOT NULL DEFAULT '',
      original BLOB, mime TEXT NOT NULL DEFAULT 'text/plain', sha256 TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sources_project ON sources(project_id);
    CREATE TABLE IF NOT EXISTS training_versions (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), version INTEGER NOT NULL,
      revision INTEGER NOT NULL, snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL,
      UNIQUE(project_id, version)
    );
    CREATE TABLE IF NOT EXISTS discovery_templates (
      project_id INTEGER NOT NULL REFERENCES projects(id), training_version INTEGER NOT NULL,
      templates_json TEXT NOT NULL, model TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(project_id,training_version),
      FOREIGN KEY(project_id,training_version) REFERENCES training_versions(project_id,version) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS training_analyses (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), revision INTEGER NOT NULL,
      result_json TEXT NOT NULL, model TEXT NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), name TEXT NOT NULL,
      name_key TEXT NOT NULL, website TEXT NOT NULL DEFAULT '', website_key TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT '', industry TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'UNREVIEWED', score INTEGER, confidence INTEGER,
      latest_run_id INTEGER, training_version INTEGER, qualified_revision INTEGER, reviewed INTEGER NOT NULL DEFAULT 0,
      legacy_id INTEGER UNIQUE, legacy_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS leads_project_name ON leads(project_id, name_key);
    CREATE INDEX IF NOT EXISTS leads_project_website ON leads(project_id, website_key);
    CREATE INDEX IF NOT EXISTS leads_project_status ON leads(project_id, status);
    CREATE TABLE IF NOT EXISTS qualification_runs (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), lead_id INTEGER NOT NULL REFERENCES leads(id),
      training_version INTEGER NOT NULL, lead_revision INTEGER NOT NULL, result_json TEXT NOT NULL, evidence_json TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL,
      FOREIGN KEY(project_id, training_version) REFERENCES training_versions(project_id, version)
    );
    CREATE INDEX IF NOT EXISTS runs_lead ON qualification_runs(lead_id);
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES qualification_runs(id),
      decision TEXT NOT NULL, notes TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reviews_run_history ON reviews(run_id,id DESC);
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES projects(id), actor TEXT NOT NULL,
      action TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_members (
      project_id INTEGER NOT NULL REFERENCES projects(id), account_id INTEGER NOT NULL REFERENCES accounts(id),
      assigned_by TEXT NOT NULL, assigned_at TEXT NOT NULL, PRIMARY KEY (project_id, account_id)
    );
    CREATE INDEX IF NOT EXISTS project_members_account ON project_members(account_id);
    CREATE TABLE IF NOT EXISTS lead_feedback (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id), run_id INTEGER REFERENCES qualification_runs(id),
      verdict TEXT NOT NULL CHECK(verdict IN ('CORRECT','INCORRECT')),
      expected_decision TEXT, notes TEXT NOT NULL, applied_version INTEGER,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS lead_feedback_project ON lead_feedback(project_id, applied_version);
    CREATE TABLE IF NOT EXISTS call_logs (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      outcome TEXT NOT NULL CHECK(outcome IN ('CONNECTED','NO_ANSWER','CALLBACK','NOT_INTERESTED','WRONG_CONTACT','MEETING_BOOKED')),
      notes TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS call_logs_lead ON call_logs(lead_id);
    CREATE TABLE IF NOT EXISTS email_messages (
      id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('SENT','FAILED')), error TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS email_messages_lead ON email_messages(lead_id);
  `);
  preventLeadIdReuse(db, dataDir);
  db.exec(`CREATE TABLE IF NOT EXISTS submissions (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    operation TEXT NOT NULL, request_key TEXT NOT NULL, body_hash TEXT NOT NULL, result_id INTEGER NOT NULL,
    PRIMARY KEY(project_id,lead_id,account_id,operation,request_key)
  )`);
  // Additive columns for installations created before contact capture and calling existed.
  for (const [table, column, definition] of [
    ['leads', 'contact_name', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'contact_role', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'city', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'employee_count', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'contact_email', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'contact_phone', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'company_email', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'company_phone', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'company_linkedin', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'address', "TEXT NOT NULL DEFAULT ''"],
    ['leads', 'contact_status', "TEXT NOT NULL DEFAULT '' CHECK(contact_status IN ('','FINDING','NOT_FOUND','NEEDS_AI'))"],
    ['leads', 'assigned_to', 'INTEGER REFERENCES accounts(id)'],
    ['leads', 'assigned_at', 'TEXT'],
  ] as const)
    if (
      !(
        db.prepare('SELECT * FROM pragma_table_info(?)').all(table) as Array<{ name: string }>
      ).some((info) => info.name === column)
    )
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
  installOutreachSchema(db);
  installWorkspaceSchema(db);
  installMailboxSchema(db);
  installResearchSchema(db);
  installQuickDecisionSchema(db);
  installCrmSchema(db);
  installHandoffSchema(db);
  installSalesSchema(db);
  installDealFieldsSchema(db);
  installActivitySchema(db);
  installIntelSchema(db);
  installEmailSchema(db);
  installVideoSchema(db);
  installAuditSchema(db);
  installCompanyImageSchema(db);
  installContactOutreachSchema(db);
  installFunnelTrackingSchema(db);
  installQualificationJobSchema(db);
  installServiceFitSchema(db);
  installRuleSuggestionsSchema(db);
  installBrandSchema(db);
  installMailboxesSchema(db);
  installInboxSchema(db);
  installListDataSchema(db);
  installDedupeSchema(db);
  installResearchSearchSchema(db);
  installFieldHistorySchema(db);
  installAiUsageSchema(db);
  installAiCostSchema(db, secrets);
  installWorkspaceProfileSchema(db);
  installExportSchema(db);
  installSignalsSchema(db);
  installSiteHealthSchema(db);
  installExtensionUsageSchema(db);
  installSignalPullsSchema(db);
  installAlertsSchema(db);
  installIcsSchema(db);
  installSuppressionSchema(db);
  installApiUsageSchema(db);
  installApolloIndexSchema(db);
    installAccountSchema(db, dataDir);
    installCampaignSchema(db);
    installContactRhythmSchema(db);
    installIntakeSchema(db);
    installWhatsAppSchema(db);
    if ((db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n > 0) {
      applyLaneChannelBackfill(db);
    }
    installDnaSchema(db);
    installDnaRefreshSchema(db);
    installStageSchema(db, dataDir);
    installScorecardSchema(db);
    installTasksSchema(db);
    installSavedViewsSchema(db);
    installProjectArchiveSchema(db);
    installProjectBrandingSchema(db);
    installAssistantSchema(db);
    installAssistantFeedbackSchema(db);
    installAnswersSchema(db);
    installAssignRulesSchema(db);
    installDuplicatesSchema(db);
    installWebsiteFormsSchema(db);
    installInboundEscalationSchema(db);
    installCalendarSchema(db);
    installSlackSchema(db);
    installLeadLibrarySchema(db);
    installExtensionStatusSchema(db);
    installTemplateLibrarySchema(db);
    installSendLaterSchema(db);
    installSequencePauseSchema(db);
    runStageMigration(db, dataDir);
    applyCameToUsBackfill(db);
    installOpportunitiesSchema(db);
    if (!db.prepare("SELECT 1 FROM meta WHERE key='initialized'").get())
      initialize(db, secrets, legacyPath);
    // Older imports retained the DNS root dot. Keep the recorded URL intact.
    if (!db.prepare("SELECT 1 FROM meta WHERE key='canonical_website_keys_v1'").get()) {
      db.transaction(() => {
        db.exec("UPDATE leads SET website_key=rtrim(website_key,'.') WHERE website_key LIKE '%.'");
        db.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES('canonical_website_keys_v1',?)").run(now());
      }).immediate();
    }
    preserveLegacyResearch(db, legacyPath);
    adoptWorkspaceMailbox(db);
    migrateToMailboxes(db, dataDir);
    backfillBounceMailboxes(db);
    backfillIncomingHandled(db);
    return { db, secrets };
  } catch (error) {
    if (db.open) db.close();
    throw error;
  }
}

const seedRubric: Rubric = {
  summary:
    'Qualify prospects for Sintertechnik ceramic bearings, hybrid bearings and ceramic components. Assess the specific legal entity and its engineering authority. Bearing traders that resell bearings can be valid channel partners; bearing manufacturers are competitors. Treat unknown facts as research gaps, never infer exclusions solely from names or legal suffixes.',
  criteria: [
    'Manufactures products or production equipment that use bearings, or is a technical bearing trader/reseller with a credible channel opportunity.',
    'Has engineering, R&D or mechanical specification authority at the entity being reviewed.',
    'Has a relevant corrosive, hygienic, high-temperature, high-speed, vacuum or cryogenic application.',
    'Fits the ideal addressable size of 20–2000 employees, with repeat-project or industry multiplier potential.',
  ],
  exclusions: [
    'Rule 1/2: Manufactures bearings as a primary product or is a subsidiary of a bearing competitor.',
    'Rule 3: Pure nontechnical wholesaler, retailer, mail-order, rental or trade-and-installation business. Technical bearing resellers are exempt.',
    'Rule 4/5: Utility, software, pure service, MRO-only or site operator without mechanical design authority.',
    'Rule 6/7: Global enterprise or regional sales branch without local specification authority; identify a plausible parent separately.',
    'Rule 8/9: EPC/integrator using only third-party equipment or small craft end-user without relevant design authority.',
  ],
  questions: [
    'Review the migrated rules and examples. Confirm territory and how to treat borderline cases before publishing.',
  ],
};

function initialize(db: DB, secrets: Secrets, legacyPath?: string) {
  const legacy =
    legacyPath && fs.existsSync(legacyPath)
      ? new Database(legacyPath, { readonly: true, fileMustExist: true })
      : null;
  try {
    db.transaction(() => {
      const created = now();
      if (!legacy) {
        db.prepare('INSERT INTO meta (key,value) VALUES (?,?)').run('initialized', created);
        return;
      }
      const projectId = Number(
        db
          .prepare(
            'INSERT INTO projects (name,description,website,rubric_json,created_at,updated_at) VALUES (?,?,?,?,?,?)',
          )
          .run(
            'Sintertechnik',
            'Precision ceramics, hybrid bearings and engineering-led prospect research.',
            'https://www.sintertechnik.com/',
            JSON.stringify(seedRubric),
            created,
            created,
          ).lastInsertRowid,
      );
      db.prepare('INSERT INTO meta (key,value) VALUES (?,?)').run(
        'starter_project_id',
        String(projectId),
      );
      const trainingPath = new URL('../docs/sintertechnik-training.md', import.meta.url);
      if (fs.existsSync(trainingPath)) {
        const training = fs.readFileSync(trainingPath, 'utf8');
        db.prepare(
          'INSERT INTO sources (project_id,kind,title,content,filename,sha256,created_at) VALUES (?,?,?,?,?,?,?)',
        ).run(
          projectId,
          'document',
          'Sintertechnik · qualification handbook',
          training,
          'sintertechnik-training.md',
          hash(training),
          created,
        );
      }
      let count = 0;
      if (
        legacy?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='companies'").get()
      ) {
        const insert = db.prepare(
          'INSERT INTO leads (project_id,name,name_key,website,website_key,country,industry,notes,legacy_id,legacy_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        );
        for (const row of legacy.prepare('SELECT * FROM companies').iterate() as Iterable<
          Record<string, unknown>
        >) {
          const name = String(row.company_name || 'Unnamed legacy lead');
          let website = String(row.website || '').trim();
          if (website && !/^https?:\/\//i.test(website)) website = 'https://' + website;
          try {
            const u = new URL(website);
            if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) website = '';
          } catch {
            website = '';
          }
          const notes = [
            ['Products', row.main_products],
            ['Business role', row.business_role],
            ['Company type', row.company_type],
            ['Employees', row.employee_count],
            ['Revenue EUR', row.revenue_eur],
            ['Corporate parent', row.corporate_parent],
            ['City', row.city],
          ]
            .filter(([, value]) => value !== null && value !== undefined && value !== '')
            .map(([label, value]) => label + ': ' + value)
            .join('\n')
            .slice(0, 10000);
          insert.run(
            projectId,
            name,
            nameKey(name),
            website,
            websiteKey(website),
            String(row.country || ''),
            String(row.industry || ''),
            notes,
            Number(row.id),
            JSON.stringify(row),
            String(row.created_at || created),
            created,
          );
          count++;
        }
      }
      if (
        legacy
          ?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_settings'")
          .get()
      ) {
        const old = Object.fromEntries(
          (
            legacy.prepare('SELECT setting_key,setting_value FROM app_settings').all() as Array<{
              setting_key: string;
              setting_value: string;
            }>
          ).map((r) => [r.setting_key, r.setting_value]),
        );
        const upsert = db.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)');
        for (const [oldKey, key] of Object.entries({
          'llm.provider_type': 'provider',
          'llm.model': 'model',
          'llm.base_url': 'base_url',
        })) {
          if (old[oldKey]) upsert.run(key, old[oldKey]);
        }
        if (old['llm.api_key']) {
          try {
            // These names belong to the previous system and must not be renamed: they identify
            // the key file and variable that actually exist next to the old database.
            const envKey = process.env.SINTERIQ_ENCRYPTION_KEY;
            const keyFile = path.join(path.dirname(legacyPath!), '.sinteriq-encryption-key');
            const rawKey =
              envKey || (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : '');
            const key = Buffer.from(rawKey, /^[a-f0-9]{64}$/i.test(rawKey) ? 'hex' : 'base64');
            upsert.run('api_key', secrets.encrypt(decryptWithKey(old['llm.api_key'], key)));
          } catch {
            audit(
              db,
              projectId,
              'Migration',
              'settings.key_not_migrated',
              'The old key could not be decrypted. Re-enter it in Settings; the original database is preserved.',
            );
          }
        }
      }
      audit(
        db,
        projectId,
        'Migration',
        'project.created',
        count +
          ' legacy leads imported. Previous decisions are retained as legacy context and require qualification against approved training.',
      );
      db.prepare('INSERT INTO meta (key,value) VALUES (?,?)').run('initialized', created);
    })();
  } finally {
    legacy?.close();
  }
}

const auditActorContext = new AsyncLocalStorage<number | null>();

/** Binds the authenticated account ID to all `audit()` calls within the current request/turn. */
export function runWithAuditActor<T>(accountId: number | null, fn: () => T): T {
  return auditActorContext.run(accountId, fn);
}

export function audit(
  db: DB,
  projectId: number | null,
  actor: string,
  action: string,
  detail: string,
  accountId?: number | null,
) {
  const resolvedAccountId =
    accountId !== undefined ? accountId : (auditActorContext.getStore() ?? null);
  db.prepare(
    'INSERT INTO audit_events (project_id,actor,action,detail,created_at,account_id) VALUES (?,?,?,?,?,?)',
  ).run(projectId, actor, action, detail, now(), resolvedAccountId);
}
