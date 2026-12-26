import { signatureHtml } from '../shared/signature';
import { z } from 'zod';
import { text, requiredText, webUrl } from './validation';
import type { Evidence, Lead, LeadServiceFit, Qualification } from '../shared/types';
import type { DB } from './database';
import { latestAcceptedSignal } from './signals';
import { getProjectMailSettings } from './email';
import { unfilledPlaceholders } from '../shared/first-email-guards';
import { meetingLine } from './intro-video-sender';
import { greeting, outwardText, shortCompanyName } from './outward-text';
import { emailFitsName, samePerson, sharedMailbox } from './contact-owner';
import { isDnaField } from '../shared/merge-fields';
import { dnaFieldValues } from './dna-fields';

export { unfilledPlaceholders };

/**
 * A typed block model, rendered server-side into email-safe HTML.
 *
 * Deliberately NOT a rich-text/contenteditable model. Outlook renders through Word: no
 * flexbox, no grid, and <style> blocks are frequently stripped. Everything here emits
 * nested tables with inline styles, which is the only layout that survives everywhere.
 * Blocks are a closed set, so the editor can never produce markup the renderer cannot vouch for.
 */
export const blockSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('heading'),
      text: requiredText(200),
      level: z.enum(['h1', 'h2']).default('h1'),
      align: z.enum(['left', 'center']).default('left'),
    })
    .strict(),
  z
    .object({
      type: z.literal('text'),
      text: requiredText(4000),
      align: z.enum(['left', 'center']).default('left'),
    })
    .strict(),
  z
    .object({
      type: z.literal('button'),
      label: requiredText(60),
      url: webUrl.refine((value) => value.length > 0, 'A button needs a link.'),
      align: z.enum(['left', 'center']).default('left'),
    })
    .strict(),
  z
    .object({
      type: z.literal('image'),
      url: webUrl.refine((value) => value.length > 0, 'An image needs a URL.'),
      alt: requiredText(200),
      width: z.coerce.number().int().min(40).max(560).default(560),
    })
    .strict(),
  z.object({ type: z.literal('divider') }).strict(),
  z
    .object({
      type: z.literal('spacer'),
      size: z.enum(['small', 'medium', 'large']).default('medium'),
    })
    .strict(),
  z
    .object({ type: z.literal('quote'), text: requiredText(1000), cite: text(120).default('') })
    .strict(),
]);
export type EmailBlock = z.infer<typeof blockSchema>;
export const blocksSchema = z.array(blockSchema).min(1).max(60);

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** The only substitutions allowed. An unknown field is left visible rather than blanked. */
export const mergeFields = [
  'greeting',
  'company',
  'company_short',
  'contact_name',
  'contact_first_name',
  'contact_role',
  'contact_email',
  'city',
  'country',
  'industry',
  'website',
  'sender_name',
  'signal_title',
  'signal_source',
  'signal_date',
  'signal_quote',
  'why_qualified',
  'best_service',
  'service_reason',
  'opportunity',
  'site_health_issue',
  'meeting_line',
  'booking_link',
] as const;
export type MergeContext = Record<(typeof mergeFields)[number], string> & {
  [dna: `dna_${string}`]: string;
};

export interface CurrentQualificationContext {
  current: boolean;
  reasons: string[];
  why_qualified: string;
  call_script: string;
  opportunity_summary: string;
  best_service: string;
  service_reason: string;
  service_fit: LeadServiceFit;
  site_health_issue: string;
  site_health_findings: string[];
}

function parseLeadServiceFit(value: unknown): LeadServiceFit {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LeadServiceFit[number] =>
        typeof item?.category === 'string' &&
        (item.fit === 'GOOD' || item.fit === 'POSSIBLE'),
    );
  } catch {
    return [];
  }
}

/**
 * Extracts verified qualification evidence for a lead only when its latest run is current
 * against both the lead revision and the project's published training. Stale runs yield blanks
 * so outdated claims are never merged into outreach emails or AI prompts.
 */
export function currentQualificationContext(db: DB, lead: Lead): CurrentQualificationContext {
  const empty: CurrentQualificationContext = {
    current: false,
    reasons: [],
    why_qualified: '',
    call_script: '',
    opportunity_summary: '',
    best_service: '',
    service_reason: '',
    service_fit: [],
    site_health_issue: '',
    site_health_findings: [],
  };
  if (!lead.latest_run_id) return empty;
  const project = db
    .prepare('SELECT active_version,revision,trained_revision FROM projects WHERE id=?')
    .get(lead.project_id) as
    | { active_version: number; revision: number; trained_revision: number }
    | undefined;
  if (
    !project ||
    !project.active_version ||
    project.trained_revision !== project.revision ||
    lead.qualified_revision !== lead.revision ||
    lead.training_version !== project.active_version
  ) {
    return empty;
  }
  const run = db
    .prepare(
      'SELECT result_json,evidence_json FROM qualification_runs WHERE id=? AND project_id=? AND lead_id=?',
    )
    .get(lead.latest_run_id, lead.project_id, lead.id) as
    | { result_json: string; evidence_json: string }
    | undefined;
  if (!run) return empty;
  let result: Qualification | undefined;
  let evidence: Evidence[] = [];
  try {
    result = JSON.parse(run.result_json) as Qualification;
  } catch {
    result = undefined;
  }
  try {
    const parsed = JSON.parse(run.evidence_json);
    if (Array.isArray(parsed)) evidence = parsed as Evidence[];
  } catch {
    evidence = [];
  }
  let fit = parseLeadServiceFit((lead as { service_fit?: unknown }).service_fit);
  if (!fit.length && Array.isArray(result?.service_fit)) {
    fit = result.service_fit
      .filter(
        (item): item is { category: string; fit: 'GOOD' | 'POSSIBLE'; reason: string; source_ids: string[] } =>
          typeof item?.category === 'string' &&
          (item.fit === 'GOOD' || item.fit === 'POSSIBLE'),
      )
      .map(({ category, fit: level }) => ({ category, fit: level }));
  }
  const best =
    fit.find((item) => item.fit === 'GOOD')?.category ||
    fit.find((item) => item.fit === 'POSSIBLE')?.category ||
    '';
  const siteHealthFindings = evidence
    .filter((item) => item?.kind === 'site_health' && typeof item.content === 'string')
    .flatMap((item) =>
      item.content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
  const opportunitySummary = (result?.opportunity?.summary || '').trim();
  const whyQualified = (result?.outreach?.why_qualified || opportunitySummary).trim();
  return {
    current: true,
    reasons: [
      result?.summary,
      ...(result?.service_fit ?? []).filter(s => s.fit !== 'NONE').map(s => s.category + ': ' + s.reason),
      ...(result?.criteria ?? []).filter(c => c.outcome === 'MATCH').map(c => c.evidence),
    ].filter((s): s is string => Boolean(s)),
    why_qualified: whyQualified,
    call_script: (result?.outreach?.call_script || '').trim(),
    opportunity_summary: opportunitySummary,
    best_service: best,
    service_reason: (
      (Array.isArray(result?.service_fit) &&
        result.service_fit.find((item) => item?.category === best)?.reason) ||
      ''
    ).trim(),
    service_fit: fit,
    site_health_issue: siteHealthFindings[0] || '',
    site_health_findings: siteHealthFindings,
  };
}

/**
 * The saved contact who owns an address, when the company's own record names someone else beside
 * it, or nobody. Two people sharing a mailbox say nothing about who reads it, so the record stands.
 */
export function addressOwner(
  db: DB,
  lead: Pick<Lead, 'id' | 'project_id' | 'contact_name' | 'contact_role' | 'contact_email'>,
): { contact_name: string; contact_role: string } {
  const own = { contact_name: lead.contact_name, contact_role: lead.contact_role };
  const address = (lead.contact_email ?? '').trim().toLowerCase();
  if (!address) return own;
  const rows = db
    .prepare(
      `SELECT name,role FROM lead_contacts
      WHERE project_id=? AND lead_id=? AND lower(trim(email))=? AND trim(name)<>'' LIMIT 2`,
    )
    .all(lead.project_id, lead.id, address) as Array<{ name: string; role: string }>;
  if (rows.length !== 1) return own;
  const name = lead.contact_name?.trim();
  if (name && (samePerson(rows[0].name, name) || emailFitsName(address, name))) return own;
  return { contact_name: rows[0].name, contact_role: rows[0].role };
}

/**
 * Fills the merge fields for whoever the email goes to. A general mailbox has no one owner, so its
 * name is the company's team; an address whose owner is unknown gets no name at all.
 */
export function mergeContext(
  db: DB,
  lead: Lead,
  senderName: string,
  recipient: Pick<Lead, 'contact_name' | 'contact_role' | 'contact_email'> = {
    ...addressOwner(db, lead),
    contact_email: lead.contact_email,
  },
): MergeContext {
  const address = (recipient.contact_email ?? '').trim().toLowerCase();
  const team =
    sharedMailbox(address) ||
    (!!address &&
      !recipient.contact_name.trim() &&
      address === lead.company_email?.trim().toLowerCase())
      ? shortCompanyName(lead.name) + ' team'
      : '';
  const signal = latestAcceptedSignal(db, lead.project_id, lead.id);
  const qual = currentQualificationContext(db, lead);
  const mailbox = getProjectMailSettings(db, lead.project_id);
  return {
    greeting: team ? 'Hello ' + team : greeting(recipient.contact_name),
    company: lead.name,
    company_short: shortCompanyName(lead.name),
    contact_name: team || recipient.contact_name,
    contact_first_name: team || recipient.contact_name.split(' ')[0] || '',
    contact_role: team ? '' : recipient.contact_role,
    contact_email: recipient.contact_email,
    city: lead.city,
    country: lead.country,
    industry: lead.industry,
    website: lead.website,
    sender_name: senderName,
    signal_title: signal?.title ?? '',
    signal_source: signal?.source ?? '',
    signal_date: signal?.posted_at ?? '',
    signal_quote: signal?.quote ?? '',
    why_qualified: outwardText(qual.why_qualified),
    best_service: qual.best_service,
    service_reason: outwardText(qual.service_reason),
    opportunity: outwardText(qual.opportunity_summary),
    site_health_issue: qual.site_health_issue,
    meeting_line: meetingLine(db, lead.project_id, lead.country),
    booking_link: (mailbox?.booking_link || '').trim(),
    ...dnaFieldValues(db, lead.project_id, lead.id),
  };
}
/**
 * Substitution happens on the raw text, before escaping, so a value containing HTML is
 * still escaped by the renderer. Supports optional fallback values like {{contact_first_name|there}}:
 * if the merge field is valid and empty, the fallback is substituted instead of failing as missing.
 * Unknown field names or empty fields without a fallback are reported, never silently dropped.
 * The one exception is a greeting: nobody's name is known for some addresses, so "Hi {{contact_first_name}},"
 * becomes "Hi," there.
 */
const greetedName =
  /(?<![\p{L}\p{N}])(hello|hi|hey|dear)[ \u00a0]+\{\{\s*contact_(?:first_)?name\s*\}\}/giu;
export function applyMerge(value: string, context: MergeContext) {
  const missing = new Set<string>();
  const greeted = context.contact_name
    ? value
    : value.replace(greetedName, (_whole, word: string) =>
        word.toLowerCase() === 'dear' ? 'Hello' : word,
      );
  const merged = greeted.replace(
    /\{\{\s*([a-z0-9_]{1,40})(?:\|([^}]{0,80}))?\s*\}\}/gi,
    (whole, rawKey: string, rawFallback?: string) => {
      const key = rawKey.toLowerCase() as (typeof mergeFields)[number];
      if (!mergeFields.includes(key) && !isDnaField(key)) {
        missing.add(rawKey);
        return whole;
      }
      const replacement = context[key];
      if (replacement) return replacement;
      if (rawFallback !== undefined) {
        const fallback = rawFallback.trim();
        if (fallback) return fallback;
      }
      missing.add(rawKey);
      return whole;
    },
  );
  return { merged, missing: [...missing] };
}

/** Checks each block's text fields without bracket-wrapping image alt text. */
export function unfilledPlaceholdersInBlocks(
  blocks: EmailBlock[],
  context?: MergeContext,
): string[] {
  const resolve = (value: string) => (context ? applyMerge(value, context).merged : value);
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case 'heading':
      case 'text':
        parts.push(resolve(block.text));
        break;
      case 'button':
        parts.push(resolve(block.label));
        break;
      case 'image':
        parts.push(resolve(block.alt));
        break;
      case 'quote':
        parts.push(resolve(block.text));
        if (block.cite) parts.push(resolve(block.cite));
        break;
      case 'divider':
      case 'spacer':
        break;
    }
  }
  return unfilledPlaceholders(parts.join('\n'), { allowMergeTags: !context });
}

const PANEL = 560;
const row = (content: string, padding = '0 32px') =>
  '<tr><td style="padding:' +
  padding +
  ";font-family:-apple-system,'Segoe UI',Arial,sans-serif;\">" +
  content +
  '</td></tr>';
const inline = (value: string) => escapeHtml(value).replace(/\n/g, '<br />');

function renderBlock(block: EmailBlock, context: MergeContext, missing: Set<string>) {
  const merge = (value: string) => {
    const result = applyMerge(value, context);
    result.missing.forEach((field) => missing.add(field));
    return result.merged;
  };
  switch (block.type) {
    case 'heading': {
      const size = block.level === 'h1' ? 26 : 20;
      return row(
        '<h' +
          (block.level === 'h1' ? '1' : '2') +
          ' style="margin:0;font-size:' +
          size +
          'px;line-height:1.3;font-weight:700;color:#192e26;text-align:' +
          block.align +
          ';">' +
          inline(merge(block.text)) +
          '</h' +
          (block.level === 'h1' ? '1' : '2') +
          '>',
      );
    }
    case 'text':
      return row(
        '<p style="margin:0;font-size:15px;line-height:1.65;color:#25352e;text-align:' +
          block.align +
          ';">' +
          inline(merge(block.text)) +
          '</p>',
      );
    case 'button':
      // A table-wrapped anchor is the only button shape Outlook lays out correctly.
      return row(
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:' +
          (block.align === 'center' ? '0 auto' : '0') +
          ';"><tr><td style="background:#315a3f;border-radius:7px;">' +
          '<a href="' +
          escapeHtml(block.url) +
          '" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">' +
          escapeHtml(merge(block.label)) +
          '</a></td></tr></table>',
      );
    case 'image':
      return row(
        '<img src="' +
          escapeHtml(block.url) +
          '" alt="' +
          escapeHtml(merge(block.alt)) +
          '" width="' +
          block.width +
          '" style="display:block;width:100%;max-width:' +
          block.width +
          'px;height:auto;border:0;" />',
      );
    case 'divider':
      return row('<div style="height:1px;background:#e5e8e0;line-height:1px;">&nbsp;</div>');
    case 'spacer':
      return row(
        '<div style="height:' +
          (block.size === 'small' ? 10 : block.size === 'large' ? 34 : 20) +
          'px;line-height:1px;">&nbsp;</div>',
        '0',
      );
    case 'quote':
      return row(
        '<div style="border-left:3px solid #315a3f;padding:4px 0 4px 16px;">' +
          '<p style="margin:0;font-size:15px;line-height:1.65;color:#25352e;font-style:italic;">' +
          inline(merge(block.text)) +
          '</p>' +
          (block.cite
            ? '<p style="margin:8px 0 0;font-size:12px;color:#6b7566;">— ' +
              escapeHtml(merge(block.cite)) +
              '</p>'
            : '') +
          '</div>',
      );
  }
}

export interface BlockProblem {
  index: number;
  type: string;
  message: string;
}
const fieldWording: Record<string, string> = {
  url: 'needs a complete https:// link',
  text: 'needs some text',
  label: 'needs a label',
  alt: 'needs alt text',
  width: 'needs a width between 40 and 560',
};
/**
 * Validates blocks one at a time so a problem can be attributed to its position in the
 * document. A validator path like "5.url" means nothing to someone editing an email.
 */
export function validateBlocks(input: unknown[]): {
  blocks: EmailBlock[];
  problems: BlockProblem[];
} {
  const blocks: EmailBlock[] = [];
  const problems: BlockProblem[] = [];
  input.forEach((candidate, index) => {
    const parsed = blockSchema.safeParse(candidate);
    if (parsed.success) {
      blocks.push(parsed.data);
      return;
    }
    const issue = parsed.error.issues[0];
    const field = String(issue.path[0] ?? '');
    const kind =
      candidate && typeof candidate === 'object' && 'type' in candidate
        ? String((candidate as { type: unknown }).type)
        : 'block';
    problems.push({
      index,
      type: kind,
      message:
        'Block ' +
        (index + 1) +
        ' (' +
        kind +
        ') ' +
        (fieldWording[field] || (field ? field + ': ' + issue.message : issue.message)) +
        '.',
    });
  });
  return { blocks, problems };
}
export interface RenderedEmail {
  html: string;
  text: string;
  bodyText: string;
  missingMergeFields: string[];
  placeholders: string[];
}
/** Renders blocks into an email-safe document plus a plain-text alternative. */
export function renderBlocks(
  blocks: EmailBlock[],
  options: {
    context: MergeContext;
    fromName: string;
    fromEmail: string;
    signature: string;
    signatureDesign?: import('../shared/signature').Signature | null;
    previewText: string;
    includeFooter?: boolean;
  },
): RenderedEmail {
  const missing = new Set<string>();
  const body = blocks
    .map((block, index) => {
      const rendered = renderBlock(block, options.context, missing);
      // Consecutive content blocks need breathing room; spacers manage their own.
      const gap =
        index < blocks.length - 1 && block.type !== 'spacer'
          ? row('<div style="height:16px;line-height:1px;">&nbsp;</div>', '0')
          : '';
      return rendered + gap;
    })
    .join('');
  // The text alternative matters: some clients and most filters read it.
  const plain = blocks
    .map((block) => {
      const merge = (value: string) => applyMerge(value, options.context).merged;
      switch (block.type) {
        case 'heading':
          return merge(block.text).toUpperCase();
        case 'text':
          return merge(block.text);
        case 'button':
          return merge(block.label) + ': ' + block.url;
        case 'image':
          return '[' + merge(block.alt) + ']';
        case 'quote':
          return '"' + merge(block.text) + '"' + (block.cite ? ' — ' + merge(block.cite) : '');
        case 'divider':
          return '---';
        case 'spacer':
          return '';
      }
    })
    .filter((line) => line !== '')
    .join('\n\n');
  return {
    ...emailDocument(body, plain, options),
    bodyText: plain,
    missingMergeFields: [...missing],
    placeholders: unfilledPlaceholdersInBlocks(blocks, options.context),
  };
}
/** One full-width row of the email panel. Content rows use the 32px side padding. */
export const emailRow = row;
/**
 * The Outlook-safe frame every designed email shares: nested presentation tables with inline
 * styles, the hidden preheader, the signature, and the sender footer (or the placeholder the
 * outreach sender replaces with its unsubscribe footer). Also completes the text alternative.
 */
export function emailDocument(
  body: string,
  plain: string,
  options: {
    context: MergeContext;
    fromName: string;
    fromEmail: string;
    signature: string;
    signatureDesign?: import('../shared/signature').Signature | null;
    previewText: string;
    includeFooter?: boolean;
  },
) {
  const signature = options.signatureDesign
    ? row(signatureHtml(options.signatureDesign))
    : options.signature.trim()
      ? row(
          '<div style="padding-top:16px;border-top:1px solid #e5e8e0;font-size:13px;line-height:1.6;color:#6b7566;">' +
            inline(options.signature) +
            '</div>',
        )
      : '';
  const footer = row(
    '<div style="font-size:11px;line-height:1.6;color:#8a9184;">' +
      escapeHtml(options.fromName || options.fromEmail) +
      ' &lt;' +
      escapeHtml(options.fromEmail) +
      '&gt;<br />Reply with “unsubscribe” and we will not contact you again.' +
      '</div>',
  );
  // Hidden preheader: what the inbox shows after the subject.
  const preheader = options.previewText.trim()
    ? '<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">' +
      escapeHtml(applyMerge(options.previewText, options.context).merged) +
      '</div>'
    : '';
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8" />' +
    '<meta name="viewport" content="width=device-width,initial-scale=1" />' +
    '<meta name="x-apple-disable-message-reformatting" />' +
    '</head><body style="margin:0;padding:0;background:#f6f7f3;">' +
    preheader +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f7f3;"><tr><td align="center" style="padding:24px 12px;">' +
    '<table role="presentation" width="' +
    PANEL +
    '" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:' +
    PANEL +
    'px;background:#ffffff;border-radius:12px;">' +
    row('<div style="height:28px;line-height:1px;">&nbsp;</div>', '0') +
    body +
    row('<div style="height:8px;line-height:1px;">&nbsp;</div>', '0') +
    (options.includeFooter === false ? '<!--outreach-signature-->' : '') +
    signature +
    (options.includeFooter === false ? row('<!--outreach-footer-->') : footer) +
    row('<div style="height:28px;line-height:1px;">&nbsp;</div>', '0') +
    '</table></td></tr></table></body></html>';
  return {
    html,
    text:
      options.includeFooter === false
        ? plain
        : plain +
          (options.signature.trim() ? '\n\n' + options.signature.trim() : '') +
          '\n\n' +
          (options.fromName || options.fromEmail) +
          ' <' +
          options.fromEmail +
          '>\nReply with "unsubscribe" and we will not contact you again.',
  };
}

/**
 * Pre-send checks, mirroring the concept's "claims, links, alt text, merge fields".
 * Content advice is advisory; unresolved merge fields also block delivery server-side.
 */
export function checkBlocks(
  blocks: EmailBlock[],
  rendered: RenderedEmail,
  subject: string,
  subjectMaxLength = 70,
  previewText = '',
) {
  const warnings: string[] = [];
  if (rendered.missingMergeFields.length)
    warnings.push(
      'Unresolved merge field' +
        (rendered.missingMergeFields.length === 1 ? '' : 's') +
        ': ' +
        rendered.missingMergeFields.map((field) => '{{' + field + '}}').join(', ') +
        ' — fill these fields or edit the template before sending.',
    );
  const placeholders = [
    ...new Set([
      ...unfilledPlaceholders(subject, { allowMergeTags: false }),
      ...(previewText ? unfilledPlaceholders(previewText, { allowMergeTags: false }) : []),
      ...rendered.placeholders,
    ]),
  ];
  if (placeholders.length)
    warnings.push('Placeholder left in the message: ' + placeholders.join(', '));
  if (blocks.some((block) => block.type === 'image' && !block.alt.trim()))
    warnings.push('An image has no alt text, so it is unreadable when images are blocked.');
  if (!blocks.some((block) => block.type === 'text'))
    warnings.push('There is no body text, only headings or media.');
  if (subject.length > subjectMaxLength)
    warnings.push(
      'The subject is ' +
        subject.length +
        ' characters (aim for ' +
        subjectMaxLength +
        ' or fewer). You can still send.',
    );
  if (/\b(guarantee[d]?|risk[- ]free|act now|limited time|100% free)\b/i.test(rendered.text))
    warnings.push('The wording contains claim language that commonly trips spam filters.');
  const links = blocks.filter((block) => block.type === 'button').length;
  if (links > 3) warnings.push(links + ' buttons in one email reads as a promotion.');
  return warnings;
}
