import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { byTool } from '../server/assistant/catalogue';
import { pickSkill } from '../server/assistant/skills';
import { runTool, type ToolContext } from '../server/assistant/tools';
import { areas } from '../server/assistant/tools/areas';
import { hash } from '../server/database';
import { getProject } from '../server/lead-query';
import { roles } from '../shared/roles';
import type { TaskItem } from '../shared/tasks';
import type { CallQueueRow } from '../shared/calls';
import type { Campaign } from '../shared/campaigns';
import type { Funnel } from '../shared/funnels';
import type { TeamActivityRow } from '../shared/team-activity';

const at = '2026-12-21T10:00:00.000Z';
const clock = () => Date.parse(at);
const base = '/api/projects/1';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-area-reads-'));
  const { db, app } = createApp({ dataDir: dir, runJobs: false, clock });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const users = roles.map((role, i) => {
    const id = i + 1;
    const name = 'PrivateMate' + id;
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
      VALUES(?,?,?,?,'unused',1,?)`,
    ).run(id, role, name, role, at);
    db.prepare(
      'INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,?,?)',
    ).run(hash(String(id).repeat(64)), id, 'csrf', Date.now() + 300000);
    return { id, username: role, name, role };
  });
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES
      (1,'First','${at}','${at}'),(2,'Other','${at}','${at}');
    INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES
      (1,2,'PrivateMate1','${at}'),(1,3,'PrivateMate1','${at}');
    INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members;
    INSERT INTO leads(id,project_id,name,name_key,assigned_to,contact_name,contact_email,created_at,updated_at)
    VALUES (1,1,'Private Contact','one',2,'Private Contact','private@example.com','${at}','${at}'),
           (2,1,'Pumps','two',1,'','','${at}','${at}'),
           (3,2,'PrivateOther','other',2,'','','${at}','${at}');
    INSERT INTO tasks(project_id,lead_id,owner_id,title,due_at,done_at,created_by_id,created_by,created_at,updated_at)
    VALUES (1,1,2,'Private title','2026-12-21T06:00:00.000Z',NULL,1,'Private','${at}','${at}'),
           (1,1,1,'Private title',NULL,NULL,1,'Private','${at}','${at}'),
           (1,NULL,3,'Private title','2026-12-24T10:00:00.000Z',NULL,1,'Private','${at}','${at}'),
           (1,NULL,2,'Private title',NULL,'${at}',1,'Private','${at}','${at}'),
           (2,3,2,'Private title',NULL,NULL,1,'Private','${at}','${at}');
    INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at)
    VALUES (1,1,'NO_ANSWER','Private notes','PrivateMate2','${at}'),
           (1,2,'CONNECTED','Private notes','PrivateMate1','${at}'),
           (2,3,'CALLBACK','Private notes','PrivateMate2','${at}');
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,reason)
    VALUES(1,1,'NEW','ASSIGNED','PrivateMate1','${at}','Private reason');
    INSERT INTO lead_comments(project_id,lead_id,author_id,author,body,created_at)
    VALUES(1,1,1,'PrivateMate1','Private comment','${at}'),(1,2,1,'PrivateMate1','Private other','${at}');
    INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at)
    VALUES(1,1,'private@example.com','Private subject','Private message','SENT','PrivateMate2','${at}');
    INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,
      from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at,reply_category)
    SELECT 'box','v',id,'message'||id,'[]','private@example.com','Private sender','to@example.com',
      'Private subject','Private body','${at}',project_id,id,'${at}',CASE WHEN id=2 THEN 'INTERESTED' ELSE '' END
    FROM leads;
    INSERT INTO campaigns(project_id,name,channel,brand_id,service,lane,consent_text,token_hash,
      token_enc,created_by_id,created_by,created_at,updated_at)
    SELECT id,CASE WHEN id=1 THEN 'Winter' ELSE 'PrivateOther' END,'web',1,'Private service','lane',
      'Private consent','hash'||id,'Private token',1,'PrivateMate1','${at}','${at}' FROM projects;
    UPDATE leads SET campaign_id=1 WHERE project_id=1 AND id=1;
    INSERT INTO funnels(id,project_id,name,audience,steps_json,created_at,created_by)
    SELECT id,id,CASE WHEN id=1 THEN 'Welcome' ELSE 'PrivateOther' END,'Private audience',
      '[{"subject":"Private subject","body":"Private message"}]','${at}','PrivateMate1' FROM projects;
    INSERT INTO funnel_enrollments(project_id,funnel_id,lead_id,recipient,lead_revision,training_version,
      account_id,created_by,next_send_at,created_at,updated_at)
    VALUES(1,1,1,'private@example.com',1,1,2,'PrivateMate2',0,'${at}','${at}');
  `);
  return { db, app, users };
}

const cases = [
  ['tasks', 'my_tasks', '/my-tasks?tz=UTC', 'visibleTasks'],
  ['tasks', 'company_tasks', '/leads/1/tasks?tz=UTC', 'companyTasks'],
  ['calls', 'list_calls', '/calls', 'visibleCalls'],
  ['campaigns', 'list_campaigns', '/campaigns', 'listProjectCampaigns'],
  ['sequences', 'list_sequences', '/funnels', 'listProjectFunnels'],
  ['inbox', 'inbox_summary', '/inbox?filter=all', 'inboxPage'],
  ['team', 'team_workload', '/api/admin/team-activity?project_id=1&tz=UTC', 'teamActivity'],
  ['activity', 'company_activity', '/leads/1', 'companyActivityRows'],
];

test('read areas share the HTTP row queries and return only the allowed fields', async (t) => {
  const { db, app, users } = fixture(t);
  const project = getProject(db, 1);
  for (const [name, action, route, reader] of cases) {
    await t.test(action, async (t) => {
      const area = areas.find((a) => a.name === name)!;
      const coverage = byTool(name);
      assert.ok(coverage.length);
      for (const entry of coverage) assert.deepEqual(area.actions[action].roles, entry.roles);
      // Trace actual query preparation on both paths, including reads with narrower SELECT lists.
      const prepare = db.prepare.bind(db);
      let sharedRead = false;
      t.mock.method(db, 'prepare', (sql: string) => {
        if (!sharedRead && new Error().stack?.includes(reader + ' (')) sharedRead = true;
        return prepare(sql);
      });
      for (const user of users) {
        const allowed = coverage[0].roles.includes(user.role);
        sharedRead = false;
        const { body } = await request(app)
          .get(route.startsWith('/api/') ? route : base + route)
          .set('Cookie', 'innovista_session=' + String(user.id).repeat(64))
          .set('X-Requested-With', 'Innovista')
          .expect(allowed ? 200 : 403);
        assert.equal(sharedRead, allowed, user.role + ' HTTP ' + reader);
        sharedRead = false;
        const ctx: ToolContext = {
          db,
          project,
          user,
          companyId: 1,
          text: '',
          clock,
          tz: 'UTC',
          ownerLabels: new Map([[2, 'Person 9']]),
        };
        const skill = pickSkill('leads', 1, user.role);
        const run = (args: object) => runTool(ctx, skill, name, JSON.stringify({ action, args }));
        const before = db.prepare('SELECT total_changes()').pluck().get();
        const output = run(name === 'inbox' ? { filter: 'all' } : {});
        assert.equal(db.prepare('SELECT total_changes()').pluck().get(), before);
        // Sales "my calls" reads Sales bookings, not the BDA Calls queue (tested in my-queues).
        const salesCalls = name === 'calls' && user.role === 'sales';
        assert.equal(sharedRead, allowed && !salesCalls, user.role + ' tool ' + reader);
        assert.doesNotMatch(JSON.stringify(output), /private|@|snippet|subject|title|notes|body/i);
        assert.equal(output.plan, undefined);
        const data = JSON.parse(output.content);
        // Only a Manager creates campaigns, so only a Manager sees the lanes to choose from.
        if (name === 'campaigns' && allowed)
          assert.equal(Array.isArray(data.workspace_lanes), user.role === 'admin', user.role);
        if (!allowed) {
          assert.deepEqual(data, { error: 'Tool not allowed.' });
          assert.deepEqual(output.links, []);
          continue;
        }
        assert.equal(data.error, undefined);
        assert.ok(JSON.parse(run({ owner_id: 1 }).content).error);
        const ids = output.links.map((link) => {
          assert.equal(link.company_created_at, at);
          assert.equal(link.view, 'leads');
          return link.company_id;
        });
        if (name === 'tasks') {
          const rows: TaskItem[] = action === 'my_tasks' ? body.tasks : body;
          if (action === 'my_tasks') {
            assert.deepEqual(data.counts, body.counts);
            assert.ok(rows.every((row) => row.owner_id === user.id));
          } else assert.equal(rows.length, 2);
          assert.ok(data.tasks.every((task: { ref: string }) => /^task-/.test(task.ref)));
          assert.deepEqual(
            data.tasks.map(({ ref: _ref, ...task }: { ref: string }) => task),
            rows.map((r) => ({
              status: r.done_at ? 'done' : 'open',
              due_at: r.due_at,
              company_id: r.lead_id,
            })),
          );
          assert.deepEqual(ids, [...new Set(rows.map((r) => r.lead_id).filter(Boolean))]);
        } else if (salesCalls) {
          assert.equal(
            data.queue ?? data.summary?.queue,
            'Your booked Sales calls',
            JSON.stringify(data),
          );
        } else if (name === 'calls') {
          assert.deepEqual(
            ids,
            body.rows.map((r: CallQueueRow) => r.lead_id),
          );
          assert.deepEqual(
            data.calls,
            body.rows.map((r: CallQueueRow) => ({
              company_id: r.lead_id,
              name: r.lead_id === 1 ? "Person's record #1" : r.name,
              outcome: r.call_status,
              called_at: r.last_call_at,
              next_action_at: r.next_action_at,
              scheduled_at: null,
            })),
          );
          if (user.role !== 'admin') assert.ok(!ids.includes(2));
        } else if (name === 'campaigns') {
          assert.deepEqual(
            data.campaigns,
            body.campaigns.map((r: Campaign) => ({
              id: r.id,
              name: r.name,
              status: r.status,
              leads: r.leads,
              qualified: r.qualified,
              interested: r.interested,
            })),
          );
        } else if (name === 'sequences') {
          assert.deepEqual(
            data.sequences,
            body.funnels.map((r: Funnel) => ({
              id: r.id,
              name: r.name,
              status: r.status,
              enrolled_count: r.enrolled_count,
              queued_count: r.queued_count,
              converted_count: r.converted_count,
            })),
          );
        } else if (name === 'inbox') {
          assert.deepEqual(data.counts, body.counts);
          assert.deepEqual(
            ids,
            body.items.map((r: { lead_id: number }) => r.lead_id),
          );
          assert.deepEqual(data.company_ids, ids);
          assert.equal(data.total, user.role === 'admin' ? 2 : 1);
          if (user.role === 'researcher') assert.deepEqual(ids, [1]);
        } else if (name === 'team') {
          assert.deepEqual(
            data.people,
            body.map((r: TeamActivityRow) => ({
              owner: r.account_id === 1 ? 'you' : r.account_id === 2 ? 'Person 9' : 'Person 2',
              owned: r.owned,
              checked: r.checked,
              calls: r.calls,
              emails_sent: r.emails_sent,
              given_to_sales: r.given_to_sales,
            })),
          );
        } else {
          assert.deepEqual(ids, [1]);
          assert.equal(data.name, "Person's record #1");
          assert.deepEqual(data.events, [
            ...body.calls.map(() => ({ type: 'call', at })),
            ...body.stage_changes.map(() => ({ type: 'stage_change', at })),
            ...body.comments.map(() => ({ type: 'comment', at })),
            ...body.emails.map(() => ({ type: 'email', at })),
            ...body.campaigns.map(() => ({ type: 'sequence', at })),
          ]);
        }
        if (action === 'company_tasks' || name === 'activity')
          assert.ok(JSON.parse(run({ company_id: 3 }).content).error);
      }
    });
  }
});

test('stale contexts cannot read after membership removal or project archive', (t) => {
  const { db, users } = fixture(t);
  const project = getProject(db, 1);
  db.exec('DELETE FROM project_members WHERE project_id=1 AND account_id=2');
  for (const user of [users[1], users[0]]) {
    if (user.role === 'admin') db.exec("UPDATE projects SET archived_at='archived' WHERE id=1");
    for (const [area, action] of cases) {
      const result = runTool(
        { db, project, user, companyId: 1, text: '', tz: 'UTC', clock },
        pickSkill('leads', 1, user.role),
        area,
        JSON.stringify({ action }),
      );
      assert.ok(JSON.parse(result.content).error);
      assert.deepEqual(result.links, []);
    }
  }
});
