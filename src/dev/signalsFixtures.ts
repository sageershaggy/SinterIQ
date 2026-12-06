import type { Signal } from '../../shared/signals';

const signal: Signal = {
  id: 1,
  project_id: 2,
  source: 'greenhouse',
  url: 'https://job-boards.greenhouse.io/harborworks/jobs/1',
  title: 'E-commerce Operations Manager',
  company_name: 'Harbor Works',
  company_website: 'https://harborworks.example',
  matched_category: 'Website development',
  quote: 'Lead the migration of our storefront to a new e-commerce platform.',
  posted_at: '2026-12-02',
  captured_at: '2026-12-06T12:00:00Z',
  status: 'NEW',
  lead_id: null,
  created_by: 'Workspace Administrator',
};

export function signalsFixture(route: string) {
  const query = new URL(route, window.location.origin).searchParams;
  const matches = (filter: string, value: string | null) =>
    !query.get(filter) || query.get(filter) === value;
  return {
    source_queries: true,
    signals:
      matches('status', signal.status) &&
      matches('source', signal.source) &&
      matches('category', signal.matched_category)
        ? [signal]
        : [],
  };
}

export const sourceQueriesFixture = {
  queries: [
    {
      id: 1,
      source: 'greenhouse',
      query: 'e-commerce',
      board_token: 'harborworks',
      enabled: true,
      last_run_at: '2026-12-06T11:00:00Z',
      last_error: null,
    },
  ],
};
