import { z } from 'zod';
import { emailDomain, siteDomain } from '../shared/contact-check';
import { testInboxLabels } from '../shared/email';
import type { Lead, Project } from '../shared/types';
import { companyDomain } from './company-domain';
import type { DB } from './database';
import { assertAddress, type MailboxSmtpConfig, type Send } from './email';
import {
  blockedTestAddressSql,
  companyAddressesSql,
  knownTestAddressSql,
} from './email-test-addresses';
import { isSharedMailDomain } from './enrich';
import { isFirstEmail } from './first-email-guards';
import { formatDelivery, inboxHealthySql, type OutgoingFile } from './outreach';
import { HttpError } from './validation';
import { workspaceFooter } from './workspace-profile-schema';

const field = z
  .string()
  .max(254)
  .regex(/^[^\r\n]*$/)
  .trim()
  .optional();
export const testAddresses = z
  .object({
    gmail: field,
    outlook: field,
    yahoo: field,
    other: field,
  })
  .strict();

export function lastTestAddresses(db: DB, accountId: number) {
  const json = db
    .prepare(
      'SELECT addresses_json FROM email_test_sends WHERE account_id=? ORDER BY started_at DESC,id DESC LIMIT 1',
    )
    .pluck()
    .get(accountId) as string | undefined;
  return json ? JSON.parse(json) : {};
}

// Manager audit only. No message content, draft recipients or transport errors.
export function testLog(db: DB, projectId: number) {
  return db
    .prepare(
      `SELECT t.id,t.account_id,a.name,t.lead_id,t.mailbox_id,t.draft_hash,
    t.started_at,t.addresses_json,t.results_json FROM email_test_sends t
    JOIN accounts a ON a.id=t.account_id WHERE t.project_id=? ORDER BY t.id DESC LIMIT 100`,
    )
    .all(projectId);
}

export function checkTestInbox(db: DB, projectId: number) {
  if (!db.prepare('SELECT 1 WHERE ' + inboxHealthySql('?')).get(projectId))
    throw new HttpError(
      409,
      'An inbox in this project is failing. Wait for inbox sync to recover.',
    );
}

function baseAddress(email: string) {
  const [local, domain] = email.trim().toLowerCase().split('@');
  const name = local.split('+', 1)[0];
  return domain === 'gmail.com' || domain === 'googlemail.com'
    ? name.replaceAll('.', '') + '@gmail.com'
    : name + '@' + domain;
}

export async function sendTestCopies(
  db: DB,
  deliver: Send,
  options: {
    accountId: number;
    project: Project;
    lead: Lead;
    config: MailboxSmtpConfig;
    addresses: z.output<typeof testAddresses>;
    draftHash: string;
    draftTo: string;
    subject: string;
    text: string;
    html: string;
    files: OutgoingFile[];
    nowMs: number;
    beforeSend: () => Lead;
  },
) {
  const { accountId, project, lead, config, addresses, nowMs } = options;
  const targets = (Object.keys(testInboxLabels) as (keyof typeof testInboxLabels)[])
    .filter((slot) => addresses[slot])
    .map((slot) => ({ slot, to: assertAddress(addresses[slot]!, 'Test address') }));
  if (!targets.length) throw new HttpError(400, 'Enter at least one test address.');
  if (new Set(targets.map((t) => t.to.toLowerCase())).size !== targets.length)
    throw new HttpError(400, 'Use a different email address in each field.');
  const subject = options.subject.replace(/[\r\n]+/g, ' ').trim();
  if (!subject || subject.length > 400)
    throw new HttpError(400, 'Use a subject of 1–400 characters.');

  // Check the entire list before reserving a test and again after SMTP host resolution.
  const companyAddresses = db.prepare(companyAddressesSql).pluck();
  const known = db.prepare(knownTestAddressSql);
  const blocked = db.prepare(blockedTestAddressSql);
  const beforeSend = () => {
    const current = options.beforeSend();
    const domains = new Set([companyDomain(siteDomain(current.website).replace(/\.$/, ''))]);
    for (const email of companyAddresses.iterate({ p: project.id, l: lead.id }))
      domains.add(companyDomain(emailDomain(email as string)));
    for (const { to } of targets) {
      const address = baseAddress(to);
      if (blocked.get({ address }))
        throw new HttpError(409, 'A test address is suppressed or has bounced. Use another inbox.');
      const domain = companyDomain(emailDomain(to));
      if (
        address === baseAddress(options.draftTo) ||
        known.get({ address }) ||
        (domains.has(domain) && !isSharedMailDomain(domain))
      )
        throw new HttpError(
          400,
          'Use your own test inboxes. A company address cannot receive a test.',
        );
    }
  };
  const first = isFirstEmail(db, project.id, lead.id);
  // No tracking, campaign copy, reply thread or company unsubscribe token.
  const { outgoing, text, replyTo } = formatDelivery(
    options,
    first,
    workspaceFooter(db, config.signature || ''),
    '',
  );
  const id = db
    .transaction(() => {
      beforeSend();
      const count = db
        .prepare('SELECT count(*) FROM email_test_sends WHERE account_id=? AND started_at>?')
        .pluck()
        .get(accountId, nowMs - 3_600_000) as number;
      if (count >= 10) throw new HttpError(429, 'You can send 10 tests per hour. Try again later.');
      return db
        .prepare(
          `INSERT INTO email_test_sends
      (account_id,project_id,lead_id,mailbox_id,draft_hash,started_at,addresses_json)
      VALUES (?,?,?,?,?,?,?)`,
        )
        .run(
          accountId,
          project.id,
          lead.id,
          config.mailbox_id,
          options.draftHash,
          nowMs,
          JSON.stringify(addresses),
        ).lastInsertRowid;
    })
    .immediate();

  const results: Record<string, 'sent' | 'unconfirmed' | 'refused'> = {};
  const saveResults = () =>
    db
      .prepare('UPDATE email_test_sends SET results_json=? WHERE project_id=? AND id=?')
      .run(JSON.stringify(results), project.id, id);
  for (const { slot, to } of targets) {
    try {
      await deliver(config, {
        to,
        subject: '[TEST] ' + subject,
        text,
        replyTo,
        ...outgoing,
        plainTextOnly: first && project.first_email_plain_text,
        beforeSend,
      });
      results[slot] = 'sent';
    } catch (error) {
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
        for (const target of targets) results[target.slot] ??= 'refused';
        saveResults();
        const reason =
          error.status === 422
            ? 'The mail server rejected this test address. Nothing was suppressed.'
            : error.message;
        const labels = (status: 'sent' | 'unconfirmed') =>
          targets
            .filter((t) => results[t.slot] === status)
            .map((t) => testInboxLabels[t.slot])
            .join(', ');
        const sent = labels('sent');
        const unsure = labels('unconfirmed');
        if (!sent && !unsure) throw new HttpError(error.status, reason);
        throw new HttpError(
          error.status,
          (sent ? `Sent to ${sent}. ` : '') +
            (unsure ? `Delivery unconfirmed for ${unsure}. Check before retrying. ` : '') +
            `${testInboxLabels[slot]} was refused: ${reason}`,
        );
      }
      // An interrupted SMTP exchange may already have succeeded. Never retry automatically.
      results[slot] = 'unconfirmed';
    }
    saveResults();
  }
  if (!Object.values(results).includes('sent'))
    throw new HttpError(
      502,
      'Test delivery could not be confirmed. Check your inboxes before retrying.',
    );
  return { results };
}
