import { z } from 'zod';
import { matchesTerms, plainText, postDay, type Connector, type RawPost } from './types';

const endpoint = 'https://hn.algolia.com/api/v1/';
const hiringStory = /^Ask HN: Who is hiring\?/i;
const freelancerStory = /^Ask HN: Freelancer\? Seeking freelancer\?/i;
const seekingWorkPrefix = /^\s*seeking\s+work\b/i;
const buyerIntent =
  /\b(seeking|looking for|need|hiring|budget|project|contractor|freelancer|agency)\b/i;

const storyResults = z.object({
  hits: z.array(z.object({ title: z.string().nullish(), objectID: z.string().regex(/^\d+$/) })),
});
const storyComments = z.object({ children: z.array(z.unknown()) });
const comment = z.object({
  id: z.number().int().positive(),
  text: z.string(),
  created_at: z.string(),
});

async function pullThread(
  fetchJson: (url: string) => Promise<unknown>,
  searchTerm: string,
  titlePattern: RegExp,
  postTitle: string,
  queryTerms: string,
  freelancerOnly: boolean,
): Promise<RawPost[]> {
  const search = new URL(endpoint + 'search_by_date');
  search.search = new URLSearchParams({
    query: searchTerm,
    tags: 'story',
  }).toString();
  const rawResults = await fetchJson(search.href);
  const parsedResults = storyResults.safeParse(rawResults);
  if (!parsedResults.success) return [];
  const story = parsedResults.data.hits.find(({ title }) => title && titlePattern.test(title));
  if (!story) return [];
  const rawItem = await fetchJson(endpoint + 'items/' + story.objectID);
  const parsedItem = storyComments.safeParse(rawItem);
  if (!parsedItem.success) return [];

  return parsedItem.data.children.flatMap((entry) => {
    const parsed = comment.safeParse(entry);
    if (!parsed.success) return [];
    const { id, text, created_at } = parsed.data;
    const content = plainText(text);
    if (!content || !matchesTerms(queryTerms, content)) return [];
    if (freelancerOnly) {
      if (seekingWorkPrefix.test(content) || !buyerIntent.test(content)) return [];
    }
    return [
      {
        source: 'hn' as const,
        url: 'https://news.ycombinator.com/item?id=' + id,
        title: postTitle,
        text: content,
        posted_at: postDay(created_at),
        company_hint: '',
      },
    ];
  });
}

export const hn: Connector = async (query, { fetchJson }) => {
  const hiringPosts = await pullThread(
    fetchJson,
    'Ask HN: Who is hiring?',
    hiringStory,
    'Hacker News hiring post',
    query.query,
    false,
  );

  let freelancerPosts: RawPost[] = [];
  try {
    freelancerPosts = await pullThread(
      fetchJson,
      'Ask HN: Freelancer? Seeking freelancer?',
      freelancerStory,
      'Hacker News seeking freelancer post',
      query.query,
      true,
    );
  } catch {
    // Keep hiring thread results if secondary thread lookup fails.
  }

  const seen = new Set<string>();
  const combined: RawPost[] = [];
  for (const post of [...hiringPosts, ...freelancerPosts]) {
    if (seen.has(post.url)) continue;
    seen.add(post.url);
    combined.push(post);
  }
  return combined;
};
