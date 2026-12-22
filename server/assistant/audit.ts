import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { z } from 'zod';
import type { DB } from '../database';
import { secretStore } from '../secrets';
import { isKnownTool } from './tools';
import { areas } from './tools/areas';

type AuditContext = { key: Buffer; clock: () => number };
const contexts = new WeakMap<DB, AuditContext>();
// Standalone calls before app initialization have only a process-local key.
let currentKey = randomBytes(32);

function auditContext(db: DB, clock: () => number) {
  // Derive a separate key from the server's existing secret store. A second app in
  // the same process must never change the key used to write the first app's rows.
  if (basename(db.name) === 'innovista.db') {
    const secrets = secretStore(dirname(db.name));
    currentKey = Buffer.from(secrets.fingerprint('assistant-tool-arguments:v1'), 'hex');
  }
  const context = { key: currentKey, clock };
  contexts.set(db, context);
  return context;
}

export function configureToolAudit(db: DB, clock: () => number): void {
  auditContext(db, clock);
}

export function failureCode(status: number, message: string) {
  if (status === 404) return 'not_found';
  if (status === 403 || status === 401) return 'permission';
  if (status === 429 || /limit|budget|exceed|no generation attempts/i.test(message)) return 'limit';
  if (status === 409) return /expired/i.test(message) ? 'expired' : 'stale';
  if (status === 502 || status === 503 || status === 504) return 'provider_error';
  return status === 400 ? 'invalid_input' : 'failed';
}

export function newTurnId(): string {
  return randomUUID();
}

function fingerprint(key: Buffer, args: unknown) {
  // Object property order does not distinguish calls. Array order does.
  const canonical = JSON.stringify(args, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]]),
        )
      : value,
  );
  return createHmac('sha256', key)
    .update(canonical ?? 'undefined')
    .digest('hex');
}

export function argsFingerprint(args: unknown): string {
  return fingerprint(currentKey, args);
}

// Unrecognized model-supplied names, actions and error text must never enter the log.
const labels = new Set(
  `
  companies revenue qualification pipeline scorecard sales bda assignment list read get summary
  counts create done mark_done take schedule reschedule result update pause resume explain workload timeline
  call next_step stage later handoff reopen sequence campaign draft decline find_companies
  fill_details training task task_done sales_take schedule_call reschedule_call booked_result
  task_update task_reopen task_delete company_create comment archive restore
  company_update sequence_pause sequence_resume sequence_draft campaign_draft email_send confirm cancel undo turn plan
`
    .trim()
    .split(/\s+/),
);
for (const area of areas) for (const action of Object.keys(area.actions)) labels.add(action);

const codes = new Set(
  `
  workspace_off project_off person_blocked plan_owner_mismatch daily_limit access_changed forbidden
  not_allowed not_found unknown_tool unknown_action invalid_args invalid_arguments invalid_action
  invalid_input role skill intent scope bulk_limit proposal_limit turn_limit tool_limit budget
  stale expired cancelled timeout failed error refused provider_error limit permission
`
    .trim()
    .split(/\s+/),
);

function label(value: string) {
  return labels.has(value) || isKnownTool(value) ? value : 'unknown';
}

const planIdSchema = z.uuid().optional();

interface ToolEvent {
  turnId: string;
  accountId: number;
  projectId: number;
  tool: string;
  action?: string;
  args?: unknown;
  outcome: 'ok' | 'refused' | 'error';
  code?: string;
  rows?: number;
  planId?: string;
  event?: 'call' | 'confirm' | 'cancel' | 'undo';
}

export function recordToolEvent(db: DB, e: ToolEvent): void {
  const { key, clock } = contexts.get(db) ?? auditContext(db, Date.now);
  const fp = e.args === undefined ? null : fingerprint(key, e.args);
  // Only server-generated UUIDs are safe to copy verbatim as correlation IDs.
  const turnId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(e.turnId)
    ? e.turnId
    : fingerprint(key, e.turnId);
  db.prepare(
    `
    INSERT INTO assistant_tool_events
      (created_at, turn_id, account_id, project_id, tool, action, args_fp, outcome, code, rows, plan_id, event)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `,
  ).run(
    new Date(clock()).toISOString(),
    turnId,
    e.accountId,
    e.projectId,
    label(e.tool),
    e.action ? label(e.action) : null,
    fp,
    e.outcome,
    e.code ? (codes.has(e.code) ? e.code : 'unknown') : null,
    Number.isSafeInteger(e.rows) ? e.rows : null,
    planIdSchema.safeParse(e.planId).data ?? null,
    e.event ?? 'call',
  );
}

/** Link a turn's successful proposal call to the card it produced. */
export function attachPlan(db: DB, turnId: string, planId: string): void {
  if (!planIdSchema.safeParse(planId).success) return;
  db.prepare(
    `UPDATE assistant_tool_events SET plan_id=?
     WHERE turn_id=? AND event='call' AND outcome='ok' AND plan_id IS NULL AND tool LIKE 'propose%'`,
  ).run(planId, turnId);
}

export function purgeToolEvents(db: DB, now: number): number {
  const cutoff = new Date(now - 180 * 86_400_000).toISOString();
  return db.prepare('DELETE FROM assistant_tool_events WHERE created_at < ?').run(cutoff).changes;
}

export function toolAlerts(db: DB, projectId: number, now: number) {
  return db
    .prepare(
      `
    SELECT account_id AS accountId, count(*) AS refusals,
           count(*) FILTER (WHERE code='daily_limit') AS limitHits
    FROM assistant_tool_events
    WHERE project_id=? AND outcome='refused' AND created_at BETWEEN ? AND ?
    GROUP BY account_id HAVING refusals >= 5 OR limitHits >= 3
    ORDER BY account_id
  `,
    )
    .all(projectId, new Date(now - 3_600_000).toISOString(), new Date(now).toISOString()) as Array<{
    accountId: number;
    refusals: number;
    limitHits: number;
  }>;
}
