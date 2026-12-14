import { context, ROOT_CONTEXT, trace, SpanKind, SpanStatusCode } from '@opentelemetry/api';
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

interface Entry {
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
  return /^[a-z0-9][a-z0-9_./:-]{0,95}$/i.test(value) && !/sk-|AIza|:\/\/|[a-z0-9]{30}/i.test(value)
    ? value
    : '';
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
  const insert = db.prepare(`INSERT INTO request_history
 (trace_id,span_id,started_at,duration_ms,method,route,status,actor_id,project_id,lead_id)
 SELECT @trace_id,@span_id,@started_at,@duration_ms,@method,@route,@status,@actor_id,@project_id,@lead_id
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

  const middleware: RequestHandler = (req, res, next) => {
    const apiRequest = req.path.startsWith('/api/');
    const started_at = new Date().toISOString();
    const start = performance.now();
    const method = /^(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)$/.test(req.method)
      ? req.method
      : 'OTHER';
    const span = tracer.startSpan(method, { kind: SpanKind.SERVER }, ROOT_CONTEXT);
    const { traceId, spanId } = span.spanContext();
    const finish = () => {
      res.off('finish', finish);
      res.off('close', finish);
      // Use only a registered Express route template. Never use originalUrl,
      // path segments, status text, headers, query parameters or request bodies.
      const template: unknown = req.route?.path;
      const route =
        typeof template === 'string' && template.startsWith('/api/')
          ? template.slice(0, 200)
          : '/api/*';
      const status = res.writableFinished ? res.statusCode : 499;
      span.updateName(method + ' ' + route);
      span.setAttribute('http.response.status_code', status);
      if (status >= 400) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
      // No persistence of static files, public tracking links or unauthenticated
      // traffic. Avoid generating another row every time the history is read.
      if (!req.user || !apiRequest || route.startsWith('/api/admin/request-history')) return;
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
      const project_id = routeId(req.params?.projectId);
      pending.push({
        trace_id: traceId,
        span_id: spanId,
        started_at,
        duration_ms: Math.round(performance.now() - start),
        method,
        route,
        status,
        actor_id: req.user.id,
        project_id,
        lead_id: project_id ? routeId(req.params?.leadId) : null,
      });
      schedule();
    };
    res.once('finish', finish);
    res.once('close', finish);
    context.with(trace.setSpan(ROOT_CONTEXT, span), next);
  };

  function install(app: Express) {
    app.get('/api/admin/request-history', (req, res) => {
      if (req.user?.role !== 'admin' || req.viewAs)
        return res.status(403).json({ error: 'Manager access required.' });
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
        where.push('EXISTS (SELECT 1 FROM ai_usage_events u WHERE ' + match.join(' AND ') + ')');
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
        db.prepare(`SELECT feature,provider,model,input_tokens,output_tokens,cost_micros,cost_source
     FROM ai_usage_events WHERE trace_id=? AND project_id=? AND (? IS NULL OR lead_id=?) ORDER BY id LIMIT 101`);
      const items = rows.map((row) => {
        const events = row.project_id
          ? (usage.all(row.trace_id, row.project_id, row.lead_id, row.lead_id) as {
              provider: string;
              model: string;
            }[])
          : [];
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
  return { middleware, install };
}
