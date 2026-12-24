import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app';
import {
  emailFitsName,
  generalMailbox,
  keepsMainContact,
  samePerson,
  siteCompanyEmail,
} from '../server/contact-owner';
import { repair, rightName, undoRepair } from '../scripts/repair-contacts';

const site = { website: 'https://harbourpumps.co.uk', country: 'Germany' };
const page = (content: string, url = 'https://harbourpumps.co.uk/contact') => ({
  kind: 'website' as const,
  url,
  content,
});

test('names are compared as people, not as spellings', () => {
  assert.ok(samePerson('Dr. Jana Weber', 'jana weber'));
  assert.ok(samePerson('José Marín', 'Jose Marin'));
  assert.ok(samePerson('Jana Maria Weber', 'Jana Weber'));
  assert.ok(!samePerson('Ahmed Mohamed', 'Ahmed Ali'));
  assert.ok(!samePerson('', 'Jana Weber'));
  assert.ok(emailFitsName('jweber@harbourpumps.co.uk', 'Jana Weber'));
  assert.ok(emailFitsName('jana.weber@harbourpumps.co.uk', 'Jana Weber'));
  assert.ok(!emailFitsName('tomas@harbourpumps.co.uk', 'Jana Weber'));
  const lead = { contact_name: 'Tomas Lind', contact_email: 't@harbourpumps.co.uk', contact_phone: '' };
  assert.ok(keepsMainContact(lead, 'Jana Weber'));
  assert.ok(!keepsMainContact(lead, 'Mr Tomas Lind'));
  assert.ok(!keepsMainContact({ ...lead, contact_email: '' }, 'Jana Weber'));
  assert.ok(keepsMainContact({ ...lead, contact_email: '', contact_phone: '+49 1' }, 'Jana Weber'));
});

test('the company email is its own general mailbox, never a job, legal or outside address', () => {
  const find = (text: string, url?: string) => siteCompanyEmail([page(text, url)], site)?.value;
  assert.equal(find('Jobs: hr@harbourpumps.co.uk Jana: jana@harbourpumps.co.uk Mail: info@harbourpumps.co.uk'), 'info@harbourpumps.co.uk');
  assert.equal(find('Apply to careers@harbourpumps.co.uk or privacy@harbourpumps.co.uk'), undefined);
  assert.equal(find('Site by hello@webstudio.co.uk'), undefined);
  assert.equal(find('Write to harbourpumps@gmail.com'), 'harbourpumps@gmail.com');
  assert.equal(find('info@harbourpumps.co.uk', 'https://directory.co.uk/harbour'), undefined);
  assert.ok(generalMailbox('Info@harbourpumps.co.uk'));
  assert.ok(!generalMailbox('infante@harbourpumps.co.uk'));
});

test('only a name the check wrote is corrected', () => {
  const lead = { contact_name: 'Nadia Brandt', contact_role: 'CEO', contact_email: 'tomas@harbourpumps.co.uk' };
  const owner = { name: 'Tomas Lind', role: 'Engineer', email: 'Tomas@harbourpumps.co.uk' };
  assert.deepEqual(rightName(lead, [owner], 'Nadia Brandt'), { name: 'Tomas Lind', role: 'Engineer' });
  assert.equal(rightName(lead, [owner], 'Someone Else'), null);
  assert.equal(rightName(lead, [{ ...owner, name: 'Dr Nadia Brandt' }], 'Nadia Brandt'), null);
  assert.deepEqual(rightName(lead, [], 'Nadia Brandt'), { name: '', role: '' });
  assert.equal(rightName({ ...lead, contact_email: 'n.brandt@harbourpumps.co.uk' }, [], 'Nadia Brandt'), null);
  assert.equal(rightName({ ...lead, contact_email: 'info@harbourpumps.co.uk' }, [], 'Nadia Brandt'), null);
});

test('the repair corrects saved companies once, leaves the rest, and can be undone', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'imt-repair-'));
  const app = createApp({ dataDir: dir, runJobs: false });
  t.after(() => {
    app.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { db } = app;
  const at = '2026-12-01T00:00:00.000Z';
  const project = Number(
    db.prepare("INSERT INTO projects(name,website,created_at,updated_at) VALUES('Pumps','https://imt.example',?,?)").run(at, at).lastInsertRowid,
  );
  // The rows below stand for old, already checked companies: only what the repair reads is filled in.
  db.pragma('foreign_keys = OFF');
  const add = (name: string, companyEmail = '') => {
    const id = Number(
      db.prepare(
        `INSERT INTO leads(project_id,name,name_key,website,website_key,contact_name,contact_role,contact_email,company_email,created_at,updated_at)
         VALUES(?,?,?,'https://harbourpumps.co.uk',?,'Nadia Brandt','CEO','tomas@harbourpumps.co.uk',?,?,?)`,
      ).run(project, name, name.toLowerCase(), name.toLowerCase() + '.example', companyEmail, at, at).lastInsertRowid,
    );
    const run = db.prepare(
      `INSERT INTO qualification_runs(project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by)
       VALUES(?,?,1,1,?,?,'t','t',?,'IMT')`,
    ).run(
      project, id,
      JSON.stringify({ outreach: { contact_name: 'Nadia Brandt', contact_role: 'CEO', contact_source_ids: ['E1'] } }),
      JSON.stringify([{ id: 'E1', title: 'Contact', ...page('Mail info@harbourpumps.co.uk') }]),
      at,
    ).lastInsertRowid;
    db.prepare('UPDATE leads SET latest_run_id=? WHERE id=?').run(run, id);
    db.prepare(
      `INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,email,source_url,evidence,created_at,created_by,source_kind)
       VALUES(?,?,'Tomas Lind','tomaslind','Engineer','engineering','tomas@harbourpumps.co.uk','','List',?,'Admin','import')`,
    ).run(project, id, at);
    return id;
  };
  const a = add('One');
  const b = add('Two', 'desk@harbourpumps.co.uk');
  const erased = add('Three');
  db.prepare('UPDATE leads SET contacts_erased_at=? WHERE id=?').run(at, erased);
  const all = () => JSON.stringify([
    db.prepare('SELECT * FROM leads ORDER BY id').all(),
    db.prepare('SELECT * FROM lead_contacts ORDER BY id').all(),
    db.prepare('SELECT * FROM lead_field_history ORDER BY id').all(),
  ]);
  const before = all();

  const expected = { read: 2, owner_restored: 2, name_removed: 0, people_listed: 0, company_email: 1 };
  assert.deepEqual(repair(db, { apply: false }), expected);
  assert.equal(all(), before, 'counting changes nothing');

  const undo: Parameters<typeof undoRepair>[1] = [];
  assert.deepEqual(repair(db, { apply: true, record: (u) => undo.push(u) }), { ...expected, people_listed: 2 });
  const read = (id: number) =>
    db.prepare('SELECT contact_name,contact_role,company_email,revision FROM leads WHERE id=?').get(id);
  assert.deepEqual(read(a), { contact_name: 'Tomas Lind', contact_role: 'Engineer', company_email: 'info@harbourpumps.co.uk', revision: 1 });
  assert.deepEqual(read(b), { contact_name: 'Tomas Lind', contact_role: 'Engineer', company_email: 'desk@harbourpumps.co.uk', revision: 1 });
  assert.equal((read(erased) as { contact_name: string }).contact_name, 'Nadia Brandt');

  const again = repair(db, { apply: true });
  assert.deepEqual([again.owner_restored, again.company_email, again.people_listed], [0, 0, 0]);
  assert.equal(undoRepair(db, undo), 2);
  assert.equal(all(), before);
});
