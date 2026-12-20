import { randomUUID } from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import { z } from 'zod';
import { audit, type DB, type Secrets } from './database';
import { withOperations } from './operations';
import { computeCostMicros, getAiPriceTable } from './ai-cost';
import { identifier, type createRequestTelemetry } from './request-telemetry';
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
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number')
    return Number.isFinite(value) && Math.abs(value) < 1_000_000 ? value : hidden;
  if (Array.isArray(value)) {
    const items = value.slice(0, 48).map((item) => clean(item, depth + 1));
    if (value.length > 48) items.push('[truncated]');
    return items;
  }
  if (!value || typeof value !== 'object') return hidden;
  const record: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'offers' && Array.isArray(v)) {
      record.offers = v.slice(0, 12).map((o) => clean(o?.name, depth + 1));
      continue;
    }
    if (!allowed.has(k)) {
      record.omitted = hidden;
      continue;
    }
    // System text is a fixed local instruction from one of three discovery prompts.
    if (depth === 0 && k === 'system' && typeof v === 'string')
      record[k] = v.length > 8000 ? v.slice(0, 8000) + ' [truncated]' : v;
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
// A model response can contain a copy of an entire page, contact or document.
// Outside discovery retain only safe structural fields and enum/numeric answers.
function structured(value: unknown, depth = 0): unknown {
  if (depth > 6) return hidden;
  if (Array.isArray(value)) {
    const items = value.slice(0, 48).map((v) => structured(v, depth + 1));
    if (value.length > 48) items.push('[truncated]');
    return items;
  }
  if (!value || typeof value !== 'object') return hidden;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (
      /^(input|result|criteria|exclusions|evidence_index|answers|questions|results|companies|checks|services|service_fit)$/.test(
        key,
      )
    ) {
      out[key] = structured(v, depth + 1);
    } else if (
      /^(score|confidence|id|count|training_version|invalid_format|missing_rules|invalid_citations|disputed_exclusions)$/.test(
        key,
      ) &&
      typeof v === 'number' &&
      Number.isFinite(v) &&
      Math.abs(v) < 1000000
    )
      out[key] = v;
    else if (
      /^(decision|outcome|fit|kind|status|id|choice)$/.test(key) &&
      typeof v === 'string' &&
      /^(MATCH|NO_MATCH|UNKNOWN|NOT_A_TARGET|NEEDS_REVIEW|QUALIFIED|GOOD|POSSIBLE|NONE|website|provided_list|dna_capture|job_posting|lead_record|E[0-9]{1,5})$/.test(
        v,
      )
    )
      out[key] = v;
    else if (key === 'source_ids' && Array.isArray(v))
      out[key] = v.filter((x) => typeof x === 'string' && /^E[0-9]{1,5}$/.test(x)).slice(0, 48);
    else if (key === 'ok' && typeof v === 'boolean') out[key] = v;
    else out.omitted = hidden;
  }
  return out;
}
function captureContent(value: unknown, discovery: boolean) {
  if (discovery) return clean(value);
  const body = value as { system?: unknown; input?: unknown; result?: unknown };
  const filtered = structured({ input: body.input, result: body.result }) as Record<
    string,
    unknown
  >;
  if (typeof body.system === 'string') {
    filtered.system =
      body.system.length > 12000 ? body.system.slice(0, 12000) + ' [truncated]' : body.system;
  }
  return filtered;
}
export function pruneInspection(db: DB, nowMs = Date.now()) {
  const cutoff = new Date(nowMs - 30 * 86400000).toISOString();
  db.prepare('DELETE FROM inspection_payloads WHERE expires<=?').run(nowMs);
  db.prepare(
    'DELETE FROM request_history WHERE started_at<? OR id <= (SELECT id FROM request_history ORDER BY id DESC LIMIT 1 OFFSET 50000)',
  ).run(cutoff);
  for (const table of ['request_operations', 'workspace_operations'])
    db.prepare(
      'DELETE FROM ' +
        table +
        ' WHERE started_at<? OR rowid <= (SELECT rowid FROM ' +
        table +
        ' ORDER BY rowid DESC LIMIT 1 OFFSET 50000)',
    ).run(cutoff);
}
export function eraseInspection(db: DB, project: number) {
  db.prepare('DELETE FROM inspection_payloads WHERE project_id=?').run(project);
  db.prepare('UPDATE inspection_epochs SET epoch=hex(randomblob(16)) WHERE project_id=?').run(
    project,
  );
}
export function installInspection(
  app: Express,
  db: DB,
  secrets: Secrets,
  telemetry: ReturnType<typeof createRequestTelemetry>,
) {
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
  // Preserve existing metadata while widening opt-in capture scope. Older
  // discovery-only consent cannot authorize inspection of all project prompts.
  db.transaction(() => {
    const fields = db
      .prepare("SELECT name FROM pragma_table_info('request_operations')")
      .pluck()
      .all();
    if (!fields.includes('attempt')) {
      db.exec(
        "DELETE FROM inspection_payloads; DELETE FROM settings WHERE key='inspection_session';",
      );
    }
    for (const definition of [
      'attempt INTEGER NOT NULL DEFAULT 1',
      'destination TEXT',
      'feature TEXT',
      'error_code TEXT',
      'cached_tokens INTEGER',
      'reasoning_tokens INTEGER',
      'cost_micros INTEGER',
      'parent_span_id TEXT',
      'ai INTEGER NOT NULL DEFAULT 0',
    ]) {
      if (!fields.includes(definition.split(' ')[0]))
        db.exec('ALTER TABLE request_operations ADD COLUMN ' + definition);
    }
    db.exec(`
     CREATE TABLE IF NOT EXISTS workspace_operations AS SELECT * FROM request_operations WHERE 0;
     CREATE UNIQUE INDEX IF NOT EXISTS workspace_spans ON workspace_operations(trace_id,span_id);
     CREATE INDEX IF NOT EXISTS workspace_operations_time ON workspace_operations(started_at);
     CREATE INDEX IF NOT EXISTS request_operations_time ON request_operations(started_at);
     CREATE TRIGGER IF NOT EXISTS remove_request_operations AFTER DELETE ON request_history BEGIN
       DELETE FROM request_operations WHERE project_id=OLD.project_id AND trace_id=OLD.trace_id;
       DELETE FROM workspace_operations WHERE OLD.project_id IS NULL AND trace_id=OLD.trace_id;
     END;
     CREATE TABLE IF NOT EXISTS inspection_epochs(project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, epoch TEXT NOT NULL);
     INSERT OR IGNORE INTO inspection_epochs(project_id,epoch) SELECT id,hex(randomblob(16)) FROM projects;
     CREATE TRIGGER IF NOT EXISTS start_inspection_epoch AFTER INSERT ON projects BEGIN
       INSERT INTO inspection_epochs(project_id,epoch) VALUES(NEW.id,hex(randomblob(16)));
     END;
    `);
    for (const table of ['request_operations', 'workspace_operations']) {
      if (!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='funding'").get(table))
        db.exec(`ALTER TABLE ${table} ADD COLUMN funding TEXT`);
    }
    // A batch prompt can contain several leads. Clear every payload in this
    // project on erasure and invalidate in-flight payloads, including batches.
    for (const [suffix, action] of [
      ['lead', 'DELETE ON leads'],
      [
        'erasure',
        "UPDATE OF contact_name,contact_phone,contact_email ON leads WHEN (NEW.contact_name='' AND OLD.contact_name<>'') OR (NEW.contact_phone='' AND OLD.contact_phone<>'') OR (NEW.contact_email='' AND OLD.contact_email<>'')",
      ],
      ['contact', 'DELETE ON lead_contacts'],
    ]) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS clear_inspection_${suffix} AFTER ${action} BEGIN
        DELETE FROM inspection_payloads WHERE project_id=OLD.project_id;
        UPDATE inspection_epochs SET epoch=hex(randomblob(16)) WHERE project_id=OLD.project_id;
      END;`);
    }
  })();
  const epoch = db.prepare('SELECT epoch FROM inspection_epochs WHERE project_id=?').pluck();
  const enabled = db.prepare("SELECT value FROM settings WHERE key='inspection_session'").pluck();
  const session = () => String(enabled.get() || '');
  const cleanup = () => {
    if (db.open)
      try {
        pruneInspection(db);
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
  const fields =
    'trace_id,span_id,started_at,duration_ms,operation,provider,model,status,ok,input_tokens,output_tokens,units,attempt,destination,feature,error_code,cached_tokens,reasoning_tokens,cost_micros,parent_span_id,ai,funding';
  const placeholders = fields
    .split(',')
    .map(() => '?')
    .join(',');
  const insert = db.prepare(
    'INSERT INTO request_operations(' +
      fields +
      ',project_id) SELECT ' +
      placeholders +
      ',id FROM projects WHERE id=?',
  );
  const workspace = db.prepare(
    'INSERT INTO workspace_operations(' + fields + ') VALUES(' + placeholders + ')',
  );
  const store = db.prepare(
    'INSERT INTO inspection_payloads(project_id,trace_id,span_id,ciphertext,expires) VALUES(?,?,?,?,?)',
  );
  function withSink<T>(project: number | null, run: () => T): T {
    let start = '';
    let generation: unknown;
    try {
      if (project !== null) {
        start = session();
        generation = epoch.get(project);
      }
    } catch {
      start = '';
      dropped++;
    }
    return withOperations((event, read) => {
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
      const attempt = event.attempt;
      let ciphertext = '';
      if (start && read) {
        try {
          const discovery = [
            'Search templates',
            'Buyer screening',
            'Evidence verification',
            'Tavily search',
            'Google Places search',
            'Web search',
            'Discovery preview',
          ].includes(operation);
          const text = JSON.stringify(captureContent(read(), discovery));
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
          const cost =
            event.funding === 'agy' ? 0 : event.ai && model
              ? computeCostMicros(
                  input_tokens ?? null,
                  output_tokens ?? null,
                  model,
                  getAiPriceTable(db),
                )
              : null;
          const values = [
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
            attempt,
            event.destination ?? null,
            identifier(event.feature ?? ''),
            event.error_code ?? null,
            event.cached_tokens ?? null,
            event.reasoning_tokens ?? null,
            cost,
            event.parent_span_id,
            Number(!!event.ai),
            event.funding ?? null,
          ];
          if (project === null) {
            workspace.run(...values);
            return;
          }
          if (!generation || epoch.get(project) !== generation) {
            dropped++;
            return;
          }
          const saved = insert.run(...values, project);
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
    }, run);
  }
  telemetry.attachWorkers(withSink);
  app.use('/api', (req, _res, next) => {
    if (!req.user || req.viewAs || req.path.startsWith('/admin/request-history')) return next();
    const project = Number(/^\/projects\/([1-9]\d*)(?:\/|$)/.exec(req.path)?.[1]);
    return withSink(Number.isSafeInteger(project) ? project : null, next);
  });
  app.get('/api/admin/request-history/:projectId/:traceId/operations', manager, (req, res) => {
    const project = z.coerce
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .parse(req.params.projectId);
    const trace = z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .parse(req.params.traceId);
    if (
      !db
        .prepare('SELECT 1 FROM request_history WHERE project_id IS ? AND trace_id=?')
        .get(project || null, trace)
    )
      throw new HttpError(404, 'Request not found.');
    const table = project ? 'request_operations' : 'workspace_operations';
    const where = project
      ? 'o.project_id=? AND o.trace_id=?'
      : 'o.project_id IS NULL AND o.trace_id=?';
    const keys = project ? [project, trace] : [trace];
    const rows = db
      .prepare(
        `SELECT o.*,p.ciphertext FROM ${table} o LEFT JOIN inspection_payloads p ON p.project_id=o.project_id AND p.trace_id=o.trace_id AND p.span_id=o.span_id AND p.expires>? WHERE ${where} ORDER BY o.started_at,o.rowid LIMIT 201`,
      )
      .all(Date.now(), ...keys) as Array<{ ciphertext: string | null; [key: string]: unknown }>;
    // A low-level HTTP span, a visible AI generation and a ledger line can all
    // describe the same invocation. Include AI operations exactly once.
    const totals = db
      .prepare(
        `SELECT COUNT(CASE WHEN ai=1 THEN 1 END) calls,
      CASE WHEN COUNT(CASE WHEN ai=1 AND input_tokens IS NULL THEN 1 END)=0 THEN SUM(CASE WHEN ai=1 THEN input_tokens END) END input_tokens,
      CASE WHEN COUNT(CASE WHEN ai=1 AND output_tokens IS NULL THEN 1 END)=0 THEN SUM(CASE WHEN ai=1 THEN output_tokens END) END output_tokens,
      CASE WHEN COUNT(CASE WHEN ai=1 AND cost_micros IS NULL THEN 1 END)=0 THEN SUM(CASE WHEN ai=1 THEN cost_micros END) END cost_micros,
      SUM(units) units FROM ${table} o WHERE ${where}`,
      )
      .get(...keys);
    const capture = !!session();
    if (capture && rows.some((r) => r.ciphertext))
      audit(db, project, req.user.name, 'inspection.read', trace);
    res.json({
      totals,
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
