export const signalSources = [
  'linkedin',
  'upwork',
  'indeed',
  'hn',
  'greenhouse',
  'lever',
  'ashby',
  'web',
  'other',
] as const;

export interface Signal {
  id: number;
  project_id: number;
  source: (typeof signalSources)[number];
  url: string;
  title: string;
  posted_at: string | null;
  captured_at: string;
  company_name: string;
  company_website: string;
  matched_category: string | null;
  quote: string;
  status: 'NEW' | 'ACCEPTED' | 'DISMISSED';
  lead_id: number | null;
  created_by: string;
}

const domains: Array<[string, Signal['source']]> = [
  ['linkedin.com', 'linkedin'],
  ['upwork.com', 'upwork'],
  ['indeed.com', 'indeed'],
  ['news.ycombinator.com', 'hn'],
  ['greenhouse.io', 'greenhouse'],
  ['lever.co', 'lever'],
  ['ashbyhq.com', 'ashby'],
];

export function sourceFromUrl(url: string): Signal['source'] {
  try {
    const { hostname, protocol } = new URL(url);
    if (protocol !== 'http:' && protocol !== 'https:') return 'other';
    const host = hostname.replace(/\.$/, '');
    return (
      domains.find(([domain]) => host === domain || host.endsWith('.' + domain))?.[1] ?? 'other'
    );
  } catch {
    return 'other';
  }
}
