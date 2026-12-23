import {
  context,
  createContextKey,
  ROOT_CONTEXT,
  trace,
  SpanKind,
  SpanStatusCode,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import type { DB } from './database';

// A private provider has no processors or exporters. Ignore inbound context and
// baggage, including client-supplied trace IDs. Async callbacks inherit the span.
context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
export const tracer = new BasicTracerProvider().getTracer('imt.requests');

export function currentTraceId(): string | null {
  return trace.getActiveSpan()?.spanContext().traceId ?? null;
}

const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const timestamp = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
const usageFilter = z
  .string()
  .min(1)
  .max(96)
  .refine((value) => !!identifier(value))
  .optional();
const filters = z
  .object({
    project_id: id.optional(),
    lead_id: id.optional(),
    actor_id: id.optional(),
    ai_only: z.literal('1').optional(),
    feature: usageFilter,
    provider: usageFilter,
    model: usageFilter,
    parent_trace_id: z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .optional(),
    trace_id: z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .optional(),
    outcome: z.enum(['success', 'error']).optional(),
    since: timestamp.optional(),
    until: timestamp.optional(),
    before: id.optional(),
    limit: id.max(100).default(50),
  })
  .strict()
  .refine((q) => !q.lead_id || !!q.project_id);

interface QualificationLink {
  qualification_run_id: number | null;
}
const qualificationKey = createContextKey('imt.requests.qualification');
export function linkQualification(runId: number) {
  const active = context.active().getValue(qualificationKey) as QualificationLink | undefined;
  if (active) active.qualification_run_id = runId;
}
interface Entry extends QualificationLink {
  parent_trace_id: string | null;
  trace_id: string;
  span_id: string;
  started_at: string;
  duration_ms: number;
  method: string;
  route: string;
  status: number;
  actor_id: number | null;
  project_id: number | null;
  lead_id: number | null;
}

function routeId(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

// Only short model identifiers belong in this view. Do not surface arbitrary
// settings URLs, keys, e-mail addresses or free text from the cost ledger.
export function identifier(value: string) {
  return /^[a-z0-9][a-z0-9_./:-]{0,95}$/i.test(value) &&
    !/canary|secret|password|cookie|authorization|token|bearer|tvly-|sk-|AIza|:\/\/|[a-z0-9]{30}/i.test(
      value,
    )
    ? value
    : '';
}

type Job = {
  project: number | null;
  lead?: number;
  name:
    'qualification' | 'dna' | 'dna-refresh' | 'signals' | 'mail-sync' | 'funnel-delivery' | 'dna-retention';
  parent?: string | null;
};
type Runner = <T>(job: Job, run: () => Promise<T>) => Promise<T>;
const runners = new WeakMap<DB, Runner>();
export function tracedJob<T>(db: DB, job: Job, run: () => Promise<T>) {
  const runner = runners.get(db);
  return runner ? runner(job, run) : run();
}

export function createRequestTelemetry(db: DB) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS request_history(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 trace_id TEXT NOT NULL UNIQUE, span_id TEXT NOT NULL,
 started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL, method TEXT NOT NULL,
 route TEXT NOT NULL,status INTEGER NOT NULL,actor_id INTEGER,
 project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
 lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE
 );
 CREATE INDEX IF NOT EXISTS request_history_project ON request_history(project_id, lead_id, id);
 CREATE INDEX IF NOT EXISTS request_history_actor ON request_history(actor_id,id);
 CREATE INDEX IF NOT EXISTS request_history_time ON request_history(started_at);
 `);
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('request_history') WHERE name='parent_trace_id'")
      .get()
  )
    db.exec('ALTER TABLE request_history ADD COLUMN parent_trace_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS request_history_parent ON request_history(parent_trace_id)');
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('request_history') WHERE name='qualification_run_id'",
      )
      .get()
  ) {
    db.exec(
      'ALTER TABLE request_history ADD COLUMN qualification_run_id INTEGER REFERENCES qualification_runs(id) ON DELETE SET NULL',
    );
  }
  const insert = db.prepare(`INSERT INTO request_history
 (qualification_run_id,parent_trace_id,trace_id,span_id,started_at,duration_ms,method,route,status,actor_id,project_id,lead_id)
 SELECT (SELECT id FROM qualification_runs WHERE @qualification_run_id IS NOT NULL AND id=@qualification_run_id AND project_id=@project_id AND lead_id=@lead_id),@parent_trace_id,@trace_id,@span_id,@started_at,@duration_ms,@method,@route,@status,@actor_id,@project_id,@lead_id
 WHERE (@project_id IS NULL OR EXISTS (SELECT 1 FROM projects WHERE id=@project_id))
 AND (@lead_id IS NULL OR EXISTS (SELECT 1 FROM leads WHERE project_id=@project_id AND id=@lead_id))`);
  const pending: Entry[] = [];
  let scheduled = false;
  let dropped = 0;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      if (!db.open) {
        pending.length = 0;
        return;
      }
      for (const row of pending.splice(0, 32)) {
        try {
          insert.run(row);
        } catch {
          dropped++;
        }
      }
      if (pending.length) schedule();
    });
  }

  function attachWorkers(
    withSink: <T>(project: number | null, run: () => Promise<T>) => Promise<T>,
  ) {
    runners.set(db, async (job, run) => {
      const parent = job.parent === undefined ? currentTraceId() : job.parent;
      const started_at = new Date().toISOString();
      const start = performance.now();
      return tracer.startActiveSpan(
        job.name,
        { kind: SpanKind.CONSUMER },
        ROOT_CONTEXT,
        async (span) => {
          const { traceId, spanId } = span.spanContext();
          const link: QualificationLink = { qualification_run_id: null };
          let status = 500;
          try {
            const result = await context.with(
              context.active().setValue(qualificationKey, link),
              () => withSink(job.project, run),
            );
            status = 200;
            return result;
          } finally {
            if (status >= 400) span.setStatus({ code: SpanStatusCode.ERROR });
            span.end();
            if (pending.length >= 256) dropped++;
            else {
              pending.push({
                ...link,
                trace_id: traceId,
                span_id: spanId,
                parent_trace_id: parent,
                started_at,
                duration_ms: Math.round(performance.now() - start),
                method: 'JOB',
                route: job.name,
                status,
                actor_id: null,
                project_id: job.project,
                lead_id: job.lead ?? null,
              });
              schedule();
            }
          }
        },
      );
    });
  }
  const middleware: RequestHandler = (req, res, next) => {
    const apiRequest = req.path.startsWith('/api/');
    const started_at = new Date().toISOString();
    const start = performance.now();
    const method = /^(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)$/.test(req.method)
      ? req.method
      : 'OTHER';
    const span = tracer.startSpan(method, { kind: SpanKind.SERVER }, ROOT_CONTEXT);
    const { traceId, spanId } = span.spanContext();
    const link: QualificationLink = { qualification_run_id: null };
    const finish = () => {
      res.off('finish', finish);
      res.off('close', finish);
      // Use only a registered Express route template. Never use originalUrl,
      // path segments, status text, headers, query parameters or request bodies.
      const template: unknown = req.route?.path ?? res.locals.telemetryTemplate;
      const route =
        typeof template === 'string' && template.startsWith('/api/')
          ? template.slice(0, 200)
          : '/api/*';
      // A streamed answer commits 200 before it runs; its real outcome is in assistantOutcome.
      const streamed = (res.locals.assistantOutcome as { status?: unknown } | undefined)?.status;
      const status = !res.writableFinished
        ? 499
        : typeof streamed === 'number' && Number.isInteger(streamed)
          ? streamed
          : res.statusCode;
      span.updateName(method + ' ' + route);
      span.setAttribute('http.response.status_code', status);
      if (status >= 400) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
      // No persistence of static files, public tracking links or unauthenticated
      // traffic. Avoid generating another row every time the history is read.
      if (
        !req.user ||
        !apiRequest ||
        route === '/api/admin/ai-service-logs' ||
        route.startsWith('/api/admin/request-history')
      ) return;
      // Reading stored DNA must make no database writes, even for request history.
      if (
        (method === 'GET' || method === 'HEAD') &&
        route === '/api/projects/:projectId/leads/:leadId/dna'
      )
        return;
      if (pending.length >= 256) {
        dropped++;
        return;
      }
      const project_id = routeId(req.params?.projectId) ?? res.locals.telemetryProject ?? null;
      pending.push({
        ...link,
        parent_trace_id: null,
        trace_id: traceId,
        span_id: spanId,
        started_at,
        duration_ms: Math.round(performance.now() - start),
        method,
        route,
        status,
        actor_id: req.user.id,
        project_id,
        lead_id: project_id
          ? (routeId(req.params?.leadId) ?? res.locals.telemetryLead ?? null)
          : null,
      });
      schedule();
    };
    res.once('finish', finish);
    res.once('close', finish);
    context.with(trace.setSpan(ROOT_CONTEXT, span).setValue(qualificationKey, link), next);
  };

  function install(
    app: Express,
    prices: () => (model: string, input: number | null, output: number | null) => number | null,
  ) {
    // Express restores req.params during error unwinding. Preserve route
    // values only. The history INSERT independently checks project ownership.
    app.param('projectId', (req, res, next, value) => {
      res.locals.telemetryProject = routeId(value);
      if (req.route?.path) res.locals.telemetryTemplate = req.route.path;
      next();
    });
    app.param('leadId', (req, res, next, value) => {
      res.locals.telemetryLead = routeId(value);
      if (req.route?.path) res.locals.telemetryTemplate = req.route.path;
      next();
    });
    app.get('/api/admin/request-history', (req, res) => {
      if (req.user?.role !== 'admin' || req.viewAs)
        return res.status(403).json({ error: 'Manager access required.' });
      res.set('Cache-Control', 'no-store');
      const parsed = filters.safeParse(req.query);
      if (!parsed.success)
        return res.status(400).json({ error: 'Invalid request history filters.' });
      const q = parsed.data;
      const where = ['1=1'];
      const params: (string | number)[] = [];
      function add(condition: string, value: string | number | undefined) {
        if (value !== undefined) {
          where.push(condition);
          params.push(value);
        }
      }
      add('project_id=?', q.project_id);
      add('lead_id=?', q.lead_id);
      add('actor_id=?', q.actor_id);
      add('trace_id=?', q.trace_id);
      add('parent_trace_id=?', q.parent_trace_id);
      add('started_at>=?', q.since);
      add('started_at<=?', q.until);
      add('id<?', q.before);
      if (q.outcome) where.push(q.outcome === 'error' ? 'status>=400' : 'status<400');
      if (q.ai_only || q.feature || q.provider || q.model) {
        const match = [
          'u.trace_id=request_history.trace_id',
          'u.project_id=request_history.project_id',
          '(request_history.lead_id IS NULL OR u.lead_id=request_history.lead_id)',
        ];
        for (const field of ['feature', 'provider', 'model'] as const) {
          const value = q[field];
          if (value) {
            match.push('u.' + field + '=? COLLATE NOCASE');
            params.push(value);
          }
        }
        const isWorkspace = q.project_id === undefined;
        // Provider attempts include repairs, unsuccessful calls and qualification
        // runs whose tokens live on qualification_runs rather than ai_usage_events.
        const op = ['o.trace_id=request_history.trace_id'];
        if (q.ai_only) op.push('o.ai=1');
        const values: string[] = [];
        for (const field of ['feature', 'provider', 'model'] as const) {
          if (q[field]) {
            op.push('o.' + field + '=? COLLATE NOCASE');
            values.push(q[field]);
          }
        }
        let condition =
          '(EXISTS (SELECT 1 FROM ai_usage_events u WHERE ' + match.join(' AND ') + ')';
        condition +=
          ' OR EXISTS (SELECT 1 FROM request_operations o WHERE o.project_id=request_history.project_id AND ' +
          op.join(' AND ') +
          ')';
        if (!q.feature || q.feature.toLowerCase() === 'qualification') {
          const runMatch = [
            'r.id=request_history.qualification_run_id',
            'r.project_id=request_history.project_id',
            'r.lead_id=request_history.lead_id',
          ];
          params.push(...values);
          for (const field of ['provider', 'model'] as const) {
            if (q[field]) {
              runMatch.push('r.' + field + '=? COLLATE NOCASE');
              params.push(q[field]);
            }
          }
          condition +=
            ' OR EXISTS (SELECT 1 FROM qualification_runs r WHERE ' + runMatch.join(' AND ') + ')';
        } else params.push(...values);
        if (isWorkspace) {
          condition +=
            ' OR (request_history.project_id IS NULL AND EXISTS (SELECT 1 FROM workspace_operations o WHERE ' +
            op.join(' AND ') +
            '))';
          params.push(...values);
        }
        where.push(condition + ')');
      }
      const rows = db
        .prepare(
          'SELECT * FROM request_history WHERE ' +
            where.join(' AND ') +
            ' ORDER BY id DESC LIMIT ?',
        )
        .all(...params, q.limit + 1) as (Entry & { id: number })[];
      const more = rows.length > q.limit;
      if (more) rows.pop();
      const usage =
        db.prepare(`SELECT feature,funding,provider,model,input_tokens,output_tokens,
       CASE WHEN funding='agy' THEN 0 ELSE cost_micros END cost_micros,
       CASE WHEN funding='agy' THEN 'none' ELSE cost_source END cost_source
     FROM ai_usage_events WHERE trace_id=? AND project_id=? AND (? IS NULL OR lead_id=?) ORDER BY id LIMIT 101`);
      const saved = db.prepare(
        'SELECT id AS run_id, funding, provider, model, input_tokens, output_tokens FROM qualification_runs WHERE project_id=? AND lead_id=? AND id=?',
      );
      const price = prices();
      const items = rows.map((row) => {
        const events: Array<{ provider: string; model: string; [key: string]: unknown }> =
          row.project_id
            ? (usage.all(row.trace_id, row.project_id, row.lead_id, row.lead_id) as {
                provider: string;
                model: string;
              }[])
            : [];
        if (row.qualification_run_id && row.project_id && row.lead_id) {
          const run = saved.get(row.project_id, row.lead_id, row.qualification_run_id) as
            | {
                run_id: number;
                funding: string;
                provider: string;
                model: string;
                input_tokens: number | null;
                output_tokens: number | null;
              }
            | undefined;
          if (run) {
            const cost_micros = run.funding === 'agy' ? 0 : price(run.model, run.input_tokens, run.output_tokens);
            events.unshift({
              ...run,
              feature: 'qualification',
              cost_micros,
              cost_source: run.funding === 'agy' || cost_micros === null ? 'none' : 'price_table',
            });
          }
        }
        return {
          ...row,
          usage_truncated: events.length > 100,
          usage: events.slice(0, 100).map((event) => ({
            ...event,
            provider: identifier(event.provider),
            model: identifier(event.model),
          })),
        };
      });
      res.json({
        items,
        next_before: more ? rows.at(-1)!.id : null,
        dropped,
        capture_payloads: !!db
          .prepare("SELECT 1 FROM settings WHERE key='inspection_session' AND value<>''")
          .get(),
      });
    });
  }
  return { middleware, install, attachWorkers };
}
