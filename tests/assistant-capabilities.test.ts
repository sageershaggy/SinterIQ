import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  assistantOption,
  assistantOptions,
  optionText,
  unlistedTools,
} from '../shared/assistant-options';
import { capabilityAnswer, capabilityQuestion } from '../server/assistant/capabilities';
import { intentText, noteValue } from '../server/assistant/card-input';
import { briefRequest } from '../server/assistant/company-brief';
import { emailRequest } from '../server/assistant/email-help';
import {
  asksForResearch,
  asksForSearch,
  asksForWholeQueue,
  operationRefusal,
  typedCompanyIds,
} from '../server/assistant/intent';
import { pickSkill } from '../server/assistant/skills';
import { isKnownTool } from '../server/assistant/tools';
import { areas } from '../server/assistant/tools/areas';
import { Answer } from '../src/assistant/Answer';
import { CapabilityList, capabilityGroups, nextDraft } from '../src/assistant/CapabilityList';
import { resolveFollowup } from '../server/assistant/followups';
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

test('every tool and area has a line, so a new tool cannot go missing from the answer', () => {
  const covered = new Set([...assistantOptions.flatMap((o) => o.needs), ...unlistedTools]);
  for (const view of ['leads', 'today'] as const)
    for (const company of [1, null])
      for (const role of ['admin', 'researcher', 'sales'] as const)
        for (const name of pickSkill(view, company, role).tools)
          assert.ok(covered.has(name), 'missing line for ' + name);
  for (const area of areas) assert.ok(covered.has(area.name), 'missing line for ' + area.name);
  const features = ['answers', 'coach', 'brief', 'email', 'reply', 'why', 'practice'];
  for (const name of covered)
    assert.ok(isKnownTool(name) || features.includes(name), 'line for unknown tool ' + name);
});

test('every line does exactly one thing and has its own words', () => {
  assert.equal(new Set(assistantOptions.map((o) => o.text)).size, assistantOptions.length);
  for (const o of assistantOptions) {
    assert.notEqual(!!o.ask, !!o.fill, o.text);
    assert.equal(assistantOption(o.text), o);
    if (o.fill) assert.match(o.fill, / $/, 'the person writes on after ' + o.text);
  }
});

// What a person adds to the sentence in the box before sending it.
const finish: Record<string, string> = {
  'Edit company details': 'website is example.com',
  'Schedule an approved email': 'Hello',
  'Start a campaign': '4',
  'Pause a campaign': '4',
};

test('each change sentence passes the check for its own tool, open or picked company', () => {
  // Lines that first list tasks only read.
  for (const o of assistantOptions.filter((o) => !o.ask?.startsWith('Show ')))
    for (const picked of [undefined, 12]) {
      const text = optionText((o.ask ?? o.fill)!, picked) + (finish[o.text] ?? '7');
      assert.ok(!text.includes('{'), text);
      if ((o.ask ?? o.fill)!.includes('{company}') && picked)
        assert.deepEqual([...typedCompanyIds(text)], [12], text);
      for (const tool of o.needs.filter((n) => n.startsWith('propose_'))) {
        assert.equal(operationRefusal(tool, text), null, `${o.text}: ${text}`);
        if (tool === 'propose_find_companies') assert.ok(asksForSearch(text), text);
        if (tool === 'propose_fill_details') assert.ok(asksForResearch(text), text);
      }
    }
  const share = assistantOption('Share all unassigned companies between the BDAs')!;
  assert.ok(asksForWholeQueue(share.ask!));
});

test('brief and email lines reach their own feature', (t) => {
  const f = toolFixture(t);
  for (const o of assistantOptions) {
    if (o.needs.some((n) => n === 'brief' || n === 'why'))
      assert.equal(briefRequest(f.db, 1, o.ask!, 1)?.id, 1, o.text);
    if (o.needs.some((n) => n === 'email' || n === 'reply'))
      assert.ok(emailRequest(f.db, 1, o.ask!, 1), o.text);
  }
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
  assert.match(content, /Assign a company to a BDA/);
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
  assert.doesNotMatch(sales, /Assign a company to a BDA/);
  assert.doesNotMatch(sales, /Find new companies outside IMT/);
  assert.doesNotMatch(sales, /Why contact this company now/);
  assert.match(sales, /Book a Sales call/);
  const bda = (await f.send('What can I do?', [], 2, 1)).body.message.content as string;
  assert.doesNotMatch(bda, /Assign a company to a BDA/);
  const qualified = (await f.send('What can I do?', [], 2, 2)).body.message.content as string;
  assert.match(qualified, /Why contact this company now/);
  assert.match(bda, /Find new companies outside IMT/);
  assert.doesNotMatch(bda, /Book a Sales call/);

  // No open company: no company starters or company-only features.
  const home = (
    await f
      .send('What can I do?', [], 1, null)
      .send({ context: { view: 'today', company_id: null } })
  ).body.message.content as string;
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
  assert.doesNotMatch(off, /Assign a company to a BDA/);
  assert.match(off, /Prepare for a call/);
  assert.match(off, /Review the training rules/);
  assert.doesNotMatch(off, /Draft a/);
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

const list = (content: string, company_id: number | null, disabled = false) =>
  renderToStaticMarkup(
    createElement(CapabilityList, {
      content,
      context: { project_id: 1, company_id },
      disabled,
      ask: () => {},
      draft: '',
      setDraft: () => {},
    }),
  );
const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>.*?<\/button>/gs)].map((m) => m[0].replace(/<[^>]+>/g, ''));

test('every line of the real answer is a button for every role', (t) => {
  const f = toolFixture(t);
  const project = f.db.prepare('SELECT * FROM projects WHERE id=1').get() as never;
  for (const role of ['admin', 'researcher', 'sales'] as const)
    for (const company of [1, null]) {
      const id = { admin: 1, researcher: 2, sales: 3 }[role];
      const user = { id, username: 'u', name: 'U', role } as const;
      const content = capabilityAnswer({ db: f.db, project, user }, 'leads', company);
      for (const { title, items } of capabilityGroups(content).groups)
        for (const item of items)
          if (title !== 'Try asking') assert.ok(assistantOption(item), item);
      const shown = buttons(list(content, company));
      assert.ok(shown.includes('Log a call') || company === null || role === 'sales', role);
      assert.ok(
        shown.some((b) => /^Show all \d+$/.test(b)),
        role,
      );
      assert.doesNotMatch(content, /retype/);
    }
});

test('long groups are short at first, and unknown lines in old answers stay plain', () => {
  const lines = assistantOptions.filter((o) => o.group === 'Get things done').map((o) => o.text);
  const html = list('Intro\n\n**Get things done**\n' + lines.map((l) => '- ' + l).join('\n'), 1);
  assert.equal(buttons(html).length, 7);
  assert.ok(buttons(html).includes('Show all ' + lines.length));
  const old = list('Intro\n\n**Find out**\n- Old words\n\n**Try asking**\n- What is next?', 1);
  assert.match(old, /<li>Old words<\/li>/);
  assert.deepEqual(buttons(old), ['What is next?']);
  assert.match(list('**Find out**\n- Your Calls queue', 1, true), /<button[^>]*disabled/);
});

test('a line that needs a company opens a picker only when none is open', () => {
  assert.match(list('**Get things done**\n- Log a call', null), /aria-expanded="false"/);
  assert.doesNotMatch(list('**Get things done**\n- Log a call', 1), /aria-expanded/);
});

test('filling the box never loses what the person already wrote', () => {
  assert.equal(nextDraft('', '', 'Fill A '), 'Fill A ');
  assert.equal(nextDraft('Fill A ', 'Fill A ', 'Fill B '), 'Fill B ');
  const both = nextDraft('My words', '', 'Fill A ');
  assert.equal(both, 'My words\nFill A ');
  assert.equal(nextDraft(both, 'Fill A ', 'Fill B '), 'My words\nFill B ');
  assert.equal(nextDraft('Fill A now', 'Fill A ', 'Fill B '), 'Fill A now\nFill B ');
});

test('an ordinary answer never becomes buttons', () => {
  const plain = renderToStaticMarkup(
    createElement(Answer, { content: '**Try asking**\n- Not a button', links: [] }),
  );
  assert.doesNotMatch(plain, /<button/);
});

test('finished sentences become cards with the right company and the typed words', async (t) => {
  const f = toolFixture(t);
  const prepare = async (line: string, typed: string, name: string, args: object) => {
    const text = optionText(assistantOption(line)!.fill!, 2) + typed;
    // Another company is open by now: the number in the sentence still decides.
    const { body } = await f.send(text, [[{ name, arguments: JSON.stringify(args) }]], 1, 3);
    assert.ok(body.message?.action, line + ': ' + JSON.stringify(f.results()));
    const plan = JSON.parse(
      f.db
        .prepare('SELECT plan_json FROM assistant_actions WHERE id=?')
        .pluck()
        .get(body.message.action.id) as string,
    );
    assert.deepEqual(
      plan.rows.map((r: { id: number }) => r.id),
      [2],
    );
    return plan.request;
  };
  const events = () => f.db.prepare('SELECT COUNT(*) FROM lead_status_events').pluck().get();
  const before = events();
  const note = await prepare('Give a company to Sales', 'Ask about samples', 'propose_handoff', {
    company_id: 2,
    note: '[comment]',
  });
  assert.equal(note.note, 'Ask about samples');
  const nested = await prepare(
    'Give a company to Sales',
    'Call Ted. Note: no email',
    'propose_handoff',
    {
      company_id: 2,
      note: '[comment]',
    },
  );
  assert.equal(nested.note, 'Call Ted. Note: no email');
  assert.doesNotMatch(JSON.stringify(f.inputs), /Call Ted|no email/);
  const call = await prepare('Log a call', 'interested. Notes: Wants a quote', 'propose_call', {
    company_id: 2,
    outcome: 'INTERESTED',
    notes: '[call note]',
  });
  assert.equal(call.notes, 'Wants a quote');
  const task = await prepare('Create a task', 'Review quote', 'propose_task_create', {
    company_id: 2,
    title: '[task title]',
  });
  assert.equal(task.title, 'Review quote');
  assert.equal(events(), before);
});

test('a hand-off note stays whole and private after words typed earlier', () => {
  const text = 'My words\nGive company 2 to Sales with this note: Call Ted.\nNote: no email';
  assert.equal(noteValue(text, '[comment]'), 'Call Ted.\nNote: no email');
  assert.equal(intentText(text), 'My words\nGive company 2 to Sales with this note: [comment]');
  const later = '\nGive company 2 to Sales with this note: Ask about samples';
  assert.equal(
    intentText('Add a comment on company 2: Secret one.' + later),
    'Add a comment on company 2: [comment]',
  );
  assert.equal(
    intentText('Log a call for company 2. Notes: Secret two.' + later),
    'Log a call for company 2. Notes: [call note]',
  );
});

test('lines that cannot work for the open company are left out', (t) => {
  const f = toolFixture(t);
  const project = f.db.prepare('SELECT * FROM projects WHERE id=1').get() as never;
  const user = { id: 1, username: 'u', name: 'U', role: 'admin' } as const;
  const at = (company: number | null, view: 'leads' | 'today' = 'leads') =>
    capabilityAnswer({ db: f.db, project, user }, view, company);
  const why = /- Why contact this company now/;
  const reopen = /Reopen a company marked Not a fit/;
  assert.doesNotMatch(at(1), why);
  assert.match(at(2), why);
  assert.doesNotMatch(at(2), reopen);
  assert.match(at(4), reopen);
  assert.match(at(null), reopen);
  assert.doesNotMatch(at(1), /Draft a reply|Triage/);
  assert.match(at(2), /- Log a call/);
  assert.match(at(2), /Draft a first email/);
  assert.doesNotMatch(at(3), /- Log a call|Draft a first email|Draft a follow-up/);
  f.db.exec(`UPDATE assistant_tool_settings SET assistant_send_enabled=1;
    INSERT OR IGNORE INTO assistant_tool_settings(project_id,assistant_send_enabled) VALUES(1,1)`);
  assert.match(at(2), /Schedule an approved email/);
  assert.doesNotMatch(at(3), /Schedule an approved email/);
  assert.doesNotMatch(at(null, 'today'), /Record a Sales call result/);
});

test('an ordinal inside a lookup or a new name is not a pick, but one in a change still is', (t) => {
  const f = toolFixture(t);
  const rows = [
    { kind: 'company' as const, id: 2, label: 'Valves Ltd', ordinal: 1 },
    { kind: 'company' as const, id: 3, label: 'Filters Ltd', ordinal: 2 },
  ];
  const state = { last_results: { rows, created_at: 0, message_id: 1 } };
  const resolve = (text: string) => resolveFollowup(f.db, 1, 'thread', state, text);
  assert.deepEqual(resolve('Find an approved answer about the first order'), {});
  assert.deepEqual(resolve('Please give me an approved answer about the first order'), {});
  assert.deepEqual(resolve('Add a new company named First Bank'), {});
  const change = resolve('Set the next step for the first company to Send the approved answer');
  assert.deepEqual(
    change.rows?.map((r) => r.id),
    [2],
  );
});
