import type { KeepWeekly } from './weekly-keep';

export const maxAuditCompanies = 60;
export const auditBlocked = 'A bulk import is running. Pause it before starting the data audit.';
export const bulkBlocked = 'The data audit is running. Pause it before starting a bulk import.';

export const auditFamilies = ['claude', 'codex', 'gemini'] as const;
export type AuditFamily = (typeof auditFamilies)[number];
export const familyNames = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
export const readerFamily = {
  sonnet: 'claude',
  opus: 'claude',
  codex: 'codex',
  gemini: 'gemini',
} as const;
export type AuditReader = keyof typeof readerFamily;

// The same model identifiers are used for admission and for historical verdicts.
export function auditReaderFor(model: string): AuditReader | undefined {
  if (model === 'agy/gemini-4-neon-high') return 'gemini';
  if (/^agy\/claude-sonnet(?:-5-5)?$/.test(model)) return 'sonnet';
  if (/^agy\/claude-opus(?:-5-5)?$/.test(model)) return 'opus';
  if (/^agy\/codex-(?!.*\b(?:claude|sonnet|opus|gemini)\b).+$/i.test(model)) return 'codex';
}

export type AuditConfig = {
  families: AuditFamily[];
  /** Null includes every reader, including workers added later. */
  workers: string[] | null;
  keep_weekly: NonNullable<KeepWeekly>;
};

export const repairStep = 'Re-checks after repair';
export const auditSteps = [
  'GCC · 70 and above',
  'GCC · Below 70 with a website',
  'GCC · Missing website',
  'Other countries · 70 and above',
  'Other countries · Remaining companies',
];
export type AuditProgress = {
  config: AuditConfig;
  project_id: number;
  projects: { id: number; name: string }[];
  running: boolean;
  bulk_running: boolean;
  at_once: number;
  total: number;
  done: number;
  stages: { name: string; total: number; done: number }[];
  rechecks: { done: number; pending: number };
  companies_per_hour: number | null;
  queued: number;
  working: number;
  today: number;
  checked: number;
  held: number;
  failed: number;
  position: string;
  last_error: string;
  waiting: string;
  finish: number | null;
};
