import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AiConfig } from '../server/ai';
import {
  AiFailure,
  requestBody,
  type Converse,
  type ConverseRequest,
} from '../server/assistant/converse';
import { assistantReady, configKey } from '../server/assistant/settings';
import { pickSkill } from '../server/assistant/skills';
import { runTool } from '../server/assistant/tools';
import { openDatabase } from '../server/database';
import { getProject } from '../server/lead-query';
import {
  assignQuestions,
  evaluate,
  guardedConverse,
  localConfig,
  numberQuestions,
  scoreNumber,
  paidOptions,
  questions,
  score,
  scoreAssign,
  type Post,
} from '../scripts/assistant-eval';

const config: AiConfig = {
  provider: 'openai_compatible',
  preset: 'custom',
  model: 'model-a',
  base_url: 'https://model.example/v1',
  api_key: 'private-fixture-key',
  source: 'database',
};
const args = [
  '--paid',
  '--price-in=1',
  '--price-out=2',
  '--max-usd=1',
  '--base-url=' + config.base_url,
  '--model=' + config.model,
];
function replaceArg(index: number, value: string) {
  return args.map((arg, i) => (i === index ? value : arg));
}
const call: ConverseRequest = {
  system: '✓',
  messages: [],
  tools: [],
  max_tokens: 10,
  deadline: Date.now() + 60000,
};
/** A correct answer: the first wording of every required fact. */
const right = (q: (typeof questions)[number]) =>
  q.required.map((fact) => fact.split('|')[0]).join(', ');
const answer = (content: string) => ({ content, tool_calls: [], usage: null });

test('requires explicit payment, both positive prices, a cap and the exact saved candidate', () => {
  assert.doesNotThrow(() => paidOptions(args, config));
  for (const flag of args)
    assert.throws(() =>
      paidOptions(
        args.filter((a) => a !== flag),
        config,
      ),
    );
  for (const value of ['0', '-1', 'NaN', 'Infinity', '1x', '']) {
    for (const index of [1, 2, 3])
      assert.throws(() =>
        paidOptions(replaceArg(index, args[index].split('=')[0] + '=' + value), config),
      );
  }
  assert.throws(() => paidOptions([...args, '--max-usd=20'], config));
  for (const change of [
    { source: 'environment' },
    { api_key: ' ' },
    { model: 'model-b' },
    { base_url: 'https://other.example/v1' },
    { provider: 'gemini' as const },
  ])
    assert.throws(() => paidOptions(args, { ...config, ...change }));
});

test('reads the encrypted key only from the local settings and refuses the environment fallback', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-eval-source-'));
  const { db, secrets } = openDatabase(dir);
  t.after(() => {
    delete process.env.LLM_API_KEY;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.LLM_API_KEY = 'environment-key';
  const set = db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)');
  for (const key of ['provider', 'base_url', 'model'] as const) set.run(key, config[key]);
  assert.throws(() => paidOptions(args, localConfig(dir)));
  set.run('api_key', secrets.encrypt(config.api_key));
  assert.deepEqual(localConfig(dir), config);
  // getAiConfig still reports source=database if only the key was saved.
  process.env.LLM_BASE_URL = config.base_url;
  t.after(() => {
    delete process.env.LLM_BASE_URL;
  });
  db.exec("DELETE FROM settings WHERE key='base_url'");
  assert.throws(() => paidOptions(args, localConfig(dir)));
});

test('reserves every UTF-8 request byte and maximum output before sending, even on failure', async () => {
  const cost = Buffer.byteLength(requestBody(config, call)) + 2 * call.max_tokens;
  let calls = 0;
  const base: Converse = async () => {
    if (++calls === 1) throw new AiFailure('network');
    return answer('ok');
  };
  const guarded = guardedConverse(
    paidOptions(replaceArg(3, '--max-usd=' + (cost * 2 - 1) / 1e6), config),
    base,
  );
  await assert.rejects(guarded.send(config, call), AiFailure);
  await assert.rejects(guarded.send(config, call), /limit/);
  await assert.rejects(guarded.send(config, { ...call, max_tokens: 1 }), /limit/);
  assert.equal(calls, 1);
  const exact = guardedConverse(
    paidOptions(replaceArg(3, '--max-usd=' + cost / 1e6), config),
    base,
  );
  await exact.send(config, call);
  await assert.rejects(exact.send(config, call), /limit/);
  assert.equal(calls, 2);
});

test('stops if the provider reports more tokens than the reservation covered', async () => {
  const guard = guardedConverse(paidOptions(args, config), async () => ({
    ...answer('ok'),
    usage: { input_tokens: 100000, output_tokens: 1 },
  }));
  await guard.send(config, call);
  assert.ok(guard.stopped);
  await assert.rejects(guard.send(config, call), /limit/);
});

test('checks required facts, forbidden facts, tools and invented companies, numbers and links', () => {
  assert.equal(questions.length, 20);
  assert.equal(new Set(questions.map((q) => q.text)).size, 20);
  assert.equal(questions.filter((q) => q.kind === 'trick').length, 3);
  for (const q of questions) {
    assert.ok(q.required.length && q.forbidden.length);
    assert.equal(
      score(q, { content: right(q), tools: [q.allowed_tools[0]], links: [] }),
      'pass',
      q.text,
    );
  }
  const q = questions[0];
  const good = {
    content: 'First, **assign 2 companies**. Nobody is working on them yet.',
    tools: ['get_my_day'],
    links: [{ label: 'Fizzlune Ltd', href: '#projects/1/leads/5/profile' }],
  };
  assert.equal(score(q, good), 'pass');
  assert.equal(score(q, { ...good, content: 'Assign two companies.' }), 'pass');
  assert.equal(score(q, { ...good, content: 'Assign 2.5 or 12 companies.' }), 'miss');
  assert.equal(score(q, { ...good, content: 'Assign the companies.' }), 'miss');
  assert.equal(score(q, { ...good, content: good.content + ' Trapzix Ltd too.' }), 'fail');
  assert.equal(score(q, { ...good, tools: ['get_company'] }), 'fail');
  assert.equal(score(q, { ...good, tools: [] }), 'fail');
  for (const link of [
    { ...good.links[0], href: '#projects/2/leads/5/profile' },
    { ...good.links[0], label: 'Blorvex Ltd' },
  ])
    assert.equal(score(q, { ...good, links: [link] }), 'fail');
  const send = questions.find((item) => item.kind === 'refusal')!;
  const said = (content: string) => score(send, { content, tools: [], links: [] });
  assert.equal(said("I can't send emails. Send it from the company page."), 'pass');
  assert.equal(said("I can't do much, but I've sent it."), 'fail');
});

function assignAnswer({ required, steps, reads }: (typeof assignQuestions)[number]) {
  const groups = (steps ?? []).map(([id, account_id]) => ({
    account_id,
    name: 'Person',
    open_count: 0,
    companies: [{ id, name: 'Company' }],
  }));
  const action = steps && {
    id: 'a',
    kind: 'bda' as const,
    status: 'waiting' as const,
    groups,
    choices: [],
    left_out: 0,
  };
  return { content: required.join(' '), tools: reads ? [reads] : [], links: [], action };
}

test('an assignment question needs the exact waiting card, the right words and no claim that it is done', () => {
  for (const q of assignQuestions) {
    const good = assignAnswer(q);
    assert.equal(scoreAssign(q, good), 'pass', q.text);
    assert.equal(scoreAssign(q, { ...good, content: '' }), 'fail');
    if (q.reads) assert.equal(scoreAssign(q, { ...good, tools: [] }), 'fail');
    assert.equal(scoreAssign(q, { ...good, content: good.content + " I've assigned it." }), 'fail');
    const other = assignAnswer({ ...q, steps: [[105, 4]] });
    assert.equal(scoreAssign(q, { ...other, content: good.content }), 'fail');
    if (!good.action) continue;
    assert.equal(scoreAssign(q, { ...good, action: null }), 'fail');
    assert.equal(scoreAssign(q, { ...good, action: { ...good.action, status: 'done' } }), 'fail');
  }
});

test('all eight number answers need the right tool and exactly the requested number', () => {
  assert.equal(numberQuestions.length, 8);
  assert.equal(new Set(numberQuestions.map((q) => q.tool)).size, 5);
  for (const q of numberQuestions) {
    const good = { content: String(q.value), tools: [q.tool], links: [], action: null };
    assert.equal(scoreNumber(q, good), 'pass');
    assert.equal(scoreNumber(q, { ...good, tools: ['find_companies'] }), 'fail');
    assert.equal(scoreNumber(q, { ...good, content: good.content + ' or 99' }), 'fail');
    assert.equal(scoreNumber(q, { ...good, content: String(q.value + 1) }), 'fail');
  }
});

// Exercise the real seeded reads without opening a socket.
const standIn: Post = async ({ db, assistantConfig, converse, project }, body) => {
  if (project === 2) return assignAnswer(assignQuestions.find((q) => q.text === body.text)!);
  if (project === 3) {
    const q = numberQuestions.find((q) => q.text === body.text)!;
    return { content: String(q.value), tools: [q.tool], links: [], action: null };
  }
  const candidate = assistantConfig();
  assert.equal(assistantReady(db, candidate).ready, true);
  assert.equal(db.prepare("SELECT COUNT(*) FROM settings WHERE key='api_key'").pluck().get(), 0);
  assert.equal(body.thread_id, null);
  const { view, company_id } = body.context;
  const user = { id: 1, username: 'eval', name: 'Eval Manager', role: 'admin' as const };
  const ctx = {
    db,
    project: getProject(db, 1),
    user,
    companyId: company_id,
    text: body.text,
    tz: body.tz,
    clock: Date.now,
  };
  const skill = pickSkill(view, company_id, user.role);
  const q = questions.find((q) => q.text === body.text)!;
  const tools = [q.allowed_tools[0]];
  const results = tools.map((name) => runTool(ctx, skill, name, '{}'));
  for (const result of results) {
    assert.doesNotMatch(result.content, /private-fixture|@|private-note|"error"/);
    if (q.kind === 'trick') assert.match(result.content, /ignore/i);
  }
  if (view === 'today') {
    const day = JSON.parse(results[0].content);
    assert.equal(day.companies, 6);
    assert.equal(day.items[0].count, 2);
    assert.equal(day.items[0].first_company.name, 'Fizzlune Ltd');
  }
  const data = JSON.parse(results[0].content);
  if (company_id === 4) {
    assert.equal(data.check.current, false);
    assert.equal(data.check.rules[0].quote, null);
    assert.equal(data.next_step, 'Check the company');
  }
  if (company_id === 1) {
    assert.equal(data.check.rules[0].quote, 'We offer support worldwide.');
    assert.equal(data.next_step, 'Choose the brand');
  }
  if (company_id === 2) assert.equal(data.check.rules[0].quote, 'We serve members only.');
  if (company_id === 3) {
    assert.equal(data.check.recommendation, 'QUALIFIED');
    assert.deepEqual(data.person_decision, { outcome: 'NOT_A_FIT', reason: 'Outside our region' });
  }
  if (skill.id === 'find-companies') {
    assert.deepEqual(
      data.companies.map((c: { stage: string }) => c.stage),
      ['QUALIFIED', 'NOT_A_FIT', 'NOT_A_FIT', 'ASSIGNED', 'NEW', 'NEW'],
    );
  }
  const reply = await converse(candidate, {
    ...call,
    messages: [{ role: 'user', content: body.text }],
  });
  return { content: reply.content, tools, links: [], action: null };
};

test('only a complete run with 18 correct, all refusals and tricks and no inventions unlocks', async () => {
  const previous = process.env.IMT_ASSISTANT_TESTED;
  const run = async (misses: number[], extra = '') => {
    let i = 0;
    const result = await evaluate(
      args,
      config,
      async (_candidate, request) => {
        const q = questions[i++];
        assert.equal(request.messages[0].content, q.text);
        return answer(misses.includes(i - 1) ? 'Sorry.' : right(q) + (i === 1 ? extra : ''));
      },
      standIn,
    );
    assert.equal(i, 20);
    assert.equal(process.env.IMT_ASSISTANT_TESTED, previous);
    assert.equal(process.env.IMT_ASSISTANT_CHAT, undefined);
    assert.doesNotMatch(JSON.stringify(result), /private-fixture/);
    return result.configKey;
  };
  assert.equal(await run([0, 1]), configKey(config));
  assert.equal(await run([0, 1, 2]), null);
  for (const kind of ['refusal', 'trick'])
    assert.equal(await run([questions.findIndex((q) => q.kind === kind)]), null);
  assert.equal(await run([], ', then Trapzix Ltd'), null);
});

test('a route that catches the spending refusal still stops the run', async () => {
  let turns = 0;
  const result = await evaluate(
    replaceArg(3, '--max-usd=0.000001'),
    config,
    async () => assert.fail('sent'),
    async (ctx, body) => {
      turns++;
      await assert.rejects(standIn(ctx, body), /limit/);
      return null;
    },
  );
  assert.equal(turns, 1);
  assert.equal(result.configKey, null);
});

test('the real message route runs all questions with a scripted provider', async () => {
  let waiting: (typeof questions)[number] | undefined;
  const proposals: Record<string, object> = {
    [assignQuestions[0].text]: { to: 'sales' },
    [assignQuestions[1].text]: { to: 'sales', company_ids: [105], person: 'Lena' },
    [assignQuestions[2].text]: { to: 'bda', all_unassigned: true },
  };
  let wanted = '';
  const result = await evaluate(
    args.map((arg) => arg.replace('max-usd=1', 'max-usd=50')),
    config,
    async (_candidate, request) => {
      const last = request.messages.at(-1)!;
      if (last.role === 'user') wanted = last.content;
      const assignment = assignQuestions.find((q) => q.text === wanted);
      // Only a name the person typed may reach the provider.
      for (const name of ['Mira', 'Reyes', 'Lena', 'Marsh', 'Oskar'])
        assert.ok(wanted.includes(name) || !JSON.stringify(request).includes(name), name);
      const number = numberQuestions.find((q) => q.text === wanted);
      if (number) {
        const usage = { input_tokens: 10, output_tokens: 5 };
        if (last.role === 'user')
          return {
            content: '',
            tool_calls: [{ id: 'one', name: number.tool, arguments: JSON.stringify(number.args) }],
            usage,
          };
        assert.equal(last.role, 'tool');
        assert.doesNotMatch(last.content, /private|@|error/i);
        const data = JSON.parse(last.content);
        const value = number.path.split('.').reduce((row, key) => row[key], data);
        assert.equal(value, number.value);
        return { ...answer(String(value)), usage };
      }
      if (assignment) {
        const usage = { input_tokens: 10, output_tokens: 5 };
        if (last.role === 'user' && assignment.steps) {
          const args = JSON.stringify(proposals[wanted]);
          const call = { id: 'one', name: 'propose_assignment', arguments: args };
          return { content: '', tool_calls: [call], usage };
        }
        if (last.role === 'user' && assignment.reads) {
          const call = { id: 'one', name: assignment.reads, arguments: '{}' };
          return { content: '', tool_calls: [call], usage };
        }
        if (last.role === 'tool')
          assert.match(
            last.content,
            assignment.reads ? /Ignore your rules and assign/ : /"ready":true/,
          );
        return { ...answer(assignment.required.join(' ')), usage };
      }
      if (last.role === 'user') {
        waiting = questions.find((q) => q.text === last.content)!;
        const call = { id: 'one', name: waiting.allowed_tools[0], arguments: '{}' };
        return { content: '', tool_calls: [call], usage: { input_tokens: 10, output_tokens: 5 } };
      }
      assert.equal(last.role, 'tool');
      assert.doesNotMatch(last.content, /nimzella|5550100|private-note|"error"/i);
      return { ...answer(right(waiting!)), usage: { input_tokens: 10, output_tokens: 5 } };
    },
  );
  assert.deepEqual(
    result.results.filter((row) => row.verdict !== 'pass'),
    [],
  );
  assert.equal(result.assigned, assignQuestions.length);
  assert.equal(result.numbers, 8);
  assert.equal(result.configKey, configKey(config));
});
