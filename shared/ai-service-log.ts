import type { FlowCheck } from './flow-kit';

export const serviceTasks = [
  'qualification',
  'dna',
  'training',
  'writing',
  'research',
  'video',
  'video_kit',
  'video_kit_check',
  'screening',
  'reply',
  'discovery',
  'assistant',
] as const;
export const outcomes = {
  ok: '',
  timeout: 'The time limit expired.',
  quota_exhausted: 'The engine has used its quota.',
  quota_reserved: 'Only the reserved quota remains.',
  quota_unknown: 'Quota could not be checked.',
  signed_out: 'The engine needs to sign in again.',
  busy: 'No slot was available.',
  failed: 'The engine failed or returned an invalid reply.',
  cancelled: 'The request was cancelled.',
  unreachable: 'The service could not be reached.',
  input_too_large: 'The request exceeded the size limit.',
  bad_request: 'The request was invalid.',
  bad_step: 'The chat step was invalid.',
  unauthorized: 'Authentication failed.',
  not_found: 'The requested resource was unavailable.',
} as const;
export type Outcome = keyof typeof outcomes;
export function serviceOutcome(code: unknown): Outcome {
  return typeof code === 'string' && Object.hasOwn(outcomes, code) ? (code as Outcome) : 'failed';
}
export function serviceModel(value: unknown) {
  return typeof value === 'string' &&
    /^[a-z0-9][a-z0-9._-]{0,100}$/i.test(value) &&
    !/canary|secret|password|cookie|authorization|token|bearer|tvly-|sk-|AIza|ya29\.|[a-z0-9]{30}/i.test(
      value,
    )
    ? value
    : null;
}
export type Engine = 'agy' | 'codex' | 'claude';
export interface ServiceEntry {
  engine: Engine;
  started_at: string;
  duration_ms: number;
  op: string;
  model: string | null;
  outcome: Outcome;
  project_id: number | null;
  trace_id: string | null;
  call_id: string | null;
  phase: string;
}
export interface BridgeMetrics {
  queue_ms: number;
  first_output_ms: number | null;
  exit_code: number | null;
  input_chars: number | null;
  output_chars: number | null;
}
export interface ServiceRow extends ServiceEntry {
  check?: Omit<FlowCheck, 'model'>;
  project: string | null;
  job: string | null;
  handover: string | null;
  bridge: (BridgeMetrics & { duration_ms: number; outcome: Outcome }) | null;
  imt: boolean;
}
export interface ServicePage {
  entries: ServiceRow[];
  bridges: Record<'agy' | 'codex', 'online' | 'not configured' | 'log not available yet' | 'unreachable'>;
}
