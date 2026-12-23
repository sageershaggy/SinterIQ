import type { CompanyBrandView } from './company-brand';

export interface CompanyVideoRecord {
  id: number;
  status: 'SCRIPT' | 'READY' | 'SENT';
  script: { at: string; text: string }[];
  script_source: 'AI' | 'PERSON' | 'TEMPLATE';
  /** Null for legacy videos, zero for the built-in rules. */
  rules_version: number | null;
  video_url: string;
  video_host: string;
  updated_at: string;
  sent_at: string | null;
  sent_message_id: number | null;
  pending: boolean;
}
export interface CompanyVideoResponse {
  video: CompanyVideoRecord | null;
  eligible: boolean;
  can_manage?: boolean;
  reason: string;
  hosts: string[];
  /** The company's own look, for whoever makes the video. */
  brand?: CompanyBrandView | null;
}
export interface VideoPrefill {
  to: string;
  subject: string;
  html: string;
  video_id: number;
}
