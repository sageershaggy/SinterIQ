export const dealConfidences = ['likely', 'possible', 'long_shot'] as const;
export type DealConfidence = (typeof dealConfidences)[number];

export const dealConfidenceLabels: Record<DealConfidence, string> = {
  likely: 'Likely',
  possible: 'Possible',
  long_shot: 'Long shot',
};

export const dealConfidenceWeights: Record<DealConfidence, number> = {
  likely: 0.7,
  possible: 0.4,
  long_shot: 0.1,
};

/** Exact integer tenths for lossless summation before final whole-unit rounding. */
export const dealConfidenceWeightTenths: Record<DealConfidence, number> = {
  likely: 7,
  possible: 4,
  long_shot: 1,
};

export const dealTrackedFields = [
  'expected_value',
  'expected_currency',
  'expected_close_date',
  'confidence',
  'sales_next_step',
] as const;
export type DealTrackedField = (typeof dealTrackedFields)[number];

export interface DealFieldChange {
  id: number;
  field: DealTrackedField;
  previous_value: string;
  new_value: string;
  changed_at: string;
  changed_by: string;
}

export interface LeadDealFields {
  lead_id: number;
  has_handoff: boolean;
  expected_value: number | null;
  expected_currency: string | null;
  expected_close_date: string | null;
  confidence: DealConfidence | null;
  close_date_pushes: number;
  sales_next_step: string;
  sales_next_step_at: string | null;
  /** Optimistic concurrency token: pass back on PATCH to detect concurrent edits. */
  updated_at: string | null;
  history: DealFieldChange[];
}

export interface SalesNextStepResponse {
  lead_id: number;
  sales_next_step: string;
  sales_next_step_at: string | null;
  updated_at: string | null;
  history: DealFieldChange[];
}
