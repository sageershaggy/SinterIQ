import { z } from 'zod';
import { matchesTerms, plainText, postDay, type Connector } from './types';

const endpoint = 'https://hn.algolia.com/api/v1/';
const hiringStory = /^Ask HN: Who is hiring\?/i;
const storyResults = z.object({
  hits: z.array(z.object({ title: z.string().nullish(), objectID: z.string().regex(/^\d+$/) })),
});
const storyComments = z.object({ children: z.array(z.unknown()) });
const comment = z.object({
  id: z.number().int().positive(),
  text: z.string(),
  created_at: z.string(),
});

export const hn: Connector = async (query, { fetchJson }) => {
  const search = new URL(endpoint + 'search_by_date');
  search.search = new URLSearchParams({
    query: 'Ask HN: Who is hiring?',
    tags: 'story',
  }).toString();
  const { hits } = storyResults.parse(await fetchJson(search.href));
  const story = hits.find(({ title }) => title && hiringStory.test(title));
  if (!story) return [];
  const { children } = storyComments.parse(await fetchJson(endpoint + 'items/' + story.objectID));
  return children.flatMap((entry) => {
    const parsed = comment.safeParse(entry);
    if (!parsed.success) return [];
    const { id, text, created_at } = parsed.data;
    const content = plainText(text);
    if (!content || !matchesTerms(query.query, content)) return [];
    return [
      {
        source: 'hn',
        url: 'https://news.ycombinator.com/item?id=' + id,
        title: 'Hacker News hiring post',
        text: content,
        posted_at: postDay(created_at),
        company_hint: '',
      },
    ];
  });
};
