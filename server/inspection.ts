import { randomUUID } from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { audit, type DB, type Secrets } from './database';
import { withOperations } from './operations';
import { identifier } from './request-telemetry';
import { HttpError } from './validation';

const allowed = new Set(
  'system input result query vendors listings domain companies proposed checks results queries slots id service industry phrase terms reason decision supported brief offers today niche requested_zone'.split(
    ' ',
  ),
);
const hidden = '[redacted]';
function clean(value: unknown, depth = 0): unknown {
  if (depth > 6) return hidden;
  if (typeof value === 'string') {
    if (
      /[@<>]|https?:|www\.|(?:\d[\s().+-]*){7}|(?:sk-|tvly-|AIza|bearer|password|cookie|credential|secret|token|authorization|api[_ -]?key|private key|canary)|[a-z0-9_-]{26}/i.test(
        value,
      )
    )
      return hidden;
    return value.length > 500 ? value.slice(0, 500) + ' [truncated]' : value;
  }
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (Array.isArray(value)) return value.slice(0, 48).map((item) => clean(item, depth + 1));
  if (!value || typeof value !== 'object') return hidden;
  const record: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'offers' && Array.isArray(v)) {
      record.offers = v.slice(0, 12).map((o) => clean(o?.name, depth + 1));
      continue;
    }
    if (!allowed.has(k)) continue;
    // System text is a fixed local instruction from one of three discovery prompts.
    if (depth === 0 && k === 'system' && typeof v === 'string') record[k] = v.slice(0, 8000);
    else record[k] = clean(v, depth + 1);
  }
  return record;
}
const manager: RequestHandler = (req, res, next) => {
  if (req.user?.role !== 'admin' || req.viewAs)
    return void res.status(403).json({ error: 'Manager access required.' });
  res.set('Cache-Control', 'no-store');
  next();
};
export function installInspection(app: Express, db: DB, secrets: Secrets) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS request_operations(
 id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 trace_id TEXT NOT NULL,span_id TEXT NOT NULL,started_at TEXT NOT NULL,duration_ms INTEGER NOT NULL,
 operation TEXT NOT NULL, provider TEXT, model TEXT, status INTEGER,ok INTEGER NOT NULL,
 input_tokens INTEGER, output_tokens INTEGER, units INTEGER, UNIQUE(project_id,trace_id,span_id));
 CREATE TABLE IF NOT EXISTS inspection_payloads(
 project_id INTEGER NOT NULL,trace_id TEXT NOT NULL,span_id TEXT NOT NULL,
 ciphertext TEXT NOT NULL,expires INTEGER NOT NULL,
 PRIMARY KEY(project_id,trace_id,span_id),
 FOREIGN KEY(project_id,trace_id,span_id) REFERENCES request_operations(project_id,trace_id,span_id) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS inspection_expiry ON inspection_payloads(expires);
 `);
  const enabled = db.prepare("SELECT value FROM settings WHERE key='inspection_session'").pluck();
  const session = () => String(enabled.get() || '');
  const purge = db.prepare('DELETE FROM inspection_payloads WHERE expires<=?');
  const cleanup = () => {
    if (db.open)
      try {
        purge.run(Date.now());
      } catch {
        dropped++;
      }
  };
  let dropped = 0,
    pending = 0;
  cleanup();
  const timer = setInterval(() => {
    if (!db.open) clearInterval(timer);
    else cleanup();
  }, 60000);
  timer.unref();
  const path = '/api/admin/request-history/capture';
  app.get(path, manager, (_req, res) => res.json({ enabled: !!session(), dropped }));
  app.put(path, manager, (req, res) => {
    const data = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    db.transaction(() => {
      db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('inspection_session',?)").run(
        data.enabled ? randomUUID() : '',
      );
      if (!data.enabled) db.exec('DELETE FROM inspection_payloads');
      audit(
        db,
        null,
        req.user.name,
        'inspection.capture',
        data.enabled ? 'enabled' : 'disabled and cleared',
      );
    })();
    res.json({ enabled: data.enabled, dropped });
  });
  const insert = db.prepare(
    'INSERT INTO request_operations(project_id,trace_id,span_id,started_at,duration_ms,operation,provider,model,status,ok,input_tokens,output_tokens,units) SELECT id,?,?,?,?,?,?,?,?,?,?,?,? FROM projects WHERE id=?',
  );
  const store = db.prepare(
    'INSERT INTO inspection_payloads(project_id,trace_id,span_id,ciphertext,expires) VALUES(?,?,?,?,?)',
  );
  app.use('/api/projects/:projectId', (req, _res, next) => {
    const project = Number(req.params.projectId);
    if (!Number.isSafeInteger(project) || project < 1) return next();
    const discovery =
      req.method === 'POST' && /^\/(?:leads\/discover|training\/publish)\/?$/.test(req.path);
    let start = '';
    try {
      if (discovery) start = session();
    } catch {
      dropped++;
    }
    withOperations((event, read) => {
      if (!db.open || pending >= 256) {
        dropped++;
        return;
      }
      const {
        trace_id,
        span_id,
        operation,
        provider,
        model,
        started_at,
        duration_ms,
        ok,
        status,
        input_tokens,
        output_tokens,
        units,
      } = event;
      let ciphertext = '';
      if (start && read) {
        try {
          const text = JSON.stringify(clean(read()));
          if (Buffer.byteLength(text) <= 24576) ciphertext = secrets.encrypt(text);
          else dropped++;
        } catch {
          dropped++;
        }
      }
      pending++;
      setImmediate(() => {
        pending--;
        if (!db.open) return;
        try {
          const saved = insert.run(
            trace_id,
            span_id,
            started_at,
            duration_ms,
            operation,
            identifier(provider || ''),
            identifier(model || ''),
            status ?? null,
            Number(ok),
            input_tokens ?? null,
            output_tokens ?? null,
            units ?? null,
            project,
          );
          if (saved.changes && ciphertext && session() === start) {
            if (
              Number(db.prepare('SELECT COUNT(*) FROM inspection_payloads').pluck().get()) >= 1000
            ) {
              dropped++;
              return;
            }
            store.run(project, trace_id, span_id, ciphertext, Date.now() + 86400000);
          }
        } catch {
          dropped++;
        }
      });
    }, next);
  });
  app.get('/api/admin/request-history/:projectId/:traceId/operations', manager, (req, res) => {
    const project = z.coerce.number().int().positive().parse(req.params.projectId);
    const trace = z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .parse(req.params.traceId);
    if (
      !db
        .prepare('SELECT 1 FROM request_history WHERE project_id=? AND trace_id=?')
        .get(project, trace)
    )
      throw new HttpError(404, 'Request not found.');
    const rows = db
      .prepare(
        `SELECT o.*,p.ciphertext FROM request_operations o LEFT JOIN inspection_payloads p ON p.project_id=o.project_id AND p.trace_id=o.trace_id AND p.span_id=o.span_id AND p.expires>? WHERE o.project_id=? AND o.trace_id=? ORDER BY o.started_at,o.id LIMIT 201`,
      )
      .all(Date.now(), project, trace) as Array<{
      ciphertext: string | null;
      [key: string]: unknown;
    }>;
    const capture = !!session();
    if (capture && rows.some((r) => r.ciphertext))
      audit(db, project, req.user.name, 'inspection.read', trace);
    res.json({
      truncated: rows.length > 200,
      items: rows.slice(0, 200).map(({ ciphertext, ...row }) => {
        if (capture && ciphertext?.startsWith('enc:v1:'))
          try {
            return { ...row, payload: JSON.parse(secrets.decrypt(ciphertext)) };
          } catch {
            dropped++;
          }
        return row;
      }),
    });
  });
}
