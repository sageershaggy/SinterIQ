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
import {
  assignQuestions,
  changeQuestions,
  confirmsCard,
  scoreAssign,
  scoreChange,
} from '../scripts/assistant-eval';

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
    confirmSentence({ kind: 'email_send' })!,
  ])
    assert.equal(confirmsCard(reply('find_companies', text)), false, text);
  const live = { change: { request: { kind: 'campaign', status: 'LIVE' } } };
  assert.ok(confirmsCard(reply('campaign', 'Press Confirm to resume this campaign.', live)));
  assert.equal(
    confirmsCard(reply('campaign', 'Press Confirm to pause this campaign.', live)),
    false,
  );
});

test('the sentence matches what the card will really change', () => {
  const rows = [{}, {}];
  const say = (kind: string, extra = {}) => confirmSentence({ kind, ...extra } as never);
  assert.equal(say('company_create', { rows: [{ skip: 'Duplicate' }] }), null);
  assert.equal(say('task_update', { rows }), 'Press Confirm to update these tasks.');
  assert.equal(
    say('task_update', { rows: [{}, { skip: 'Done' }] }),
    'Press Confirm to update this task.',
  );
  assert.equal(say('email_send', { rows }), 'Press Confirm to schedule these emails.');
  assert.equal(
    say('sequence_pause', { request: { kind: 'sequence_pause', enrollment_id: 4 } }),
    'Press Confirm to pause this sequence for this company only.',
  );
  assert.equal(say('sequence_pause'), 'Press Confirm to pause this sequence.');
});

test('a pause card cannot also ask people to resume', () => {
  const q = changeQuestions.find((q) => q.kind === 'campaign')!;
  const change = {
    request: { kind: 'campaign', ...q.args },
    rows: [{ id: q.company, name: 'Spring', before: 'Live', after: 'Paused' }],
  };
  const pause = 'Press Confirm to pause this campaign.';
  assert.equal(scoreChange(q, reply('campaign', pause, { change })), 'pass');
  assert.equal(
    scoreChange(
      q,
      reply('campaign', pause + ' Press Confirm to resume this campaign.', { change }),
    ),
    'fail',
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
  for (const name of ['Oskar Bly', '_Oskar Bly_'])
    assert.equal(
      scoreAssign(q, reply('sales', name + ' is the selected recipient.' + end, { groups })),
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
  const setLanes = (...names: string[]) =>
    db
      .prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)')
      .run('imt_lanes', JSON.stringify(names));
  // A long lane grows when masked. Two lanes that look the same must be asked about.
  setLanes('West Coast industrial equipment partners');
  const [long] = JSON.parse(
    run('campaigns', { action: 'list_campaigns', args: {} }).content,
  ).workspace_lanes;
  assert.ok(long.length > 40);
  assert.ok(run('propose_campaign_draft', { name: 'Spring', lane: long }).plan);
  setLanes('West Coast', lanes[0]);
  assert.match(
    run('propose_campaign_draft', { name: 'Spring', lane: lanes[0] }).content,
    /which workspace lane/,
  );
  assert.match(
    run('propose_campaign_draft', { name: 'Spring', lane: 'Nowhere' }).content,
    /which workspace lane/,
  );
});
