import { z } from 'zod';
import type { AgyConfig, GenerateOptions, GenerateResult } from './ai';
import {
  AiUnavailable,
  checkDispatchJob,
  contextOf,
  guardDispatch,
  setActualModel,
} from './ai-dispatch';
import { assertUsageModel } from './ai-cost';
import { parseJson } from './validation';
import { bridgeRequest } from './agy-http';
import { readQuota, rememberQuota } from './agy-quota';
import { quotaView, type AgyReserve, type AgySnapshot } from '../shared/agy-quota-view';
import { isSandboxGuidesOrigin } from './guides';

const partBytes = 30 * 1024;
const partLines = 600;
type Part = { name: string; text: string };
function tooLarge(): never {
  throw new AiUnavailable(
    'input_too_large',
    "This input is too large for agy. Shorten the training, or a Manager changes this project's AI source.",
  );
}
function maxInputBytes() {
  const n = Number(process.env.AGY_MAX_INPUT_BYTES ?? 1024 * 1024);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(2 * n + 256 * 1024) || n < 1)
    throw new AiUnavailable('unreachable', 'The agy input limit is invalid.');
  return n;
}

function fits(text: string) {
  return Buffer.byteLength(text) <= partBytes && text.split(/\r\n?|\n/).length <= partLines;
}

// Count decoded bytes and whole Unicode code points. Reserve the last line for the pointer.
function splitText(base: string, text: string, available: number): Part[] {
  const parts: Part[] = [];
  while (text) {
    if (parts.length >= available) tooLarge();
    const name = base + '-' + (parts.length + 1) + '.md';
    if (text.length <= partBytes && fits(text)) {
      parts.push({ name, text });
      break;
    }
    const marker = '\n(continued in ' + base + '-' + (parts.length + 2) + '.md)';
    const limit = partBytes - Buffer.byteLength(marker);
    let bytes = 0,
      lines = 1,
      end = 0,
      paragraph = 0,
      sentence = 0;
    for (const char of text) {
      bytes += Buffer.byteLength(char);
      const line = char === '\n' || (char === '\r' && text[end + 1] !== '\n');
      if (line) lines++;
      if (bytes > limit || lines >= partLines) break;
      end += char.length;
      if (line) paragraph = end;
      if (/[.!?。！？।]/u.test(char)) sentence = end;
    }
    if (text[end - 1] === '\r' && text[end] === '\n') end--;
    const cut = paragraph || sentence || end;
    parts.push({ name, text: text.slice(0, cut) + marker });
    text = text.slice(cut);
  }
  return parts;
}

export function buildInput(fields: unknown, maxBytes = maxInputBytes()) {
  const files: Part[] = [];
  const names = new Set<string>();
  function visit(value: unknown, key: string): unknown {
    if (typeof value === 'string' && (Buffer.byteLength(value) > 4096 || !fits(value))) {
      if (Buffer.byteLength(value) > maxBytes) tooLarge();
      const stem =
        key
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '-')
          .slice(0, 40)
          .replace(/^[^a-z0-9]+/, '') || 'text';
      let base = stem;
      for (let n = 2; names.has(base); n++) base = stem + '-' + n;
      names.add(base);
      // The bridge accepts 256 parts including input.json.
      const chunks = splitText(base, value, 255 - files.length);
      files.push(...chunks);
      return { $file: chunks[0].name };
    }
    if (Array.isArray(value)) return value.map((v) => visit(v, key));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k)]));
    return value;
  }
  const parts = [{ name: 'input.json', text: JSON.stringify(visit(fields, 'text')) }, ...files];
  const manifest = parts.map((p) => p.name).join('\n');
  let bytes = Buffer.byteLength(manifest);
  for (const part of parts) {
    bytes += Buffer.byteLength(part.text);
    if (bytes > maxBytes) tooLarge();
  }
  if (parts.some((p) => /[\uD800-\uDFFF]/u.test(p.text))) throw failure('agy_failed');
  return { manifest, parts };
}

const messages = {
  signed_out: 'agy is signed out. The owner signs it in again on the server.',
  quota_unknown: 'agy usage could not be checked. Try again shortly.',
  busy: 'agy is busy. Try again in a minute.',
  unreachable: 'The agy service is not reachable.',
  timeout: 'The agy request timed out.',
  agy_failed: 'agy could not complete this request. Try again.',
  cancelled: 'AI request cancelled.',
};
function failure(code: unknown, resetsAt?: string): AiUnavailable {
  if (code === 'input_too_large') tooLarge();
  if (code === 'quota_exhausted' || code === 'quota_reserved') {
    const until = resetsAt ? ' until ' + resetsAt : '';
    return new AiUnavailable(
      code,
      code === 'quota_exhausted'
        ? 'The agy limit is reached' + until + '.'
        : 'agy is paused' + until + ' to keep quota for other tools.',
      resetsAt,
    );
  }
  if (typeof code === 'string' && Object.hasOwn(messages, code)) {
    const known = code as keyof typeof messages;
    return new AiUnavailable(known, messages[known]);
  }
  return code === 'unauthorized' || code === 'not_found'
    ? failure('unreachable')
    : new AiUnavailable('agy_failed', messages.agy_failed);
}

function checkReserve(q: AgySnapshot | null, reserve: AgyReserve) {
  // A stale denial could hide a reset. Let the bridge refresh it in the slot.
  if (!q || Date.now() - Date.parse(q.observedAt) > 60000) return;
  const view = quotaView(q, reserve);
  if (view.state === 'exhausted' || view.state === 'reserved')
    throw failure(view.state === 'exhausted' ? 'quota_exhausted' : 'quota_reserved', view.resetsAt);
}
const count = z.number().int().nonnegative();
const usageSchema = z.object({ input: count, output: count, thinking: count, cache_read: count });
export async function generateAgy(
  config: AgyConfig,
  system: string,
  fields: unknown,
  options: GenerateOptions,
): Promise<GenerateResult> {
  const ctx = contextOf(config);
  const { op } = options;
  if (
    !ctx ||
    !ctx.projectId ||
    ctx.funding !== 'agy' ||
    ctx.projectUid !== config.projectUid ||
    (ctx.op !== op && !(ctx.op === 'qualification' && op === 'research')) ||
    op === 'assistant' ||
    op === 'diagnostic' ||
    op === 'decisions' ||
    op === 'search'
  )
    throw new AiUnavailable('not_allowed');
  const { db } = ctx;
  guardDispatch(db, ctx);
  const reserve = db
    .prepare(
      "SELECT agy_reserve_weekly weekly,agy_reserve_5h fiveHour FROM project_ai_settings WHERE project_id=? AND source='agy'",
    )
    .get(ctx.projectId) as AgyReserve | undefined;
  if (!reserve) throw new AiUnavailable('settings_changed');
  if (Buffer.byteLength(system) > 60 * 1024) tooLarge();
  if (/[\uD800-\uDFFF]/u.test(system)) throw failure('agy_failed');
  const limit = maxInputBytes();
  const input = buildInput(fields, limit);
  const schema = options.qualificationFormat?.json_schema.schema;
  const job = { op, system, input, schema };
  // A lease is 32 random bytes rendered in hex. Account for the full encoded envelope.
  if (Buffer.byteLength(JSON.stringify({ ...job, lease: '0'.repeat(64) })) > 2 * limit + 256 * 1024)
    tooLarge();
  checkReserve(readQuota(db), reserve);
  const sandbox = isSandboxGuidesOrigin(process.env.INNOVISTA_ORIGIN);
  const ticket = await bridgeRequest(
    '/imt/lease',
    sandbox ? 40000 : 130000,
    JSON.stringify({ op, reserve }),
    ctx,
  );
  if (ticket.status !== 200) {
    const q = rememberQuota(db, ticket.body.quota);
    throw failure(ticket.body.error, quotaView(q, reserve).resetsAt);
  }
  const lease = ticket.body.lease;
  if (typeof lease !== 'string' || !/^[a-f0-9]{64}$/.test(lease)) throw failure('busy');
  const payload = JSON.stringify({ ...job, lease });
  const { body, status } = await bridgeRequest('/imt/run', 195000, payload, ctx);
  const q = rememberQuota(db, body.quota);
  const model = body.model;
  const usage = usageSchema.safeParse(body.usage).data;
  let actual = '';
  if (
    typeof model === 'string' &&
    /^[a-z0-9][a-z0-9._-]{0,115}$/i.test(model) &&
    !model.includes(process.env.AGY_BRIDGE_TOKEN?.trim() || ' ')
  ) {
    try {
      assertUsageModel(db, model);
    } catch {
      throw failure('agy_failed');
    }
    actual = 'agy/' + model;
    setActualModel(config, actual);
    if (usage) {
      const { input, output, thinking, cache_read } = usage;
      options.onUsage?.({
        model: actual,
        input_tokens: input,
        output_tokens: output,
        thinking,
        cache_read,
      });
    }
  }
  if (status !== 200) throw failure(body.error, quotaView(q, reserve).resetsAt);
  checkDispatchJob(ctx);
  if (!actual || !usage) throw failure('agy_failed');
  if (body.data && typeof body.data === 'object' && !Array.isArray(body.data))
    return { data: body.data, model: actual, usage };
  if (schema || typeof body.text !== 'string') throw failure('agy_failed');
  try {
    return { data: parseJson(body.text), model: actual, usage };
  } catch {
    throw failure('agy_failed');
  }
}
