export type ContactRhythmChannel = 'email' | 'call';

export interface ContactRhythmStep {
  channel: ContactRhythmChannel;
  delay_days: number;
}

export interface ContactRhythm {
  revision: number;
  steps: ContactRhythmStep[];
}

export const DEFAULT_CONTACT_RHYTHM: ContactRhythm = {
  revision: 1,
  steps: [
    { channel: 'email', delay_days: 0 },
    { channel: 'call', delay_days: 1 },
    { channel: 'email', delay_days: 2 },
  ],
};

export interface SequenceTask {
  id: number;
  project_id: number;
  lead_id: number;
  company: string;
  enrollment_id: number;
  funnel_id: number;
  funnel_name: string;
  step: number;
  step_label: string;
  kind: 'CALL';
  title: string;
  note: string;
  assignee_id: number | null;
  assignee_name: string;
  due_at: number;
  status: 'OPEN' | 'DONE' | 'SKIPPED';
  call_log_id: number | null;
  created_at: string;
  done_at: string | null;
  call_script: string;
  contact_name: string;
  contact_phone: string;
  contact_locked: boolean;
  has_contact_phone: boolean;
  stage: string;
}

export type ContactPlanStepState = 'done' | 'next' | 'waiting' | 'skipped';

export interface ContactPlanStep {
  index: number;
  channel: ContactRhythmChannel | 'task' | 'stop';
  label: string;
  state: ContactPlanStepState;
}

export interface ContactPlan {
  enrollment_id: number | null;
  funnel_id: number | null;
  funnel_name: string;
  steps: ContactPlanStep[];
}

/** 1-based day number for step `index`: Day 1 plus the sum of delay_days up to that step. */
export function stepDayNumber(steps: ReadonlyArray<{ delay_days: number }>, index: number): number {
  let day = 1;
  const end = Math.min(index, steps.length - 1);
  for (let i = 0; i <= end; i++) {
    day += Math.max(0, steps[i]?.delay_days || 0);
  }
  return day;
}

/** Human-readable step label such as "Day 1: Email", "Day 2: Call", "Day 4: Task". */
export function stepDayLabel(
  steps: ReadonlyArray<{ delay_days: number; channel?: string }>,
  index: number,
): string {
  const day = stepDayNumber(steps, index);
  const ch = steps[index]?.channel;
  const label = ch === 'call' ? 'Call' : ch === 'task' ? 'Task' : ch === 'stop' ? 'Stop' : 'Email';
  return `Day ${day}: ${label}`;
}
