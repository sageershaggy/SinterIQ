import { randomBytes } from 'node:crypto';
import { serviceModel, serviceOutcome, type Engine } from '../shared/ai-service-log';
import type { FlowCheck } from '../shared/flow-kit';
import type { DB } from './database';
import { currentTraceId } from './request-telemetry';

export function installAttempts(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS ai_service_attempts(
    id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    trace_id TEXT NOT NULL, call_id TEXT NOT NULL, engine TEXT NOT NULL, op TEXT NOT NULL,
    phase TEXT NOT NULL, model TEXT, started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL,
    outcome TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ai_service_attempts_time ON ai_service_attempts(started_at);
    CREATE INDEX IF NOT EXISTS ai_service_attempts_project ON ai_service_attempts(project_id);`);
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info('ai_service_attempts') WHERE name='kit_check'")
      .get()
  )
    db.exec('ALTER TABLE ai_service_attempts ADD COLUMN kit_check TEXT');
}

// Script and site checks run sequentially within one trace. Attach each result
// only to the latest attempt, leaving earlier verdicts and transport outcomes intact.
export function recordKitCheck(db: DB, projectId: number, check: FlowCheck) {
  const trace = currentTraceId();
  if (!trace) return;
  try {
    const { verdict, problems, input_tokens, output_tokens } = check;
    db.prepare(
      `UPDATE ai_service_attempts SET kit_check=?
       WHERE kit_check IS NULL AND id=(
         SELECT id FROM ai_service_attempts
         WHERE project_id=? AND trace_id=? AND engine IN ('agy','codex') AND op='video_kit_check'
         ORDER BY id DESC LIMIT 1)`,
    ).run(JSON.stringify({ verdict, problems, input_tokens, output_tokens }), projectId, trace);
  } catch {
    // As for the attempt itself, diagnostics must never prevent saving a draft.
  }
}

export function serviceCall(projectId: number) {
  const call_id = randomBytes(16).toString('hex');
  const trace_id = currentTraceId() ?? call_id;
  return {
    headers: {
      'X-IMT-Trace-Id': trace_id,
      'X-IMT-Call-Id': call_id,
      'X-IMT-Project-Id': String(projectId),
    },
    attempt(db: DB, engine: Engine, op: string, phase: string) {
      const start = Date.now();
      return {
        phase,
        finish(code: unknown, model?: unknown) {
          // Diagnostics must never affect a dispatch or change the fallback decision.
          try {
            db.prepare(
              `INSERT INTO ai_service_attempts
              (project_id,trace_id,call_id,engine,op,phase,model,started_at,duration_ms,outcome)
              VALUES(?,?,?,?,?,?,?,?,?,?)`,
            ).run(
              projectId,
              trace_id,
              call_id,
              engine,
              op,
              this.phase,
              serviceModel(model),
              new Date(start).toISOString(),
              Math.max(0, Date.now() - start),
              serviceOutcome(code),
            );
            db.prepare(
              `DELETE FROM ai_service_attempts WHERE id <=
              (SELECT id FROM ai_service_attempts ORDER BY id DESC LIMIT 1 OFFSET 5000)`,
            ).run();
          } catch {
            /* Best effort even during shutdown or project removal. */
          }
        },
      };
    },
  };
}
