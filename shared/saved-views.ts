export const viewPages = ['companies', 'pipeline', 'sales'] as const;
export type ViewPage = (typeof viewPages)[number];
export const viewColumns = {
  companies: ['contact', 'industry', 'service', 'brand', 'owner', 'score'],
  pipeline: ['lane', 'score', 'owner'],
  sales: ['brand', 'owner', 'wait'],
};
export type Filters = Record<string, string | string[]>;
export interface ViewSettings {
  filters: Filters;
  columns: string[];
  sort: string;
}
export interface SavedView extends ViewSettings {
  id: number;
  name: string;
  shared: boolean;
  mine: boolean;
  pinned: boolean;
  owner_id: number;
  page: ViewPage;
}
