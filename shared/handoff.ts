import type { DealConfidence } from './deal-fields';

export const handoffSources = ['REPLY', 'CALL', 'NOTE', 'BEFORE_V2'] as const;
export type HandoffSource = (typeof handoffSources)[number];

export interface HandoffPerson {
  id: number;
  name: string;
}

/** One Sales hand-off record for a company (sales_handoffs). */
export interface SalesHandoff {
  id: number;
  note: string;
  source: HandoffSource;
  incoming_message_id: number | null;
  call_log_id: number | null;
  requested: HandoffPerson | null;
  owner: HandoffPerson | null;
  given_by: string;
  given_at: string;
  expected_value?: number | null;
  expected_currency?: string | null;
  expected_close_date?: string | null;
  confidence?: DealConfidence | null;
  close_date_pushes?: number;
}

/** One active Sales member on a project with their open hand-off load. */
export interface SalesPerson {
  id: number;
  name: string;
  open_count: number;
}
