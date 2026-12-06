import type { Express } from 'express';
import { z } from 'zod';
import type { Project, TrainingSnapshot, User } from '../shared/types';
import type { AiConfig, Generate } from './ai';
import { audit, type DB } from './database';
import { checkedUrl } from './network';
import { createSignal, extractSignal, isLinkedInProfileUrl, stripPersonal } from './signals';
import { hn } from './signal-sources/hn';
import { ashby, greenhouse, lever } from './signal-sources/job-boards';
import { web } from './signal-sources/web';
import {
  pullSources,
  type Connector,
  type FetchJson,
  type PullSource,
  type RawPost,
  type SourceQuery,
} from './signal-sources/types';
import { categoryKey, HttpError, positiveId, text, webUrl } from './validation';
import type { WebSearch } from './web-search';

const day = 86_400_000;
const maxPostsPerQuery = 25;
const connectors: Record<PullSource, Connector> = { hn, greenhouse, lever, ashby, web };
const boardSources: ReadonlySet<PullSource> = new Set(['greenhouse', 'lever', 'ashby']);
const inputSchema = z
  .object({
    source: z.enum(pullSources),
    query: text(120),
    board_token: text(100),
    enabled: z.boolean(),
  })
  .strict();
const createSchema = inputSchema.extend({
  query: inputSchema.shape.query.default(''),
  board_token: inputSchema.shape.board_token.default(''),
  enabled: inputSchema.shape.enabled.default(true),
});
const patchSchema = inputSchema.partial();
type QueryInput = z.infer<typeof inputSchema>;
type QueryRow = Omit<SourceQuery, 'enabled'> & { enabled: number };

const serialize = (row: QueryRow): SourceQuery => ({ ...row, enabled: Boolean(row.enabled) });

function categories(db: DB, project: Project) {
  const row = db
    .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
    .get(project.id, project.active_version) as { snapshot_json: string } | undefined;
  if (!row) return [];
  const snapshot = JSON.parse(row.snapshot_json) as TrainingSnapshot;
  return snapshot.rubric.categories?.map(({ name }) => name) ?? [];
}

function validateInput(db: DB, project: Project, input: QueryInput) {
  const { source, board_token, query } = input;
  if (boardSources.has(source) && !/^[A-Za-z0-9_-]{1,100}$/.test(board_token))
    throw new HttpError(400, 'Enter the board token from the public job board address.');
  if (!boardSources.has(source) && board_token)
    throw new HttpError(400, 'Only company job boards take a board token.');
  if (source === 'hn' && !query) throw new HttpError(400, 'Enter search terms for Hacker News.');
  if (stripPersonal(query) !== query)
    throw new HttpError(400, 'Remove contact details from the query.');
  if (
    source === 'web' &&
    input.enabled &&
    !categories(db, project).some((name) => categoryKey(name) === categoryKey(query))
  )
    throw new HttpError(400, 'Choose a published service category for web search.');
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
  };
}

export function createSignalPulls(deps: {
  db: DB;
  getProject: (db: DB, id: number, user?: User) => Project;
  getAiConfig: () => AiConfig;
  generate: Generate;
  fetchJson: FetchJson;
  webSearch: WebSearch;
}) {
  const { db } = deps;
  const path = '/api/projects/:projectId/signals/queries';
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
      const input = createSchema.parse(req.body);
      validateInput(db, project, input);
      const row = db.transaction(() => {
        const saved = db
          .prepare(
            `INSERT INTO signal_queries
          (project_id,source,query,board_token,enabled) VALUES (?,?,?,?,?) RETURNING *`,
          )
          .get(
            project.id,
            input.source,
            input.query,
            input.board_token,
            Number(input.enabled),
          ) as QueryRow;
        audit(db, project.id, req.user.name, 'signal_query.created', 'Source query #' + saved.id);
        return saved;
      })();
      res.status(201).json({ query: serialize(row) });
    });
    app.patch(path + '/:queryId', (req, res) => {
      const project = adminProject(req.user, req.params.projectId);
      const row = current(project.id, req.params.queryId);
      const input = { ...serialize(row), ...patchSchema.parse(req.body) };
      validateInput(db, project, input);
      const saved = db.transaction(() => {
        const updated = db
          .prepare(
            `UPDATE signal_queries SET source=?,query=?,board_token=?,enabled=?
          WHERE project_id=? AND id=? RETURNING *`,
          )
          .get(
            input.source,
            input.query,
            input.board_token,
            Number(input.enabled),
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
  }

  function remainsCurrent(query: SourceQuery) {
    if (!db.open) return false;
    const row = byId(query.project_id, query.id);
    return (
      row?.enabled &&
      row.last_run_at === query.last_run_at &&
      row.source === query.source &&
      row.query === query.query &&
      row.board_token === query.board_token
    );
  }

  async function runQuery(query: SourceQuery) {
    if (!remainsCurrent(query)) return;
    let error: string | null = null;
    try {
      const project = deps.getProject(db, query.project_id);
      const names = categories(db, project);
      const config = deps.getAiConfig();
      if (
        query.source === 'web' &&
        !names.some((name) => categoryKey(name) === categoryKey(query.query))
      ) {
        error = 'The service category is no longer in published training.';
        return;
      }
      const posts = await connectors[query.source](query, deps);
      let attempted = 0;
      for (const raw of posts) {
        if (!remainsCurrent(query) || attempted >= maxPostsPerQuery) break;
        const post = cleanPost(raw);
        if (
          !post ||
          db.prepare('SELECT 1 FROM signals WHERE project_id=? AND url=?').get(project.id, post.url)
        )
          continue;
        attempted++;
        try {
          const extracted = await extractSignal(
            { generate: deps.generate, config },
            {
              title: post.title,
              text: post.text,
              categories: names,
            },
          );
          if (remainsCurrent(query))
            createSignal(db, project, 'Automated source', post, {
              ...extracted,
              posted_at: raw.posted_at ?? extracted.posted_at,
            });
        } catch {
          error = 'One or more posts could not be processed.';
        }
      }
    } catch {
      error = 'Could not pull posts. Check the source configuration.';
    } finally {
      if (remainsCurrent(query))
        db.prepare('UPDATE signal_queries SET last_error=? WHERE project_id=? AND id=?').run(
          error,
          query.project_id,
          query.id,
        );
    }
  }

  const claim = db.transaction(
    (projectId: number, source: PullSource, stamp: string, cutoff: string) => {
      // Claim the source before outbound work so concurrent ticks or restarts respect its daily window.
      const changed = db
        .prepare(
          `INSERT INTO signal_pull_windows (project_id,source,last_run_at)
      SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM signal_queries WHERE project_id=? AND source=? AND enabled=1)
      ON CONFLICT(project_id,source) DO UPDATE SET last_run_at=excluded.last_run_at WHERE last_run_at<=?`,
        )
        .run(projectId, source, stamp, projectId, source, cutoff);
      if (!changed.changes) return [];
      return (
        db
          .prepare(
            `UPDATE signal_queries SET last_run_at=?
      WHERE project_id=? AND source=? AND enabled=1 RETURNING *`,
          )
          .all(stamp, projectId, source) as QueryRow[]
      ).map(serialize);
    },
  );

  let running = false;
  async function runDuePulls(now = new Date()) {
    if (running || !db.open) return;
    running = true;
    try {
      const groups = db
        .prepare('SELECT DISTINCT project_id,source FROM signal_queries WHERE enabled=1')
        .all() as Pick<SourceQuery, 'project_id' | 'source'>[];
      const stamp = now.toISOString();
      const cutoff = new Date(now.getTime() - day).toISOString();
      for (const group of groups) {
        if (!db.open) break;
        for (const query of claim(group.project_id, group.source, stamp, cutoff))
          await runQuery(query);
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
