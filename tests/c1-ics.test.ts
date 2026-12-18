import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { Lead, Project } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

const noAi: Generate = async () => {
  throw new Error('This test must not call an AI provider.');
};

function unfoldIcs(raw: string): string {
  return raw.replace(/\r\n[ \t]/g, '');
}

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c1-ics-'));
  const host = 'calendar.example.com';
  // Monday 09:00 Dubai = 05:00Z
  const nowMs = Date.parse('2026-12-14T05:00:00.000Z');

  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    generate: noAi,
    clock: () => nowMs,
  });

  const makeReq = (agent: ReturnType<typeof request.agent>, csrf: string) => {
    return (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const call = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? call : call.send(body);
    };
  };

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', host)
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Manager Cal',
      username: 'manager-cal',
      password: 'Disposable-cal-password-2026',
    });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeReq(adminAgent, setup.body.csrf_token);

  const pRes = await admin('post', '/projects', { name: 'Calendar Project' });
  assert.equal(pRes.status, 201, pRes.text);
  const project = pRes.body as Project;

  async function addUser(
    name: string,
    username: string,
    role: 'researcher' | 'sales',
    projectIds: number[],
  ) {
    const res = await admin('post', '/users', {
      name,
      username,
      password: 'Disposable-member-pass-2026',
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (projectIds.length) {
      await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
    }
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password: 'Disposable-member-pass-2026' });
    assert.equal(login.status, 200, login.text);
    return { id, req: makeReq(agent, login.body.csrf_token) };
  }

  const ownerBda = await addUser('BDA Owner', 'bda-owner', 'researcher', [project.id]);
  const otherBda = await addUser('BDA Other', 'bda-other', 'researcher', [project.id]);
  const salesAssigned = await addUser('Sales Member', 'sales-member', 'sales', [project.id]);
  const salesOutsider = await addUser('Sales Outsider', 'sales-outsider', 'sales', []);

  // Company name with special ICS characters (comma, semicolon, backslash)
  const leadRes = await admin('post', `/projects/${project.id}/leads`, {
    name: 'Helios; Robotics, Inc.\\West',
    website: 'https://helios.example.com',
    contact_name: 'Private Person',
    contact_email: 'secret@helios.example.com',
    contact_phone: '+971509998877',
  });
  assert.equal(leadRes.status, 201, leadRes.text);
  const lead = leadRes.body as Lead;
  const stamp = new Date(nowMs).toISOString();
  instance.db
    .prepare("UPDATE leads SET assigned_to=?, assigned_at=?, status='QUALIFIED', score=90 WHERE id=?")
    .run(ownerBda.id, stamp, lead.id);
  instance.db
    .prepare(
      "INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason) VALUES (?, ?, 'NEW', 'REPLIED', 1, 'Manager Cal', ?, 'person', '')",
    )
    .run(project.id, lead.id, stamp);

  const handoff = await ownerBda.req('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
    note: 'Interested in demo call next week.',
    from_stage: 'REPLIED',
    from: null,
    to: salesAssigned.id,
  });
  assert.equal(handoff.status, 201, handoff.text);

  return {
    ...instance,
    host,
    project,
    lead,
    admin,
    ownerBda,
    otherBda,
    salesAssigned,
    salesOutsider,
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('invite.ics returns valid iCalendar with escaped text, UTC times, no PII, enforces roles, View as 403, and archived project behaviour', async () => {
  const f = await createFixture();
  try {
    const booked = await f.salesAssigned.req(
      'post',
      `/projects/${f.project.id}/leads/${f.lead.id}/sales/calls`,
      {
        scheduled_at: '2026-12-15T10:00:00+04:00',
        channel: 'VIDEO',
      },
    );
    assert.equal(booked.status, 201, booked.text);
    const callId = booked.body.open_call.id as number;
    const url = `/projects/${f.project.id}/sales/calls/${callId}/invite.ics`;

    // Initial call has replaces_call_id = NULL
    const row = f.db
      .prepare('SELECT replaces_call_id FROM sales_calls WHERE id=?')
      .get(callId) as { replaces_call_id: number | null };
    assert.equal(row.replaces_call_id, null);

    // Assigned Sales -> 200
    const salesRes = await f.salesAssigned.req('get', url);
    assert.equal(salesRes.status, 200, salesRes.text);
    assert.match(salesRes.headers['content-type'] || '', /text\/calendar/i);
    assert.match(salesRes.headers['content-disposition'] || '', /\.ics/i);

    const raw = salesRes.text;
    assert.ok(raw.includes('\r\n'));
    const unfolded = unfoldIcs(raw);
    assert.ok(unfolded.includes('BEGIN:VCALENDAR'));
    assert.ok(unfolded.includes('VERSION:2.0'));
    assert.ok(unfolded.includes('BEGIN:VEVENT'));
    assert.ok(unfolded.includes('END:VEVENT'));
    assert.ok(unfolded.includes('END:VCALENDAR'));
    assert.ok(unfolded.includes('DTSTART:20261215T060000Z'));
    assert.ok(unfolded.includes('DTEND:20261215T063000Z'), 'default duration must be 30 minutes');
    assert.ok(
      unfolded.includes('SUMMARY:Call with Helios\\; Robotics\\, Inc.\\\\West'),
      'SUMMARY must escape semicolons, commas and backslashes',
    );
    assert.ok(
      unfolded.includes(`https://${f.host}/#projects/${f.project.id}/leads/${f.lead.id}`),
    );
    assert.ok(unfolded.includes('SEQUENCE:0'));

    assert.ok(!raw.includes('secret@helios.example.com'));
    assert.ok(!raw.includes('+971509998877'));
    assert.ok(!raw.includes('Private Person'));

    f.db.prepare('UPDATE leads SET name = contact_name WHERE project_id = ? AND id = ?')
      .run(f.project.id, f.lead.id);
    const masked = unfoldIcs((await f.salesAssigned.req('get', url)).text);
    assert.ok(masked.includes('SUMMARY:Call with Company'));
    assert.ok(masked.includes('call with Company.'));
    assert.ok(!masked.includes('Private Person'));

    // Access checks: Manager 200, owner BDA 200, other BDA 403, unassigned Sales 404
    assert.equal((await f.admin('get', url)).status, 200);
    assert.equal((await f.ownerBda.req('get', url)).status, 200);
    assert.equal((await f.otherBda.req('get', url)).status, 403);
    assert.equal((await f.salesOutsider.req('get', url)).status, 404);

    // View as -> 403 even though GET
    assert.equal((await f.admin('post', '/admin/view-as', { account_id: f.salesAssigned.id })).status, 200);
    assert.equal((await f.admin('get', url)).status, 403);
    assert.equal((await f.admin('delete', '/admin/view-as')).status, 200);

    // Archived project: GET invite.ics returns 409 for authorized member, 404 for outsider; booking a move returns 409
    assert.equal((await f.admin('post', `/projects/${f.project.id}/archive`, {})).status, 200);
    assert.equal((await f.salesAssigned.req('get', url)).status, 409);
    assert.equal((await f.salesOutsider.req('get', url)).status, 404);
    assert.equal(
      (
        await f.salesAssigned.req('post', `/projects/${f.project.id}/leads/${f.lead.id}/sales/calls`, {
          scheduled_at: '2026-12-16T10:00:00+04:00',
          channel: 'VIDEO',
        })
      ).status,
      409,
    );
  } finally {
    f.dispose();
  }
});

test('moved call links via replaces_call_id keeping UID and raising SEQUENCE; new call after No answer gets a NEW UID', async () => {
  const f = await createFixture();
  try {
    // 1. Initial booking
    const first = await f.salesAssigned.req(
      'post',
      `/projects/${f.project.id}/leads/${f.lead.id}/sales/calls`,
      {
        scheduled_at: '2026-12-15T10:00:00+04:00',
        channel: 'PHONE',
      },
    );
    assert.equal(first.status, 201, first.text);
    const call1Id = first.body.open_call.id as number;
    const ics1 = unfoldIcs(
      (await f.salesAssigned.req('get', `/projects/${f.project.id}/sales/calls/${call1Id}/invite.ics`))
        .text,
    );
    const uid1 = /^UID:(.+)$/m.exec(ics1)?.[1];
    assert.ok(uid1);
    assert.equal(Number(/^SEQUENCE:(\d+)$/m.exec(ics1)?.[1]), 0);

    // 2. Move call -> replaces_call_id = call1Id, same UID, SEQUENCE:1
    const moved = await f.salesAssigned.req(
      'post',
      `/projects/${f.project.id}/leads/${f.lead.id}/sales/calls`,
      {
        replaces_call_id: call1Id,
        scheduled_at: '2026-12-16T14:00:00+04:00',
        channel: 'VIDEO',
      },
    );
    assert.equal(moved.status, 201, moved.text);
    const call2Id = moved.body.open_call.id as number;
    assert.equal(
      (f.db.prepare('SELECT replaces_call_id FROM sales_calls WHERE id=?').get(call2Id) as { replaces_call_id: number | null }).replaces_call_id,
      call1Id,
    );

    const ics2 = unfoldIcs(
      (await f.salesAssigned.req('get', `/projects/${f.project.id}/sales/calls/${call2Id}/invite.ics`))
        .text,
    );
    assert.equal(/^UID:(.+)$/m.exec(ics2)?.[1], uid1);
    assert.equal(Number(/^SEQUENCE:(\d+)$/m.exec(ics2)?.[1]), 1);

    // 3. Move a second time -> replaces_call_id = call2Id, same UID, SEQUENCE:2
    const movedAgain = await f.salesAssigned.req(
      'post',
      `/projects/${f.project.id}/leads/${f.lead.id}/sales/calls`,
      {
        replaces_call_id: call2Id,
        scheduled_at: '2026-12-17T11:00:00+04:00',
        channel: 'VIDEO',
      },
    );
    assert.equal(movedAgain.status, 201, movedAgain.text);
    const call3Id = movedAgain.body.open_call.id as number;
    assert.equal(
      (f.db.prepare('SELECT replaces_call_id FROM sales_calls WHERE id=?').get(call3Id) as { replaces_call_id: number | null }).replaces_call_id,
      call2Id,
    );

    const ics3 = unfoldIcs(
      (await f.salesAssigned.req('get', `/projects/${f.project.id}/sales/calls/${call3Id}/invite.ics`))
        .text,
    );
    assert.equal(/^UID:(.+)$/m.exec(ics3)?.[1], uid1);
    assert.equal(Number(/^SEQUENCE:(\d+)$/m.exec(ics3)?.[1]), 2);

    // 4. Record "No answer" with a next slot -> NEW appointment (replaces_call_id = NULL, NEW UID, SEQUENCE:0)
    const noAnswer = await f.salesAssigned.req(
      'post',
      `/projects/${f.project.id}/leads/${f.lead.id}/sales/calls/${call3Id}/result`,
      {
        result: 'NO_ANSWER',
        notes: 'No one picked up.',
        next_slot: '2026-12-18T11:00:00+04:00',
      },
    );
    assert.equal(noAnswer.status, 200, noAnswer.text);
    const call4Id = noAnswer.body.open_call.id as number;
    assert.notEqual(call4Id, call3Id);
    assert.equal(
      (f.db.prepare('SELECT replaces_call_id FROM sales_calls WHERE id=?').get(call4Id) as { replaces_call_id: number | null }).replaces_call_id,
      null,
      'a new call after No answer must have replaces_call_id = NULL',
    );

    const ics4 = unfoldIcs(
      (await f.salesAssigned.req('get', `/projects/${f.project.id}/sales/calls/${call4Id}/invite.ics`))
        .text,
    );
    const uid4 = /^UID:(.+)$/m.exec(ics4)?.[1];
    assert.ok(uid4);
    assert.notEqual(uid4, uid1, 'a new call after No answer must get a new UID');
    assert.equal(Number(/^SEQUENCE:(\d+)$/m.exec(ics4)?.[1]), 0);
  } finally {
    f.dispose();
  }
});
