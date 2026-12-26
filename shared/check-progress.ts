/** The steps of a company check, in order. A DNA check has the first three. */
export const checkSteps = ['reading', 'answering', 'saving', 'research', 'scoring'] as const;
export type CheckStep = (typeof checkSteps)[number];

/** GET /api/projects/:projectId/leads/:leadId/dna/progress. Times are lengths, so clocks need not agree. */
export interface CheckProgress {
  /** Changes with every check, so a new one starts its bar from the left. */
  id: string;
  /** True for a company check, which scores the company after the DNA answers. */
  qualify: boolean;
  step: CheckStep;
  step_ms: number;
  /** The AI has not started, because every slot is taken. */
  waiting: boolean;
  pages: { read: number; total: number } | null;
  /** How long the AI step usually takes, from recent checks. */
  usual_ms: number;
}

const ranges: Record<'dna' | 'qualify', Record<CheckStep, [number, number]>> = {
  dna: {
    reading: [0, 15],
    answering: [15, 95],
    saving: [96, 96],
    research: [96, 96],
    scoring: [96, 96],
  },
  qualify: {
    reading: [0, 10],
    answering: [10, 55],
    saving: [56, 56],
    research: [57, 70],
    scoring: [70, 97],
  },
};
/** Reading and research have no history to go by. */
const roughMs = 30_000;

/** Moves with the time a step usually takes, then ever slower. Only the server can finish a step. */
function timed(ms: number, usual: number) {
  const part = Math.max(0, ms) / Math.max(1, usual);
  return part <= 1 ? part * 0.9 : 1 - 0.1 / part;
}

export function checkPercent(p: CheckProgress) {
  const [from, to] = ranges[p.qualify ? 'qualify' : 'dna'][p.step];
  let part = 0;
  if (p.step === 'reading' && p.pages)
    part = Math.min(1, p.pages.read / Math.max(1, p.pages.total));
  else if (!p.waiting) part = timed(p.step_ms, isAiStep(p.step) ? p.usual_ms : roughMs);
  return Math.round(from + (to - from) * part);
}

const isAiStep = (step: CheckStep) => step === 'answering' || step === 'scoring';

export const checkLabels: Record<CheckStep, string> = {
  reading: 'Reading the website and saved notes',
  answering: 'AI is answering the questions',
  saving: 'Checking the quotes and saving',
  research: 'Looking for more about the company',
  scoring: 'AI is scoring the company',
};

export function checkStepLabel(p: CheckProgress) {
  // A free slot is usually given at once. Only a real wait is worth a word.
  if (p.waiting && p.step_ms > 2000) return 'Waiting for a free AI slot';
  return checkLabels[p.step];
}

export function checkStepNumber(p: CheckProgress) {
  const of = p.qualify ? checkSteps.length : 3;
  return 'Step ' + Math.min(of, checkSteps.indexOf(p.step) + 1) + ' of ' + of;
}

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
};

export function checkTiming(p: CheckProgress) {
  if (p.step === 'reading') return p.pages ? p.pages.read + ' of ' + p.pages.total + ' pages' : '';
  if (!isAiStep(p.step) || p.waiting) return p.step === 'saving' ? '' : clock(p.step_ms);
  if (p.step_ms > p.usual_ms * 1.5) return clock(p.step_ms) + ', taking longer than usual';
  return clock(p.step_ms) + ' of about ' + clock(Math.round(p.usual_ms / 10_000) * 10_000);
}
