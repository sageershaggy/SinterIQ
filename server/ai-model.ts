import { z } from 'zod';
import { presetsForKey } from '../shared/ai-providers';
import { aiTaskModelPattern } from '../shared/ai-tasks';
import { isDecisionsModel } from './decisions';
import { HttpError } from './validation';

// Validate before dispatch and metering. Never truncate or echo a rejected identifier.
const identifier = z
  .string()
  .regex(aiTaskModelPattern)
  .max(120)
  .refine((id) => !id.includes('://') && !presetsForKey(id).length && !/^sk-/i.test(id));
export const taskModel = identifier.refine((id) => !isDecisionsModel(id));

function matchesKey(model: string, keys: string[]) {
  return (
    keys.includes(model) ||
    model === process.env.GEMINI_API_KEY ||
    model === process.env.LLM_API_KEY ||
    model === process.env.OPENAI_API_KEY
  );
}

/**
 * The check for any model already in use (the saved workspace model, a connection test, a
 * usage record): it must not be a credential. Names the strict task rules would refuse, such
 * as Cloudflare's "@cf/..." models, keep working.
 */
export function assertSafeModel(model: string, ...keys: string[]) {
  const id = model.trim();
  if (
    !id ||
    id.length > 120 ||
    /\s/.test(id) ||
    isDecisionsModel(id) ||
    presetsForKey(id).length > 0 ||
    /^(sk-|bearer\b)/i.test(id) ||
    matchesKey(id, keys.filter(Boolean))
  )
    throw new HttpError(400, 'Enter a valid model name.');
}

/** The stricter rule for a model a Manager picks for one task. */
export function assertTaskModel(model: string, ...keys: string[]) {
  if (!taskModel.safeParse(model).success || matchesKey(model, keys))
    throw new HttpError(400, 'Enter a valid model name.');
}

// Only the explicit Decisions health check accepts a Jev identifier.
export function assertDecisionModel(model: string, ...keys: string[]) {
  if (!identifier.safeParse(model).success || !isDecisionsModel(model) || matchesKey(model, keys))
    throw new HttpError(400, 'Enter a valid decision model name.');
}
