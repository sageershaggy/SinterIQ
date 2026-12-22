import { z } from 'zod';
import { checkEmail, checkPhone } from '../shared/contact-check';
import { callOutcomes } from '../shared/calls';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export const providerQuota =
  "The provider account has reached its usage limit or is out of credits. Raise the limit in the provider's billing settings.";
export const providerRateLimit =
  'Too many requests to the provider right now. Try again in a minute.';

// Provider bodies can echo credentials or customer text, even in the code field.
function allowedProviderCode(value: unknown) {
  return value === 'insufficient_quota' || value === 'rate_limit_exceeded' ? value : undefined;
}

export function providerErrorCode(text: string) {
  try {
    const error = JSON.parse(text)?.error;
    return allowedProviderCode(error?.code) ?? allowedProviderCode(error?.type);
  } catch {
    return undefined;
  }
}

export function providerFailure(
  service: 'AI analysis' | 'Web search' | 'Quick decision',
  status: number,
  code?: string,
) {
  const safeCode = allowedProviderCode(code);
  console.error('[provider]', service, status, ...(safeCode ? [safeCode] : []));
  const reason =
    status === 401 || status === 403
      ? 'The provider refused the API key. Check it in Settings.'
      : status === 402 || (status === 429 && safeCode === 'insufficient_quota')
        ? providerQuota
        : status === 429
          ? providerRateLimit
          : status === 404
            ? 'The selected model was not found. Check the model in Settings.'
            : 'Please try again later.';
  return new HttpError(502, service + ' failed. ' + reason);
}

export function providerConnectionError(error: unknown): never {
  if (error instanceof HttpError) throw error;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  console.error('[provider] Connection failed', code || 'UnknownError');
  throw new HttpError(502, 'Could not connect to the provider. Please try again.');
}

export const text = (max: number) => z.string().trim().max(max);
export const requiredText = (max: number) => text(max).min(1);
export const webUrl = text(2000).refine((value) => {
  if (!value) return true;
  try {
    const u = new URL(value);
    return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password;
  } catch {
    return false;
  }
}, 'Enter a complete http:// or https:// website URL without credentials.');
export const projectSchema = z
  .object({
    name: requiredText(120),
    description: text(4000).default(''),
    website: webUrl.default(''),
    weak_site_opportunity: z.boolean().optional(),
  })
  .strict();
/** A service category's comparison form: its name, ignoring case and spacing. */
export const categoryKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
export const serviceCategorySchema = z
  .object({
    name: requiredText(80),
    description: text(600).default(''),
  })
  .strict();
export const rubricSchema = z
  .object({
    summary: requiredText(6000),
    criteria: z.array(requiredText(800)).min(1).max(20),
    required_criteria: z.array(requiredText(800)).max(20).optional(),
    exclusions: z.array(requiredText(800)).max(20),
    questions: z.array(requiredText(800)).max(20).default([]),
    // Added after rubrics were first stored and published: one without them offers none.
    categories: z
      .array(serviceCategorySchema)
      .max(12)
      .refine(
        (list) => new Set(list.map((item) => categoryKey(item.name))).size === list.length,
        'Each service category needs a different name.',
      )
      .default([]),
  })
  .strict()
  .refine(r => r.required_criteria?.every(c => r.criteria.includes(c)) ?? true,
    'Required rules must be positive criteria.');
export const emailAddress = text(200).refine(
  (value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value),
  'Enter a valid email address.',
);
export const phoneNumber = text(40).refine(
  (value) => !value || /^[+(]?\d[\d\s()./+-]{4,}$/.test(value),
  'Enter a valid phone number.',
);
const companyLinkedin = webUrl.pipe(
  z.string().refine((value) => {
    if (!value) return true;
    if (!/^https?:\/\/[^\s\\]+$/i.test(value)) return false;
    const { hostname } = new URL(value);
    return hostname === 'linkedin.com' || hostname.endsWith('.linkedin.com');
  }, 'Enter a linkedin.com URL.'),
);

export const leadSchema = z
  .object({
    name: requiredText(200),
    website: webUrl.default(''),
    country: text(120).default(''),
    city: text(120).default(''),
    industry: text(200).default(''),
    employee_count: text(60).default(''),
    contact_name: text(200).default(''),
    contact_role: text(200).default(''),
    contact_email: emailAddress.default(''),
    contact_phone: phoneNumber.default(''),
    company_email: text(200)
      .refine(
        (value) => !value || (z.regexes.email.test(value) && checkEmail(value).ok),
        'Enter a valid company email address.',
      )
      .default(''),
    company_phone: phoneNumber
      .refine((value) => checkPhone(value).ok, 'Enter a valid company phone number.')
      .default(''),
    company_linkedin: companyLinkedin.default(''),
    address: text(300).regex(/^[^<>\x00-\x1f\x7f]*$/, 'Enter a plain text address.').default(''),
    notes: text(10000).default(''),
  })
  .strict();
/** A calendar day as YYYY-MM-DD that really exists (no 2026-02-30). */
export const calendarDay = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date as YYYY-MM-DD.')
  .refine((value) => {
    const day = new Date(value + 'T00:00:00Z');
    return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
  }, 'Enter a real calendar date.');
export const callSchema = z
  .object({
    // Additive: every earlier outcome is still accepted (shared/calls.ts).
    outcome: z.enum(callOutcomes),
    notes: requiredText(4000).min(5),
    next_action_at: calendarDay.nullable().default(null),
  })
  .strict();
export const emailSettingsSchema = z
  .object({
    host: text(253).default(''),
    port: z.coerce.number().int().min(1).max(65535).default(587),
    secure: z.boolean().default(false),
    username: text(200).default(''),
    password: text(400).default(''),
    clear_password: z.boolean().default(false),
    from_name: text(120).default(''),
    from_email: emailAddress.default(''),
    reply_to: emailAddress.default(''),
    copy_to: emailAddress.default(''),
    signature: text(1000).default(''),
    booking_link: webUrl.default(''),
    outreach_proof: text(3000).default(''),
  })
  .strict();
export const emailSendSchema = z
  .object({
    reply_to_message_id: z.number().int().positive().optional(),
    to: requiredText(200),
    subject: requiredText(200).min(3),
    preview_text: text(200).default(''),
    // Either a block document from the editor, or the plain body for a quick note.
    blocks: z.array(z.unknown()).max(60).optional(),
    body: text(20000).default(''),
  })
  .strict();
export const decisionSchema = z.enum(['QUALIFIED', 'NOT_A_TARGET', 'NEEDS_REVIEW']);
// Normalize only lossless formatting differences in model output. Never round, clamp,
// infer a missing score or accept a numeric prefix followed by arbitrary text.
const modelEnum = (value: unknown) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
const modelPercent = z.preprocess(
  (v) => (typeof v === 'string' && /^\d{1,3}$/.test(v.trim()) ? Number(v.trim()) : v),
  z.number().int().min(0).max(100),
);
const criterionSchema = z
  .object({
    criterion: requiredText(800),
    // Without enforced structured output a model can borrow another field's word ("POSSIBLE" from
    // service fit) for an unsettled rule. Read it as UNKNOWN, which never passes or excludes a lead.
    outcome: z.preprocess(
      (v) => {
        const value = modelEnum(v);
        return typeof value === 'string' && /^(?:POSSIBLE|PARTIAL|PARTIALLY|UNCLEAR|UNVERIFIED|UNSURE)$/.test(value)
          ? 'UNKNOWN'
          : value;
      },
      z.enum(['MATCH', 'NO_MATCH', 'UNKNOWN']),
    ),
    evidence: requiredText(2000),
    source_ids: z.array(requiredText(100)).max(12),
  })
  .strict();
export const outreachSchema = z
  .object({
    contact_name: text(200).default(''),
    contact_role: text(200).default(''),
    contact_source_ids: z.array(requiredText(100)).max(12).default([]),
    why_qualified: text(4000).default(''),
    call_script: text(6000).default(''),
  })
  .strict();
const blankOpportunity = () => ({ summary: '', source_ids: [] as string[] });
/**
 * A list the model may leave out, write as null or fill with a few unreadable entries. Each entry
 * that does not read is dropped on its own; it is never a reason to discard the evaluation.
 */
const lenientList = <T extends z.ZodType>(item: T, max: number) =>
  z.preprocess(
    (value) =>
      Array.isArray(value)
        ? value.filter((entry) => item.safeParse(entry).success).slice(0, max)
        : [],
    z.array(item).max(max),
  );
const serviceFitSchema = z.object({
  category: requiredText(200),
  fit: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
    z.enum(['GOOD', 'POSSIBLE', 'NONE']),
  ),
  reason: z.preprocess((value) => value ?? '', text(1000)),
  source_ids: z.preprocess((value) => value ?? [], z.array(requiredText(100)).max(12)),
});
const conflictSchema = z.object({
  field: text(40),
  record_value: requiredText(400),
  found_value: requiredText(400),
  quote: requiredText(800),
  source_ids: z.preprocess((value) => value ?? [], z.array(requiredText(100)).max(12)),
});
export const qualificationSchema = z
  .object({
    // Advisory only: the server sets the final decision (validateQualification in server/ai.ts).
    decision: z.preprocess(modelEnum, decisionSchema),
    score: modelPercent,
    confidence: modelPercent,
    summary: requiredText(6000),
    criteria: z.array(criterionSchema).min(1).max(20),
    exclusions: z.array(criterionSchema.extend({ trigger_quote: text(800).optional() })).max(20),
    // Optional notes: a reply that leaves them out loses nothing the checks depend on.
    gaps: z.array(requiredText(1000)).max(30).default([]),
    next_steps: z.array(requiredText(1000)).max(20).default([]),
    outreach: outreachSchema.default(() => ({
      contact_name: '',
      contact_role: '',
      contact_source_ids: [],
      why_qualified: '',
      call_script: '',
    })),
    // Added after the first answers were shaped, so a model that leaves either out, or writes
    // null, has simply reported none: that is no reason to discard a complete evaluation.
    blocker: z.preprocess((value) => value ?? '', text(2000)),
    opportunity: z.preprocess(
      (value) =>
        typeof value === 'string'
          ? { ...blankOpportunity(), summary: value }
          : (value ?? blankOpportunity()),
      z.object({
        summary: text(2000).default(''),
        source_ids: z.array(requiredText(100)).max(12).default([]),
      }),
    ),
    // Newer still, and checked entry by entry in validateQualification (server/ai.ts).
    service_fit: lenientList(serviceFitSchema, 24),
    conflicts: lenientList(conflictSchema, 8),
  })
  .strict();
// Never include Zod messages, unknown keys or model-supplied values in logs or API errors.
// Only fixed fields in the qualification schema and numeric list positions are displayable.
const qualificationFields = new Set([
  ...Object.keys(qualificationSchema.shape),
  ...Object.keys(criterionSchema.shape),
  ...Object.keys(outreachSchema.shape),
]);
export class InvalidModelJson extends HttpError {
  constructor() {
    super(502, 'The AI returned an invalid response. No qualification was saved. Please retry.');
  }
}

export class QualificationFormatError extends HttpError {
  readonly issues: string[];
  constructor(error: z.ZodError | InvalidModelJson, retried = false) {
    const issues = new Set<string>();
    if (error instanceof InvalidModelJson) issues.add('response is not readable JSON');
    else
      for (const issue of error.issues) {
        let field = '';
        for (const part of issue.path) {
          if (typeof part === 'number') field += '[' + (part + 1) + ']';
          else if (typeof part === 'string' && qualificationFields.has(part))
            field += (field ? '.' : '') + part;
          else break;
        }
        const reason =
          issue.code === 'unrecognized_keys'
            ? 'has unexpected fields'
            : issue.code === 'too_big'
              ? 'exceeds its limit'
              : issue.code === 'too_small'
                ? 'is empty or below its minimum'
                : issue.code === 'invalid_value'
                  ? 'has an unsupported value'
                  : 'is missing or has the wrong type';
        issues.add((field || 'response') + ' ' + reason);
        if (issues.size === 3) break;
      }
    super(
      502,
      'The AI returned an incomplete answer' +
        (retried ? ' after one retry' : '') +
        '. No qualification was saved. Please try again.',
    );
    this.issues = [...issues];
  }
}

export const feedbackSchema = z
  .object({
    run_id: z.number().int().positive().nullable().default(null),
    verdict: z.enum(['CORRECT', 'INCORRECT']),
    expected_decision: decisionSchema.nullable().default(null),
    notes: requiredText(4000).min(15),
  })
  .strict();
export const credentialsSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,60}$/),
  password: z.string().min(15).max(128),
  name: requiredText(120),
});
export function positiveId(value: unknown): number {
  const parsed = z.coerce.number().int().positive().safeParse(value);
  if (!parsed.success) throw new HttpError(400, 'Invalid record ID.');
  return parsed.data;
}
export function parseJson(text: string): unknown {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // Continue to next heuristic
    }
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    // Continue to next heuristic
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch {
      // Continue to next heuristic
    }
  }
  const firstBracket = cleaned.indexOf('[');
  const lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    try {
      return JSON.parse(cleaned.slice(firstBracket, lastBracket + 1));
    } catch {
      // Fall through to error
    }
  }
  throw new InvalidModelJson();
}
