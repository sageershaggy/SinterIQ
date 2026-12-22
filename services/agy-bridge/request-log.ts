import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Caller } from './queue.ts';
import {
  outcomes,
  serviceModel,
  serviceOutcome,
  type BridgeMetrics,
  type Engine,
  type ServiceEntry,
} from '../../shared/ai-service-log.ts';

type Entry = ServiceEntry &
  BridgeMetrics & {
    caller: Caller | null;
    error_code: string | null;
    error_message: string | null;
  };
const active = new WeakMap<ServerResponse, Entry>();
export function chatMetrics(
  res: ServerResponse,
  model: string,
  error?: string,
  chars?: number,
  complete = false,
) {
  const row = active.get(res);
  if (!row) return;
  row.model = serviceModel(model);
  if (error) row.outcome = serviceOutcome(error);
  if (chars !== undefined) {
    row.first_output_ms ??= Date.now() - Date.parse(row.started_at);
    row.output_chars = complete ? chars : (row.output_chars ?? 0) + chars;
  }
}

// One writer per volume. Compact atomically in batches, tolerating a torn last line.
// Keep health checks and log polling from evicting AI jobs.
function ring(dir: string | undefined, name: string, capacity: number) {
  const path = dir && join(dir, name + '.jsonl');
  const rows: Entry[] = [];
  let writes = 0;
  function compact() {
    if (!path) return;
    writeFileSync(path + '.next', rows.map((row) => JSON.stringify(row) + '\n').join(''), {
      mode: 0o600,
    });
    renameSync(path + '.next', path);
    writes = 0;
  }
  if (path) {
    try {
      mkdirSync(dir!, { recursive: true, mode: 0o700 });
      let data = '';
      try {
        data = readFileSync(path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      for (const line of data.trimEnd().split('\n').slice(-capacity)) {
        if (!line) continue;
        try {
          const row = JSON.parse(line);
          if (row?.started_at) rows.push(row);
        } catch {
          /* incomplete write */
        }
      }
      compact();
    } catch {
      console.error('Bridge log storage unavailable');
    }
  }
  return {
    rows,
    add(row: Entry, line: string) {
      rows.push(row);
      if (rows.length > capacity) rows.shift();
      if (!path) return;
      try {
        if (++writes >= Math.min(500, capacity)) compact();
        else appendFileSync(path, line + '\n', { mode: 0o600 });
      } catch {
        console.error('Bridge log write failed');
      }
    },
  };
}

export function requestLog(engine: Engine, dir?: string, capacity = 5000) {
  const calls = ring(dir, 'calls', capacity);
  const other = ring(dir, 'control', Math.min(500, capacity));
  function start(req: IncomingMessage, res: ServerResponse, caller: Caller | null, phase: string) {
    const start = Date.now();
    const id = (key: string) => {
      const value = req.headers[key];
      return caller && typeof value === 'string' && /^[a-f0-9]{32}$/.test(value) ? value : null;
    };
    const project = Number(req.headers['x-imt-project-id']);
    const row: Entry = {
      engine,
      caller,
      phase,
      op: phase.startsWith('chat_') ? 'assistant' : phase,
      model: null,
      started_at: new Date(start).toISOString(),
      duration_ms: 0,
      outcome: 'ok',
      trace_id: id('x-imt-trace-id'),
      call_id: id('x-imt-call-id'),
      project_id: caller && Number.isSafeInteger(project) && project > 0 ? project : null,
      queue_ms: 0,
      first_output_ms: null,
      exit_code: null,
      input_chars: null,
      output_chars: null,
      error_code: null,
      error_message: null,
    };
    active.set(res, row);
    res.once('close', () => {
      row.duration_ms = Date.now() - start;
      if (!res.writableFinished) row.outcome = 'cancelled';
      if (row.outcome !== 'ok') {
        row.error_code = row.outcome;
        row.error_message = outcomes[row.outcome];
      }
      const line = JSON.stringify(row);
      console.log(line);
      (caller && ['lease', 'run', 'chat_open', 'chat_step'].includes(phase) ? calls : other).add(
        { ...row },
        line,
      );
    });
    return row;
  }
  function list(caller: Caller, params: URLSearchParams) {
    const raw = params.get('since');
    const since = raw ? (/^\d+$/.test(raw) ? Number(raw) : Date.parse(raw)) : 0;
    const limit = Number(params.get('limit') || 100);
    if (!Number.isFinite(since) || !Number.isSafeInteger(limit) || limit < 1) return null;
    const op = params.get('op'),
      outcome = params.get('outcome');
    return [...calls.rows, ...other.rows]
      .filter(
        (r) =>
          r.caller === caller &&
          (!op || r.op === op) &&
          (!outcome || r.outcome === outcome) &&
          Date.parse(r.started_at) >= since,
      )
      .reverse()
      .sort((a, b) => b.started_at.localeCompare(a.started_at))
      .slice(0, Math.min(limit, 5000));
  }
  return { start, list };
}
