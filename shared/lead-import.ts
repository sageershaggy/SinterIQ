import type { CompanyContact } from './company-contact';
/**
 * The import dialog's contract with the server (server/lead-import.ts). A file is read and
 * checked without saving anything, its rows can be quick-screened against the published
 * training in small batches, and only the rows the person then chooses are imported.
 */

/**
 * Rows per quick-screen request. Small enough to stay one cheap AI call and for Stop to take
 * effect within seconds; a 600-row file is 15 requests.
 */
export const screenBatchSize = 40;

/** The reason given for a row the screen did not answer. */
export const notScreened = 'Not screened';

/**
 * The columns of an uploaded list that are not lead fields — an event, a booth, a funding round —
 * as label → value. Kept with the lead as the team's own data, never checked on the web, and
 * cleaned of personal details on the server whichever route it arrives through.
 */
export type ListData = Record<string, string>;

/** An additional decision-maker grouped under the same company from a multi-contact CSV (e.g. Apollo). */
export interface ImportedContact {
  name: string;
  role: string;
  email: string;
  phone: string;
  profile_url: string;
}

/** One company as the importer validated it: the fields the lead form saves, and the list data. */
export interface ImportLead extends Partial<CompanyContact> {
  name: string;
  website: string;
  country: string;
  city: string;
  industry: string;
  employee_count: string;
  contact_name: string;
  contact_role: string;
  contact_email: string;
  contact_phone: string;
  /** Optional profile URL (e.g. Person Linkedin Url from Apollo); stored in lead_contacts. */
  contact_linkedin?: string;
  notes: string;
  /** Import only: the lead form never sends it, so an edit can never wipe it. */
  list_data?: ListData;
  /** Additional people at the same company grouped from repeated rows in the same file. */
  extra_contacts?: ImportedContact[];
}
/** A row that cannot be imported, or that imports with something dropped. */
export interface ImportProblem {
  /** Line in the file; the header is line 1. */
  row: number;
  name: string;
  reason: string;
}
export type MissingContactField = 'contact_name' | 'contact_email' | 'contact_phone';
export interface PreviewRow {
  /** Line in the file; the header is line 1. */
  row: number;
  lead: ImportLead;
  derived_name?: true;
  /** The row as it was in the file, in the order of ImportPreview.columns. */
  cells: string[];
  /** Contact details blank in this row; informational, rows are still importable. */
  missing: MissingContactField[];
  /** The lead already in this project that the import would match this row to. */
  duplicate: ExistingLead | null;
  /** Names of other projects the viewer can access that also hold this website domain. */
  other_projects?: string[];
  /**
   * The file line of an earlier row in this same file that is the same company (same name or
   * website domain, matched as the import matches leads), or null. Such a row is counted once:
   * it is never screened and never imported a second time, so adding the same leads to a file
   * again does not change the counts.
   */
  repeat_of?: number | null;
}
/**
 * A lead already in the project, with where it stands now. An import never creates a second lead
 * for it and never changes its status, score or run, so the preview shows what is kept.
 */
export interface ExistingLead {
  id: number;
  name: string;
  status?: 'UNREVIEWED' | 'QUALIFIED' | 'NOT_A_TARGET' | 'NEEDS_REVIEW';
  score?: number | null;
  /** Its result predates the current training or record (shown "out of date", never hidden). */
  stale?: boolean;
  archived?: boolean;
  /** Current stage of the existing company (shared/stages.ts). */
  stage?: import('./stages').Stage;
  /** Account ID of the current owner, included when the existing lead is assigned. */
  assigned_to?: number;
}
export interface ImportPreview {
  /** Data rows read from the file (after any pre-import filter/slice). */
  total: number;
  /** Total data rows in the uploaded file/sheet before filtering or slicing. */
  total_in_file?: number;
  /** Rows matching the active pre-import filters before the 5,000-row batch cap. */
  matched_count?: number;
  /** True when matched_count exceeded the 5,000-row batch cap and was sliced. */
  truncated?: boolean;
  /** Worksheet names when the uploaded file is a multi-sheet .xlsx workbook. */
  sheets?: string[];
  /** Active worksheet name for .xlsx uploads. */
  active_sheet?: string;
  /** Distinct contacts grouped onto primary rows from repeated company rows. */
  grouped_contacts?: number;
  /** The file's columns, as the importer reads them. */
  columns: string[];
  /** Every row that can be imported, in file order. */
  rows: PreviewRow[];
  /** Counts of new (non-duplicate, non-repeat) rows missing an email or phone number. */
  missing_counts: { contact_email: number; contact_phone: number };
  /** Distinct existing leads matched by this file that are already owned by someone else. */
  owned_by_others: number;
  problems: ImportProblem[];
  warnings: ImportProblem[];
  /** Whether the quick screen can run for this project now, and if not, why not. */
  screening: { available: boolean; reason: string };
}
export type ScreenOutcome = 'PASS' | 'REJECT' | 'UNCLEAR';
export interface ScreenVerdict {
  /** Position of the row in the screen request. */
  index: number;
  /** DUPLICATE: the row matches a lead already in the project and was never sent to the AI. */
  verdict: ScreenOutcome | 'DUPLICATE';
  reason: string;
  /** The approved criterion or exclusion the verdict relies on, word for word; '' when none. */
  rule: string;
  duplicate?: { id: number; name: string };
  /**
   * True when this exact row was screened before against the same published training and its
   * verdict was reused (server/screen-cache.ts) rather than asked again.
   */
  reused?: boolean;
}
export interface ImportRowsResult {
  total: number;
  created: number;
  updated: number;
  skipped: number;
  /** Names of the companies already in the project that were left unchanged. */
  duplicates: string[];
  /** The new leads, so the detailed qualification can be started on exactly these. */
  created_ids: number[];
  /** Per-person counts of companies assigned during this import. */
  assigned_by_person?: Array<{ account_id: number; name: string; count: number }>;
  /** Decision-makers saved into lead_contacts from multi-contact / LinkedIn rows. */
  contacts_added?: number;
  warned: number;
  warnings: ImportProblem[];
}
