import { companyContactFields, type CompanyContact, type CompanyContactFlags } from './company-contact';
import type { Stage } from './stages';
import type { LeadStatus } from './types';

export const duplicateReasons = [
  'same_website_domain',
  'same_name',
  'similar_name',
  'same_email_domain',
  'same_phone',
] as const;

export type DuplicateReason = (typeof duplicateReasons)[number];

export const duplicateReasonLabels: Record<DuplicateReason, string> = {
  same_website_domain: 'Same website domain',
  same_name: 'Same normalised name',
  similar_name: 'Similar name',
  same_email_domain: 'Same business email domain',
  same_phone: 'Same phone',
};

export interface CrossProjectMatch {
  id: number;
  name: string;
}

export interface DuplicateLeadSummary extends CompanyContact, CompanyContactFlags {
  id: number;
  name: string;
  website: string;
  country: string;
  city: string;
  industry: string;
  stage: Stage;
  status: LeadStatus;
  score: number | null;
  assigned_to: number | null;
  assigned_to_name: string | null;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  contact_locked: boolean;
  has_contact_email: boolean;
  has_contact_phone: boolean;
  created_at: string;
  other_projects: CrossProjectMatch[];
}

export interface DuplicatePair {
  lead_a: DuplicateLeadSummary;
  lead_b: DuplicateLeadSummary;
  reason: DuplicateReason;
  reason_label: string;
  reasons: DuplicateReason[];
  detail: string;
  similarity: number | null;
  newest_at: string;
  decision: 'LATER' | null;
}

export interface DuplicatesResponse {
  pairs: DuplicatePair[];
  later_count: number;
}

export const mergeableFields = [
  'name',
  'website',
  'country',
  'city',
  'industry',
  'employee_count',
  'contact_name',
  'contact_role',
  'contact_email',
  'contact_phone',
  ...companyContactFields,
  'notes',
  'lane',
  'channel',
  'brand_id',
  'assigned_to',
] as const;

export type MergeableField = (typeof mergeableFields)[number];

export interface MergeFieldChoice {
  field: MergeableField;
  label: string;
  keep_value: string;
  drop_value: string;
  keep_display: string;
  drop_display: string;
  conflict: boolean;
  locked: boolean;
  fixed_on_drop: boolean;
  fixed_on_keep: boolean;
  default_choice: 'keep' | 'drop';
}

export interface MergeMoveCounts {
  contacts: number;
  emails: number;
  incoming_messages: number;
  calls: number;
  comments: number;
  research: number;
  dna_sources: number;
  stage_history: number;
  handoff: boolean;
  handoff_conflict: boolean;
  deal: boolean;
  deal_conflict: boolean;
  tasks: number;
  sequence_tasks: number;
  intake: number;
  submissions: number;
}

export interface MergePreview {
  preview_version: string;
  deleted_intro_services: string[];
  supersede_drop_video: boolean;
  keep: DuplicateLeadSummary;
  drop: DuplicateLeadSummary;
  fields: MergeFieldChoice[];
  moves: MergeMoveCounts;
}

export interface MergeResult {
  kept_id: number;
  dropped_id: number;
  moved: MergeMoveCounts;
  changed_fields: string[];
}
