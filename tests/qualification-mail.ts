import assert from 'node:assert/strict';
import type request from 'supertest';
import type { DB, Secrets } from '../server/database';
import type { Send } from '../server/email';
import { getSavedAiPriceTable, saveAiPriceTable } from '../server/ai-cost';
import { aiConfigForTask } from '../server/ai-task-config';

export function priceTestModel({ db, secrets }: { db: DB; secrets: Secrets }) {
  const { model } = aiConfigForTask(db, secrets, 'qualification');
  saveAiPriceTable(db, { [model]: { in_per_m: 1, out_per_m: 1 }, ...getSavedAiPriceTable(db) });
}

export type TestMessage = Parameters<Send>[1];

export function configureCodeMail({ db, secrets }: { db: DB; secrets: Secrets }) {
  db.prepare(
    "UPDATE accounts SET email='tester' || id || '@example.org' WHERE email IS NULL OR email=''",
  ).run();
  db.prepare(
    "INSERT OR REPLACE INTO system_email(id,smtp_host,smtp_password,from_email) VALUES(1,'smtp.example.org',?,'system@example.org')",
  ).run(secrets.encrypt('fake-password'));
}

export function latestCode(messages: TestMessage[]) {
  const code = messages.at(-1)?.text.match(/verification code is (\d{6})\./)?.[1];
  assert.ok(code);
  return code;
}

export async function confirmedBatch(
  instance: { db: DB; secrets: Secrets },
  messages: TestMessage[],
  call: (method: 'get' | 'post', url: string, body?: object) => request.Test,
  projectId: number,
  count: number,
  selection: object,
) {
  if (count <= 1) return selection;
  priceTestModel(instance);
  configureCodeMail(instance);
  const path = '/projects/' + projectId + '/qualification-jobs';
  const { confirmation_token } = (await call('post', path + '/estimate', { selection }).expect(200))
    .body;
  await call('post', path + '/code', { confirmation_token, selection }).expect(200);
  return { ...selection, confirmation_token, verification_code: latestCode(messages) };
}
