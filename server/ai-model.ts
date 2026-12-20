import { z } from 'zod';
import { cleanKey, presetsForKey } from '../shared/ai-providers';
import { aiTaskModelPattern } from '../shared/ai-tasks';
import { isDecisionsModel } from './decisions';
import { HttpError } from './validation';

export const MIN_CREDENTIAL_SUBSTRING_LEN = 8;

/**
 * Checks whether a candidate string (such as a model ID or endpoint URL) equals or embeds any
 * supplied credential, including after whitespace stripping or URL-decoding.
 */
export function containsCredential(
  candidate: string,
  credentials: readonly string[],
): boolean {
  if (!candidate) return false;
  const cleanedCandidate = cleanKey(candidate);
  const lowerCandidate = candidate.toLowerCase();
  const lowerCleaned = cleanedCandidate.toLowerCase();
  let decodedLower = lowerCandidate;
  try {
    decodedLower = decodeURIComponent(candidate).toLowerCase();
  } catch {
    // Malformed percent-encoding: compare raw string only.
  }
  for (const rawCred of credentials) {
    if (!rawCred) continue;
    const cred = cleanKey(rawCred);
    if (!cred) continue;
    if (candidate === rawCred || cleanedCandidate === cred) return true;
    if (cred.length >= MIN_CREDENTIAL_SUBSTRING_LEN) {
      const lowerCred = cred.toLowerCase();
      if (
        lowerCandidate.includes(lowerCred) ||
        lowerCleaned.includes(lowerCred) ||
        decodedLower.includes(lowerCred)
      ) {
        return true;
      }
    }
  }
  return false;
}

// Validate before dispatch and metering. Never truncate or echo a rejected identifier.
const identifier = z
  .string()
  .regex(aiTaskModelPattern)
  .max(120)
  .refine((id) => !id.includes('://') && !presetsForKey(id).length && !/^sk-/i.test(id));
export const taskModel = identifier.refine((id) => !isDecisionsModel(id));

export function envCredentials(): string[] {
  return [
    process.env.GEMINI_API_KEY ?? '',
    process.env.LLM_API_KEY ?? '',
    process.env.OPENAI_API_KEY ?? '',
    process.env.OPENROUTER_API_KEY ?? '',
    process.env.TAVILY_API_KEY ?? '',
    process.env.GOOGLE_PLACES_API_KEY ?? '',
  ];
}

function matchesKey(model: string, keys: string[]) {
  return containsCredential(model, [...keys, ...envCredentials()]);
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
