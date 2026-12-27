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
  eraseCompanyEmail,
  siteCompanyEmail,
  withoutContact,
} from '../server/contact-owner';
import { recordFieldChanges } from '../server/field-history';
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
  // A first name alone gets a surname only when the address agrees.
  assert.ok(keepsMainContact({ ...lead, contact_name: 'Jana', contact_email: 'j.smith@harbourpumps.co.uk' }, 'Jana Weber'));
  assert.ok(!keepsMainContact({ ...lead, contact_name: 'Jana', contact_email: 'jana@harbourpumps.co.uk' }, 'Jana Weber'));
});

test('a check of a company whose contacts were erased names nobody', () => {
  const clean = withoutContact({
    contact_name: 'Jana Weber', contact_role: 'CEO', contact_source_ids: ['E1'],
    why_qualified: 'Jana Weber runs sales.', call_script: 'Hello Jana, about pumps.',
  });
  assert.deepEqual(clean, {
    contact_name: '', contact_role: '', contact_source_ids: [],
    why_qualified: 'the team runs sales.', call_script: 'Hello the team, about pumps.',
  });
  const plain = { contact_name: '', contact_role: '', contact_source_ids: [], why_qualified: 'Good.', call_script: 'Hello' };
  assert.deepEqual(withoutContact(plain), plain);
});

test('the company email is its own general mailbox, never a job, legal or outside address', () => {
  const find = (text: string, url?: string) => siteCompanyEmail([page(text, url)], site)?.value;
  assert.equal(find('<template>info@harbourpumps.co.uk</template>'), undefined);
  assert.equal(find('Jobs: hr@harbourpumps.co.uk Jana: jana@harbourpumps.co.uk Mail: info@harbourpumps.co.uk'), 'info@harbourpumps.co.uk');
  assert.equal(find('Apply to careers@harbourpumps.co.uk or privacy@harbourpumps.co.uk'), undefined);
  assert.equal(find('Site by hello@webstudio.co.uk'), undefined);
  assert.equal(find('Write to harbourpumps@gmail.com'), 'harbourpumps@gmail.com');
  assert.equal(find('info@harbourpumps.co.uk', 'https://directory.co.uk/harbour'), undefined);
  assert.equal(find('Jana: jana@harbourpumps.co.uk'), undefined, 'a person is not the company');
  assert.equal(find('Escriba a contacto@harbourpumps.co.uk'), 'contacto@harbourpumps.co.uk');
  assert.equal(find('Jana: jana.weber@gmail.com'), undefined);
  assert.ok(generalMailbox('Info@harbourpumps.co.uk'));
  assert.ok(!generalMailbox('infante@harbourpumps.co.uk'));
  assert.ok(generalMailbox('info.uk@harbourpumps.co.uk') && generalMailbox('hi-de@harbourpumps.co.uk'));
  for (const person of ['hiren', 'askar', 'ola', 'postma', 'helpan'])
    assert.ok(!generalMailbox(person + '@harbourpumps.co.uk'), person);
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
  assert.deepEqual(repair(db, { apply: true, record: (u) => undo.push(...u) }), { ...expected, people_listed: 2 });
  const read = (id: number) =>
    db.prepare('SELECT contact_name,contact_role,company_email,revision FROM leads WHERE id=?').get(id);
  assert.deepEqual(read(a), { contact_name: 'Tomas Lind', contact_role: 'Engineer', company_email: 'info@harbourpumps.co.uk', revision: 1 });
  assert.deepEqual(read(b), { contact_name: 'Tomas Lind', contact_role: 'Engineer', company_email: 'desk@harbourpumps.co.uk', revision: 1 });
  assert.equal((read(erased) as { contact_name: string }).contact_name, 'Nadia Brandt');

  const again = repair(db, { apply: true });
  assert.deepEqual([again.owner_restored, again.company_email, again.people_listed], [0, 0, 0]);
  assert.equal(undoRepair(db, undo), 2);
  assert.equal(all(), before);

  // A batch that fails is not in the undo file.
  undo.length = 0;
  db.exec(`CREATE TRIGGER stop BEFORE UPDATE OF contact_name ON leads WHEN OLD.id=${b}
    BEGIN SELECT RAISE(ABORT,'stop'); END`);
  assert.throws(() => repair(db, { apply: true, record: (u) => undo.push(...u) }), /stop/);
  db.exec('DROP TRIGGER stop');
  assert.deepEqual([undo.length, all()], [0, before]);

  // A person who saves the same address themselves keeps it.
  repair(db, { apply: true, record: (u) => undo.push(...u) });
  const change = (from: string, to: string) => {
    db.prepare('UPDATE leads SET company_email=? WHERE id=?').run(to, a);
    recordFieldChanges(db, {
      projectId: project, leadId: a, before: { company_email: from }, after: { company_email: to }, origin: 'person', actor: 'Admin',
    });
  };
  change('info@harbourpumps.co.uk', 'desk@harbourpumps.co.uk');
  change('desk@harbourpumps.co.uk', 'info@harbourpumps.co.uk');
  undoRepair(db, undo);
  assert.deepEqual(read(a), { contact_name: 'Nadia Brandt', contact_role: 'CEO', company_email: 'info@harbourpumps.co.uk', revision: 1 });

  // Erasing a person clears their address as the company's too, but not a general mailbox.
  const erase = (value: string, email: string, name = 'Jana Weber') => {
    db.prepare('UPDATE leads SET company_email=? WHERE id=?').run(value, a);
    eraseCompanyEmail(db, { projectId: project, leadId: a, people: [{ name, email }], actor: 'Admin' });
    return (read(a) as { company_email: string }).company_email;
  };
  assert.equal(erase('Jana@harbourpumps.co.uk', 'jana@harbourpumps.co.uk'), '');
  assert.equal(erase('jana@harbourpumps.co.uk', 'tomas@harbourpumps.co.uk', 'Tomas Lind'), 'jana@harbourpumps.co.uk');
  assert.equal(erase('info@harbourpumps.co.uk', 'info@harbourpumps.co.uk'), 'info@harbourpumps.co.uk');
  assert.equal(erase('j.weber@harbourpumps.co.uk', ''), '', 'the address is written like the erased name');
  assert.equal((read(a) as { revision: number }).revision, 3, 'each erased address is a new revision');
});
