import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app';
import { getInternalLead, getProject } from '../server/lead-query';
import { createLeadResearch } from '../server/lead-research';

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
  const content = evidence + ' Mira Winter 5551234 team@acme.example +44 7700 123456 or 9876543210';
  const research = createLeadResearch({
    db,
    getProject,
    fetchPage: async (url) => ({ url, content, truncated: false }),
    generate: async (_, _system, input) => {
      prompts.push(input);
      if (prompts.length === 1) return { domains: ['acme.example'] };
      return {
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
});
