import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from '../server/app';
import { lastAdminGuard } from '../server/auth';
import { installLimits } from '../server/limits';
import type { Generate } from '../server/ai';
import type { Account, Lead, Project } from '../shared/types';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
/** Account administration never reaches a model; a call would be a bug, not a fixture gap. */
const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};
const researcherPassword = 'Disposable-researcher-2026';
type Agent = ReturnType<typeof request.agent>;
const send = (
  agent: Agent,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  url: string,
  csrf: string,
  body?: object,
) => {
  const call = agent[method]('/api' + url)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', csrf);
  return body === undefined ? call : call.send(body);
};
interface CapturedMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}
const LINK_RE = /#set-password=([A-Za-z0-9_-]+)/;
/** An administrator, two projects and their leads: enough to watch access being taken away. */
async function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-accounts-'));
  const mail: CapturedMail[] = [];
  const { app, db } = createApp({
    dataDir: directory,
    generate: noAi,
    sendMail: async (_config, message) => {
      mail.push({ to: message.to, subject: message.subject, text: message.text, html: message.html });
    },
  });
  const agent = request.agent(app);
  let csrf = '';
  const setup = await send(agent, 'post', '/auth/setup', csrf, {
    name: 'Accounts QA',
    username: 'accounts-qa',
    password: 'Disposable-accounts-QA-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  csrf = setup.body.csrf_token;
  const admin = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) =>
    send(agent, method, url, csrf, body);
  async function configureSystemEmail() {
    const saved = await admin('put', '/settings/system-email', {
      host: '8.8.8.8',
      port: 465,
      username: 'admin@zengineering.in',
      password: 'Disposable-smtp-2026',
      from_email: 'admin@zengineering.in',
      from_name: 'Innovista Research',
    });
    assert.equal(saved.status, 200, saved.text);
  }
  async function addProject(name: string) {
    const created = await admin('post', '/projects', { name });
    assert.equal(created.status, 201, created.text);
    return created.body as Project;
  }
  async function addLead(project: Project, name: string) {
    const created = await admin('post', '/projects/' + project.id + '/leads', { name });
    assert.equal(created.status, 201, created.text);
    return created.body as Lead;
  }
  /** A researcher account plus a signed-in agent of its own, to watch a session disappear. */
  async function addResearcher(username: string, name: string, projectIds: number[]) {
    const created = await admin('post', '/users', {
      name,
      username,
      password: researcherPassword,
      role: 'researcher',
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    const granted = await admin('put', '/users/' + id + '/projects', { project_ids: projectIds });
    assert.equal(granted.status, 200, granted.text);
    return { id, name, username, session: await signIn(app, username, researcherPassword) };
  }
  return {
    app,
    db,
    agent,
    admin,
    mail,
    directory,
    configureSystemEmail,
    addProject,
    addLead,
    addResearcher,
    get csrf() {
      return csrf;
    },
    assignment(project: Project, lead: Lead, accountId: number | null) {
      return admin('put', '/projects/' + project.id + '/leads/' + lead.id + '/assignment', {
        account_id: accountId,
      });
    },
    assignedTo(lead: Lead) {
      return db.prepare('SELECT assigned_to,assigned_at FROM leads WHERE id=?').get(lead.id) as {
        assigned_to: number | null;
        assigned_at: string | null;
      };
    },
    events(action: string) {
      return db
        .prepare('SELECT actor,detail FROM audit_events WHERE action=? ORDER BY id')
        .all(action) as Array<{ actor: string; detail: string }>;
    },
    /** Every recorded word, so a leaked secret has nowhere in the history to hide. */
    history() {
      return JSON.stringify(db.prepare('SELECT * FROM audit_events').all());
    },
    dispose() {
      db.close();
      const resolved = path.resolve(directory);
      assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
      assert.ok(path.basename(resolved).startsWith('innovista-accounts-'));
      fs.rmSync(resolved, { recursive: true, force: true });
    },
  };
}
async function signIn(
  app: Parameters<typeof request.agent>[0],
  username: string,
  password: string,
) {
  const agent = request.agent(app);
  const login = await agent
    .post('/api/auth/login')
    .set('X-Requested-With', 'Innovista')
    .send({ username, password });
  assert.equal(login.status, 200, login.text);
  return { agent, csrf: login.body.csrf_token as string };
}

test('an administrator issues a forgotten password once, and every old session of that account is gone', async () => {
  const f = await fixture();
  try {
    const researcher = await f.addResearcher('forgetful', 'Forgetful Researcher', []);
    // Two sessions: a reset closes the account everywhere, not just on the last computer used.
    const second = await signIn(f.app, 'forgetful', researcherPassword);
    assert.equal((await researcher.session.agent.get('/api/auth/me')).body.user.id, researcher.id);
    assert.equal((await second.agent.get('/api/auth/me')).body.user.id, researcher.id);
    // A researcher cannot reset anyone, including the administrator who can reset them.
    const forbidden = await researcher.session.agent
      .post('/api/users/1/password')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', researcher.session.csrf);
    assert.equal(forbidden.status, 403, forbidden.text);
    // A caller-supplied password is refused outright: only the server may choose one.
    const chosen = await f.admin('post', '/users/' + researcher.id + '/password', {
      password: 'Planted-by-the-administrator-2026',
    });
    assert.equal(chosen.status, 400, chosen.text);
    assert.ok(!chosen.text.includes('Planted-by-the-administrator-2026'));
    const reset = await f.admin('post', '/users/' + researcher.id + '/password');
    assert.equal(reset.status, 200, reset.text);
    const password = reset.body.password as string;
    assert.match(password, /^[A-Za-z0-9_-]{24}$/);
    assert.equal(reset.body.name, 'Forgetful Researcher');
    assert.notEqual(password, researcherPassword);
    // Both sessions are revoked before the password is handed over.
    assert.equal((await researcher.session.agent.get('/api/auth/me')).body.user, null);
    assert.equal((await second.agent.get('/api/auth/me')).body.user, null);
    // The issued password works, and the forgotten one does not.
    const signedIn = await signIn(f.app, 'forgetful', password);
    assert.equal((await signedIn.agent.get('/api/auth/me')).body.user.id, researcher.id);
    const old = await request
      .agent(f.app)
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'forgetful', password: researcherPassword });
    assert.equal(old.status, 401);
    // The reset is on the record, and the record does not carry the password.
    const events = f.events('account.password_reset');
    assert.equal(events.length, 1);
    assert.equal(events[0].actor, 'Accounts QA');
    assert.match(events[0].detail, /Forgetful Researcher/);
    assert.ok(!f.history().includes(password));
    assert.ok(
      !(
        f.db.prepare('SELECT password_hash FROM accounts WHERE id=?').get(researcher.id) as {
          password_hash: string;
        }
      ).password_hash.includes(password),
    );
    // An administrator changes their own password with the current one, not by issuing a new one.
    assert.equal((await f.admin('post', '/users/1/password')).status, 400);
  } finally {
    f.dispose();
  }
});

test('a new password is refused for an inactive account and for an account that does not exist', async () => {
  const f = await fixture();
  try {
    const researcher = await f.addResearcher('departed', 'Departed Researcher', []);
    assert.equal(
      (await f.admin('patch', '/users/' + researcher.id, { active: false })).status,
      200,
    );
    const before = f.db.prepare('SELECT password_hash FROM accounts WHERE id=?').get(researcher.id);
    const refused = await f.admin('post', '/users/' + researcher.id + '/password');
    assert.equal(refused.status, 400, refused.text);
    assert.match(refused.body.error, /Activate this account/);
    assert.deepEqual(
      f.db.prepare('SELECT password_hash FROM accounts WHERE id=?').get(researcher.id),
      before,
    );
    assert.deepEqual(f.events('account.password_reset'), []);
    assert.equal((await f.admin('post', '/users/9999/password')).status, 404);
    // Reactivating is the deliberate first step, and then the reset works.
    assert.equal((await f.admin('patch', '/users/' + researcher.id, { active: true })).status, 200);
    const reset = await f.admin('post', '/users/' + researcher.id + '/password');
    assert.equal(reset.status, 200, reset.text);
    const signedIn = await signIn(f.app, 'departed', reset.body.password);
    assert.equal((await signedIn.agent.get('/api/auth/me')).body.user.id, researcher.id);
  } finally {
    f.dispose();
  }
});

test('revoking project access releases that project’s calling assignments and leaves the others alone', async () => {
  const f = await fixture();
  try {
    const kept = await f.addProject('Kept project');
    const revoked = await f.addProject('Revoked project');
    const keptLead = await f.addLead(kept, 'Lead that stays assigned');
    const revokedLead = await f.addLead(revoked, 'Lead that must come back');
    const colleagueLead = await f.addLead(revoked, "A colleague's lead");
    const caller = await f.addResearcher('caller', 'Calling Researcher', [kept.id, revoked.id]);
    const colleague = await f.addResearcher('colleague', 'Other Researcher', [revoked.id]);
    assert.equal((await f.assignment(kept, keptLead, caller.id)).status, 200);
    assert.equal((await f.assignment(revoked, revokedLead, caller.id)).status, 200);
    assert.equal((await f.assignment(revoked, colleagueLead, colleague.id)).status, 200);
    // Open the stage so a call may be logged under the qualified gate.
    f.db
      .prepare(
        "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'ASSIGNED','QUALIFIED',1,'Accounts QA',?,'person','')",
      )
      .run(revoked.id, revokedLead.id, new Date().toISOString());
    // A call already logged is history: releasing the assignment must not disturb it.
    const call = await f.admin(
      'post',
      '/projects/' + revoked.id + '/leads/' + revokedLead.id + '/calls',
      {
        outcome: 'CALLBACK',
        notes: 'Asked us to call again next week.',
      },
    );
    assert.equal(call.status, 201, call.text);
    const removal = await f.admin('put', '/users/' + caller.id + '/projects', {
      project_ids: [kept.id],
    });
    assert.equal(removal.status, 200, removal.text);
    assert.equal(removal.body.released, 1);
    assert.deepEqual(f.assignedTo(revokedLead), { assigned_to: null, assigned_at: null });
    assert.equal(f.assignedTo(keptLead).assigned_to, caller.id);
    assert.equal(f.assignedTo(colleagueLead).assigned_to, colleague.id);
    const events = f.events('leads.assignments_released');
    assert.equal(events.length, 1);
    assert.match(events[0].detail, /Calling Researcher: 1 lead/);
    assert.equal(events[0].actor, 'Accounts QA');
    assert.equal(
      (
        f.db
          .prepare('SELECT COUNT(*) AS count FROM call_logs WHERE lead_id=?')
          .get(revokedLead.id) as { count: number }
      ).count,
      1,
    );
    // Granting access again releases nothing, because nothing was taken away.
    const regranted = await f.admin('put', '/users/' + caller.id + '/projects', {
      project_ids: [kept.id, revoked.id],
    });
    assert.equal(regranted.status, 200, regranted.text);
    assert.equal(regranted.body.released, 0);
    assert.equal(f.events('leads.assignments_released').length, 1);
    assert.equal(f.assignedTo(keptLead).assigned_to, caller.id);
    // An administrator reaches every project by role, so removing their membership rows takes no
    // access away and their own assignment survives it.
    assert.equal(
      (await f.admin('put', '/users/1/projects', { project_ids: [revoked.id] })).status,
      200,
    );
    assert.equal((await f.assignment(revoked, revokedLead, 1)).status, 200);
    const admin = await f.admin('put', '/users/1/projects', { project_ids: [] });
    assert.equal(admin.body.released, 0);
    assert.equal(f.assignedTo(revokedLead).assigned_to, 1);
  } finally {
    f.dispose();
  }
});

test('deactivating an account releases its assignments in every project and nobody else’s', async () => {
  const f = await fixture();
  try {
    const first = await f.addProject('First project');
    const second = await f.addProject('Second project');
    const firstLead = await f.addLead(first, 'Lead in the first project');
    const secondLead = await f.addLead(second, 'Lead in the second project');
    const colleagueLead = await f.addLead(first, "A colleague's lead");
    const leaving = await f.addResearcher('leaving', 'Leaving Researcher', [first.id, second.id]);
    const colleague = await f.addResearcher('staying', 'Staying Researcher', [first.id]);
    assert.equal((await f.assignment(first, firstLead, leaving.id)).status, 200);
    assert.equal((await f.assignment(second, secondLead, leaving.id)).status, 200);
    assert.equal((await f.assignment(first, colleagueLead, colleague.id)).status, 200);
    const deactivated = await f.admin('patch', '/users/' + leaving.id, { active: false });
    assert.equal(deactivated.status, 200, deactivated.text);
    assert.equal(deactivated.body.released, 2);
    assert.deepEqual(f.assignedTo(firstLead), { assigned_to: null, assigned_at: null });
    assert.deepEqual(f.assignedTo(secondLead), { assigned_to: null, assigned_at: null });
    assert.equal(f.assignedTo(colleagueLead).assigned_to, colleague.id);
    const events = f.events('leads.assignments_released');
    assert.equal(events.length, 1);
    assert.match(events[0].detail, /Leaving Researcher: 2 lead/);
    // Reactivation is not a re-assignment: the leads stay in the pool.
    assert.equal((await f.admin('patch', '/users/' + leaving.id, { active: true })).status, 200);
    assert.equal(f.assignedTo(firstLead).assigned_to, null);
    assert.equal(f.events('leads.assignments_released').length, 1);
  } finally {
    f.dispose();
  }
});

test('an operator at the server recovers a locked-out administrator, and only a named one', async () => {
  const f = await fixture();
  const run = promisify(execFile);
  const shell = (...args: string[]) =>
    run(process.execPath, ['--import', 'tsx', 'scripts/init-admin.ts', ...args], {
      env: { ...process.env, INNOVISTA_TEST: 'true', INNOVISTA_DATA_DIR: f.directory },
    });
  try {
    // The sole administrator has nobody to ask, so shell access to the database is the way back.
    const recovered = await shell('--reset');
    const password = recovered.stdout.match(/Password: ([A-Za-z0-9_-]{24})/)?.[1];
    assert.ok(password, recovered.stdout);
    assert.match(recovered.stdout, /Username: accounts-qa/);
    // The administrator's own session went with the reset.
    assert.equal((await f.agent.get('/api/auth/me')).body.user, null);
    const signedIn = await signIn(f.app, 'accounts-qa', password);
    assert.equal((await signedIn.agent.get('/api/auth/me')).body.user.role, 'admin');
    const events = f.events('account.password_reset');
    assert.equal(events.length, 1);
    assert.equal(events[0].actor, 'Server operator');
    assert.ok(!f.history().includes(password));
    // With a second administrator the tool refuses to guess, and a researcher is not a candidate.
    const second = await send(signedIn.agent, 'post', '/users', signedIn.csrf, {
      name: 'Second Administrator',
      username: 'second-admin',
      password: researcherPassword,
      role: 'admin',
    });
    assert.equal(second.status, 201, second.text);
    await assert.rejects(shell('--reset'), /name the one to recover/);
    await assert.rejects(shell('--reset', 'accounts-qa-typo'), /No administrator account is named/);
    // A deactivated administrator is locked out just as thoroughly, and comes back active.
    assert.equal(
      (
        await send(signedIn.agent, 'patch', '/users/' + second.body.id, signedIn.csrf, {
          active: false,
        })
      ).status,
      200,
    );
    const reactivated = await shell('--reset', 'second-admin');
    assert.match(reactivated.stdout, /reactivated/);
    const back = await signIn(
      f.app,
      'second-admin',
      reactivated.stdout.match(/Password: ([A-Za-z0-9_-]{24})/)![1],
    );
    assert.equal((await back.agent.get('/api/auth/me')).body.user.role, 'admin');
  } finally {
    f.dispose();
  }
});

test('invite emails a link and assigns projects', async () => {
  const f = await fixture();
  try {
    const p1 = await f.addProject('Alpha');
    const p2 = await f.addProject('Beta');
    // Before system email is configured, invite still creates the account with emailed=false.
    const noMail = await f.admin('post', '/users/invite', {
      name: 'No Mail Member',
      email: 'nomail@outside.example',
      role: 'researcher',
      project_ids: [p1.id],
    });
    assert.equal(noMail.status, 201, noMail.text);
    assert.equal(noMail.body.emailed, false);
    assert.equal(typeof noMail.body.id, 'number');

    await f.configureSystemEmail();
    // Invite ignores the sign-up domain allow-list because an administrator is choosing.
    const invited = await f.admin('post', '/users/invite', {
      name: 'External Researcher',
      email: ' External@Partner-Domain.example ',
      role: 'researcher',
      project_ids: [p1.id],
    });
    assert.equal(invited.status, 201, invited.text);
    assert.equal(invited.body.emailed, true);
    assert.equal(f.mail.length, 1);
    assert.equal(f.mail[0].to, 'external@partner-domain.example');
    const match = LINK_RE.exec(f.mail[0].text);
    assert.ok(match, f.mail[0].text);

    const before = (await f.admin('get', '/users')).body as Account[];
    const row = before.find((u) => u.id === invited.body.id);
    assert.ok(row);
    assert.equal(row.email, 'external@partner-domain.example');
    assert.equal(row.role, 'researcher');
    assert.equal(row.status, 'invited');
    assert.deepEqual(row.project_ids, [p1.id]);
    assert.equal(row.last_seen_at, null);
    assert.equal(row.link_pending, true);
    assert.equal(row.link_delivered, true);

    const guest = request.agent(f.app);
    const set = await guest
      .post('/api/auth/set-password')
      .set('X-Requested-With', 'Innovista')
      .send({ token: match[1], password: 'Disposable-invited-2026' });
    assert.equal(set.status, 200, set.text);
    assert.equal((await guest.get('/api/projects/' + p1.id + '/leads')).status, 200);
    assert.equal((await guest.get('/api/projects/' + p2.id + '/leads')).status, 404);

    const after = (await f.admin('get', '/users')).body as Account[];
    const activeRow = after.find((u) => u.id === invited.body.id);
    assert.ok(activeRow);
    assert.equal(activeRow.status, 'active');
    assert.equal(activeRow.link_pending, false);
    assert.equal(activeRow.link_delivered, null);
  } finally {
    f.dispose();
  }
});

test('invite and edit email require a valid, unique address', async () => {
  const f = await fixture();
  try {
    // Seed an account whose username itself looks like an email address (with email still null).
    const legacyId = Number(
      f.db
        .prepare(
          "INSERT INTO accounts (username,name,password_hash,role,created_at) VALUES ('legacy@zengineering.in','Legacy User','x','researcher','2026-01-01')",
        )
        .run().lastInsertRowid,
    );
    const invited = await f.admin('post', '/users/invite', {
      name: 'First Invited',
      email: 'taken@zengineering.in',
      role: 'researcher',
      project_ids: [],
    });
    assert.equal(invited.status, 201, invited.text);

    // Invalid email shapes answer 400 on both invite and edit.
    assert.equal(
      (
        await f.admin('post', '/users/invite', {
          name: 'Bad Shape',
          email: 'not-an-email',
          role: 'researcher',
          project_ids: [],
        })
      ).status,
      400,
    );
    assert.equal(
      (await f.admin('patch', '/users/' + legacyId, { email: 'bad address' })).status,
      400,
    );

    // Duplicate email (against another account's email or username) answers 409 on invite.
    assert.equal(
      (
        await f.admin('post', '/users/invite', {
          name: 'Dup Email',
          email: ' TAKEN@ZEngineering.IN ',
          role: 'researcher',
          project_ids: [],
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await f.admin('post', '/users/invite', {
          name: 'Dup Username',
          email: 'legacy@zengineering.in',
          role: 'researcher',
          project_ids: [],
        })
      ).status,
      409,
    );

    // Duplicate email (against another account's email or username) answers 409 on edit.
    assert.equal(
      (
        await f.admin('patch', '/users/' + legacyId, {
          email: 'TAKEN@zengineering.in',
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await f.admin('patch', '/users/' + invited.body.id, {
          email: 'legacy@zengineering.in',
        })
      ).status,
      409,
    );

    // Valid edit succeeds and normalizes casing/whitespace, including on the admin's own account.
    const edited = await f.admin('patch', '/users/1', { email: ' Admin@ZEngineering.IN ' });
    assert.equal(edited.status, 200, edited.text);
    const users = (await f.admin('get', '/users')).body as Account[];
    assert.equal(users.find((u) => u.id === 1)?.email, 'admin@zengineering.in');
  } finally {
    f.dispose();
  }
});

test('copy link returns a working link once and is audited without it', async () => {
  const f = await fixture();
  try {
    const invited = await f.admin('post', '/users/invite', {
      name: 'Copy Target',
      email: 'copy@zengineering.in',
      role: 'researcher',
      project_ids: [],
    });
    assert.equal(invited.status, 201, invited.text);

    const copied = await f.admin('post', '/users/' + invited.body.id + '/link', { deliver: false });
    assert.equal(copied.status, 200, copied.text);
    const link = copied.body.link as string;
    const match = LINK_RE.exec(link);
    assert.ok(match, link);
    const token = match[1];

    // Audit records the action without leaking the token or link anywhere.
    const history = f.history();
    assert.ok(!history.includes(token), 'token leaked into audit_events');
    assert.ok(!history.includes(link), 'link leaked into audit_events');
    const copyEvents = f.db
      .prepare("SELECT detail FROM audit_events WHERE detail LIKE '%Copy Target%'")
      .all() as Array<{ detail: string }>;
    assert.ok(copyEvents.length > 0);
    for (const ev of copyEvents) assert.ok(!ev.detail.includes(token));

    // Link works once and fails on reuse.
    const guest = request.agent(f.app);
    const first = await guest
      .post('/api/auth/set-password')
      .set('X-Requested-With', 'Innovista')
      .send({ token, password: 'Disposable-copied-link-2026' });
    assert.equal(first.status, 200, first.text);
    const second = await guest
      .post('/api/auth/set-password')
      .set('X-Requested-With', 'Innovista')
      .send({ token, password: 'Disposable-copied-link-2026' });
    assert.equal(second.status, 400);

    // Sending a link by email with deliver=true works once system email is configured.
    await f.configureSystemEmail();
    const sent = await f.admin('post', '/users/' + invited.body.id + '/link', { deliver: true });
    assert.equal(sent.status, 200, sent.text);
    assert.equal(sent.body.emailed, true);
    assert.equal(f.mail.length, 1);
    assert.equal(f.mail[0].to, 'copy@zengineering.in');
    assert.equal(f.mail[0].subject, 'Reset your IMT password');
  } finally {
    f.dispose();
  }
});

test('role change: a researcher made admin reaches every project; demoting releases calling assignments on non-member projects', async () => {
  const f = await fixture();
  try {
    const memberProject = await f.addProject('Member Project');
    const otherProject = await f.addProject('Other Project');
    const memberLead = await f.addLead(memberProject, 'Member Lead');
    const otherLead = await f.addLead(otherProject, 'Other Lead');
    const person = await f.addResearcher('promo', 'Promoted Person', [memberProject.id]);

    assert.equal((await person.session.agent.get('/api/projects/' + memberProject.id + '/leads')).status, 200);
    assert.equal((await person.session.agent.get('/api/projects/' + otherProject.id + '/leads')).status, 404);

    // Promote to admin: now reaches every project.
    const promoted = await f.admin('patch', '/users/' + person.id, { role: 'admin' });
    assert.equal(promoted.status, 200, promoted.text);
    assert.equal((await person.session.agent.get('/api/projects/' + otherProject.id + '/leads')).status, 200);

    // Assign leads in both projects while admin.
    assert.equal((await f.assignment(memberProject, memberLead, person.id)).status, 200);
    assert.equal((await f.assignment(otherProject, otherLead, person.id)).status, 200);

    // Demote back to researcher: non-member project assignment is released, member project stays.
    const demoted = await f.admin('patch', '/users/' + person.id, { role: 'researcher' });
    assert.equal(demoted.status, 200, demoted.text);
    assert.equal(demoted.body.released, 1);
    assert.equal(f.assignedTo(memberLead).assigned_to, person.id);
    assert.deepEqual(f.assignedTo(otherLead), { assigned_to: null, assigned_at: null });
    assert.equal((await person.session.agent.get('/api/projects/' + otherProject.id + '/leads')).status, 404);
    assert.equal((await person.session.agent.get('/api/projects/' + memberProject.id + '/leads')).status, 200);
  } finally {
    f.dispose();
  }
});

test('last admin cannot be demoted, revoked or removed', async () => {
  const f = await fixture();
  try {
    // Sole administrator cannot be demoted, revoked or removed (including by themselves).
    const demoteSelf = await f.admin('patch', '/users/1', { role: 'researcher' });
    assert.equal(demoteSelf.status, 400, demoteSelf.text);
    assert.equal(demoteSelf.body.error, 'Keep at least one active administrator.');

    const revokeSelf = await f.admin('patch', '/users/1', { active: false });
    assert.equal(revokeSelf.status, 400, revokeSelf.text);
    assert.equal(revokeSelf.body.error, 'Keep at least one active administrator.');

    const removeSelf = await f.admin('delete', '/users/1');
    assert.equal(removeSelf.status, 400, removeSelf.text);
    assert.equal(removeSelf.body.error, 'Keep at least one active administrator.');

    assert.throws(() => lastAdminGuard(f.db, 1), /Keep at least one active administrator\./);

    // With a second active admin, self-actions are still refused, while acting on the other works.
    const second = await f.admin('post', '/users', {
      name: 'Second Admin',
      username: 'second-admin',
      password: researcherPassword,
      role: 'admin',
    });
    assert.equal(second.status, 201, second.text);
    const secondId = second.body.id as number;

    assert.equal((await f.admin('patch', '/users/1', { role: 'researcher' })).status, 400);
    assert.equal((await f.admin('patch', '/users/1', { active: false })).status, 400);
    assert.equal((await f.admin('delete', '/users/1')).status, 400);

    // Revoking the second admin leaves only admin 1 active, so lastAdminGuard triggers again.
    assert.equal((await f.admin('patch', '/users/' + secondId, { active: false })).status, 200);
    assert.throws(() => lastAdminGuard(f.db, 1), /Keep at least one active administrator\./);

    // Restoring and then removing the second admin also leaves only admin 1 active.
    assert.equal((await f.admin('patch', '/users/' + secondId, { active: true })).status, 200);
    assert.equal((await f.admin('delete', '/users/' + secondId)).status, 200);
    assert.throws(() => lastAdminGuard(f.db, 1), /Keep at least one active administrator\./);
  } finally {
    f.dispose();
  }
});

test('only a Manager can restore a removed account, keeping its password but no projects or companies', async () => {
  const f = await fixture();
  try {
    const project = await f.addProject('Former project');
    const lead = await f.addLead(project, 'Former company');
    const member = await f.addResearcher('returning', 'Returning Member', [project.id]);
    const path = '/users/' + member.id;
    const restore = path + '/restore';
    await f.assignment(project, lead, member.id).expect(200);
    await f.admin('delete', path).expect(200);
    const all = (await f.admin('get', '/users?include_removed=1')).body as Account[];
    const removed = all.find((account) => account.id === member.id);
    assert.ok(removed?.removed_at && Number.isFinite(Date.parse(removed.removed_at)));

    await f.admin('post', '/users/99999/restore').expect(404);
    await send(f.agent, 'post', restore, '').expect(403);
    for (const role of ['researcher', 'sales']) {
      await f
        .admin('post', '/users', {
          name: 'Other ' + role,
          username: role,
          role,
          password: researcherPassword,
        })
        .expect(201);
      const { agent, csrf } = await signIn(f.app, role, researcherPassword);
      await send(agent, 'post', restore, csrf).expect(403);
    }

    await f.admin('post', restore).expect(200, { ok: true });
    await f.admin('post', restore).expect(400, { error: 'This account is not removed.' });
    assert.deepEqual(f.events('account.restored'), [
      { actor: 'Accounts QA', detail: 'Returning Member restored.' },
    ]);
    assert.equal((await member.session.agent.get('/api/auth/me')).body.user, null);
    const signedIn = await signIn(f.app, member.username, researcherPassword);
    await signedIn.agent.get('/api/projects').expect(200, []);
    assert.deepEqual(f.assignedTo(lead), { assigned_to: null, assigned_at: null });
  } finally {
    f.dispose();
  }
});

test('restore cannot exceed the active account limit', async () => {
  const f = await fixture();
  try {
    const member = await f.addResearcher('former', 'Former Member', []);
    await f.admin('delete', '/users/' + member.id).expect(200);
    installLimits(f.db, { seats: 1 });
    await f.admin('post', '/users/' + member.id + '/restore').expect(409);
    assert.deepEqual(f.events('account.restored'), []);
    const users = (await f.admin('get', '/users')).body as Account[];
    assert.ok(!users.some((account) => account.id === member.id));
  } finally {
    f.dispose();
  }
});

test('restoring an invitee leaves them invited and allows a fresh link', async () => {
  const f = await fixture();
  try {
    const invited = await f
      .admin('post', '/users/invite', {
        name: 'Pending Member',
        email: 'pending@zengineering.in',
        role: 'researcher',
        project_ids: [],
      })
      .expect(201);
    const path = '/users/' + invited.body.id;
    await f.admin('delete', path).expect(200);
    await f.admin('post', path + '/restore').expect(200);
    const users = (await f.admin('get', '/users')).body as Account[];
    const member = users.find((account) => account.id === invited.body.id);
    assert.equal(member?.status, 'invited');
    assert.equal(member.link_pending, false);
    await f.configureSystemEmail();
    await f.admin('post', path + '/link', { deliver: true }).expect(200);
    assert.equal(f.mail.at(-1)?.to, member.email);
  } finally {
    f.dispose();
  }
});

test('remove hides the account, ends sessions, voids links and keeps names on history', async () => {
  const f = await fixture();
  try {
    await f.configureSystemEmail();
    const project = await f.addProject('History Project');
    const lead = await f.addLead(project, 'History Lead');
    const invited = await f.admin('post', '/users/invite', {
      name: 'Departing Member',
      email: 'departing@zengineering.in',
      role: 'researcher',
      project_ids: [project.id],
    });
    assert.equal(invited.status, 201, invited.text);
    const memberId = invited.body.id as number;
    const inviteToken = LINK_RE.exec(f.mail[0].text)![1];

    // Member sets password and signs in.
    const memberAgent = request.agent(f.app);
    const joined = await memberAgent
      .post('/api/auth/set-password')
      .set('X-Requested-With', 'Innovista')
      .send({ token: inviteToken, password: 'Disposable-departing-2026' });
    assert.equal(joined.status, 200, joined.text);
    const memberCsrf = joined.body.csrf_token as string;

    // Assign lead, open its stage and log a call as this member.
    assert.equal((await f.assignment(project, lead, memberId)).status, 200);
    f.db
      .prepare(
        "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'ASSIGNED','QUALIFIED',1,'Accounts QA',?,'person','')",
      )
      .run(project.id, lead.id, new Date().toISOString());
    const call = await send(
      memberAgent,
      'post',
      '/projects/' + project.id + '/leads/' + lead.id + '/calls',
      memberCsrf,
      { outcome: 'CONNECTED', notes: 'Spoke with plant manager.' },
    );
    assert.equal(call.status, 201, call.text);

    // Issue a reset link right before removal.
    const copied = await f.admin('post', '/users/' + memberId + '/link', { deliver: false });
    assert.equal(copied.status, 200, copied.text);
    const preRemoveToken = LINK_RE.exec(copied.body.link)![1];

    // Remove the account.
    const removed = await f.admin('delete', '/users/' + memberId);
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.body.released, 1);

    // Hidden from default GET /api/users, visible with ?include_removed=1.
    const visible = (await f.admin('get', '/users')).body as Account[];
    assert.ok(!visible.some((u) => u.id === memberId));
    const all = (await f.admin('get', '/users?include_removed=1')).body as Account[];
    const removedRow = all.find((u) => u.id === memberId);
    assert.ok(removedRow);
    assert.equal(removedRow.status, 'removed');
    assert.equal(removedRow.link_pending, false);

    // Project list member_count excludes removed accounts.
    const listedProjects = (await f.admin('get', '/projects')).body as Project[];
    const listed = listedProjects.find((p) => p.id === project.id);
    assert.ok(listed);
    assert.equal(listed.member_count, 0);

    // Session is ended and assignment released.
    assert.equal((await memberAgent.get('/api/auth/me')).body.user, null);
    assert.equal((await memberAgent.get('/api/projects')).status, 401);
    assert.deepEqual(f.assignedTo(lead), { assigned_to: null, assigned_at: null });

    // Pre-remove link is voided.
    const redeemAfter = await request
      .agent(f.app)
      .post('/api/auth/set-password')
      .set('X-Requested-With', 'Innovista')
      .send({ token: preRemoveToken, password: 'Disposable-after-remove-2026' });
    assert.equal(redeemAfter.status, 400);

    // History keeps showing the person's name on the call log.
    const leadDetail = await f.admin('get', '/projects/' + project.id + '/leads/' + lead.id);
    assert.equal(leadDetail.status, 200, leadDetail.text);
    assert.equal(leadDetail.body.calls.length, 1);
    assert.equal(leadDetail.body.calls[0].created_by, 'Departing Member');

    // Re-signup with the removed account's email answers 202 and sends nothing.
    const mailBefore = f.mail.length;
    const resig = await request
      .agent(f.app)
      .post('/api/auth/signup')
      .set('X-Requested-With', 'Innovista')
      .send({ name: 'Departing Again', email: 'departing@zengineering.in' });
    assert.equal(resig.status, 202);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.mail.length, mailBefore);
  } finally {
    f.dispose();
  }
});

test('last_seen_at is set on an authenticated request', async () => {
  const f = await fixture();
  try {
    const researcher = await f.addResearcher('seen-user', 'Seen Researcher', []);
    // Before making any authenticated request, last_seen_at is null.
    const initial = ((await f.admin('get', '/users')).body as Account[]).find(
      (u) => u.id === researcher.id,
    );
    assert.ok(initial);
    assert.equal(initial.last_seen_at, null);

    // First authenticated request sets last_seen_at.
    assert.equal((await researcher.session.agent.get('/api/projects')).status, 200);
    const firstSeen = ((await f.admin('get', '/users')).body as Account[]).find(
      (u) => u.id === researcher.id,
    )?.last_seen_at;
    assert.ok(firstSeen);

    // Immediate second request does not overwrite last_seen_at within the 5-minute window.
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal((await researcher.session.agent.get('/api/projects')).status, 200);
    const secondSeen = ((await f.admin('get', '/users')).body as Account[]).find(
      (u) => u.id === researcher.id,
    )?.last_seen_at;
    assert.equal(secondSeen, firstSeen);

    // Once older than 5 minutes, the next authenticated request updates last_seen_at.
    const stale = new Date(Date.now() - 6 * 60_000).toISOString();
    f.db.prepare('UPDATE accounts SET last_seen_at=? WHERE id=?').run(stale, researcher.id);
    assert.equal((await researcher.session.agent.get('/api/projects')).status, 200);
    const refreshed = ((await f.admin('get', '/users')).body as Account[]).find(
      (u) => u.id === researcher.id,
    )?.last_seen_at;
    assert.ok(refreshed && refreshed !== stale);
  } finally {
    f.dispose();
  }
});

test("changing an invited account's email voids its old link and its old address", async () => {
  const f = await fixture();
  try {
    await f.configureSystemEmail();
    const invited = await f.admin('post', '/users/invite', {
      name: 'Typo Invite',
      email: 'typo@zengineering.in',
      role: 'researcher',
      project_ids: [],
    });
    assert.equal(invited.status, 201, invited.text);
    const id = invited.body.id as number;
    assert.equal(f.mail.length, 1);
    const oldToken = LINK_RE.exec(f.mail[0].text)?.[1];
    assert.ok(oldToken, f.mail[0].text);

    const updated = await f.admin('patch', '/users/' + id, { email: ' Correct@ZEngineering.IN ' });
    assert.equal(updated.status, 200, updated.text);

    // Redeeming the old invite link fails with 400.
    const oldRedeem = await request
      .agent(f.app)
      .post('/api/auth/set-password')
      .set('X-Requested-With', 'Innovista')
      .send({ token: oldToken, password: 'Disposable-typo-password-2026' });
    assert.equal(oldRedeem.status, 400, oldRedeem.text);

    // The account's username and email are now both the new normalized address, with no open link.
    const row = ((await f.admin('get', '/users')).body as Account[]).find((u) => u.id === id);
    assert.ok(row);
    assert.equal(row.email, 'correct@zengineering.in');
    assert.equal(row.username, 'correct@zengineering.in');
    assert.equal(row.link_pending, false);

    // Issue a fresh link and set a password, then confirm only the new address can sign in.
    const fresh = await f.admin('post', '/users/' + id + '/link', { deliver: false });
    assert.equal(fresh.status, 200, fresh.text);
    const freshToken = LINK_RE.exec(fresh.body.link)?.[1];
    assert.ok(freshToken, fresh.body.link);

    const password = 'Disposable-corrected-2026';
    const set = await request
      .agent(f.app)
      .post('/api/auth/set-password')
      .set('X-Requested-With', 'Innovista')
      .send({ token: freshToken, password });
    assert.equal(set.status, 200, set.text);

    const oldLogin = await request
      .agent(f.app)
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'typo@zengineering.in', password });
    assert.equal(oldLogin.status, 401, oldLogin.text);

    const newLogin = await signIn(f.app, 'correct@zengineering.in', password);
    assert.equal((await newLogin.agent.get('/api/auth/me')).body.user.id, id);
  } finally {
    f.dispose();
  }
});

test('generated-password reset is refused for an account that has an email address', async () => {
  const f = await fixture();
  try {
    const researcher = await f.addResearcher('with-email', 'Email Researcher', []);
    assert.equal(
      (await f.admin('patch', '/users/' + researcher.id, { email: 'with-email@zengineering.in' }))
        .status,
      200,
    );
    const before = f.db.prepare('SELECT password_hash FROM accounts WHERE id=?').get(researcher.id);
    const refused = await f.admin('post', '/users/' + researcher.id + '/password');
    assert.equal(refused.status, 400, refused.text);
    assert.match(refused.body.error, /Send reset link/i);
    assert.deepEqual(
      f.db.prepare('SELECT password_hash FROM accounts WHERE id=?').get(researcher.id),
      before,
    );
    assert.deepEqual(f.events('account.password_reset'), []);
  } finally {
    f.dispose();
  }
});
