export interface CompanyVideoRecord {
  id: number;
  status: 'SCRIPT' | 'READY' | 'SENT';
  script: { at: string; text: string }[];
  script_source: 'AI' | 'PERSON' | 'TEMPLATE';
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
  reason: string;
  hosts: string[];
}
export interface VideoPrefill {
  to: string;
  subject: string;
  html: string;
  video_id: number;
}
