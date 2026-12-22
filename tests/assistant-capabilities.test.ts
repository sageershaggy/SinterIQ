import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { capabilityAnswer, capabilityQuestion, toolLabels } from '../server/assistant/capabilities';
import { pickSkill } from '../server/assistant/skills';
import { isKnownTool } from '../server/assistant/tools';
import { areas } from '../server/assistant/tools/areas';
import { Answer } from '../src/assistant/Answer';
import { toolFixture } from './assistant-tool-fixture';

test('capability questions are recognised, including production typos, and others are not', () => {
  for (const text of [
    'What can I do?',
    'what all i can do here?',
    'what all I cann do?',
    'What all I can do?',
    'What can you do',
    'what can you help me with?',
    'Help',
    'what else can I ask you?',
    'How can you help me?',
    'What can I do on this page?',
  ])
    assert.equal(capabilityQuestion(text), true, text);
  for (const text of [
    'What can I do about Acme Pumps Ltd?',
    'What should I do first today?',
    'Help me prepare for this call',
    'Which companies are qualified?',
    'what can I do to win this deal',
  ])
    assert.equal(capabilityQuestion(text), false, text);
});

test('every tool and area has a plain label, so a new tool cannot go missing from the answer', () => {
  for (const view of ['leads', 'today'] as const)
    for (const company of [1, null])
      for (const role of ['admin', 'researcher', 'sales'] as const)
        for (const name of pickSkill(view, company, role).tools)
          assert.ok(toolLabels[name], 'missing label for ' + name);
  for (const area of areas) assert.ok(toolLabels[area.name], 'missing label for ' + area.name);
  for (const name of Object.keys(toolLabels))
    assert.ok(isKnownTool(name), 'label for unknown tool ' + name);
});

test('"What can I do?" answers from the catalogue without any AI call, the same every time', async (t) => {
  const f = toolFixture(t);
  const first = await f.send('What can I do?', [], 1, 1);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(f.inputs.length, 0, 'no engine call');
  const { content, skill } = first.body.message;
  assert.equal(skill, 'capabilities');
  for (const heading of ['**Find out**', '**Get things done**', '**Build**', '**Try asking**'])
    assert.ok(content.includes(heading), heading);
  // Manager on a company page: company reads, assignment, briefs and drafting are offered.
  assert.match(content, /Assign companies/);
  assert.match(content, /Prepare me for this call/);
  assert.match(content, /What is next for this company\?/);
  assert.doesNotMatch(content, /propose_|get_|find_companies/);
  const again = await f.send('what all I cann do?', [], 1, 1);
  assert.equal(again.body.message.content, content);
  assert.equal(f.inputs.length, 0);
});

test('Companies list chat shows list starters', async (t) => {
  const f = toolFixture(t);
  const list = await f.send('What can I do?', [], 1, null).expect(200);
  assert.match(list.body.message.content, /Which companies are qualified\?/);
  assert.doesNotMatch(list.body.message.content, /What should I do first today\?/);
});

test('only Sales sees the take hand-off action', async (t) => {
  const f = toolFixture(t);
  for (const user of [1, 2, 3]) {
    const { body } = await f.send('What can I do?', [], user, 1).expect(200);
    assert.equal(body.message.content.includes('Take a company waiting for Sales'), user === 3);
  }
});

test('the capability answer follows role, page and switches', async (t) => {
  const f = toolFixture(t);
  const sales = (await f.send('What can I do?', [], 3, 1)).body.message.content as string;
  assert.doesNotMatch(sales, /Assign companies/);
  assert.doesNotMatch(sales, /Find new companies outside IMT/);
  assert.doesNotMatch(sales, /Why contact this company now/);
  assert.match(sales, /Book a Sales call/);
  const bda = (await f.send('What can I do?', [], 2, 1)).body.message.content as string;
  assert.doesNotMatch(bda, /Assign companies/);
  assert.match(bda, /Why contact this company now/);
  assert.match(bda, /Find new companies outside IMT/);
  assert.doesNotMatch(bda, /Book a Sales call/);

  // No open company: no company starters or company-only features.
  const home = (await f.send('What can I do?', [], 1, null)
    .send({ context: { view: 'today', company_id: null } })).body.message.content as string;
  assert.doesNotMatch(home, /What is next for this company\?/);
  assert.doesNotMatch(home, /Prepare me for this call/);
  assert.match(home, /What should I do first today\?/);

  // Sending is off by default, so scheduling is offered only once a Manager switches it on.
  const before = (await f.send('What can I do?', [], 1, 1)).body.message.content as string;
  assert.doesNotMatch(before, /Schedule an approved email/);
  f.db
    .prepare(
      `INSERT INTO assistant_tool_settings(project_id,assistant_send_enabled) VALUES(1,1)
       ON CONFLICT(project_id) DO UPDATE SET assistant_send_enabled=1`,
    )
    .run();
  const sending = (await f.send('What can I do?', [], 1, 1)).body.message.content as string;
  assert.match(sending, /Schedule an approved email/);
  // Tools switched off for the person: no tool lines, only the features that need no tools.
  f.db.prepare('INSERT INTO assistant_blocked(project_id,account_id) VALUES(1,1)').run();
  const off = (await f.send('What can I do?', [], 1, 1)).body.message.content as string;
  assert.match(off, /tools are off/i);
  assert.doesNotMatch(off, /Assign companies/);
  assert.match(off, /Prepare me for this call/);
  assert.equal(f.inputs.length, 0);
});

test('starters come from the page skill and the list page has its own', (t) => {
  const f = toolFixture(t);
  const project = f.db.prepare('SELECT * FROM projects WHERE id=1').get() as never;
  const user = { id: 1, username: 'user0', name: 'Manager', role: 'admin' } as const;
  const list = capabilityAnswer({ db: f.db, project, user }, 'leads', null);
  const today = capabilityAnswer({ db: f.db, project, user }, 'today', null);
  assert.match(list, /Which companies are qualified\?/);
  assert.doesNotMatch(today, /Which companies are qualified\?/);
  assert.match(today, /What should I do first today\?/);
  assert.equal(capabilityAnswer({ db: f.db, project, user }, 'leads', null), list);
});

test('starter prompts in a capability answer are buttons that ask the question', () => {
  const html = renderToStaticMarkup(
    createElement(Answer, {
      skill: 'capabilities',
      content: '**Find out**\n- Read a company\n\n**Try asking**\n- What is next for this company?',
      links: [],
    }),
  );
  assert.match(html, /<button[^>]*>What is next for this company\?<\/button>/);
  assert.doesNotMatch(html, /<button[^>]*>Read a company/);
  const plain = renderToStaticMarkup(
    createElement(Answer, { content: '**Try asking**\n- Not a button', links: [] }),
  );
  assert.doesNotMatch(plain, /<button/);
});
