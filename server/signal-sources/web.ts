import { sourceFromUrl } from '../../shared/signals';
import type { Connector } from './types';

export const web: Connector = async (query, { webSearch }) => {
  const hits = await webSearch({ query: 'hiring ' + query.query, apiKey: '' });
  // The search adapter exposes citation metadata alone. Leave profile and closed-platform
  // capture to the person's extension, and skip citations without any source text.
  return hits.flatMap(({ url, title }) => {
    if (!title.trim() || ['linkedin', 'upwork', 'indeed'].includes(sourceFromUrl(url))) return [];
    return [{ source: 'web', url, title, text: title, posted_at: null, company_hint: '' }];
  });
};
