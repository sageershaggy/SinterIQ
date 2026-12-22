import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickSkill, systemPrompt } from '../server/assistant/skills';
import type { Role } from '../shared/roles';

const prompt = (role: Role) =>
  systemPrompt(pickSkill('leads', null, role), { role, today: '2026-12-22', companyId: null });

test('each role is told what it can really prepare', () => {
  assert.match(prompt('sales'), /use propose_sales_take/);
  assert.match(prompt('sales'), /cannot assign companies to other people/);
  assert.match(prompt('admin'), /can create campaigns/);
  assert.match(prompt('researcher'), /You cannot assign companies\. A Manager does that\./);
  for (const role of ['sales', 'researcher'] as const)
    assert.doesNotMatch(prompt(role), /propose_campaign_draft/);
  for (const role of ['admin', 'researcher', 'sales'] as const)
    assert.match(prompt(role), /end with the confirm_sentence/);
  for (const role of ['sales', 'admin'] as const)
    assert.match(prompt(role), /Otherwise prepare it; IMT checks the exact time/);
  for (const role of ['sales', 'researcher'] as const)
    assert.match(prompt(role), /only their own tasks/);
  assert.doesNotMatch(prompt('admin'), /only their own tasks/);
  assert.match(prompt('researcher'), /cannot book Sales calls/);
  assert.doesNotMatch(prompt('researcher'), /propose_sales_call_result/);
});
