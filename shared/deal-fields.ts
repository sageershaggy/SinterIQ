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

export const dealTrackedFields = [
  'expected_value',
  'expected_currency',
  'expected_close_date',
  'confidence',
  'next_step',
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
  next_step: string;
  next_step_at: string | null;
  history: DealFieldChange[];
}

export interface NextStepResponse {
  lead_id: number;
  next_step: string;
  next_step_at: string | null;
  history: DealFieldChange[];
}
