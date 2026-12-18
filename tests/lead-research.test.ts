import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app';
import { getInternalLead, getProject } from '../server/lead-query';
import { createLeadResearch } from '../server/lead-research';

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
