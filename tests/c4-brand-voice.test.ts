import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { enforceVoiceKitOnEmail } from '../shared/brand-voice';
import type { Generate } from '../server/ai';

const ORIGIN = 'https://c4-voice.example.com';
const HOST = 'c4-voice.example.com';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

test('pure voice kit enforcement strips banned phrases without breaking HTML and flags unverified numbers', () => {
  const res = enforceVoiceKitOnEmail({
    subject: 'Revolutionary synergy for 99% growth',
    html: '<p>We offer <a href="https://example.org/synergy-99">case study</a> with game-changing 42% lift and 14 days onboarding.</p>',
    kit: {
      tone_rules: ['Write plain short sentences.'],
      proof_points: [
        {
          claim: 'Average onboarding takes 14 days for manufacturing teams.',
          source_note: '2026 client log',
        },
      ],
      banned_phrases: ['synergy', 'game-changing', 'revolutionary'],
    },
    verifiedFacts: ['Company has 250 employees in Germany.'],
  });

  assert.ok(!res.subject.toLowerCase().includes('revolutionary'));
  assert.ok(!res.subject.toLowerCase().includes('synergy'));
  assert.ok(!res.html.includes('game-changing'));
  // Link URL stays intact even though it contains 'synergy-99'.
  assert.ok(res.html.includes('https://example.org/synergy-99'));
  assert.deepEqual(res.flags.removed_banned_phrases.sort(), [
    'game-changing',
    'revolutionary',
    'synergy',
  ]);
  // 14 is in proof_points -> allowed. 99% and 42% are NOT in kit or verified facts -> flagged!
  assert.ok(!res.flags.flagged_numbers.includes('14'));
  assert.ok(res.flags.flagged_numbers.includes('99%'));
  assert.ok(res.flags.flagged_numbers.includes('42%'));
});

test('5 and 15 · voice kit authorization and all five drafting paths', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-voice-'));
  const capturedPayloads: Array<{ system: string; input: Record<string, unknown> }> = [];
  const fakeAi: Generate = async (_cfg, system, input) => {
    capturedPayloads.push({ system, input: input as Record<string, unknown> });
    if (system.includes('design concise, credible B2B outreach email funnels')) {
      return {
        name: 'Voice Kit Sequence',
        audience: 'Pump makers',
        notes: 'Uses proof kit',
        steps: [
          {
            delay_days: 0,
            send_time: '09:00',
            subject: 'Synergy ideas for {{company}}',
            html: '<p>Hello {{company}}, we cut lead times by 30% and deliver 88% ROI in 2 weeks.</p>',
          },
        ],
      };
    }
    if (system.includes('draft concise, natural plain-text replies')) {
      return {
        reply: 'Thanks! With game-changing synergy we deliver 30% savings and 77x faster results.',
        notes: 'Direct reply',
      };
    }
    return {
      subject: 'Game-changing idea for {{company}}',
      html: '<p>Hi {{contact_first_name|there}}, our team saw 180 staff at {{company}}. We delivered 30% faster launches and 55% lower costs.</p>',
      notes: 'Drafted with kit',
    };
  };

  const instance = createApp({
    dataDir: dir,
    origin: ORIGIN,
    runJobs: false,
    generate: fakeAi,
  });

  try {
    const adminAgent = request.agent(instance.app);
    const setup = await adminAgent
      .post('/api/auth/setup')
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .send({ name: 'Manager', username: 'mgr', password: 'StrongPassword!1234' });
    assert.equal(setup.status, 201);
    const admin = makeCaller(adminAgent, setup.body.csrf_token);

    // Configure fake AI key so getAiConfig passes.
    instance.db
      .prepare(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('provider','openai_compatible'),('model','fake-model'),('api_key',?)",
      )
      .run(instance.secrets.encrypt('sk-fake-test-key-12345'));

    const p = (await admin('post', '/projects', { name: 'Voice Project' })).body;
    const bdaRes = await admin('post', '/users', {
      name: 'BDA Voice',
      username: 'bdavoice',
      password: 'StrongPassword!1234',
      role: 'researcher',
    });
    const bdaId = bdaRes.body.id as number;
    await admin('put', `/users/${bdaId}/projects`, { project_ids: [p.id] });
    const bdaAgent = request.agent(instance.app);
    const bdaLogin = await bdaAgent
      .post('/api/auth/login')
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'bdavoice', password: 'StrongPassword!1234' });
    const bda = makeCaller(bdaAgent, bdaLogin.body.csrf_token);

    const brands = (await admin('get', '/brands')).body as Array<{ id: number; name: string }>;
    const brand = brands[0];

    // Validation caps: >5 tone rules -> 400, >8 proof points -> 400, proof point without source_note -> 400.
    assert.equal(
      (
        await admin('put', `/brands/${brand.id}/voice-kit`, {
          tone_rules: ['1', '2', '3', '4', '5', '6'],
          proof_points: [],
          banned_phrases: [],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await admin('put', `/brands/${brand.id}/voice-kit`, {
          tone_rules: [],
          proof_points: Array.from({ length: 9 }, (_, i) => ({
            claim: `Proof ${i}`,
            source_note: `Source ${i}`,
          })),
          banned_phrases: [],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await admin('put', `/brands/${brand.id}/voice-kit`, {
          tone_rules: [],
          proof_points: [{ claim: 'Cut costs by 30%', source_note: '' }],
          banned_phrases: [],
        })
      ).status,
      400,
    );

    // BDA cannot save voice kit -> 403.
    assert.equal(
      (
        await bda('put', `/brands/${brand.id}/voice-kit`, {
          tone_rules: ['Plain English'],
          proof_points: [],
          banned_phrases: [],
        })
      ).status,
      403,
    );

    // Manager saves valid voice kit.
    const savedKit = await admin('put', `/brands/${brand.id}/voice-kit`, {
      tone_rules: ['Be direct and plain.', 'Keep paragraphs short.'],
      proof_points: [
        {
          claim: 'Delivered 30% faster launches for EU manufacturers.',
          source_note: 'LOCAL_SENTINEL secret@internal.example',
        },
      ],
      banned_phrases: ['game-changing', 'synergy'],
    });
    assert.equal(savedKit.status, 200, savedKit.text);
    assert.equal(savedKit.body.tone_rules.length, 2);
    assert.equal(savedKit.body.proof_points.length, 1);

    // View as cannot edit voice kit -> 403.
    await admin('post', '/admin/view-as', { account_id: bdaId });
    assert.equal(
      (
        await admin('put', `/brands/${brand.id}/voice-kit`, {
          tone_rules: [],
          proof_points: [],
          banned_phrases: [],
        })
      ).status,
      403,
    );
    await admin('delete', '/admin/view-as');

    // Create qualified lead with verified employee_count = 180 and assigned to brand.
    const lead = (
      await admin('post', `/projects/${p.id}/leads`, {
        name: 'Nordic Valves',
        country: 'Germany',
        employee_count: '180',
        contact_name: 'Lars Holm',
        contact_role: 'ROLE_SENTINEL',
        notes: 'NOTES_SENTINEL',
        contact_email: 'lars@nordic.example',
      })
    ).body;
    instance.db.prepare('UPDATE leads SET brand_id=? WHERE id=?').run(brand.id, lead.id);
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'NEW','QUALIFIED',NULL,'Test','2026-12-01T00:00:00.000Z','person','')`,
      )
      .run(p.id, lead.id);

    // 1) draft-ai path
    const draftRes = await admin('post', `/projects/${p.id}/leads/${lead.id}/email/draft-ai`, {
      angle: 'intro',
    });
    assert.equal(draftRes.status, 200, draftRes.text);
    assert.ok(!draftRes.body.subject.toLowerCase().includes('game-changing'));
    assert.deepEqual(draftRes.body.voice_flags.removed_banned_phrases, ['game-changing']);
    // 180 is in lead.employee_count, 30% is in proof_points; 55% is NOT verified -> flagged!
    assert.ok(!draftRes.body.voice_flags.flagged_numbers.includes('180'));
    assert.ok(!draftRes.body.voice_flags.flagged_numbers.includes('30%'));
    assert.ok(draftRes.body.voice_flags.flagged_numbers.includes('55%'));
    assert.ok(capturedPayloads.at(-1)!.input.brand_voice_kit);

    // 2) improve path
    const improveRes = await admin('post', `/projects/${p.id}/leads/${lead.id}/email/improve`, {
      subject: 'Hello',
      html: '<p>Initial draft for Lars <strong>Holm</strong> at private@other.example or +49 170 1234567.</p>',
    });
    assert.equal(improveRes.status, 200, improveRes.text);
    assert.ok(!improveRes.body.subject.toLowerCase().includes('game-changing'));
    assert.ok(improveRes.body.voice_flags.flagged_numbers.includes('55%'));

    // 3) batch draft-ai path
    const batchRes = await admin('post', `/projects/${p.id}/email/draft-ai/batch`, {
      lead_ids: [lead.id],
      angle: 'intro',
      overwrite_existing: true,
    });
    assert.equal(batchRes.status, 200, batchRes.text);
    assert.equal(batchRes.body.drafts[0].status, 'generated');
    assert.ok(!batchRes.body.drafts[0].subject.toLowerCase().includes('game-changing'));
    assert.ok(batchRes.body.drafts[0].voice_flags.flagged_numbers.includes('55%'));

    const reopened = await admin('get', `/projects/${p.id}/leads/${lead.id}/email/draft`).expect(
      200,
    );
    await t.test('15 · batch warnings survive reopening', () => {
      assert.deepEqual(reopened.body.saved.voice_flags, batchRes.body.drafts[0].voice_flags);
    });
    // 4) sequence drafting in funnels/generate
    const genRes = await admin('post', `/projects/${p.id}/funnels/generate`, {
      brand_id: brand.id,
      step_count: 1,
      include_ab_test: false,
    });
    assert.equal(genRes.status, 200, genRes.text);
    assert.ok(!genRes.body.steps[0].subject.toLowerCase().includes('synergy'));
    assert.ok(genRes.body.voice_flags.removed_banned_phrases.includes('synergy'));
    assert.ok(genRes.body.voice_flags.flagged_numbers.includes('88%'));
    assert.ok(!genRes.body.voice_flags.flagged_numbers.includes('30%'));

    // 5) reply suggestions in mailbox suggest-reply
    const incId = Number(
      instance.db
        .prepare(
          `INSERT INTO incoming_messages
            (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,
             from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
           VALUES (?,'acc','1',1,'<in1@nordic.example>','[]','lars@nordic.example','Lars','out@example.com',
                   'Re: Nordic Valves','Tell me more about your service.','2026-12-02T10:00:00.000Z',?,?,'2026-12-02T10:00:00.000Z')`,
        )
        .run(p.id, p.id, lead.id).lastInsertRowid,
    );
    const replyRes = await admin(
      'post',
      `/projects/${p.id}/leads/${lead.id}/incoming/${incId}/suggest-reply`,
    );
    assert.equal(replyRes.status, 200, replyRes.text);
    assert.ok(!replyRes.body.reply.toLowerCase().includes('synergy'));
    assert.ok(!replyRes.body.reply.toLowerCase().includes('game-changing'));
    assert.ok(replyRes.body.voice_flags.removed_banned_phrases.includes('synergy'));
    assert.ok(replyRes.body.voice_flags.removed_banned_phrases.includes('game-changing'));
    assert.ok(replyRes.body.voice_flags.flagged_numbers.includes('77x'));
    assert.ok(!replyRes.body.voice_flags.flagged_numbers.includes('30%'));

    // Verify no contact PII was sent to AI in any of the 5 calls.
    await t.test('5 · all five provider payloads exclude private details', () => {
      assert.equal(capturedPayloads.length, 5);
      for (const call of capturedPayloads) {
        const dumped = JSON.stringify(call.input);
        assert.doesNotMatch(
          dumped,
          /source_note|LOCAL_SENTINEL|ROLE_SENTINEL|NOTES_SENTINEL|private@other|1234567/,
        );
        assert.ok(!dumped.includes('lars@nordic.example'), 'contact email leaked to AI');
        assert.ok(!dumped.includes('Lars Holm'), 'contact name leaked to AI');
      }
    });
  } finally {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('11 · voice checks span inline markup without damaging links', () => {
  const result = enforceVoiceKitOnEmail({
    verifiedFacts: [],
    subject: 'Game changer',
    html: '<p>A game <b>chan</b>ger with <a href="https://example.org/info">details</a></p>',
    kit: { tone_rules: [], proof_points: [], banned_phrases: ['game changer'] },
  });
  assert.equal(result.subject, '');
  assert.doesNotMatch(result.html, /game|chan/);
  assert.match(result.html, /https:\/\/example.org\/info/);
});
