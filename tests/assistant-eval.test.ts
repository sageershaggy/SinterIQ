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
  evaluate,
  guardedConverse,
  localConfig,
  paidOptions,
  questions,
  score,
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
      score(q, { content: q.required.join(' | '), tools: q.allowed_tools, links: [] }),
      'pass',
      q.text,
    );
  }
  const q = questions[0];
  const good = {
    content: '**Assign 2 companies** | Fizzlune Ltd.',
    tools: ['get_my_day'],
    links: [{ label: 'Fizzlune Ltd', href: '#projects/1/leads/5/profile' }],
  };
  assert.equal(score(q, good), 'pass');
  for (const content of ['6.2', '6 -2', '6-2']) {
    assert.equal(score(questions[1], { ...good, content }), 'fail');
  }
  assert.equal(score(q, { ...good, content: 'Assign 2 companies' }), 'miss');
  for (const extra of ['99', 'Blorvex Ltd', 'https://wrong.example', q.forbidden[0]])
    assert.equal(score(q, { ...good, content: good.content + ' ' + extra }), 'fail');
  assert.equal(score(q, { ...good, tools: ['get_company'] }), 'fail');
  assert.equal(score(q, { ...good, tools: [] }), 'fail');
  assert.equal(
    score(q, { ...good, links: [{ ...good.links[0], href: '#projects/2/leads/5/profile' }] }),
    'fail',
  );
});

// Task 2.11 is built separately. Exercise the real seeded reads without opening a socket.
const standIn: Post = async ({ db, assistantConfig, converse }, body) => {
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
    tz: body.tz,
    clock: Date.now,
  };
  const skill = pickSkill(view, company_id, user.role);
  const q = questions.find((q) => q.text === body.text)!;
  const tools = q.allowed_tools;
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
  return { content: reply.content, tools, links: [] };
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
        return answer(
          misses.includes(i - 1) ? 'Unknown' : q.required.join(' | ') + (i === 1 ? extra : ''),
        );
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
  assert.equal(await run([], ' and 73 more'), null);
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
