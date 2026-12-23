import type { FirstEmailProblem } from './first-email-guards';
import type { EmailBlock, TemplateCategory } from './types';

export const templatePurposes = ['first_email', 'follow_up', 'reply', 'meeting'] as const;
export type TemplatePurpose = (typeof templatePurposes)[number];

export const templatePurposeLabels: Record<TemplatePurpose, string> = {
  first_email: 'First email',
  follow_up: 'Follow-up',
  reply: 'Reply',
  meeting: 'Meeting',
};

export const templateStatuses = ['DRAFT', 'APPROVED', 'RETIRED'] as const;
export type TemplateStatus = (typeof templateStatuses)[number];

export const templateStatusLabels: Record<TemplateStatus, string> = {
  DRAFT: 'Draft',
  APPROVED: 'Approved',
  RETIRED: 'Retired',
};

export const templateAvailabilities = ['me', 'project'] as const;
export type TemplateAvailability = (typeof templateAvailabilities)[number];

export const templateAvailabilityLabels: Record<TemplateAvailability, string> = {
  me: 'Only me',
  project: 'Whole project',
};

export function categoryToPurpose(category: string): TemplatePurpose {
  if (category === 'follow_up') return 'follow_up';
  if (category === 'meeting') return 'meeting';
  if (category === 'transactional') return 'reply';
  return 'first_email';
}

export function purposeToCategory(purpose: TemplatePurpose): TemplateCategory {
  if (purpose === 'follow_up') return 'follow_up';
  if (purpose === 'meeting') return 'meeting';
  if (purpose === 'reply') return 'transactional';
  return 'outreach';
}

export interface LibraryTemplate {
  id: number;
  project_id: number;
  name: string;
  category: TemplateCategory;
  purpose: TemplatePurpose;
  brand_id: number | null;
  brand_name: string;
  service: string;
  /** What AI should do with this template for each company. Empty when it is used as written. */
  ai_prompt: string;
  description: string;
  subject: string;
  preview_text: string;
  html: string;
  blocks: EmailBlock[];
  owner_id: number | null;
  owner_name: string;
  status: TemplateStatus;
  revision: number;
  availability: TemplateAvailability;
  approved_by: string;
  approved_at: string | null;
  retired_by: string;
  retired_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  /** First-email problems evaluated against the template content itself (merge tags allowed). */
  first_email_problems?: FirstEmailProblem[];
  first_email_blocked?: boolean;
}

export interface TemplateRevision {
  id: number;
  project_id: number;
  template_id: number;
  revision: number;
  name: string;
  brand_id: number | null;
  brand_name: string;
  purpose: TemplatePurpose;
  service: string;
  ai_prompt: string;
  subject: string;
  preview_text: string;
  html: string;
  status: TemplateStatus;
  availability: TemplateAvailability;
  saved_by_id: number | null;
  saved_by: string;
  saved_at: string;
}

export interface TemplatePreviewResult {
  template_id: number | null;
  revision: number | null;
  lead_id: number;
  lead_name: string;
  subject: string;
  html: string;
  text: string;
  missing_merge_fields: string[];
  word_count: number;
  is_first_email: boolean;
  first_email_blocked: boolean;
  first_email_problems: FirstEmailProblem[];
  contact_locked: boolean;
}

export interface EmailSnippet {
  id: number;
  project_id: number;
  shortcut: string;
  title: string;
  body: string;
  owner_id: number;
  owner_name: string;
  availability: TemplateAvailability;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export const SNIPPET_SHORTCUT_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
