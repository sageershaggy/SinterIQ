import assert from 'node:assert/strict';
import fs from 'node:fs';
import dns from 'node:dns';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app';
import { getInternalLead, getProject } from '../server/lead-query';
import { createLeadResearch } from '../server/lead-research';
import { researchMissing } from '../server/enrich';
import type { Lead } from '../shared/types';
import { screenDraftInput } from '../server/email-projection';

test('delta: screen encoded and spaced channels without changing safe URLs or enum values', () => {
  const booking_link = 'https://offer.example/book%20meeting?token=a%26b';
  const clean = screenDraftInput(
    {
      text: 'jane @ example.com jane%2540example.com jane&#64;example.com Will Offer',
      booking_link,
      angle: 'meeting',
      reply_category: 'QUESTION',
    },
    { names: ['Will Offer', 'Meeting Question'], phones: [], notes: '' },
  );
  assert.doesNotMatch(clean.text, /jane|example|Will|Offer/);
  assert.equal(clean.booking_link, booking_link);
  assert.equal(clean.angle, 'meeting');
  assert.equal(clean.reply_category, 'QUESTION');
});

test('delta: recover published channels locally from masked website evidence', async (t) => {
  t.mock.method(dns.promises.Resolver.prototype, 'resolveMx', async () => [
    { exchange: 'mx.example', priority: 1 },
  ]);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-contact-'));
  const { db } = createApp({ dataDir, runJobs: false });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'First','2026','2026');
    INSERT INTO leads(id,project_id,name,name_key,website,created_at,updated_at)
    VALUES(1,1,'Acme Pumps Ltd','acme','https://acme.example/','2026','2026');
  `);
  const content =
    'Acme Pumps Ltd. Director Jane Doe, jane@acme.example, +44 7700 123456. Headquarters in France, contact desk@acme.example. Support: help%40acme.example';
  let sent = '';
  const research = createLeadResearch({
    db,
    getProject,
    fetchPage: async (url) => ({ url, content, truncated: false }),
    generate: async (_, _system, input) => {
      sent = JSON.stringify(input);
      const page = (input as { pages: { text: string; url: string }[] }).pages[0];
      const evidence = page.text.match(/Director [^.]+\./)?.[0] ?? '';
      return {
        fields: [
          {
            field: 'country',
            value: 'France',
            evidence: page.text.match(/Headquarters [^.]+\./)?.[0] ?? '',
          },
        ],
        contacts: [
          {
            name: evidence.split(',')[0].slice('Director '.length),
            role: 'Director',
            evidence,
            page_url: page.url,
          },
          { name: 'Fake Person', role: 'Director', evidence, page_url: page.url },
        ],
      };
    },
  });
  await research.run({
    project: getProject(db, 1),
    lead: getInternalLead(db, getProject(db, 1), 1),
    actor: 'Manager',
    origin: 'manual',
    config: {
      provider: 'gemini',
      preset: 'gemini',
      model: 'test',
      api_key: 'fake',
      base_url: '',
      source: 'test',
    },
  });
  assert.deepEqual(
    db.prepare('SELECT name,email,phone FROM lead_contacts WHERE project_id=1 AND lead_id=1').all(),
    [{ name: 'Jane Doe', email: 'jane@acme.example', phone: '+44 7700 123456' }],
  );
  assert.doesNotMatch(sent, /Jane|Doe|@|%40|7700|123456/);
  const citation = db
    .prepare(
      "SELECT evidence FROM lead_research_citations WHERE project_id=1 AND lead_id=1 AND field='country'",
    )
    .pluck()
    .get();
  assert.match(String(citation), /Headquarters in France/);
  assert.doesNotMatch(String(citation), /desk@|\[C\d+\]/);
});

test('test bootstrap clears host provider keys before any fixture runs', () => {
  const keys = ['TAVILY_API_KEY', 'GOOGLE_PLACES_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY',
    'OPENAI_API_KEY', 'LLM_API_KEY', 'UPWORK_ACCESS_TOKEN', 'UPWORK_REFRESH_TOKEN', 'UPWORK_CLIENT_SECRET'];
  execFileSync(process.execPath, ['--import', 'tsx', '--import', './tests/env.ts', '-e',
    'if (' + JSON.stringify(keys) + '.some(key => process.env[key] !== undefined)) process.exit(1)'],
    { env: { ...process.env, ...Object.fromEntries(keys.map(key => [key, 'fake'])) } });
});

test('ordinary research keeps notes and contact channels out of discovery, extraction and retry', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-research-'));
  const { db } = createApp({ dataDir, runJobs: false });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'First','2026','2026');
    INSERT INTO leads(id,project_id,name,name_key,contact_name,contact_phone,notes,created_at,updated_at)
    VALUES(1,1,'Acme Pumps Ltd','acme','Mira Winter','5551234','secret memo buyer@example.org','2026','2026');
  `);
  const project = getProject(db, 1);
  const prompts: unknown[] = [];
  const evidence = 'Acme Pumps Ltd has its main office in Paris, France.';
  const contactQuote = 'Jonas Brandt leads engineering, phone 123456.';
  const content = evidence + ' ' + contactQuote + ' Mira Winter 5551234 team@acme.example +44 7700 123456 or 9876543210';
  const research = createLeadResearch({
    db,
    getProject,
    fetchPage: async (url) => ({ url, content, truncated: false }),
    generate: async (_, _system, input) => {
      prompts.push(input);
      if (prompts.length === 1) return { domains: ['acme.example'] };
      return {
        contacts: [{ name: 'Jonas Brandt', role: '', phone: '123456', email: '', evidence: contactQuote }],
        fields: [
          {
            field: 'country',
            value: 'France',
            evidence: prompts.length === 2 ? 'This sentence is absent.' : evidence,
          },
        ],
      };
    },
  });
  let original = '';
  const result = await research.run({
    project,
    lead: getInternalLead(db, project, 1),
    actor: 'Manager',
    origin: 'manual',
    config: {
      provider: 'openai_compatible',
      preset: 'openrouter',
      model: 'test',
      base_url: 'https://example.org/v1',
      api_key: 'fake',
      source: 'environment',
    },
    onPages: (pages) => {
      original = pages[0].page.content;
    },
  });
  assert.equal(original, content);
  assert.equal(prompts.length, 3);
  assert.doesNotMatch(JSON.stringify(prompts), /secret memo|@|Mira Winter|5551234|7700|9876543210/);
  assert.ok(result.applied.includes('country'));
  assert.equal(result.contacts_added, 1);
  for (const sql of [
    'SELECT notes_json FROM research_log_passes WHERE project_id=? AND lead_id=?',
    'SELECT summary_json FROM lead_research_runs WHERE project_id=? AND lead_id=?',
  ]) {
    const stored = String(db.prepare(sql).pluck().get(1, 1));
    assert.match(stored, /too few digits/);
    assert.doesNotMatch(stored, /Jonas Brandt/);
  }
});

const directory = 'Jane Doe, jane@acme.example\nJohn Smith, +44 7700 123456';
for (const [content, line, name, email, phone] of [
  ['Jane Doe, Sales Director: jane@acme.example', 0, 'Jane Doe', 'jane@acme.example', ''],
  ['Contact Jane Doe at jane@acme.example.', 0, 'Jane Doe', 'jane@acme.example', ''],
  ['Jane Doe (Purchasing Manager) - +44 7700 123456', 0, 'Jane Doe', '', '+44 7700 123456'],
  ['jane@acme.example - Jane Doe', 0, 'Jane Doe', 'jane@acme.example', ''],
  [directory, 0, 'Jane Doe', 'jane@acme.example', ''],
  [directory, 1, 'John Smith', '', '+44 7700 123456'],
] as const) {
  const evidence = content.split('\n')[line];
  test('keep the published channel for ' + evidence, async () => {
    const field = email ? 'contact_email' : 'contact_phone';
    const value = email || phone;
    const result = await researchMissing({
      lead: { name: 'Acme Pumps Ltd', website: 'https://acme.example', contact_name: name } as Lead,
      config: {
        provider: 'gemini', preset: 'gemini', model: 'test', api_key: 'fake', base_url: '', source: 'test',
      },
      fetchPage: async (url) => ({ url, content, truncated: false }),
      generate: async () => ({
        fields: [{ field, value, evidence }],
        contacts: [{ name, evidence }],
      }),
    });
    assert.deepEqual(result.contacts?.map(({ name, email, phone }) => ({ name, email, phone })),
      [{ name, email, phone }]);
    assert.equal(result.proposals.find((p) => p.field === field)?.value, value);
  });
}

for (const [content, evidence, value] of [
  ['team@acme.example - Jane Doe and John Smith', 'team@acme.example - Jane Doe', 'team@acme.example'],
  ['Jane Doe (john@acme.example) (John Smith).', 'Jane Doe (john@acme.example) (John Smith).', 'john@acme.example'],
  ['Director: Jane Doe, email: john@acme.example (John Smith).', 'Director: [C1], email: [C2]', '[C2]'],
  ['Reach jane@acme.example (Jane Doe) or john@acme.example (John Smith).', 'Jane Doe) or john@acme.example', 'john@acme.example'],
  ['Director: Jane Doe, email: john@acme.example (john smith).', 'Jane Doe, email: john@acme.example', 'john@acme.example'],
  ['Reach jane@acme.example (Jane Doe) or john@acme.example.', 'Jane Doe) or john@acme.example', 'john@acme.example'],
] as const) {
  test('no attribution from a sliced passage: ' + content, async () => {
    const result = await researchMissing({
      lead: { name: 'Acme Pumps Ltd', website: 'https://acme.example', contact_name: 'Jane Doe' } as Lead,
      config: {
        provider: 'gemini', preset: 'gemini', model: 'test', api_key: 'fake', base_url: '', source: 'test',
      },
      fetchPage: async (url) => ({ url, content, truncated: false }),
      generate: async () => ({
        fields: [{ field: 'contact_email', value, evidence }],
        contacts: [{ name: 'Jane Doe', email: value, evidence }],
      }),
    });
    assert.deepEqual(result.contacts?.map(({ name, email, phone }) => ({ name, email, phone })),
      [{ name: 'Jane Doe', email: '', phone: '' }]);
    assert.ok(!result.proposals.some((p) => p.field === 'contact_email'));
  });
}

for (const raw of [false, true]) {
  test('two people in one passage leave channels unassigned, raw values=' + raw, async () => {
    const content = 'Director Jane Doe and John Smith, john@acme.example, +44 7700 123456.';
    const result = await researchMissing({
      lead: {
        name: 'Acme Pumps Ltd', website: 'https://acme.example', contact_name: 'Jane Doe',
      } as Lead,
      config: {
        provider: 'gemini', preset: 'gemini', model: 'test', api_key: 'fake', base_url: '', source: 'test',
      },
      fetchPage: async (url) => ({ url, content, truncated: false }),
      generate: async (_, _system, input) => {
        const { text } = (input as { pages: { text: string }[] }).pages[0];
        assert.doesNotMatch(text, /jane|john|@|7700/i);
        const evidence = raw ? content : text;
        const [email, phone] = raw ? ['john@acme.example', '+44 7700 123456'] : text.split(', ').slice(1);
        return {
          fields: [{ field: 'contact_email', value: email, evidence }],
          contacts: [{ name: 'Jane Doe', email, phone: phone.replace(/\.$/, ''), evidence }],
        };
      },
    });
    assert.deepEqual(result.contacts?.map(({name, email, phone}) => ({name, email, phone})),
      [{ name: 'Jane Doe', email: '', phone: '' }]);
    assert.ok(!result.proposals.some((p) => p.field === 'contact_email'));
  });
}

test('a blank city needs the company address or head office too', async () => {
  const run = (line: string) =>
    researchMissing({
      lead: { name: 'Acme Pumps Ltd', website: 'https://acme.example', country: 'Oman', city: '' } as Lead,
      config: {
        provider: 'gemini', preset: 'gemini', model: 'test', api_key: 'fake', base_url: '', source: 'test',
      },
      fetchPage: async (url) => ({ url, content: line, truncated: false }),
      generate: async () => ({ fields: [{ field: 'city', value: 'Muscat', evidence: line }], contacts: [] }),
    });
  const weak = await run('Acme Pumps Ltd supplies pumps to customers in Muscat, Oman.');
  assert.ok(!weak.proposals.some((p) => p.field === 'city'));
  assert.match(weak.refused.find((r) => r.field === 'city')!.reason, /so the city was not saved/);
  const strong = await run('Acme Pumps Ltd is headquartered in Muscat, Oman.');
  assert.equal(strong.proposals.find((p) => p.field === 'city')?.value, 'Muscat');
});

test('a blank country needs the company address or head office, not a mention of the country', async () => {
  const weak = [
    'Acme Pumps Ltd supplies pumps to customers in Oman.',
    'Our distributor is based in Muscat, Oman.',
    'Acme Pumps Ltd is headquartered in Muscat, Oman, with a branch in Kuwait.',
  ];
  const strong = 'Acme Pumps Ltd is headquartered in Muscat, Oman.';
  const run = async (content: string, evidence: string, retried = evidence) => {
    let calls = 0;
    const result = await researchMissing({
      lead: { name: 'Acme Pumps Ltd', website: 'https://acme.example', country: '' } as Lead,
      config: {
        provider: 'gemini', preset: 'gemini', model: 'test', api_key: 'fake', base_url: '', source: 'test',
      },
      fetchPage: async (url) => ({ url, content, truncated: false }),
      generate: async () => ({
        fields: [{ field: 'country', value: 'Oman', evidence: calls++ ? retried : evidence }],
        contacts: [],
      }),
    });
    return { result, calls };
  };
  for (const line of weak) {
    const { result, calls } = await run(line, line);
    assert.ok(!result.proposals.some((p) => p.field === 'country'), line);
    assert.match(result.refused.find((r) => r.field === 'country')!.reason, /head office or registered address/);
    assert.equal(calls, 1, 'no page states an address, so asking again would only cost money');
  }
  assert.equal((await run(strong, strong)).result.proposals[0].value, 'Oman');
  // The weak sentence was quoted although the page also states the head office.
  const again = await run(weak[0] + ' ' + strong, weak[0], strong);
  assert.equal(again.calls, 2);
  assert.equal(again.result.proposals.find((p) => p.field === 'country')?.evidence, strong);
});
