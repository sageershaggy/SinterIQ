export const whatsappSources = [
  'THEY_MESSAGED_FIRST',
  'EMAIL_REPLY',
  'CALL',
  'WEB_FORM',
  'MEETING',
  'OTHER',
] as const;

export type WhatsAppConsentSource = (typeof whatsappSources)[number];

export const whatsappSourceLabels: Record<WhatsAppConsentSource, string> = {
  THEY_MESSAGED_FIRST: 'They messaged us first',
  EMAIL_REPLY: 'They agreed in an email reply',
  CALL: 'They agreed on a call',
  WEB_FORM: 'Web form',
  MEETING: 'At a meeting',
  OTHER: 'Other',
};

export const whatsappSourceChipLabels: Record<WhatsAppConsentSource, string> = {
  THEY_MESSAGED_FIRST: 'they messaged first',
  EMAIL_REPLY: 'agreed in an email reply',
  CALL: 'agreed on a call',
  WEB_FORM: 'web form',
  MEETING: 'at a meeting',
  OTHER: 'other',
};

export const WHATSAPP_REMAINS_NOTICE =
  'WhatsApp records for this number remain. Erase them from the WhatsApp panel.';

export const WHATSAPP_SWITCH_OFF_NOTICE =
  "WhatsApp is not switched on for this workspace. A Manager switches it on after the advisor's check.";

export const WHATSAPP_LOCKED_BOX_TEXT = 'Only after opt-in. Ask them to message you first.';

export interface WhatsAppNumberStatus {
  phone: string | null;
  phone_masked: string;
  label: string;
  contact_id: number | null;
  opted_in: boolean;
  suppressed: boolean;
  kind: 'OPT_IN' | 'OPT_OUT' | null;
  since: string | null;
  source: WhatsAppConsentSource | null;
  wording: string;
  recorded_by: string;
  recorded_at: string | null;
}

export interface WhatsAppChatRow {
  id: number;
  phone: string | null;
  phone_masked: string;
  message: string;
  opened_by: string;
  opened_at: string;
}

export interface WhatsAppLeadState {
  enabled: boolean;
  contact_locked: boolean;
  can_open: boolean;
  has_records: boolean;
  numbers: WhatsAppNumberStatus[];
  chats: WhatsAppChatRow[];
}

export interface WhatsAppSettingsState {
  enabled: boolean;
}
