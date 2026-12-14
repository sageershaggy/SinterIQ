import type { Stage } from './stages';
export interface WorkspaceProfile {
  company_name: string;
  product_name: string;
  support_email: string;
  has_logo: boolean;
  time_zone: string;
  stage_labels: Record<Stage, string>;
  stages_enabled: Stage[];
  footer_address?: string;
  footer_note?: string;
}
export type SettingValue = number | boolean | string | object;
export interface WorkspaceSetting {
  key: string;
  label: string;
  group: string;
  value: SettingValue;
  default: SettingValue;
  source: 'saved' | 'default';
}
