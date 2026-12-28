import type { Express } from 'express';
import { z } from 'zod';
import {
  serviceModel,
  serviceOutcome,
  serviceTasks,
  type Engine,
  type ServiceEntry,
  type ServicePage,
  type ServiceRow,
} from '../shared/ai-service-log';
import { adminOnly, recheckAdminWrite } from './auth';
import { bridgeRequest } from './agy-http';
import { agyBridge, codexBridge, extraBridges, type BridgeRoute } from './funding';
import type { DB } from './database';
import { installAttempts } from './service-attempt';

const count = z.int().nonnegative();
const id = z
  .string()
  .regex(/^[a-f0-9]{32}$/)
  .nullable();
const record = z.object({
  started_at: z.iso.datetime(),
  duration_ms: count,
  op: z.enum(serviceTasks),
  phase: z.enum(['run', 'lease', 'chat_open', 'chat_step']),
  trace_id: id,
  call_id: id,
  project_id: z.int().positive().nullable(),
  model: z.unknown().transform(serviceModel),
  outcome: z.string().transform(serviceOutcome),
  queue_ms: count,
  exit_code: z.int().nullable(),
  first_output_ms: count.nullable(),
  input_chars: count.nullable(),
  output_chars: count.nullable(),
});
type Remote = z.output<typeof record> & { engine: Engine };

async function readBridge(
  route: BridgeRoute | null,
  since: string,
): Promise<{
  status: ServicePage['bridges']['agy'];
  entries: Remote[];
}> {
  if (!route) return { status: 'not configured', entries: [] };
  try {
    const result = await bridgeRequest(
      `/logs?since=${encodeURIComponent(since)}&limit=5000`,
      4000,
      undefined,
      undefined,
      undefined,
      route,
    );
    if (result.status === 404) return { status: 'log not available yet', entries: [] };
    const data = result.body.entries;
    if (result.status === 200 && Array.isArray(data) && data.length <= 5000) {
      const entries: Remote[] = [];
      for (const raw of data) {
        // Project just the protocol fields. Never forward remote error text, URLs or arbitrary labels.
        const item = record.safeParse(raw);
        if (!item.success || item.data.started_at < since) continue;
        const row = item.data;
        if ([row.model, row.call_id, row.trace_id].some((v) => v?.includes(route.token))) continue;
        entries.push({ ...row, engine: route.engine });
      }
      return { status: 'online', entries };
    }
  } catch {
    /* A bridge may be restarting. Keep the other sources available. */
  }
  return { status: 'unreachable', entries: [] };
}

function merge(db: DB, since: string, remote: Remote[]) {
  const local = db
    .prepare(
      `SELECT project_id,trace_id,call_id,engine,op,phase,model,started_at,duration_ms,outcome,kit_check
    FROM ai_service_attempts WHERE started_at>=?`,
    )
    .all(since) as (ServiceEntry & { kit_check: string | null })[];
  // Several operations can share one job trace. Match attempts by call, engine and phase.
  const key = (r: ServiceEntry) => [r.project_id, r.trace_id, r.call_id, r.op].join('/');
  const attempt = (r: ServiceEntry) => key(r) + '/' + r.engine;
  const queues = new Map<string, number>();
  const byPhase = new Map<string, ServiceRow>();
  const rows: ServiceRow[] = [];
  // Managers can see all existing projects. Never attribute a deleted project or join across projects.
  const lookup = db.prepare(`SELECT p.name AS project,h.method || ' ' || h.route AS job
    FROM projects p LEFT JOIN request_history h ON h.project_id=p.id AND h.trace_id=?
    WHERE p.id=? AND p.created_at<=?`);
  function add(r: ServiceEntry, imt: boolean) {
    const info =
      r.project_id === null
        ? { project: null, job: null }
        : (lookup.get(r.trace_id, r.project_id, r.started_at) as
            { project: string; job: string | null } | undefined);
    if (!info) return;
    const row: ServiceRow = { ...r, ...info, imt, bridge: null, handover: null };
    rows.push(row);
    if (r.call_id) byPhase.set(attempt(r) + '/' + r.phase, row);
    return row;
  }
  for (const { kit_check, ...entry } of local) {
    const row = add(entry, true);
    if (row && entry.op === 'video_kit_check' && kit_check) row.check = JSON.parse(kit_check);
  }
  for (const r of remote) {
    if (r.phase === 'lease' && r.call_id) queues.set(attempt(r), r.queue_ms);
    // A successful lease/open is preparation, not an additional AI call.
    if ((r.phase === 'lease' || r.phase === 'chat_open') && r.outcome === 'ok') continue;
    const { queue_ms, exit_code, first_output_ms, input_chars, output_chars, ...fields } = r;
    const row = (r.call_id && byPhase.get(attempt(r) + '/' + r.phase)) || add(fields, false);
    if (!row) continue;
    row.model ??= r.model;
    row.bridge = {
      queue_ms,
      exit_code,
      first_output_ms,
      input_chars,
      output_chars,
      duration_ms: r.duration_ms,
      outcome: r.outcome,
    };
  }
  const first = new Map<string, ServiceRow>();
  for (const row of rows) {
    if (row.bridge && row.phase === 'run')
      row.bridge.queue_ms = queues.get(attempt(row)) ?? row.bridge.queue_ms;
    if (row.engine === 'agy' && row.call_id) first.set(key(row), row);
  }
  for (const row of rows) {
    if (row.engine !== 'codex' || !row.call_id) continue;
    const previous = first.get(key(row));
    if (previous)
      previous.handover = row.handover = `agy (${previous.outcome}) → Codex (${row.outcome})`;
  }
  return rows.sort((a, b) => b.started_at.localeCompare(a.started_at));
}

export function installServiceLog(app: Express, db: DB) {
  installAttempts(db);
  app.get('/api/admin/ai-service-logs', adminOnly, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.viewAs) return res.status(403).json({ error: 'Manager access required.' });
    const range = z.enum(['1h', '24h', '7d']).default('24h').safeParse(req.query.range);
    if (!range.success) return res.status(400).json({ error: 'Invalid time range.' });
    const hours = { '1h': 1, '24h': 24, '7d': 168 }[range.data];
    const since = new Date(Date.now() - hours * 3600000).toISOString();
    const [agy, codex, ...extra] = await Promise.all([
      readBridge(agyBridge(), since),
      readBridge(codexBridge(), since),
      ...extraBridges().map((route) => readBridge(route, since)),
    ]);
    recheckAdminWrite(db, req);
    res.json({
      bridges: { agy: agy.status, codex: codex.status },
      entries: merge(db, since, [agy, codex, ...extra].flatMap(({ entries }) => entries)),
    } satisfies ServicePage);
  });
}
