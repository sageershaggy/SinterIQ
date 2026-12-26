import { qualifiedFloor } from './types';
export const defaultQualifyThreshold = qualifiedFloor;

export const notFitReasons = [
  'Wrong use case',
  'No clear problem',
  'Too small',
  'Wrong country',
  'Already a client',
  'Other',
] as const;

export type NotFitReason = (typeof notFitReasons)[number];

export function meetsThreshold(score: number | null, threshold: number): boolean {
  return score !== null && score >= threshold;
}

export interface QualificationSettings {
  qualify_threshold: number;
}

export interface NotAFitItem {
  lead_id: number;
  name: string;
  reason: string;
  decided_by: string;
  decided_at: string;
  score: number | null;
}
