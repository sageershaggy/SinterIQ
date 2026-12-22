import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { saveAiPriceTable } from '../server/ai-cost';
import type { ConverseRequest } from '../server/assistant/converse';
import { configKey, saveAssistantSettings } from '../server/assistant/settings';
import { hash } from '../server/database';
import { roles } from '../shared/roles';

export const at = '2026-12-21T10:00:00.000Z';
const base = '/api/projects/1/assistant';
const config = {
  provider: 'openai_compatible',
  preset: 'openrouter',
  model: 'test',
  base_url: 'https://example.org/v1',
  api_key: 'fake',
  source: 'environment',
} as const;

export function call(name: string, args: object = {}) {
  return { name, arguments: JSON.stringify(args) };
}

// Script the model only. Session checks, skill selection, dispatch, cards and audit use the app.
export function toolFixture(
  t: TestContext,
  generate?: Parameters<typeof createApp>[0]['generate'],
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-tools-'));
  const previous = process.env.ASSISTANT_TOOLS;
  delete process.env.ASSISTANT_TOOLS;
  process.env.IMT_ASSISTANT_CHAT = '1';
  process.env.IMT_ASSISTANT_TESTED = configKey(config);
  const inputs: ConverseRequest[] = [];
  const script: { passes: ReturnType<typeof call>[][]; beforeReply?: (pass: number) => void } = {
    passes: [],
  };
  let now = Date.parse(at);
  const sent: string[] = [];
  const { db, app, sendLater } = createApp({
    sendMail: async (_, msg) => {
      msg.beforeSend?.();
      sent.push(msg.subject);
    },
    dataDir,
    generate,
    runJobs: false,
    clock: () => now,
    assistantConfig: () => config,
    converse: async (_, input) => {
      const pass = inputs.length;
      const { onDelta, signal, ...serializable } = input;
      inputs.push(structuredClone(serializable));
      script.beforeReply?.(pass);
      const calls = script.passes[pass] ?? [];
      return {
        content: calls.length ? '' : 'Finished.',
        tool_calls: calls.map((c, i) => ({ ...c, id: 'call-' + pass + '-' + i })),
        usage: null,
      };
    },
  });
  t.after(() => {
    if (previous === undefined) delete process.env.ASSISTANT_TOOLS;
    else process.env.ASSISTANT_TOOLS = previous;
    delete process.env.IMT_ASSISTANT_CHAT;
    delete process.env.IMT_ASSISTANT_TESTED;
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  saveAssistantSettings(db, { enabled: true, monthly_tokens: 5000000, revision: 1 }, 'Manager');
  saveAiPriceTable(db, { test: { in_per_m: 1, out_per_m: 2 } });
  for (const [i, role] of [...roles, 'researcher'].entries()) {
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
      VALUES(?,?,?,?,'unused',1,?)`,
    ).run(i + 1, 'user' + i, 'PrivateMate' + i, role, at);
    db.prepare(
      "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,'csrf',?)",
    ).run(hash(String(i + 1).repeat(64)), i + 1, Date.now() + 300000);
  }
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'Here','${at}','${at}'),(2,'Other','${at}','${at}');
    INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES
      (1,2,'Manager','${at}'),(1,3,'Manager','${at}');
    INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members;
    INSERT INTO leads(id,project_id,name,name_key,assigned_to,created_at,updated_at) VALUES
      (1,1,'Acme Pumps Ltd','acme',2,'${at}','${at}'),(2,1,'Valves Ltd','valves',2,'${at}','${at}'),
      (3,1,'Filters Ltd','filters',NULL,'${at}','${at}'),(4,1,'Plastics Ltd','plastics',2,'${at}','${at}'),
      (5,2,'PrivateOther','other',NULL,'${at}','${at}');
    UPDATE leads SET contact_email='buyer@example.org',contact_name='PrivateBuyer',industry='Pumps',
      website='https://acme.example',website_key='acme.example',city='Paris' WHERE project_id=1 AND id=1;
    INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
      VALUES(1,1,'NEW','REPLIED','Manager','${at}'),(1,2,'NEW','QUALIFIED','Manager','${at}'),
      (1,4,'NEW','NOT_A_FIT','Manager','${at}');
    INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at,owner_id)
      VALUES(1,1,'PrivateHandoff','NOTE','Manager','${at}',3);
  `);
  const headers = (id: number) => ({
    Cookie: 'innovista_session=' + String(id).repeat(64),
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': 'csrf',
  });
  function send(text: string, passes: typeof script.passes, user = 1, company: number | null = 1) {
    inputs.length = 0;
    script.passes = passes;
    return request(app)
      .post(base + '/messages')
      .set(headers(user))
      .send({
        text,
        thread_id: null,
        context: { view: 'leads', company_id: company },
        tz: 'UTC',
      });
  }
  const settle = (id: string, user: number, verb = 'confirm') =>
    request(app)
      .post(base + '/actions/' + id + '/' + verb)
      .set(headers(user))
      .send({});
  const results = () =>
    inputs
      .at(-1)!
      .messages.filter((m) => m.role === 'tool')
      .map((m) => JSON.parse(m.content));
  return {
    db,
    app,
    sent,
    sendLater,
    advance: (ms: number) => {
      now += ms;
    },
    inputs,
    script,
    send,
    results,
    settle,
    headers,
  };
}
