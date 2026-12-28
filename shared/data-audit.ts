export const repairStep = 'Re-checks after repair';
export const auditSteps = [
  'GCC · 70 and above',
  'GCC · Below 70 with a website',
  'GCC · Missing website',
  'Other countries · 70 and above',
  'Other countries · Remaining companies',
];
export type AuditProgress = {
  project_id: number;
  projects: { id: number; name: string }[];
  running: boolean;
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
