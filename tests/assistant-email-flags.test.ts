import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeCompany } from '../server/assistant/projections';
import { assertAddress } from '../server/email';
import { getLead, getProject } from '../server/lead-query';
import type { User } from '../shared/types';
import { at, toolFixture } from './assistant-tool-fixture';

const manager: User = { id: 1, username: 'user0', name: 'PrivateMate0', role: 'admin' };

test('the company projection says whether emails exist, never what they are', (t) => {
  const f = toolFixture(t);
  const project = getProject(f.db, 1);
  const read = (id: number) => safeCompany(f.db, project, manager, getLead(f.db, project, id));
  // Lead 1 has a primary contact email; lead 2 has nothing saved.
  f.db.exec(`
    INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role_category,email,source_url,evidence,created_at,created_by)
      VALUES(1,2,'PrivateA','a','other','','','','${at}','Manager'),
            (1,2,'PrivateB','b','other','   ','','','${at}','Manager');
  `);
  const none = read(2);
  assert.equal(none.contacts_with_email, 0);
  assert.equal(none.company_email_saved, false);
  f.db.prepare("UPDATE leads SET company_email='info@valves.example' WHERE id=2").run();
  f.db.prepare("UPDATE lead_contacts SET email='buyer@valves.example' WHERE name='PrivateA'").run();
  const some = read(2);
  assert.equal(some.contacts_with_email, 1);
  assert.equal(some.company_email_saved, true);
  assert.doesNotMatch(JSON.stringify(some), /@/);
  assert.equal(read(1).contacts_with_email, 1, 'the primary contact counts');
});

test('a missing recipient is explained, not called an invalid address', () => {
  assert.throws(() => assertAddress('', 'Recipient'), /No email address is saved/);
  assert.throws(() => assertAddress('  ', 'Recipient'), /add one on the company page/i);
  assert.throws(() => assertAddress('not-an-email', 'Recipient'), /not a valid email address/);
  assert.equal(assertAddress('a@b.example', 'Recipient'), 'a@b.example');
});
