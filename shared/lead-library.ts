export interface LibrarySummary {
  files: number;
  total_rows: number;
  services: { service: string; rows: number; countries: number }[];
  warnings: string[];
}

export interface LibrarySettings {
  contact_sites_per_hour: number;
  connected: boolean;
  service_account_email: string;
  drive_folder_id: string;
  connected_at: string | null;
  connected_by: string;
  last_refresh_at: string | null;
  last_error: string;
  summary: LibrarySummary;
}

export type LibraryContactOption = 'with' | 'website_only' | 'both';
export type LibraryPriority = 'A' | 'B' | 'C';
export type LibraryQualityLevel = 1 | 2 | 3 | 4 | 5;
export type LibraryAssignChoice = 'even' | number | null;

export const LIBRARY_MAX_TARGET = 5000;
export const LIBRARY_DEFAULT_TARGET = 1000;
export const LIBRARY_DEFAULT_QUALITY: readonly LibraryQualityLevel[] = [1, 2, 3, 4];
export const LIBRARY_DEFAULT_PRIORITY: readonly LibraryPriority[] = ['A', 'B', 'C'];

export const LIBRARY_QUALITY_OPTIONS: ReadonlyArray<{
  level: LibraryQualityLevel;
  label: string;
}> = [
  { level: 1, label: '1 — Decision maker, email matches website, has phone' },
  { level: 2, label: '2 — Decision maker or email matches website' },
  { level: 3, label: '3 — Business email or direct phone' },
  { level: 4, label: '4 — Generic company email or phone' },
  { level: 5, label: '5 — Personal email or phone only' },
];

export const LIBRARY_PRIORITY_OPTIONS: ReadonlyArray<{
  value: LibraryPriority;
  label: string;
}> = [
  { value: 'A', label: 'A — Highest priority' },
  { value: 'B', label: 'B — Medium priority' },
  { value: 'C', label: 'C — Lower priority' },
];

export interface LibraryCatalogCountry {
  country: string;
  rows: number;
  with: number;
  website_only: number;
  counts: Record<string, number>;
}

export interface LibraryCatalogService {
  service: string;
  countries: LibraryCatalogCountry[];
}

export interface LibraryCatalog {
  services: LibraryCatalogService[];
  daily_cap: number | null;
  remaining: number | null;
  // Companies one project already took from the library, when a project is asked for.
  taken?: { service: string; country: string; count: number }[];
}

export interface LibraryFindRequest {
  service: string;
  countries: string[];
  contact: LibraryContactOption;
  quality: LibraryQualityLevel[];
  priority: LibraryPriority[];
  text: {
    city: string;
    industry: string;
  };
  target: number;
  lane?: string | null;
  channel?: string | null;
  assign_to?: number | null;
  assign_mode?: 'even';
  include_overlaps: boolean;
}

export interface LibraryAddRequest {
  include_overlaps: boolean;
  overlap_exceptions?: string[];
}

export type LibraryJobStatus =
  | 'FINDING'
  | 'READY'
  | 'ADDING'
  | 'DONE'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface LibraryPreviewRow {
  name: string;
  country: string;
  city: string;
  industry: string;
  quality: number;
  priority: string;
  contact_title: string;
}

export interface LibraryOverlapProjectCount {
  id: number;
  name: string;
  count: number;
}

export interface LibraryOverlapMatch {
  project: string;
  stages: string[];
  won: boolean;
  active_sales: boolean;
  opted_out: boolean;
}

export interface LibraryOverlapDetail {
  seq: number;
  company_id?: string;
  name: string;
  projects: LibraryOverlapMatch[];
  restricted: boolean;
}

export interface LibraryQualificationEstimate {
  count: number;
  model: string;
  cost_usd: number | null;
}

export interface LibraryJob {
  id: number;
  started_by: number;
  status: LibraryJobStatus;
  target: number;
  include_overlaps: boolean;
  files_read: number;
  scanned: number;
  matched: number;
  already_in_project: number;
  deleted_before: number;
  in_other_projects: number;
  blocked_contacts: number;
  added: number;
  skipped: number;
  ambiguous: number;
  failed: number;
  fresh: number;
  overlaps: number;
  last_error: string | null;
  started_at: string;
  updated_at: string;
  ready_at: string | null;
  finished_at: string | null;
  quality?: Record<string, number>;
  eligible?: number;
  preview?: LibraryPreviewRow[];
  overlap?: {
    projects: LibraryOverlapProjectCount[];
    hidden: number;
    details: LibraryOverlapDetail[];
  };
  qualification_estimate?: LibraryQualificationEstimate | null;
}
