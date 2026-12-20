import { AiUnavailable } from './ai-dispatch';
import { tracedJob } from './request-telemetry';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import type { Project, TrainingSnapshot, User } from '../shared/types';
import {
  defaultUpworkFilters,
  nonUpworkIntervals,
  upworkExperienceLevels,
  upworkIntervals,
  upworkJobTypes,
  upworkWinabilityScore,
  type UpworkFilters,
  type UpworkPullIntervalMinutes,
} from '../shared/upwork';
import type { GenerationConfig, Generate } from './ai';
import { audit, type DB } from './database';
import { checkedUrl, fetchWebsite } from './network';
import { createSignal, extractSignal, isLinkedInProfileUrl, stripPersonal } from './signals';
import { hn } from './signal-sources/hn';
import {
  scanLeadForAtsBoards,
  type DiscoverAtsBoardsFn,
  type DiscoveredBoard,
} from './signal-sources/ats-discover';
import { ashby, greenhouse, lever } from './signal-sources/job-boards';
import { rss } from './signal-sources/rss';
import { upwork } from './signal-sources/upwork';
import { web } from './signal-sources/web';
import {
  pullSources,
  type Connector,
  type FetchJson,
  type FetchPage,
  type FetchText,
  type PullSource,
  type RawPost,
  type SourceQuery,
} from './signal-sources/types';
import type { UpworkGraphqlRequest } from './upwork';
import { categoryKey, HttpError, positiveId, text, webUrl } from './validation';
import type { WebSearch } from './web-search';

const maxPostsPerQuery = 25;
const connectors: Record<PullSource, Connector> = {
  hn,
  greenhouse,
  lever,
  ashby,
  rss,
  web,
  upwork,
};
const boardSources: ReadonlySet<PullSource> = new Set(['greenhouse', 'lever', 'ashby']);

const optionalMoney = z
  .union([z.number().min(0).max(1_000_000), z.null()])
  .optional()
  .transform((v) => (v === undefined || v === null || v === 0 ? null : Math.round(v)));

const optionalProposals = z
  .union([z.number().int().min(1).max(500), z.null()])
  .optional()
  .transform((v) => (v === undefined ? null : v));

const upworkFiltersSchema = z
  .object({
    job_type: z.enum(upworkJobTypes).default('ANY'),
    min_budget: optionalMoney,
    min_hourly_rate: optionalMoney,
    payment_verified_only: z.boolean().default(false),
    min_client_spend: optionalMoney,
    experience_level: z.enum(upworkExperienceLevels).default('ANY'),
    max_results: z.number().int().min(5).max(25).default(15),
    max_proposals: optionalProposals,
  })
  .strict();

const intervalSchema = z
  .number()
  .int()
  .refine(
    (v): v is UpworkPullIntervalMinutes => upworkIntervals.includes(v as UpworkPullIntervalMinutes),
    'Choose a supported polling interval (15m, 30m, 1h, 6h, or 24h).',
  );

const inputSchema = z
  .object({
    source: z.enum(pullSources),
    query: text(120),
    board_token: text(100),
    feed_url: text(500),
    enabled: z.boolean(),
    interval_minutes: intervalSchema.optional(),
    filters: upworkFiltersSchema.partial().optional(),
  })
  .strict();
const createSchema = inputSchema.extend({
  query: inputSchema.shape.query.default(''),
  board_token: inputSchema.shape.board_token.default(''),
  feed_url: inputSchema.shape.feed_url.default(''),
  enabled: inputSchema.shape.enabled.default(true),
});
const patchSchema = inputSchema.partial();

type QueryInput = {
  source: PullSource;
  query: string;
  board_token: string;
  feed_url: string;
  enabled: boolean;
  interval_minutes: UpworkPullIntervalMinutes;
  filters: UpworkFilters;
};
type QueryRow = {
  id: number;
  project_id: number;
  source: PullSource;
  query: string;
  board_token: string;
  feed_url: string;
  enabled: number;
  interval_minutes: number;
  filters_json: string;
  last_run_at: string | null;
  last_error: string | null;
};

function parseFilters(raw: string | undefined): UpworkFilters {
  if (!raw) return { ...defaultUpworkFilters };
  try {
    const parsed = upworkFiltersSchema.partial().safeParse(JSON.parse(raw));
    return parsed.success ? { ...defaultUpworkFilters, ...parsed.data } : { ...defaultUpworkFilters };
  } catch {
    return { ...defaultUpworkFilters };
  }
}

function normalizeInterval(
  source: PullSource,
  value: number | undefined,
  upworkDefault: UpworkPullIntervalMinutes,
): UpworkPullIntervalMinutes {
  if (source !== 'upwork') {
    if (value === undefined) return 1440;
    if (!(nonUpworkIntervals as readonly number[]).includes(value)) {
      throw new HttpError(400, 'Choose a polling interval of 1h, 6h, or 24h for this source.');
    }
    return value as UpworkPullIntervalMinutes;
  }
  if (value && upworkIntervals.includes(value as UpworkPullIntervalMinutes))
    return value as UpworkPullIntervalMinutes;
  return upworkDefault;
}

const serialize = (row: QueryRow): SourceQuery => ({
  id: row.id,
  project_id: row.project_id,
  source: row.source,
  query: row.query,
  board_token: row.board_token,
  feed_url: row.feed_url || '',
  enabled: Boolean(row.enabled),
  interval_minutes: (
    upworkIntervals.includes(row.interval_minutes as UpworkPullIntervalMinutes)
      ? row.interval_minutes
      : 1440
  ) as UpworkPullIntervalMinutes,
  filters: row.source === 'upwork' ? parseFilters(row.filters_json) : undefined,
  last_run_at: row.last_run_at,
  last_error: row.last_error,
});

function categories(db: DB, project: Project) {
  const row = db
    .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
    .get(project.id, project.active_version) as { snapshot_json: string } | undefined;
  if (!row) return [];
  const snapshot = JSON.parse(row.snapshot_json) as TrainingSnapshot;
  return snapshot.rubric.categories?.map(({ name }) => name) ?? [];
}

function validateInput(_db: DB, _project: Project, input: QueryInput) {
  const { source, board_token, feed_url, query } = input;
  if (boardSources.has(source) && !/^[A-Za-z0-9_-]{1,100}$/.test(board_token))
    throw new HttpError(400, 'Enter the board token from the public job board address.');
  if (!boardSources.has(source) && board_token)
    throw new HttpError(400, 'Only company job boards take a board token.');
  if (source === 'rss') {
    const parsedUrl = webUrl.safeParse(feed_url);
    if (!parsedUrl.success || !parsedUrl.data)
      throw new HttpError(400, 'Enter a valid public HTTPS RSS or Atom feed URL.');
    let checked: URL;
    try {
      checked = checkedUrl(parsedUrl.data);
    } catch {
      throw new HttpError(400, 'Enter a valid public HTTPS RSS or Atom feed URL.');
    }
    if (checked.protocol !== 'https:')
      throw new HttpError(400, 'RSS and Atom feeds must use HTTPS.');
    input.feed_url = checked.href;
  } else if (feed_url) {
    throw new HttpError(400, 'Only RSS / Atom sources take a feed URL.');
  }
  if (source === 'hn' && !query) throw new HttpError(400, 'Enter search terms for Hacker News.');
  if (source === 'upwork' && !query)
    throw new HttpError(400, 'Enter a service or search keywords for Upwork.');
  if (source === 'web' && !query)
    throw new HttpError(400, 'Enter search terms or a service category for web search.');
  if (stripPersonal(query) !== query)
    throw new HttpError(400, 'Remove contact details from the query.');
}

function cleanPost(post: RawPost) {
  const parsed = webUrl.safeParse(post.url);
  if (!parsed.success || !parsed.data) return;
  try {
    const url = checkedUrl(parsed.data);
    if (
      isLinkedInProfileUrl(url.href) ||
      /[\w.+%-]+@[\w.-]+\.[a-z]{2,}/i.test(decodeURIComponent(url.href))
    )
      return;
  } catch {
    return;
  }
  const title = stripPersonal(post.title).slice(0, 500);
  const company = stripPersonal(post.company_hint).slice(0, 160);
  const description = stripPersonal(post.text);
  if (!title || !description) return;
  return {
    url: parsed.data,
    title,
    text: [company && 'Company: ' + company, title, description === title ? '' : description]
      .filter(Boolean)
      .join('\n')
      .slice(0, 20000),
    source: post.source,
    metadata: post.metadata ?? null,
  };
}

export function createSignalPulls(deps: {
  db: DB;
  getProject: (db: DB, id: number, user?: User) => Project;
  getAiConfig: (id: number) => GenerationConfig;
  generate: (id: number) => Generate;
  fetchJson: FetchJson;
  fetchText?: FetchText;
  fetchPage?: FetchPage;
  webSearch: (input: { query: string; projectId: number }) => ReturnType<WebSearch>;
  discoverAtsBoards?: DiscoverAtsBoardsFn;
  upworkGraphql?: () => Promise<{ accessToken: string; graphql: UpworkGraphqlRequest }>;
  getDefaultUpworkInterval?: () => UpworkPullIntervalMinutes;
  manualRunLimit?: RequestHandler;
  onHighUpworkSignal?: (info: {
    projectId: number;
    signalId: number;
    title: string;
    score: number;
    matchedCategory: string | null;
    budget: number | null;
    jobType: string;
  }) => void;
}) {
  const { db } = deps;
  const path = '/api/projects/:projectId/signals/queries';
  const defaultUpworkInterval = () => deps.getDefaultUpworkInterval?.() ?? 30;
  const byId = (projectId: number, id: number) =>
    db.prepare('SELECT * FROM signal_queries WHERE project_id=? AND id=?').get(projectId, id) as
      QueryRow | undefined;

  function install(app: Express) {
    const adminProject = (user: User, id: unknown) => {
      const project = deps.getProject(db, positiveId(id), user);
      if (user.role !== 'admin') throw new HttpError(403, 'Administrator access required.');
      return project;
    };
    const current = (projectId: number, id: unknown) => {
      const row = byId(projectId, positiveId(id));
      if (!row) throw new HttpError(404, 'Source query not found.');
      return row;
    };
    app.get(path, (req, res) => {
      const project = adminProject(req.user, req.params.projectId);
      const rows = db
        .prepare('SELECT * FROM signal_queries WHERE project_id=? ORDER BY id')
        .all(project.id) as QueryRow[];
      res.json({ queries: rows.map(serialize) });
    });
    app.post(path, (req, res) => {
      const project = adminProject(req.user, req.params.projectId);
      const raw = createSchema.parse(req.body);
      const input: QueryInput = {
        source: raw.source,
        query: raw.query,
        board_token: raw.board_token,
        feed_url: raw.feed_url,
        enabled: raw.enabled,
        interval_minutes: normalizeInterval(raw.source, raw.interval_minutes, defaultUpworkInterval()),
        filters:
          raw.source === 'upwork'
            ? { ...defaultUpworkFilters, ...raw.filters }
            : { ...defaultUpworkFilters },
      };
      validateInput(db, project, input);
      const row = db.transaction(() => {
        const saved = db
          .prepare(
            `INSERT INTO signal_queries
          (project_id,source,query,board_token,feed_url,enabled,interval_minutes,filters_json)
          VALUES (?,?,?,?,?,?,?,?) RETURNING *`,
          )
          .get(
            project.id,
            input.source,
            input.query,
            input.board_token,
            input.feed_url,
            Number(input.enabled),
            input.interval_minutes,
            input.source === 'upwork' ? JSON.stringify(input.filters) : '{}',
          ) as QueryRow;
        audit(db, project.id, req.user.name, 'signal_query.created', 'Source query #' + saved.id);
        return saved;
      })();
      res.status(201).json({ query: serialize(row) });
    });
    app.patch(path + '/:queryId', (req, res) => {
      const project = adminProject(req.user, req.params.projectId);
      const row = current(project.id, req.params.queryId);
      const existing = serialize(row);
      const patch = patchSchema.parse(req.body);
      const nextSource = patch.source ?? existing.source;
      const input: QueryInput = {
        source: nextSource,
        query: patch.query ?? existing.query,
        board_token: patch.board_token ?? existing.board_token,
        feed_url: patch.feed_url ?? existing.feed_url ?? '',
        enabled: patch.enabled ?? existing.enabled,
        interval_minutes: normalizeInterval(
          nextSource,
          patch.interval_minutes ?? existing.interval_minutes,
          defaultUpworkInterval(),
        ),
        filters:
          nextSource === 'upwork'
            ? { ...defaultUpworkFilters, ...existing.filters, ...patch.filters }
            : { ...defaultUpworkFilters },
      };
      validateInput(db, project, input);
      const saved = db.transaction(() => {
        const updated = db
          .prepare(
            `UPDATE signal_queries
             SET source=?,query=?,board_token=?,feed_url=?,enabled=?,interval_minutes=?,filters_json=?
             WHERE project_id=? AND id=? RETURNING *`,
          )
          .get(
            input.source,
            input.query,
            input.board_token,
            input.feed_url,
            Number(input.enabled),
            input.interval_minutes,
            input.source === 'upwork' ? JSON.stringify(input.filters) : '{}',
            project.id,
            row.id,
          ) as QueryRow;
        audit(db, project.id, req.user.name, 'signal_query.updated', 'Source query #' + row.id);
        return updated;
      })();
      res.json({ query: serialize(saved) });
    });
    app.delete(path + '/:queryId', (req, res) => {
      const project = adminProject(req.user, req.params.projectId);
      const row = current(project.id, req.params.queryId);
      db.transaction(() => {
        db.prepare('DELETE FROM signal_queries WHERE project_id=? AND id=?').run(
          project.id,
          row.id,
        );
        audit(db, project.id, req.user.name, 'signal_query.deleted', 'Source query #' + row.id);
      })();
      res.sendStatus(204);
    });

    /** Create Upwork search queries automatically from every published Service category in the project. */
    app.post('/api/projects/:projectId/signals/upwork/sync-services', (req, res) => {
      const project = adminProject(req.user, req.params.projectId);
      const services = categories(db, project);
      if (!services.length)
        throw new HttpError(
          400,
          'Publish at least one Service category in Training library first.',
        );
      const body = z
        .object({
          interval_minutes: intervalSchema.optional(),
          filters: upworkFiltersSchema.partial().optional(),
        })
        .strict()
        .parse(req.body ?? {});
      const interval = normalizeInterval('upwork', body.interval_minutes, defaultUpworkInterval());
      const filters: UpworkFilters = { ...defaultUpworkFilters, ...body.filters };

      const created = db.transaction(() => {
        const existingRows = db
          .prepare("SELECT query FROM signal_queries WHERE project_id=? AND source='upwork'")
          .all(project.id) as Array<{ query: string }>;
        const existingKeys = new Set(existingRows.map((r) => categoryKey(r.query)));
        const added: SourceQuery[] = [];
        for (const name of services) {
          const term = name.trim().slice(0, 120);
          if (!term || existingKeys.has(categoryKey(term)) || stripPersonal(term) !== term)
            continue;
          const saved = db
            .prepare(
              `INSERT INTO signal_queries
               (project_id,source,query,board_token,enabled,interval_minutes,filters_json)
               VALUES (?,?,?,?,?,?,?) RETURNING *`,
            )
            .get(project.id, 'upwork', term, '', 1, interval, JSON.stringify(filters)) as QueryRow;
          existingKeys.add(categoryKey(term));
          added.push(serialize(saved));
        }
        if (added.length)
          audit(
            db,
            project.id,
            req.user.name,
            'signal_query.synced_upwork_services',
            `Created ${added.length} Upwork queries from published services.`,
          );
        return added;
      })();

      const all = (
        db
          .prepare('SELECT * FROM signal_queries WHERE project_id=? ORDER BY id')
          .all(project.id) as QueryRow[]
      ).map(serialize);
      res.status(created.length ? 201 : 200).json({ created: created.length, queries: all });
    });

    const runMiddlewares: RequestHandler[] = deps.manualRunLimit ? [deps.manualRunLimit] : [];
    app.post(path + '/:queryId/run', ...runMiddlewares, async (req, res) => {
      const project = adminProject(req.user, req.params.projectId);
      const row = current(project.id, req.params.queryId);
      const stamp = new Date().toISOString();
      const claimed = db
        .prepare(
          'UPDATE signal_queries SET last_run_at=? WHERE project_id=? AND id=? RETURNING *',
        )
        .get(stamp, project.id, row.id) as QueryRow;
      const serialized = serialize(claimed);
      const created = await runQuery(serialized, true);
      const refreshed = byId(project.id, row.id);
      res.json({
        query: refreshed ? serialize(refreshed) : serialized,
        created,
      });
    });

    app.post('/api/projects/:projectId/signals/discover-boards', ...runMiddlewares, async (req, res) => {
      const project = adminProject(req.user, req.params.projectId);
      const leads = db
        .prepare(
          `SELECT id, name, website FROM leads
           WHERE project_id=? AND archived_at IS NULL AND website != ''
           ORDER BY updated_at DESC, id DESC LIMIT 20`,
        )
        .all(project.id) as Array<{ id: number; name: string; website: string }>;

      const configuredRows = db
        .prepare(
          `SELECT source, board_token FROM signal_queries
           WHERE project_id=? AND source IN ('greenhouse','lever','ashby')`,
        )
        .all(project.id) as Array<{ source: string; board_token: string }>;
      const configuredKeys = new Set(
        configuredRows.map((r) => `${r.source}:${r.board_token.toLowerCase()}`),
      );

      const scanner: DiscoverAtsBoardsFn = deps.discoverAtsBoards ?? ((w) => scanLeadForAtsBoards(w));
      const boards: DiscoveredBoard[] = [];
      const seenKeys = new Set<string>();
      let cursor = 0;

      async function worker() {
        while (cursor < leads.length) {
          const lead = leads[cursor++];
          try {
            const found = await scanner(lead.website);
            for (const candidate of found) {
              const key = `${candidate.source}:${candidate.board_token.toLowerCase()}`;
              if (seenKeys.has(key)) continue;
              seenKeys.add(key);
              boards.push({
                lead_id: lead.id,
                company_name: lead.name,
                source: candidate.source,
                board_token: candidate.board_token,
                already_configured: configuredKeys.has(key),
              });
            }
          } catch {
            // Skip unreachable websites
          }
        }
      }

      await Promise.all(Array.from({ length: Math.min(3, leads.length) }, worker));
      res.json({ boards, scanned: leads.length });
    });
  }

  function remainsCurrent(query: SourceQuery, allowDisabled = false) {
    if (!db.open) return false;
    const project = db
      .prepare('SELECT archived_at FROM projects WHERE id=?')
      .get(query.project_id) as { archived_at: string | null } | undefined;
    if (!project || project.archived_at) return false;
    const row = byId(query.project_id, query.id);
    if (!row) return false;
    return (
      (allowDisabled || Boolean(row.enabled)) &&
      row.last_run_at === query.last_run_at &&
      row.source === query.source &&
      row.query === query.query &&
      row.board_token === query.board_token &&
      (row.feed_url || '') === (query.feed_url || '')
    );
  }

  async function runQuery(query: SourceQuery, allowDisabled = false): Promise<number> {
    if (!remainsCurrent(query, allowDisabled)) return 0;
    let error: string | null = null;
    let created = 0;
    try {
      const project = deps.getProject(db, query.project_id);
      const names = categories(db, project);
      const config = deps.getAiConfig(query.project_id);
      const posts = await connectors[query.source](query, {
        fetchJson: deps.fetchJson,
        fetchText: deps.fetchText,
        fetchPage: deps.fetchPage ?? fetchWebsite,
        webSearch: deps.webSearch,
        upworkGraphql: deps.upworkGraphql,
      });
      let attempted = 0;
      for (const raw of posts) {
        if (!remainsCurrent(query, allowDisabled) || attempted >= maxPostsPerQuery) break;
        const post = cleanPost(raw);
        if (
          !post ||
          db.prepare('SELECT 1 FROM signals WHERE project_id=? AND url=?').get(project.id, post.url)
        )
          continue;
        attempted++;
        try {
          const extracted = await extractSignal(
            { generate: deps.generate(query.project_id), config },
            {
              title: post.title,
              text: post.text,
              categories: names,
            },
          );
          if (remainsCurrent(query, allowDisabled)) {
            const saved = createSignal(db, project, 'Automated source', post, {
              ...extracted,
              posted_at: raw.posted_at ?? extracted.posted_at,
            });
            if (!saved.duplicate) {
              created++;
              if (saved.signal.source === 'upwork' && deps.onHighUpworkSignal) {
                const score = upworkWinabilityScore(
                  saved.signal.metadata,
                  saved.signal.posted_at,
                  saved.signal.captured_at,
                );
                deps.onHighUpworkSignal({
                  projectId: project.id,
                  signalId: saved.signal.id,
                  title: saved.signal.title,
                  score,
                  matchedCategory: saved.signal.matched_category,
                  budget: saved.signal.metadata?.budget ?? null,
                  jobType: saved.signal.metadata?.job_type ?? 'UNKNOWN',
                });
              }
            }
          }
        } catch (e) {
          if (e instanceof AiUnavailable) throw e;
          error = 'One or more posts could not be processed.';
        }
      }
    } catch (caught) {
      if (caught instanceof AiUnavailable) {
        error = caught.message;
        throw caught;
      }
      error =
        caught instanceof HttpError
          ? caught.message
          : 'Could not pull posts. Check the source configuration.';
    } finally {
      if (remainsCurrent(query, allowDisabled))
        db.prepare('UPDATE signal_queries SET last_error=? WHERE project_id=? AND id=?').run(
          error,
          query.project_id,
          query.id,
        );
    }
    return created;
  }

  const claim = db.transaction(
    (projectId: number, source: PullSource, stamp: string, nowMs: number) => {
      const rows = db
        .prepare('SELECT * FROM signal_queries WHERE project_id=? AND source=? AND enabled=1')
        .all(projectId, source) as QueryRow[];
      const win = db
        .prepare('SELECT last_run_at FROM signal_pull_windows WHERE project_id=? AND source=?')
        .get(projectId, source) as { last_run_at: string } | undefined;
      const winMs = win?.last_run_at ? Date.parse(win.last_run_at) : 0;
      const due: SourceQuery[] = [];
      for (const row of rows) {
        const intervalMs = Math.max(60, row.interval_minutes || 1440) * 60_000;
        const lastMs = row.last_run_at ? Date.parse(row.last_run_at) : winMs;
        if (!lastMs || Number.isNaN(lastMs) || nowMs - lastMs >= intervalMs) {
          const updated = db
            .prepare(
              'UPDATE signal_queries SET last_run_at=? WHERE project_id=? AND id=? RETURNING *',
            )
            .get(stamp, projectId, row.id) as QueryRow;
          due.push(serialize(updated));
        }
      }
      if (due.length) {
        db.prepare(
          `INSERT INTO signal_pull_windows (project_id,source,last_run_at)
           VALUES (?,?,?)
           ON CONFLICT(project_id,source) DO UPDATE SET last_run_at=excluded.last_run_at`,
        ).run(projectId, source, stamp);
      }
      return due;
    },
  );

  const claimUpworkQueries = db.transaction((projectId: number, stamp: string, nowMs: number) => {
    const rows = db
      .prepare("SELECT * FROM signal_queries WHERE project_id=? AND source='upwork' AND enabled=1")
      .all(projectId) as QueryRow[];
    const due: SourceQuery[] = [];
    for (const row of rows) {
      const intervalMs = Math.max(15, row.interval_minutes || 30) * 60_000;
      const lastMs = row.last_run_at ? Date.parse(row.last_run_at) : 0;
      if (!lastMs || Number.isNaN(lastMs) || nowMs - lastMs >= intervalMs) {
        const updated = db
          .prepare(
            'UPDATE signal_queries SET last_run_at=? WHERE project_id=? AND id=? RETURNING *',
          )
          .get(stamp, projectId, row.id) as QueryRow;
        due.push(serialize(updated));
      }
    }
    return due;
  });

  let running = false;
  async function runDuePulls(now = new Date()) {
    if (running || !db.open) return;
    running = true;
    try {
      const groups = db
        .prepare(
          `SELECT DISTINCT q.project_id, q.source
           FROM signal_queries q
           JOIN projects p ON p.id=q.project_id
           WHERE q.enabled=1 AND p.archived_at IS NULL`,
        )
        .all() as Pick<SourceQuery, 'project_id' | 'source'>[];
      const stamp = now.toISOString();
      const nowMs = now.getTime();
      const stopped = new Set<number>();
      for (const group of groups) {
        if (!db.open) break;
        if (stopped.has(group.project_id)) continue;
        const dueQueries =
          group.source === 'upwork'
            ? claimUpworkQueries(group.project_id, stamp, nowMs)
            : claim(group.project_id, group.source, stamp, nowMs);
        try {
          for (const query of dueQueries)
            await tracedJob(db, { name: 'signals', project: group.project_id }, () => runQuery(query));
        } catch (error) {
          if (!(error instanceof AiUnavailable)) throw error;
          stopped.add(group.project_id);
        }
      }
    } finally {
      running = false;
    }
  }

  function resume() {
    const tick = () =>
      void runDuePulls().catch(() => console.error('[signals] Source scheduler failed.'));
    const timer = setInterval(() => (db.open ? tick() : clearInterval(timer)), 60_000);
    timer.unref();
    setTimeout(tick, 0).unref();
  }
  return { install, resume, runDuePulls };
}
