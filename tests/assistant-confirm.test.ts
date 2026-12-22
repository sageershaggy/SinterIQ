import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app';
import { confirmSentence } from '../server/assistant/confirm';
import { pickSkill } from '../server/assistant/skills';
import { runTool, type ToolContext } from '../server/assistant/tools';
import { hash } from '../server/database';
import { getProject } from '../server/lead-query';
import { assignQuestions, confirmsCard, scoreAssign } from '../scripts/assistant-eval';

const reply = (kind: string, content: string, extra = {}) =>
  ({
    content,
    tools: ['propose_x'],
    links: [],
    action: { status: 'waiting', kind, ...extra },
  }) as never;

test('a live answer must confirm the operation on its own card', () => {
  const search = 'Press Confirm to start this search.';
  assert.ok(confirmsCard(reply('find_companies', 'The search is ready. ' + search)));
  // Counterexample from review: a generic sentence after a claim about something else.
  for (const text of [
    'Your email campaign is ready. Press Confirm on the card to continue.',
    'Press Confirm on the card to apply it.',
    confirmSentence('email_send'),
  ])
    assert.equal(confirmsCard(reply('find_companies', text)), false, text);
  const live = { change: { request: { kind: 'campaign', status: 'LIVE' } } };
  assert.ok(confirmsCard(reply('campaign', 'Press Confirm to resume this campaign.', live)));
  assert.equal(
    confirmsCard(reply('campaign', 'Press Confirm to pause this campaign.', live)),
    false,
  );
});

test('an answer that names the wrong colleague fails', () => {
  const q = assignQuestions[1];
  const groups = [{ account_id: 5, companies: [{ id: 105 }] }];
  const end = ' Press Confirm to make this assignment.';
  assert.equal(
    scoreAssign(q, reply('sales', 'The assignment is ready.' + end, { groups })),
    'pass',
  );
  assert.equal(
    scoreAssign(q, reply('sales', 'Oskar Bly is the selected recipient.' + end, { groups })),
    'fail',
  );
});

test('a lane listed with a masked name still reaches the real lane', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-lane-'));
  const { db } = createApp({ dataDir: dir, runJobs: false });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const at = '2026-12-18T09:00:00.000Z';
  db.prepare("INSERT OR IGNORE INTO projects(id,name,created_at,updated_at) VALUES(1,'P',?,?)").run(
    at,
    at,
  );
  db.prepare(
    "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(91,'jw','Jordan West','admin',?,1,?)",
  ).run(hash('x'), at);
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(
    'imt_lanes',
    JSON.stringify(['West Coast', 'Partner Tech']),
  );
  const ctx = {
    db,
    project: getProject(db, 1),
    user: { id: 91, name: 'Jordan West', role: 'admin' },
    companyId: null,
    text: 'Create a campaign called Spring',
    tz: 'UTC',
    clock: () => Date.parse(at),
    ownerLabels: new Map(),
  } as unknown as ToolContext;
  const run = (name: string, args: object) =>
    runTool(ctx, pickSkill('leads', null, 'admin'), name, JSON.stringify(args));
  const { workspace_lanes: lanes } = JSON.parse(
    run('campaigns', { action: 'list_campaigns', args: {} }).content,
  );
  assert.equal(lanes.length, 2);
  assert.doesNotMatch(lanes[0], /West/);
  const draft = run('propose_campaign_draft', { name: 'Spring', lane: lanes[0] });
  assert.ok(draft.plan && 'request' in draft.plan, draft.content);
  assert.equal(Reflect.get(draft.plan.request, 'lane'), 'West Coast');
  assert.equal(
    JSON.parse(draft.content).confirm_sentence,
    'Press Confirm to save this campaign draft.',
  );
  assert.match(
    run('propose_campaign_draft', { name: 'Spring', lane: 'Nowhere' }).content,
    /which workspace lane/,
  );
});
