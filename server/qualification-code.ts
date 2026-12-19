import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { formatUsd } from '../shared/ai-cost';
import { textToHtml } from '../shared/email-html';
import type {
  QualificationEstimate,
  QualificationConfirmation,
} from '../shared/qualification-jobs';
import type { Project, User } from '../shared/types';
import { audit, type DB, type Secrets } from './database';
import { assertAddress, type Send } from './email';
import { sendSystemEmail, systemEmailSettings } from './system-email';
import { HttpError } from './validation';
import { workspaceProductName } from './workspace-profile-schema';

const key = randomBytes(32);
const minute = 60_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const digest = (token: string, email: string, code: string) =>
  createHmac('sha256', key)
    .update(JSON.stringify([token, email, code]))
    .digest();

export interface CombinedSelection {
  count: number;
  selection: { signals: unknown[] } | { leads: unknown[] };
}

export type ConfirmCombined = (
  project: Project,
  user: User,
  context: CombinedSelection,
  input: QualificationConfirmation,
  actualCount: number,
) => void;

function accountEmail(db: DB, user: User) {
  const email = db
    .prepare('SELECT email FROM accounts WHERE id=? AND active=1 AND removed_at IS NULL')
    .pluck()
    .get(user.id);
  if (typeof email !== 'string' || !email)
    throw new HttpError(409, 'Ask your Manager to add your account email to receive the code.');
  return assertAddress(email, 'Your account email');
}

export async function requestQualificationCode(
  { db, secrets, deliver }: { db: DB; secrets: Secrets; deliver: Send },
  project: Project,
  user: User,
  token: string,
  selectionHash: string,
  estimate: QualificationEstimate,
) {
  if (!estimate.code_required)
    throw new HttpError(409, 'Review the estimate again. No code is required.');
  if (!systemEmailSettings(db).configured)
    throw new HttpError(409, 'Set up System email in Settings to receive the code.');
  const to = accountEmail(db, user);
  const tokenHash = hash(token);
  // Reserve before awaiting SMTP. Failed or ambiguous deliveries count against the send limit.
  const id = db
    .transaction(() => {
      const at = Date.now();
      db.prepare('DELETE FROM qualification_codes WHERE requested_at<=?').run(at - 60 * minute);
      db.prepare('DELETE FROM qualification_code_requests WHERE requested_at<=?').run(
        at - 60 * minute,
      );
      const recent = db
        .prepare(
          'SELECT COUNT(*) n, MAX(requested_at) last FROM qualification_code_requests WHERE account_id=?',
        )
        .get(user.id) as { n: number; last: number | null };
      if (recent.n >= 5)
        throw new HttpError(429, 'You can request five codes per hour. Try again later.');
      if (recent.last !== null && recent.last > at - minute)
        throw new HttpError(429, 'Wait 60 seconds between code requests.');
      const requestId = db
        .prepare(
          `INSERT INTO qualification_codes
      (project_id,account_id,token_hash,selection_hash,requested_at) VALUES (?,?,?,?,?)`,
        )
        .run(project.id, user.id, tokenHash, selectionHash, at).lastInsertRowid;
      db.prepare(
        'INSERT INTO qualification_code_requests(request_id,account_id,requested_at) VALUES (?,?,?)',
      ).run(requestId, user.id, at);
      return requestId;
    })
    .immediate();

  const code = randomInt(1_000_000).toString().padStart(6, '0');
  const { count, model, tokens, cost_usd } = estimate;
  const subject =
    workspaceProductName(db) + ' verification code: run AI checks on ' + count + ' companies';
  const body = [
    'Hi ' + user.name + ',',
    'You requested AI checks on ' +
      count +
      ' companies in ' +
      project.name +
      ' using ' +
      model +
      '.',
    'Estimated usage is ' +
      tokens.toLocaleString('en-US') +
      ' tokens. ' +
      (cost_usd === null
        ? 'Cost is unknown because the model has no price.'
        : 'Estimated cost is ' + formatUsd(cost_usd) + '.'),
    'Your verification code is ' + code + '. It expires in 10 minutes.',
    'If you did not start this, tell your Manager.',
  ].join('\n\n');
  const checkRecipient = () => {
    if (accountEmail(db, user) !== to)
      throw new HttpError(409, 'Your account email changed. Request a new verification code.');
  };
  if (
    !(await sendSystemEmail(
      db,
      secrets,
      deliver,
      to,
      subject,
      body,
      textToHtml(body),
      checkRecipient,
    ))
  )
    throw new HttpError(
      502,
      systemEmailSettings(db).last_error || 'Could not send the verification code.',
    );

  // Only the newest request for this estimate can become usable, even if SMTP finishes out of order.
  db.transaction(() => {
    db.prepare(
      'UPDATE qualification_codes SET code_hash=?, expires_at=? WHERE project_id=? AND account_id=? AND id=?',
    ).run(digest(token, to, code), Date.now() + 10 * minute, project.id, user.id, id);
    audit(
      db,
      project.id,
      user.name,
      'qualification_code.sent',
      'Sent verification for ' + count + ' companies.',
    );
  }).immediate();
}

class WrongCode extends HttpError {
  constructor(
    readonly id: number,
    readonly project: Project,
    readonly user: User,
    final: boolean,
  ) {
    super(
      final ? 409 : 422,
      final
        ? 'Five incorrect attempts. Request a new verification code.'
        : 'Incorrect verification code. Try again.',
    );
  }
}

// Roll back a rejected import, signal acceptance or job, but commit the failed attempt.
export function qualificationTransaction<T>(db: DB, run: () => T): T {
  const result = db
    .transaction(() => {
      try {
        return db.transaction(run)();
      } catch (error) {
        if (!(error instanceof WrongCode)) throw error;
        db.prepare(
          'UPDATE qualification_codes SET attempts=attempts+1 WHERE project_id=? AND account_id=? AND id=?',
        ).run(error.project.id, error.user.id, error.id);
        audit(
          db,
          error.project.id,
          error.user.name,
          'qualification_code.wrong',
          'Incorrect verification code.',
        );
        return error;
      }
    })
    .immediate();
  if (result instanceof WrongCode) throw result;
  return result;
}

export function verifyQualificationCode(
  db: DB,
  project: Project,
  user: User,
  token: string,
  selectionHash: string,
  code: string | undefined,
  consume: boolean,
) {
  if (!code) throw new HttpError(409, 'Request and enter the emailed verification code first.');
  const row = db
    .prepare(
      `SELECT id,selection_hash,code_hash,expires_at,attempts FROM qualification_codes
    WHERE project_id=? AND account_id=? AND token_hash=? ORDER BY id DESC LIMIT 1`,
    )
    .get(project.id, user.id, hash(token)) as
    | {
        id: number;
        selection_hash: string;
        code_hash: Buffer | null;
        expires_at: number;
        attempts: number;
      }
    | undefined;
  if (
    !row?.code_hash ||
    row.expires_at <= Date.now() ||
    row.attempts >= 5 ||
    row.selection_hash !== selectionHash
  )
    throw new HttpError(
      409,
      'This code is expired or unavailable for this selection. Request a new code.',
    );
  if (!timingSafeEqual(row.code_hash, digest(token, accountEmail(db, user), code)))
    throw new WrongCode(row.id, project, user, row.attempts === 4);
  if (consume) {
    db.prepare(
      'UPDATE qualification_codes SET code_hash=NULL WHERE project_id=? AND account_id=? AND id=?',
    ).run(project.id, user.id, row.id);
    audit(
      db,
      project.id,
      user.name,
      'qualification_code.started',
      'Started AI checks with email verification.',
    );
  }
}
