import type { CompanyContact, CompanyContactFlags } from './company-contact';
import type { FirstEmailRules } from './first-email-guards';
import type { Role } from './roles';

export type Decision = 'QUALIFIED' | 'NOT_A_TARGET' | 'NEEDS_REVIEW';
/**
 * A lead's qualification as the record holds it. Decision is what an AI run may return and
 * nothing else, so the model can never produce the one value below that only a person can:
 * DISQUALIFIED is somebody deciding by hand that this lead is not worth pursuing, as against
 * NOT_A_TARGET, which is the analysis saying so. Keeping them apart is the point — a list of
 * leads people rejected is a different list from one the rules rejected, and the two are
 * exported separately.
 */
export type LeadStatus = 'UNREVIEWED' | Decision | 'DISQUALIFIED';
/** Settled by a person: their decision is not something the next run quietly overwrites. */
export const decidedByHand = (status: LeadStatus) => status === 'DISQUALIFIED';
/** Outreach readiness derived from the server-computed fit score. */
export type NextStep = 'CALL_READY' | 'SEND_EMAIL' | 'REVIEW_WITH_CLIENT' | 'NONE';
export const nextStepBands = { call: 80, email: 70, review: 50 } as const;
export const qualifiedFloor = nextStepBands.email;

/** Apply today's bands when showing older results without rewriting a run or human decision. */
export function fitVerdict(decision: Decision, score: number | null): Decision;
export function fitVerdict(decision: LeadStatus, score: number | null): LeadStatus;
export function fitVerdict(decision: LeadStatus, score: number | null): LeadStatus {
  if (decision !== 'QUALIFIED' || score === null || score >= qualifiedFloor) return decision;
  return score >= nextStepBands.review ? 'NEEDS_REVIEW' : 'NOT_A_TARGET';
}
export function nextStepFor(decision: LeadStatus, score: number | null): NextStep {
  // A lead someone rejected by hand is not approached, whatever it scored.
  if (decision === 'DISQUALIFIED') return 'NONE';
  if (decision === 'NOT_A_TARGET' || decision === 'UNREVIEWED' || score === null) return 'NONE';
  // An unresolved decision is a review regardless of how well it scored.
  if (decision === 'NEEDS_REVIEW') return 'REVIEW_WITH_CLIENT';
  if (score >= nextStepBands.call) return 'CALL_READY';
  if (score >= nextStepBands.email) return 'SEND_EMAIL';
  if (score >= nextStepBands.review) return 'REVIEW_WITH_CLIENT';
  return 'NONE';
}
export interface User {
  id: number;
  username: string;
  name: string;
  role: Role;
}
export interface Assignee extends User {
  open_count: number;
}
export type AccountStatus = 'invited' | 'active' | 'revoked' | 'removed';
export interface Account extends User {
  email: string | null;
  status: AccountStatus;
  removed_at?: string;
  project_ids: number[];
  last_seen_at: string | null;
  link_pending: boolean;
  link_delivered: boolean | null;
}
export interface Rubric {
  summary: string;
  criteria: string[];
  required_criteria?: string[];
  exclusions: string[];
  questions: string[];
  /**
   * The services the project sells that a lead could be a fit for, each judged separately from
   * the fit score. Absent on rubrics saved before categories existed, which means none.
   */
  categories?: ServiceCategory[];
}
/** One offer a lead can be a fit for, such as "Website development", and what a good fit looks like. */
export interface ServiceCategory {
  name: string;
  description: string;
}
/** How well a lead fits one service: GOOD a clear evidenced need, POSSIBLE some signals, NONE neither. */
export type ServiceFitLevel = 'GOOD' | 'POSSIBLE' | 'NONE';
export interface ServiceFit {
  /** The category name exactly as the published training spells it. */
  category: string;
  fit: ServiceFitLevel;
  reason: string;
  source_ids: string[];
}
/** The categories a lead's current result rates GOOD or POSSIBLE, GOOD first (leads.service_fit). */
export type LeadServiceFit = Array<{ category: string; fit: Exclude<ServiceFitLevel, 'NONE'> }>;
/** Record details a qualification may find the company's own website stating differently. */
export const conflictFields = ['city', 'country', 'industry', 'employee_count'] as const;
export type ConflictField = (typeof conflictFields)[number];
/**
 * The company's own website states a different value for a detail than the lead record holds.
 * Reported with the sentence that states it. Research wins over imported data: when the record's
 * value was imported (or came with the original record), the website's value is written when the
 * run is saved (applied). A value a person typed is never replaced; it stays a visible conflict
 * until someone chooses "Use website value".
 */
export interface DetailConflict {
  field: ConflictField;
  /** The record's value when the run was made. */
  record_value: string;
  found_value: string;
  /** The sentence on the cited page that states found_value, checked against that page. */
  quote: string;
  /** The one website evidence item the quote was found in. */
  source_ids: string[];
  /** Written to the record when the run was saved (server/detail-conflicts.ts). */
  applied?: boolean;
}
/** A qualification criteria document a project can add to its library (server/criteria-templates.ts). */
export interface CriteriaTemplate {
  id: string;
  title: string;
  summary: string;
}
export interface Project extends FirstEmailRules {
  /** Count opens of mail outside a sequence. A sequence keeps its own choice. */
  market_countries?: string[];
  track_email_opens: boolean;
  track_email_clicks: boolean;
  uses_agy?: boolean;
  brand_colour: string | null;
  has_logo: boolean;
  logo_version: string;
  show_stripe: boolean;
  weak_site_opportunity: boolean;
  id: number;
  name: string;
  description: string;
  website: string;
  revision: number;
  trained_revision: number | null;
  active_version: number | null;
  rubric: Rubric;
  lead_count: number;
  qualified_count: number;
  review_count: number;
  sales_new_count?: number;
  inbox_waiting_count?: number;
  calls_due_count?: number;
  source_count: number;
  member_count: number;
  pending_feedback_count: number;
  is_starter: boolean;
  preserved_lead_count: number;
  preserved_contact_count: number;
  preserved_activity_count: number;
  archived_at?: string | null;
  archived_by?: string;
  created_at: string;
  updated_at: string;
}
export interface Source {
  id: number;
  project_id: number;
  title: string;
  kind: 'document' | 'website' | 'note';
  url: string;
  content: string;
  filename: string;
  sha256: string;
  created_at: string;
}
export interface TrainingSnapshot {
  project: { name: string; description: string; website: string };
  rubric: Rubric;
  sources: Source[];
  /** Reviewer corrections folded in when this version was published. */
  feedback?: Array<{
    lead_name: string;
    verdict: 'CORRECT' | 'INCORRECT';
    expected_decision: Decision | null;
    notes: string;
  }>;
}
export interface CriterionResult {
  trigger_quote?: string;
  criterion: string;
  outcome: 'MATCH' | 'NO_MATCH' | 'UNKNOWN';
  evidence: string;
  source_ids: string[];
}
/**
 * Business contact published on the company's own website, plus the approach the
 * researcher should take. Personal data here is deletable from the lead detail view.
 */
export interface Outreach {
  contact_name: string;
  contact_role: string;
  contact_source_ids: string[];
  why_qualified: string;
  call_script: string;
}
export interface Qualification {
  decision: Decision;
  score: number;
  confidence: number;
  summary: string;
  criteria: CriterionResult[];
  exclusions: CriterionResult[];
  gaps: string[];
  next_steps: string[];
  outreach: Outreach;
  /**
   * Why the lead needs review: a research or verification problem, one sentence each. Missing
   * information is never one. Runs saved before blockers existed do not have the field.
   */
  blockers?: string[];
  /**
   * What the project's offering could do for this company, kept only with a retrieved source or
   * the team's own list data.
   */
  opportunity?: { summary: string; source_ids: string[] };
  /**
   * One entry per service category in the published training, in its order. GOOD and POSSIBLE
   * need a retrieved source or the team's own list data. Runs saved before categories existed do
   * not have the field.
   */
  service_fit?: ServiceFit[];
  /** Details the company's own website states differently from the record, one per field. */
  conflicts?: DetailConflict[];
  /** The research pass that ran (or was reused) before this evaluation. */
  research?: import('./research').QualificationResearch;
  /** The company pages read as evidence for this run, with their category (server/crawl.ts). */
  pages_read?: import('./research').PageRead[];
}
export interface Evidence {
  id: string;
  title: string;
  url: string;
  content: string;
  captured_at: string;
  /**
   * website: fetched from the web. lead_record: the record as entered, which proves nothing.
   * provided_list: the columns the team imported with its lead list (an event, a funding round),
   * citable for exactly those facts but never checked on the web.
   * job_posting: an accepted buying signal, citable for the need its text states.
   * site_health: server-observed website conditions, citable for the website opportunity.
   */
  kind: 'website' | 'lead_record' | 'provided_list' | 'job_posting' | 'site_health' | 'dna_capture';
}
export interface Run {
  id: number;
  lead_id: number;
  project_id: number;
  training_version: number;
  lead_revision: number;
  result: Qualification;
  evidence: Evidence[];
  provider: string;
  model: string;
  created_at: string;
  created_by: string;
}
export interface Review {
  id: number;
  run_id: number;
  decision: Decision;
  notes: string;
  created_by: string;
  created_at: string;
}
export type AuditReading = {
  model: string;
  site_v: 'own' | 'related' | 'other' | 'hacked' | 'parked' | 'unreadable' | 'unclear';
  site_quote: string;
  country_v: 'yes' | 'no' | 'unclear';
  country_quote: string;
  why: string;
};

export interface Lead extends CompanyContact, Partial<CompanyContactFlags> {
  /** Available on company detail only. */
  company_check?: {
    checked: boolean;
    reason: string;
    checked_at: string | null;
    checked_by: string | null;
    method: 'reader' | 'person' | null;
    readings?: AuditReading[];
    dna_run_id: number | null;
    recipients: string[];
    evidence: { field: string; url: string; quote: string; date: string }[];
  };
  entered_at?: string;
  id: number;
  project_id: number;
  name: string;
  website: string;
  country: string;
  industry: string;
  notes: string;
  revision: number;
  status: LeadStatus;
  score: number | null;
  confidence: number | null;
  latest_run_id: number | null;
  training_version: number | null;
  qualified_revision: number | null;
  contact_name: string;
  contact_role: string;
  contact_email: string;
  contact_phone: string;
  contact_reason?: string | null;
  contact_status: '' | 'FINDING' | 'NOT_FOUND' | 'NEEDS_AI';
  /** True while the stage locks both personal and company contact details. */
  contact_locked?: boolean;
  has_contact_email?: boolean;
  has_contact_phone?: boolean;
  city: string;
  employee_count: string;
  /** Researcher responsible for calling this lead, set by assignment. */
  assigned_to: number | null;
  assigned_at: string | null;
  assigned_to_name?: string | null;
  created_by?: number | null;
  created_via?: 'manual' | 'import' | 'extension' | 'discovery' | 'inquiry' | 'campaign' | null;
  intake_channel?: 'database' | 'inquiry' | 'campaign' | '';
  intake_detail?: string;
  /** Earliest inbound inquiry / campaign submission timestamp (NULL = found by us). */
  came_to_us_at?: string | null;
  /** Latest timestamp a duplicate form or website-form submission matched this company. */
  contacted_again_at?: string | null;
  /** True when this company wrote again via a form or website form after already existing. */
  contacted_again?: boolean;
  /** Most recent intake record summary for list rows (optional). */
  latest_intake?: import('./intake').LeadIntakeSummary | null;
  campaign_id?: number | null;
  lane?: string | null;
  channel?: string | null;
  call_count?: number;
  next_step: NextStep;
  /** Plain-text commercial next step for the company (before and after hand-off, max 200 chars). */
  sales_next_step?: string;
  /** ISO timestamp of when sales_next_step was last changed. */
  sales_next_step_at?: string | null;
  stale: boolean;
  reviewed: boolean;
  /** True when a post-Qualified company's latest run after retraining differs from its Qualified-time decision. */
  result_changed_after_retraining?: boolean;
  /** The services the latest result rates GOOD or POSSIBLE; superseded with it when stale. */
  service_fit?: LeadServiceFit;
  /** The chosen or fixed brand id (NULL until chosen or first email). */
  brand_id?: number | null;
  /** Set once at the first email attempt; once set, the company's brand cannot change. */
  brand_fixed_at?: string | null;
  /** Server-computed brand in use, suggestion and per-brand scores (shared/brands.ts). */
  brand?: import('./brands').LeadBrandInfo;
  /** Workspace qualifying score threshold (settings.qualify_threshold, default 70). */
  qualify_threshold?: number;
  country_checked_at?: string | null;
  market_score_exception?: number;
  outreach_hold?: 'NEEDS_REVIEW' | 'NOT_A_TARGET' | null;
  potential_partner?: boolean;
  /**
   * The imported list's other columns (shared/lead-import.ts ListData), label → value. Written
   * only by an import, never by the lead form; empty when the list had none.
   */
  list_data?: Record<string, string>;
  /** The latest fast decision (Jev), for the list badge and filter (shared/quick-decision.ts). */
  quick?: import('./quick-decision').QuickSummary | null;
  /** The latest fast decision in full, on the lead page. */
  quick_decision?: import('./quick-decision').QuickDecision | null;
  created_at: string;
  updated_at: string;
  legacy_json?: string;
  preserved_records?: PreservedRecord[];
  runs?: Run[];
  reviews?: Review[];
  feedback?: LeadFeedback[];
  calls?: CallLog[];
  /** The company's current stage and append-only history (shared/stages.ts); never part of qualification. */
  stage?: import('./stages').Stage;
  stage_changes?: import('./stages').StageChange[];
  /** Aliases of stage and stage_changes kept for one release (shared/crm.ts). */
  pipeline_status?: import('./crm').PipelineStatus;
  pipeline_changes?: import('./crm').PipelineChange[];
  comments?: import('./crm').LeadComment[];
  /** Sales hand-off record (shared/handoff.ts), present on lead detail (null if not given). */
  handoff?: import('./handoff').SalesHandoff | null;
  /** True on lead list rows when the company already has a Sales hand-off record. */
  has_handoff?: boolean;
  /** Sales leads summary (task 1.9), optional until Sales leads merges. */
  sales?: import('./flow').FlowSales | null;
  scheduled_call?: Pick<import('./sales').SalesCall, 'scheduled_at' | 'caller_name'>;
  emails?: EmailMessage[];
  is_first_email?: boolean;
  /** Due contact-plan channel on Contacted company detail. Null means no action is due. */
  follow_up_due?: import('./contact-rhythm').ContactRhythmChannel | null;
  outreach_status?: string;
  campaigns?: Array<
    import('./funnels').Enrollment & {
      funnel_name: string;
      funnel_status: string;
      step_count: number;
    }
  >;
  outreach_events?: Array<{
    id: number;
    outcome: string;
    notes: string;
    created_at: string;
    created_by: string;
  }>;
  /** Archived leads are hidden from the default lists and can be restored; nothing is deleted. */
  archived_at?: string | null;
  archived_reason?: string;
  archived_by?: string;
}
export type CallOutcome =
  | 'CONNECTED'
  | 'NO_ANSWER'
  | 'CALLBACK'
  | 'NOT_INTERESTED'
  | 'WRONG_CONTACT'
  | 'MEETING_BOOKED'
  // Added for the Calls page; the order and labels live in shared/calls.ts.
  | 'INTERESTED'
  | 'FOLLOW_UP';
/** A logged call attempt against an assigned lead. Append-only. */
export interface CallLog {
  id: number;
  project_id: number;
  lead_id: number;
  outcome: CallOutcome;
  notes: string;
  /** YYYY-MM-DD for a call-back or follow-up; null otherwise and on older entries. */
  next_action_at?: string | null;
  created_by: string;
  created_at: string;
}
/**
 * A researcher's verdict on an AI qualification. Published training versions fold
 * outstanding feedback into the snapshot so later runs learn from corrections.
 */
export interface LeadFeedback {
  id: number;
  project_id: number;
  lead_id: number;
  lead_name: string;
  run_id: number | null;
  verdict: 'CORRECT' | 'INCORRECT';
  expected_decision: Decision | null;
  notes: string;
  applied_version: number | null;
  created_by: string;
  created_at: string;
}
export interface PreservedRecord {
  id: number;
  project_id: number;
  lead_id: number | null;
  kind: 'contacts' | 'activities' | 'notes' | 'research_history';
  legacy_id: number;
  data: Record<string, unknown>;
  imported_at: string;
}
/**
 * The lead-list filters, in the order they are offered. One list, because the server enum, the
 * client options and the filter state drifted apart as bands and assignment were added.
 * NEEDS_RESEARCH and NO_WEBSITE describe a gap in the record rather than a qualification state.
 */
export const leadStatusFilters = [
  'ALL',
  'REVIEW_QUEUE',
  'RESEARCH_QUEUE',
  'UNREVIEWED',
  'QUALIFIED',
  'CALL_READY',
  'SEND_EMAIL',
  'REVIEW_WITH_CLIENT',
  'ASSIGNED',
  'UNASSIGNED',
  'NEEDS_REVIEW',
  'NOT_A_TARGET',
  'POTENTIAL_PARTNER',
  'DISQUALIFIED',
  'STALE',
  'NEEDS_RESEARCH',
  'NO_WEBSITE',
] as const;
export type LeadStatusFilter = (typeof leadStatusFilters)[number];

/** A field a research pass may fill in from the company's own website. */
export type ResearchableField =
  | 'name'
  | 'website'
  | 'industry'
  | 'country'
  | 'city'
  | 'employee_count'
  | 'contact_name'
  | 'contact_role'
  | 'contact_email'
  | 'contact_phone';
export interface FieldProposal {
  field: ResearchableField;
  value: string;
  /** The sentence from the page that supports the value. Checked against the page itself. */
  evidence: string;
  source_url: string;
}
export interface ResearchOutcome {
  website: string;
  discovered: boolean;
  /** Candidate domains that were fetched and checked, so a repeat run is not a mystery. */
  tried: string[];
  proposals: FieldProposal[];
  /** Values the model offered that were not recorded, with the reason. */
  refused: Array<{ field: ResearchableField; value: string; reason: string }>;
  notes: string[];
  applied?: ResearchableField[];
  /** People the company's own pages name, each kept only with a sentence that names them. */
  contacts?: import('./research').ContactFinding[];
  contacts_added?: number;
  /** Sentences from the site that bear on the qualification rules. */
  facts?: import('./research').ResearchFact[];
  /** Sentences from the site that show an opportunity for the project's offering. */
  opportunities?: import('./research').ResearchFact[];
  /** The company pages that were read. */
  pages?: string[];
  /** The same pages with the category each was read as (server/crawl.ts). */
  pages_read?: import('./research').PageRead[];
  /** Web searches run for this pass, with the addresses they returned (server/web-search.ts). */
  searches?: import('./research').SearchRecord[];
  /** The record named a person, so research looked for their employer. */
  person_record?: boolean;
}
/** One project's mailbox. The password is never returned to the browser. */
export interface EmailSettings {
  /** A mailbox belongs to exactly one project. */
  project_id: number;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  from_name: string;
  from_email: string;
  reply_to: string;
  copy_to?: string;
  signature: string;
  booking_link?: string;
  outreach_proof?: string;
  configured: boolean;
  has_password: boolean;
  warning?: string;
}
export type TemplateCategory = 'outreach' | 'follow_up' | 'meeting' | 'transactional';
/** The closed set of blocks the editor may produce and the renderer vouches for. */
export type EmailBlock =
  | { type: 'heading'; text: string; level: 'h1' | 'h2'; align: 'left' | 'center' }
  | { type: 'text'; text: string; align: 'left' | 'center' }
  | { type: 'button'; label: string; url: string; align: 'left' | 'center' }
  | { type: 'image'; url: string; alt: string; width: number }
  | { type: 'divider' }
  | { type: 'spacer'; size: 'small' | 'medium' | 'large' }
  | { type: 'quote'; text: string; cite: string };
export interface EmailTemplate {
  revision?: number;
  custom?: boolean;
  id: string;
  name: string;
  category: TemplateCategory;
  description: string;
  subject: string;
  preview_text: string;
  blocks: EmailBlock[];
  /** The body as the rich-text editor opens it (converted from blocks when needed). */
  html?: string;
}
/** One outbound email, logged whether it was accepted or refused. */
export interface EmailMessage {
  id: number;
  project_id: number;
  lead_id: number;
  to_email: string;
  subject: string;
  body: string;
  status: 'SENT' | 'FAILED';
  error: string;
  created_by: string;
  created_at: string;
  /** What happened after sending. Only for accepted mail, in a company's own history. */
  engagement?: import('./email-engagement').EmailEngagement;
}
/** Settings → Fast decisions (server/jev.ts). The key itself is never sent to the browser. */
export interface JevSettings {
  has_key: boolean;
  key_preview: string;
  /** saved here, OPENROUTER_API_KEY on the server, a saved OpenRouter chat key, or none. */
  source: 'saved' | 'environment' | 'chat' | 'none';
  model: string;
  status: { ok: boolean; message: string; latency_ms: number | null; checked_at: string } | null;
}
export interface Settings {
  provider: 'gemini' | 'openai_compatible';
  /** Which provider (shared/ai-providers.ts). */
  preset: import('./ai-providers').ProviderPreset;
  /** The last connection check of exactly this configuration, if there was one. */
  status: import('./ai-providers').ConnectionStatus | null;
  model: string;
  base_url: string;
  has_api_key: boolean;
  api_key_preview: string;
  source: string;
}
/** The workspace sender for sign-up and password links. The password is never returned. */
export interface SystemEmailSettings {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  from_email: string;
  from_name: string;
  password_set: boolean;
  last_error: string;
  configured: boolean;
}

export interface SignupDomain {
  domain: string;
  added_by: string;
  added_at: string;
}
