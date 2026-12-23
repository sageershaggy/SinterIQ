export const aiFeatures = [
  'qualification',
  'research',
  'drafts',
  'reply_classification',
  'training_analysis',
  'dna',
  'video_script',
  'intro_video_script',
  'intro_video_storyboard',
  'company_image',
  'video',
  'other',
] as const;

export type AiFeature = (typeof aiFeatures)[number];
export type AiFunding = 'workspace' | 'project' | 'agy';

export const aiCostSources = ['none', 'price_table', 'manual'] as const;
export type AiCostSource = (typeof aiCostSources)[number];

export interface AiModelPrice {
  in_per_m: number;
  out_per_m: number;
}

export type AiPriceTable = Record<string, AiModelPrice>;

export interface AiCostFeatureRow {
  feature: AiFeature;
  funding: AiFunding;
  events: number;
  units: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
}

export interface AiCostProjectRow {
  project_id: number | null;
  funding: AiFunding;
  project_name: string;
  events: number;
  units: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
}

export interface AiCostSummary {
  month: string;
  by_feature: AiCostFeatureRow[];
  by_project: AiCostProjectRow[];
  by_model: Array<
    Omit<AiCostFeatureRow, 'feature'> & {
      model: string;
      project_id: number | null;
    }
  >;
  models_seen: string[];
}

export interface AiUsageEventItem {
  funding: AiFunding;
  id: number;
  feature: AiFeature;
  provider: string;
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  units: number;
  cost_micros: number | null;
  cost_usd: number | null;
  cost_source: AiCostSource;
  actor: string;
  created_at: string;
}

export interface LeadAiCost {
  events: AiUsageEventItem[];
  by_feature: AiCostFeatureRow[];
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
}

export const aiFeatureLabels: Record<AiFeature, string> = {
  video_script: 'Script',
  intro_video_script: 'Company intro script',
  intro_video_storyboard: 'Company intro storyboard',
  company_image: 'Image',
  video: 'Video',
  qualification: 'Qualification',
  research: 'Research',
  drafts: 'Drafts',
  reply_classification: 'Reply classification',
  training_analysis: 'Training analysis',
  dna: 'DNA',
  other: 'Other',
};

/** Formats a USD cost cleanly; never formats null as $0.00. */
export function formatUsd(costUsd: number): string {
  if (costUsd === 0) return '$0.00';
  if (Math.abs(costUsd) < 0.01) return '$' + costUsd.toFixed(4);
  return '$' + costUsd.toFixed(2);
}
