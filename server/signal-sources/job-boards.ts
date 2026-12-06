import { z } from 'zod';
import { matchesTerms, plainText, postDay, type Connector, type RawPost } from './types';

const jobsObject = z.object({ jobs: z.array(z.unknown()) });
const greenhouseJob = z.object({
  absolute_url: z.string(),
  title: z.string(),
  content: z.string(),
  company_name: z.string().nullish(),
  first_published: z.string().nullish(),
});
const leverJob = z.object({
  hostedUrl: z.string(),
  text: z.string(),
  descriptionPlain: z.string(),
  createdAt: z.number().nullish(),
  lists: z.array(z.object({ text: z.string(), content: z.string() })).optional(),
});
const ashbyJob = z.object({
  jobUrl: z.string(),
  title: z.string(),
  descriptionPlain: z.string(),
  publishedAt: z.string().nullish(),
  isListed: z.boolean().optional(),
});

export const greenhouse: Connector = async (query, { fetchJson }) => {
  const board = encodeURIComponent(query.board_token);
  const { jobs } = jobsObject.parse(
    await fetchJson('https://boards-api.greenhouse.io/v1/boards/' + board + '/jobs?content=true'),
  );
  return jobs.flatMap((entry): RawPost[] => {
    const job = greenhouseJob.safeParse(entry);
    if (!job.success) return [];
    const { absolute_url, title, content, company_name, first_published } = job.data;
    const description = plainText(content);
    if (!matchesTerms(query.query, title + ' ' + description)) return [];
    return [
      {
        source: 'greenhouse',
        url: absolute_url,
        title,
        text: description,
        posted_at: postDay(first_published),
        company_hint: company_name ?? '',
      },
    ];
  });
};

export const lever: Connector = async (query, { fetchJson }) => {
  const board = encodeURIComponent(query.board_token);
  const jobs = z
    .array(z.unknown())
    .parse(await fetchJson('https://api.lever.co/v0/postings/' + board + '?mode=json'));
  return jobs.flatMap((entry): RawPost[] => {
    const job = leverJob.safeParse(entry);
    if (!job.success) return [];
    const { hostedUrl, text: title, descriptionPlain, createdAt, lists = [] } = job.data;
    const description = [
      descriptionPlain,
      ...lists.map(({ text, content }) => text + ': ' + plainText(content)),
    ].join('\n');
    if (!matchesTerms(query.query, title + ' ' + description)) return [];
    return [
      {
        source: 'lever',
        url: hostedUrl,
        title,
        text: description,
        posted_at: postDay(createdAt),
        company_hint: '',
      },
    ];
  });
};

export const ashby: Connector = async (query, { fetchJson }) => {
  const board = encodeURIComponent(query.board_token);
  const { jobs } = jobsObject.parse(
    await fetchJson('https://api.ashbyhq.com/posting-api/job-board/' + board),
  );
  return jobs.flatMap((entry): RawPost[] => {
    const job = ashbyJob.safeParse(entry);
    if (!job.success || job.data.isListed === false) return [];
    const { jobUrl, title, descriptionPlain, publishedAt } = job.data;
    if (!matchesTerms(query.query, title + ' ' + descriptionPlain)) return [];
    return [
      {
        source: 'ashby',
        url: jobUrl,
        title,
        text: descriptionPlain,
        posted_at: postDay(publishedAt),
        company_hint: '',
      },
    ];
  });
};
