import { z } from 'zod';

const id = z.int().positive();
const label = z.string().trim().min(1).max(255);
const distinct = <T>(values: T[]) => new Set(values).size === values.length;
const time = z.iso.time({ precision: -1 });
const stop_time = time.nullish().default(null);
const pair = z.strictObject({ service: label, country: label });
const workerKey = z.enum(['agy', 'agy-2', 'agy-3', 'codex', 'codex-2', 'codex-3', 'computer', 'claude-1', 'claude-2', 'claude-3', 'claude-4', 'claude-5']);
const worker = z.strictObject({ key: workerKey, limit: id.max(50) });
const criteria = z
  .strictObject({
    services: z.array(label).min(1).max(1000).refine(distinct),
    countries: z.array(label).min(1).max(1000).refine(distinct),
    city: z.string().trim().max(255).default(''),
    industry: z.string().trim().max(255).default(''),
    quality: z.array(z.int().min(1).max(5)).min(1).max(5).refine(distinct),
    priority: z
      .array(z.enum(['A', 'B', 'C']))
      .min(1)
      .max(3)
      .refine(distinct),
    contact: z.enum(['with', 'website_only', 'both']),
  })
  .refine((c) => c.services.length * c.countries.length <= 20000, 'Choose at most 20,000 pairs.');
const selection = z
  .strictObject({
    project_id: id,
    criteria,
    total: id.max(20000),
    split: z
      .union([
        z.literal('even'),
        z
          .array(pair.extend({ percent: z.int().min(0).max(100) }))
          .min(1)
          .max(20000),
      ])
      .default('even'),
  })
  .refine(({ criteria: c, split }) => {
    if (split === 'even') return true;
    const services = new Set(c.services),
      countries = new Set(c.countries);
    return (
      split.length === services.size * countries.size &&
      distinct(split.map((p) => JSON.stringify([p.service, p.country]))) &&
      split.every((p) => services.has(p.service) && countries.has(p.country)) &&
      split.reduce((n, p) => n + p.percent, 0) === 100
    );
  }, 'Provide each selected pair once, with whole percentages adding to 100.');

export const bulkPreview = selection;
export const bulkConfig = selection.safeExtend({
  name: z.string().trim().min(1).max(120),
  workers: z
    .array(worker)
    .min(1)
    .max(11)
    .refine((ws) => distinct(ws.map((w) => w.key)))
    .nullable()
    .default(null),
  schedule: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('now'), stop_time }),
    z.strictObject({ kind: z.literal('once'), date: z.iso.date(), time, stop_time }),
    z.strictObject({
      kind: z.literal('weekdays'),
      days: z.array(id.max(7)).min(1).max(7).refine(distinct),
      time,
      stop_time,
    }),
    // One run after another until a Manager stops it.
    z.strictObject({ kind: z.literal('nonstop'), stop_time: z.null().default(null) }),
  ]),
  /** Companies whose AI score reaches this also get a DNA check. Null leaves DNA to people. */
  /**
   * Leave this much of a worker's weekly limit when it would run out before the reset. Each worker
   * has its own percent, 0 for none. `percent` is for workers without one, as saved at first.
   */
  keep_weekly: z
    .strictObject({
      percent: id.max(90).optional(),
      workers: z.partialRecord(workerKey, z.int().min(0).max(90)).optional(),
    })
    .nullable()
    .default(null),
  dna: z.strictObject({ from_score: z.int().min(0).max(100) }).nullable().default(null),
  afterwards: z
    .union([z.literal('unassigned'), z.array(id).min(1).max(1000).refine(distinct)])
    .default('unassigned'),
});
export const defaultDnaScore = 50;
export const bulkSave = bulkConfig.safeExtend({ request_id: z.uuid() });
export const bulkStart = z.strictObject({ request_id: z.uuid(), revision: id });
export const bulkEdit = bulkSave.safeExtend({ revision: id });
export const bulkDelete = z.strictObject({ revision: id });
export const bulkList = z.strictObject({
  project: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(id)
    .optional(),
});
export const bulkRuns = bulkList.extend({ cursor: bulkList.shape.project });
export const bulkAction = z.strictObject({});

export type BulkPreviewRequest = z.input<typeof bulkPreview>;
export type BulkCreateRequest = z.input<typeof bulkSave>;
export type BulkEditRequest = z.input<typeof bulkEdit>;
export type BulkDeleteRequest = z.input<typeof bulkDelete>;
export type BulkListQuery = z.input<typeof bulkList>;
export type BulkRunsQuery = z.input<typeof bulkRuns>;
export type BulkActionRequest = Record<string, never>; // pause, resume, stop
export type BulkConfig = z.output<typeof bulkConfig>;
export type BulkSelection = z.output<typeof bulkPreview>;
export type BulkWorker = z.output<typeof worker>;
export type BulkPair = z.output<typeof pair> & { wanted: number };
export type BulkPairProgress = BulkPair & {
  found: number;
  imported: number;
  missing: number;
  reason: string | null;
};
export type BulkPreviewResponse = {
  pairs: (BulkPair & { matching: number })[];
  upper_limit: true;
  note: string;
  unchecked: number;
  estimated_minutes: number | null;
};
// Times in responses are epoch milliseconds. Schedule times are local HH:mm,
// weekdays are ISO 1 (Monday) to 7 (Sunday). "now" starts via POST /:id/run.
// "nonstop" queues its first run when saved and the next one when a run ends.
export type BulkImport = BulkConfig & {
  id: number;
  revision: number;
  owner_id: number;
  next_at: number | null;
  time_zone: string;
};
export type BulkListResponse = BulkImport[];
export type BulkCreateResponse = BulkImport;
export type BulkEditResponse = BulkImport;
export type BulkDeleteResponse = { deleted: true };
export type BulkStatus =
  'queued' | 'carry' | 'importing' | 'checking' | 'finished' | 'stopped' | 'missed';
export type BulkRun = {
  id: number;
  import_id: number;
  project_id: number;
  owner_id: number;
  name: string;
  status: BulkStatus;
  paused: boolean;
  reason: string | null;
  scheduled_at: number;
  started_at: number | null;
  stop_at: number | null;
  finished_at: number | null;
  pairs: BulkPairProgress[];
  imported: number;
  carried: number;
  checked: number;
  qualified: number;
  needs_review: number;
  not_a_target: number;
  potential_partner: number;
  failed: number;
  waiting: number;
  handled_elsewhere: number;
  /** Left out by runs that ended before DNA checks could be chosen. */
  dna?: {
    from_score: number;
    done: number;
    failed: number;
    waiting: number;
    running: boolean;
  } | null;
  /** Workers left alone now to keep part of their week, and when each is back. */
  kept_back?: { key: BulkWorker['key']; name?: string; percent: number; until: number }[];
  companies_per_minute: number | null;
  estimated_finish: number | null;
};
export type BulkRunsResponse = {
  runs: BulkRun[];
  next_cursor: number | null;
  audit_running?: boolean;
};
export type BulkActionResponse = BulkRun;

// The UI can derive each call's request and response from one route map.
// Paths are relative to /api/bulk-imports. DELETE takes a JSON body.
type Action = { body: BulkActionRequest; response: BulkActionResponse };
export type BulkImportApi = {
  'GET /': { query: BulkListQuery; response: BulkListResponse };
  'POST /': { body: BulkCreateRequest; response: BulkCreateResponse };
  'PUT /:id': { body: BulkEditRequest; response: BulkEditResponse };
  'DELETE /:id': { body: BulkDeleteRequest; response: BulkDeleteResponse };
  'POST /preview': { body: BulkPreviewRequest; response: BulkPreviewResponse };
  'POST /:id/run': { body: z.input<typeof bulkStart>; response: BulkActionResponse };
  'GET /runs': { query: BulkRunsQuery; response: BulkRunsResponse };
  'POST /runs/:id/pause': Action;
  'POST /runs/:id/resume': Action;
  'POST /runs/:id/stop': Action;
};
