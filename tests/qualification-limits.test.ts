import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { now, openDatabase } from '../server/database';
import { saveProjectAi } from '../server/project-ai';
import { projectConfig } from '../server/ai-task-config';
import { claimScreening, installLimits, limitsFor } from '../server/limits';
import {
  budgetedQualification,
  qualificationEstimate,
  qualificationPricing,
  selectionDigest,
  verifyEstimate,
} from '../server/qualification-limits';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-funding-'));
  const { db, secrets } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.prepare("INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'Test',?,?)").run(
    now(),
    now(),
  );
  return { db, secrets };
}

test('a route change invalidates a signed estimate even for the same model', (t) => {
  const { db, secrets } = fixture(t);
  const user = { id: 1, name: 'Manager', role: 'admin' as const };
  const route = () => projectConfig(db, secrets, 'qualification', 1, 'qualification');
  const digest = selectionDigest(2, { lead_ids: [1, 2] });
  const save = (revision: number) =>
    saveProjectAi(
      db,
      secrets,
      1,
      {
        source: 'project_key',
        revision,
        preset: 'openai',
        provider: 'openai_compatible',
        model: 'gpt-6-sol',
        api_key: 'fake-project-token-' + revision,
      },
      user,
    );
  save(0);
  const quote = qualificationEstimate(db, route(), 2, user, 1, digest);
  const confirm = () =>
    verifyEstimate(user.id, 1, digest, qualificationPricing(db, route()), quote.confirmation_token);
  confirm();
  save(1);
  assert.throws(confirm, /estimate/);
  const second = qualificationEstimate(db, route(), 2, user, 1, digest);
  db.prepare(
    "INSERT INTO settings(key,value) VALUES ('api_key',?),('provider','openai_compatible'),('model','gpt-6-sol')",
  ).run(secrets.encrypt('workspace-fixture'));
  saveProjectAi(db, secrets, 1, { source: 'workspace_key', revision: 2 }, user);
  assert.equal(route().model, second.model);
  assert.throws(
    () =>
      verifyEstimate(
        user.id,
        1,
        digest,
        qualificationPricing(db, route()),
        second.confirmation_token,
      ),
    /estimate/,
  );
});

test('client screening and qualification use no workspace allowance, holds or charges', async (t) => {
  const { db, secrets } = fixture(t);
  installLimits(db, { screenings_month: 1 });
  claimScreening(db, 'project');
  claimScreening(db, 'agy');
  assert.equal(limitsFor(db)[0].used, 0);
  claimScreening(db, 'workspace');
  claimScreening(db, 'project');
  assert.throws(() => claimScreening(db, 'workspace'));
  saveProjectAi(
    db,
    secrets,
    1,
    {
      source: 'project_key',
      revision: 0,
      preset: 'openai',
      provider: 'openai_compatible',
      model: 'gpt-6-sol',
      api_key: 'fake-project-token',
    },
    { role: 'admin', id: 1, name: 'Manager' },
  );
  const config = projectConfig(db, secrets, 'qualification', 1, 'qualification');
  const generate = budgetedQualification(db, 1, async (_config, _system, _input, opts) => {
    assert.equal(db.prepare('SELECT COUNT(*) FROM qualification_reservations').pluck().get(), 0);
    opts.onUsage?.({ input_tokens: 500, output_tokens: 200 });
    return {};
  });
  await generate(config, '', {}, { op: 'qualification' });
  assert.equal(db.prepare('SELECT COUNT(*) FROM qualification_charges').pluck().get(), 0);
});
