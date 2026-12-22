import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { pickSkill } from '../server/assistant/skills';
import { toolSpecs } from '../server/assistant/tools';
import { areas } from '../server/assistant/tools/areas';
import { HttpError } from '../server/validation';
import { roles, type Role } from '../shared/roles';
import { at, call, toolFixture } from './assistant-tool-fixture';

// Independent expectations: do not derive permissions from the dispatcher.
const manager: Role[] = ['admin'];
const research: Role[] = ['admin', 'researcher'];
const sales: Role[] = ['admin', 'sales'];
function read(name: string, allowed: readonly Role[] = roles, action?: string) {
  return { name, allowed, action, tool: call(name, action ? { action } : {}) };
}
const reads = [
  read('get_company'),
  read('get_scorecard'),
  read('get_my_day'),
  read('get_pipeline'),
  read('find_companies'),
  read('get_revenue'),
  read('get_campaign_results', research),
  read('get_sequence_results', research),
  read('tasks', roles, 'my_tasks'),
  read('tasks', roles, 'company_tasks'),
  read('calls', roles, 'list_calls'),
  read('campaigns', roles, 'list_campaigns'),
  read('activity', roles, 'company_activity'),
  read('inbox', research, 'inbox_summary'),
  read('sequences', research, 'list_sequences'),
  read('team', manager, 'team_workload'),
];
function proposal(name: string, text: string, args: object, allowed: readonly Role[] = roles) {
  return { name, text, allowed, tool: call(name, args) };
}
const taskAndCompanyProposals = [
  proposal('propose_task_create', 'Create a task for company 1 to Review terms', {
    company_id: 1,
    title: 'Review terms',
  }),
  proposal('propose_task_done', 'Complete task 1 for company 1', { task_id: 1 }),
  proposal(
    'propose_sequence_pause',
    'Pause sequence 2 for company 1',
    { sequence_id: 2, company_id: 1 },
    research,
  ),
  proposal(
    'propose_sequence_resume',
    'Resume sequence 3 for company 1',
    { sequence_id: 3, company_id: 1 },
    research,
  ),
  proposal(
    'propose_company_update',
    'Update the city for company 1 to Lyon',
    { company_id: 1, city: 'Lyon' },
    research,
  ),
];

function seedTasksAndSequences(db: ReturnType<typeof toolFixture>['db'], user: number) {
  db.prepare(
    `INSERT INTO tasks(id,project_id,lead_id,owner_id,title,created_by_id,created_by,created_at,updated_at)
    VALUES(1,1,1,?,'PrivateTask',1,'Manager',?,?)`,
  ).run(user, at, at);
  db.exec(`
    INSERT INTO funnels(id,project_id,name,status,steps_json,created_at,created_by)
      VALUES(2,1,'Summer','ACTIVE','[{"delay_days":0,"subject":"Hello","body":"PrivateBody"}]','${at}','Manager'),
            (3,1,'Winter','ACTIVE','[{"delay_days":0,"subject":"Hello","body":"PrivateBody"}]','${at}','Manager');
    INSERT INTO funnel_enrollments(project_id,funnel_id,lead_id,recipient,lead_revision,training_version,
      account_id,created_by,next_send_at,created_at,updated_at,paused_at)
      VALUES(1,2,1,'summer@example.org',1,1,2,'Manager',0,'${at}','${at}',NULL),
            (1,3,1,'winter@example.org',1,1,2,'Manager',0,'${at}','${at}','${at}');
  `);
}
const proposals = [
  ...taskAndCompanyProposals,
  proposal('propose_call', 'Log my call', { outcome: 'CONNECTED' }),
  proposal('propose_next_step', 'Set the next step to demo', { step: 'Demo' }),
  proposal('propose_stage', 'Move this to Proposal', { to: 'PROPOSAL' }),
  proposal('propose_later', 'Move this to Later', {}, sales),
  proposal(
    'propose_handoff',
    'Give company 2 to Sales',
    { company_id: 2, note: 'Interested' },
    research,
  ),
  proposal('propose_reopen', 'Reopen company 4', { company_ids: [4] }, manager),
  proposal(
    'propose_assignment',
    'Assign company 3 to a BDA',
    { company_ids: [3], to: 'bda' },
    manager,
  ),
  proposal('propose_campaign', 'Pause campaign 1', { campaign_id: 1, status: 'PAUSED' }, manager),
  proposal(
    'propose_sequence',
    'Add company 1 to sequence 1',
    { sequence_id: 1, company_ids: [1] },
    research,
  ),
  proposal('propose_find_companies', 'Find new companies like this one', {}, research),
  proposal('propose_fill_details', 'Fill missing details', {}, research),
];
const all = [...reads, ...proposals];
const cardTools = [
  read('ask_user'),
  read('propose_campaign_draft', manager),
  read('propose_sequence_draft', manager),
  read('propose_task_update'),
  read('propose_task_reopen'),
  read('propose_task_delete'),
  read('propose_sales_take', ['sales']),
  read('propose_sales_call', sales),
  read('propose_sales_call_result', sales),
  read('propose_company_create'),
  read('propose_comment'),
  read('propose_archive', research),
  read('propose_restore', research),
];

for (const [index, role] of roles.entries()) {
  test(role + ' sees exactly the permitted direct tools and area actions', () => {
    const skills = [
      pickSkill('leads', 1, role),
      pickSkill('leads', null, role),
      pickSkill('today', null, role),
    ];
    const specs = skills.flatMap((s) => toolSpecs(s, role));
    assert.deepEqual(
      new Set(specs.map((s) => s.name)),
      new Set([...all, ...cardTools].filter((x) => x.allowed.includes(role)).map((x) => x.name)),
    );
    assert.deepEqual(
      new Set(areas.flatMap((a) => Object.keys(a.actions).map((k) => a.name + '.' + k))),
      new Set(reads.filter((x) => x.action).map((x) => x.name + '.' + x.action)),
    );
    for (const area of areas) {
      const expected = reads
        .filter((r) => r.name === area.name && r.allowed.includes(role))
        .map((r) => r.action);
      for (const skill of skills) {
        const spec = toolSpecs(skill, role).find((s) => s.name === area.name);
        const properties = spec?.parameters.properties as
          { action: { enum: string[] } } | undefined;
        assert.deepEqual(new Set(properties?.action.enum), new Set(expected), area.name);
      }
    }
    assert.deepEqual(toolSpecs(pickSkill('calls', 1, role, 'prepare-call'), role), []);
  });

  test(
    role + ' dispatches every read and proposal, including forged calls to hidden tools',
    async (t) => {
      const { db, app, headers, send, results, inputs } = toolFixture(t);
      db.exec(`
      INSERT INTO campaigns(id,project_id,name,channel,brand_id,service,lane,consent_text,token_hash,token_enc,created_by_id,created_by,created_at,updated_at,status)
      VALUES(1,1,'Spring','Database',1,'Service','Lane','','fixture','PrivateToken',1,'Manager','${at}','${at}','LIVE');
      INSERT INTO funnels(id,project_id,name,steps_json,created_at,created_by)
      VALUES(1,1,'Spring mail','[{"delay_days":0,"subject":"Hello","body":"PrivateBody"}]','${at}','Manager');
    `);
      await request(app)
        .put('/api/settings/tavily')
        .set(headers(1))
        .send({ api_key: 'tvly-test-key-123456789' })
        .expect(200);
      const user = index + 1;
      seedTasksAndSequences(db, user);
      for (let i = 0; i < reads.length; i += 4) {
        const batch = reads.slice(i, i + 4);
        const company = batch.some((x) => x.name === 'find_companies') ? null : 1;
        await send('Show project information', [batch.map((x) => x.tool)], user, company).expect(
          200,
        );
        const returned = results();
        assert.equal(returned.length, batch.length);
        batch.forEach((item, j) => {
          const label = item.action ?? item.name;
          if (item.allowed.includes(role))
            assert.equal(returned[j].error, undefined, label + ': ' + returned[j].error);
          else assert.deepEqual(returned[j], { error: 'Tool not allowed.' }, label);
        });
        assert.doesNotMatch(
          JSON.stringify(inputs),
          /PrivateOther|PrivateToken|PrivateBody|PrivateBuyer|PrivateMate|PrivateHandoff|PrivateTask/,
        );
      }
      for (const item of proposals) {
        const { body } = await send(item.text, [[item.tool]], user).expect(200);
        const [result] = results();
        if (item.allowed.includes(role)) {
          assert.ok(body.message.action?.id, item.name + ' ' + JSON.stringify(result));
          assert.ok(result.ready || result.confirmation_required, item.name);
        } else {
          assert.deepEqual(result, { error: 'Tool not allowed.' }, item.name);
          assert.equal(body.message.action, null, item.name);
        }
      }
      assert.equal(
        db
          .prepare('SELECT count(*) FROM assistant_actions WHERE project_id=1 AND account_id=?')
          .pluck()
          .get(user),
        proposals.filter((p) => p.allowed.includes(role)).length,
      );
      assert.equal(
        db.prepare('SELECT count(*) FROM call_logs WHERE project_id=1').pluck().get(),
        0,
      );
      assert.equal(
        db.prepare('SELECT assigned_to FROM leads WHERE project_id=1 AND id=3').pluck().get(),
        null,
      );
      const events = db
        .prepare(
          `SELECT tool,action,outcome,rows FROM assistant_tool_events
           WHERE project_id=1 AND account_id=? AND event='call' ORDER BY id`,
        )
        .all(user) as {
        tool: string;
        action: string | null;
        outcome: string;
        rows: number | null;
      }[];
      assert.equal(events.length, all.length);
      all.forEach((item, i) => {
        const event = events[i];
        const allowed = item.allowed.includes(role);
        assert.equal(event.tool, item.name);
        assert.equal(event.action, 'action' in item ? (item.action ?? null) : null);
        assert.equal(event.outcome, allowed ? 'ok' : 'refused', item.name);
        if (allowed && 'action' in item) assert.ok(Number.isInteger(event.rows), item.name);
        else assert.equal(event.rows, null, item.name);
      });
    },
  );

  test(
    role + ' rechecks access on Confirm and Undo for tasks, sequences and company edits',
    async (t) => {
      const { db, send, settle } = toolFixture(t);
      const user = index + 1;
      seedTasksAndSequences(db, user);
      async function checkGuards(id: string, verb: 'confirm' | 'undo') {
        process.env.ASSISTANT_TOOLS = 'off';
        await settle(id, user, verb).expect(403);
        delete process.env.ASSISTANT_TOOLS;
        db.exec('INSERT INTO assistant_tool_settings(project_id,off) VALUES(1,1)');
        await settle(id, user, verb).expect(403);
        db.exec('DELETE FROM assistant_tool_settings WHERE project_id=1');
        db.prepare('INSERT INTO assistant_blocked VALUES(1,?)').run(user);
        await settle(id, user, verb).expect(403);
        db.prepare('DELETE FROM assistant_blocked WHERE project_id=1 AND account_id=?').run(user);
        if (role === 'admin') {
          db.exec('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1');
          await settle(id, user, verb).expect(403);
          db.exec('UPDATE sessions SET view_as_account_id=NULL WHERE account_id=1');
        }
        db.exec('UPDATE projects SET archived_at=created_at WHERE id=1');
        await settle(id, user, verb).expect(409, /archived/i);
        db.exec('UPDATE projects SET archived_at=NULL WHERE id=1');
      }
      for (const item of taskAndCompanyProposals.filter((p) => p.allowed.includes(role))) {
        const { body } = await send(item.text, [[item.tool]], user).expect(200);
        const id = body.message.action?.id;
        assert.ok(id, item.name);
        await checkGuards(id, 'confirm');
        const confirmed = await settle(id, user).expect(200);
        assert.equal(confirmed.body.action.status, 'done');
        await checkGuards(id, 'undo');
        if (item.name.startsWith('propose_sequence_')) {
          assert.equal(confirmed.body.action.undo_until, undefined);
          await settle(id, user, 'undo').expect(409, /cannot be undone/);
        } else {
          assert.ok(confirmed.body.action.undo_until);
          assert.equal((await settle(id, user, 'undo').expect(200)).body.action.status, 'undone');
        }
      }
    },
  );
}

const next = call('propose_next_step', { step: 'Book a visit' });
const change = 'Set next step to book a visit';
const cached = call('tasks', { action: 'my_tasks' });
test('audit counts returned rows for bounded, cached, empty and single-company reads', async (t) => {
  const { db, send } = toolFixture(t);
  const page = call('find_companies', { limit: 2 });
  await send(
    'Show project information',
    [[page, page, cached, call('get_scorecard')]],
    1,
    null,
  ).expect(200);
  await send('Show this company', [[call('get_company')]]).expect(200);
  assert.deepEqual(
    db
      .prepare('SELECT rows FROM assistant_tool_events WHERE project_id=1 ORDER BY id')
      .pluck()
      .all(),
    [2, 2, 0, 5, 1],
  );
});

test('a throwing tool leaves one sanitized error event and propagates its failure', async (t) => {
  const { db, send } = toolFixture(t);
  const action = areas.find((area) => area.name === 'tasks')!.actions.my_tasks;
  t.mock.method(action, 'run', () => {
    throw new HttpError(409, 'PrivateFailure');
  });
  await send('PrivateRequest', [
    [call('tasks', { action: 'my_tasks', args: { filter: 'open' } })],
  ]).expect(409, /PrivateFailure/);
  const events = db.prepare('SELECT * FROM assistant_tool_events WHERE project_id=1').all();
  assert.equal(events.length, 1);
  assert.deepEqual(
    db
      .prepare('SELECT tool,action,outcome,code,rows FROM assistant_tool_events WHERE project_id=1')
      .get(),
    { tool: 'tasks', action: 'my_tasks', outcome: 'error', code: 'failed', rows: null },
  );
  assert.doesNotMatch(JSON.stringify(events), /Private|filter|open|Acme/);
});

test('a cache hit consumes the last daily run and later calls cannot read or propose', async (t) => {
  const { db, send, results } = toolFixture(t);
  db.exec(`
    INSERT INTO assistant_tool_settings(project_id,daily_limit) VALUES(1,50);
    INSERT INTO assistant_tool_usage(project_id,account_id,day,runs) VALUES(1,1,'2026-12-21',48);
  `);
  const { body } = await send(change, [[cached], [cached, cached, next]]).expect(200);
  const [fresh, hit, blocked, denied] = results();
  assert.equal(fresh.error, undefined);
  assert.deepEqual(hit, fresh);
  assert.match(blocked.error, /daily limit/);
  assert.match(denied.error, /daily limit/);
  assert.equal(body.message.action, null);
  assert.equal(
    db
      .prepare('SELECT runs FROM assistant_tool_usage WHERE project_id=1 AND account_id=1')
      .pluck()
      .get(),
    50,
  );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) FROM assistant_tool_events WHERE project_id=1 AND code='daily_limit'",
      )
      .pluck()
      .get(),
    2,
  );
});

test('a Manager cannot use project 1 tools to access company 5 in project 2', async (t) => {
  const { send, results } = toolFixture(t);
  const args = { company_id: 5 };
  const { body } = await send('Set the next step for company 5 to Demo', [
    [
      call('get_company', args),
      call('activity', { action: 'company_activity', args }),
      call('tasks', { action: 'company_tasks', args }),
      call('propose_next_step', { ...args, step: 'Demo' }),
    ],
  ]).expect(200);
  assert.equal(results().length, 4);
  for (const item of results()) assert.ok(item.error, JSON.stringify(item));
  assert.doesNotMatch(JSON.stringify(results()), /PrivateOther/);
  assert.equal(body.message.action, null);
  assert.deepEqual(body.message.links, []);
});

test('forged model calls cannot invoke mutation endpoints or generic execution', async (t) => {
  const { send, results } = toolFixture(t);
  const { body } = await send('Review this company', [
    ['confirm', 'undo', 'send_email', 'delete_project'].map((name) => call(name)),
    ['http', 'sql', 'view_as', 'settings'].map((name) => call(name)),
  ]).expect(200);
  assert.equal(results().length, 8);
  for (const result of results()) assert.deepEqual(result, { error: 'Tool not allowed.' });
  assert.equal(body.message.action, null);
});
const restrictions = [
  ['archived project', 1, 409, "UPDATE projects SET archived_at='2026' WHERE id=1"],
  ['View as', 1, 403, 'UPDATE sessions SET view_as_account_id=2 WHERE account_id=1'],
  [
    'project membership revoked',
    2,
    404,
    'DELETE FROM project_members WHERE project_id=1 AND account_id=2',
  ],
  [
    'assistant membership revoked',
    2,
    403,
    'DELETE FROM assistant_members WHERE project_id=1 AND account_id=2',
  ],
] as const;
for (const [label, user, status, sql] of restrictions) {
  test(label + ' blocks cached reads, fresh turns and an open card', async (t) => {
    const { send, settle, db, script, inputs } = toolFixture(t);
    const { body } = await send(change, [[next]], user).expect(200);
    const id = body.message.action.id;
    script.beforeReply = (pass) => {
      if (pass === 1) db.exec(sql);
    };
    await send('List tasks', [[cached], [cached, next]], user).expect(409);
    assert.equal(inputs.length, 2);
    assert.equal(
      db.prepare('SELECT count(*) FROM assistant_threads WHERE project_id=1').pluck().get(),
      1,
    );
    await send(change, [[next]], user).expect(status);
    assert.equal(inputs.length, 0);
    await settle(id, user).expect(status);
    assert.ok(
      !db.prepare('SELECT sales_next_step FROM leads WHERE project_id=1 AND id=1').pluck().get(),
    );
  });
}
test('an outsider cannot start a turn or confirm a known card', async (t) => {
  const { send, settle, inputs } = toolFixture(t);
  const { body } = await send(change, [[next]]).expect(200);
  await send(change, [[next]], 4).expect(404);
  assert.equal(inputs.length, 0);
  await settle(body.message.action.id, 4).expect(404);
});

for (const [code, sql] of [
  ['project_off', 'INSERT INTO assistant_tool_settings(project_id,off) VALUES(1,1)'],
  ['person_blocked', 'INSERT INTO assistant_blocked VALUES(1,1)'],
  ['workspace_off', ''],
]) {
  test(
    code + ' blocks every tool, cache hits and Manager confirmation while preserving Cancel',
    async (t) => {
      const { db, send, settle, script, inputs, results } = toolFixture(t);
      const { body } = await send(change, [[next]]).expect(200);
      const id = body.message.action.id;
      script.beforeReply = (pass) => {
        if (pass !== 1) return;
        if (sql) db.exec(sql);
        else process.env.ASSISTANT_TOOLS = 'off';
      };
      await send('List tasks', [[cached], [cached]], 1).expect(200);
      assert.equal(results()[0].error, undefined);
      assert.match(results()[1].error, /tools are off/);
      script.beforeReply = undefined;
      for (let i = 0; i < all.length; i += 4) {
        const batch = all.slice(i, i + 4);
        const response = await send(change, [batch.map((x) => x.tool)]).expect(200);
        assert.deepEqual(inputs[0].tools, []);
        assert.equal(response.body.message.action, null);
        assert.equal(results().length, batch.length);
        for (const result of results()) assert.match(result.error, /tools are off/);
      }
      await settle(id, 1).expect(403);
      assert.equal(
        db
          .prepare(
            "SELECT count(*) FROM assistant_tool_events WHERE project_id=1 AND account_id=1 AND outcome='refused' AND code=?",
          )
          .pluck()
          .get(code),
        all.length + 2,
      );
      assert.ok(
        !db.prepare('SELECT sales_next_step FROM leads WHERE project_id=1 AND id=1').pluck().get(),
      );
      await settle(id, 1, 'cancel').expect(200);
    },
  );
}
