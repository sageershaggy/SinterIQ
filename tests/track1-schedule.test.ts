import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { countryTimezoneOffsetHours, scheduleNextSend } from '../shared/schedule';
import type { Funnel, FunnelStep } from '../shared/funnels';
import type { Project } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

test('countryTimezoneOffsetHours maps common B2B countries and returns null for unknown', () => {
  assert.equal(countryTimezoneOffsetHours('UAE'), 4);
  assert.equal(countryTimezoneOffsetHours('United Arab Emirates'), 4);
  assert.equal(countryTimezoneOffsetHours('United States'), -5);
  assert.equal(countryTimezoneOffsetHours('US'), -5);
  assert.equal(countryTimezoneOffsetHours('Germany'), 1);
  assert.equal(countryTimezoneOffsetHours('UK'), 0);
  assert.equal(countryTimezoneOffsetHours('India'), 5.5);
  assert.equal(countryTimezoneOffsetHours('Singapore'), 8);
  assert.equal(countryTimezoneOffsetHours('Australia'), 10);
  assert.equal(countryTimezoneOffsetHours(''), null);
  assert.equal(countryTimezoneOffsetHours('Atlantis'), null);
  assert.equal(countryTimezoneOffsetHours('constructor'), null);
  assert.equal(countryTimezoneOffsetHours('toString'), null);
});

test('scheduleNextSend skips weekends when enabled and preserves them when disabled', () => {
  // Saturday 2026-12-12 10:00Z in UK (UTC+0)
  const sat = Date.UTC(2026, 11, 12, 10, 0, 0);
  const rolledSat = scheduleNextSend(sat, 0, '09:30', { skipWeekends: true, country: 'UK' });
  assert.equal(new Date(rolledSat).toISOString(), '2026-12-14T09:30:00.000Z');
  assert.ok(rolledSat >= sat);

  // delay_days: 0 on Saturday with empty sendTime rolls to Monday 09:00 and stays >= fromMs
  const rolledSatDefault = scheduleNextSend(sat, 0, '', { skipWeekends: true, country: 'UK' });
  assert.equal(new Date(rolledSatDefault).toISOString(), '2026-12-14T09:00:00.000Z');
  assert.ok(rolledSatDefault >= sat);

  // Sunday 2026-12-13 11:00Z rolls to Monday 09:00Z
  const sun = Date.UTC(2026, 11, 13, 11, 0, 0);
  const rolledSun = scheduleNextSend(sun, 0, '09:00', { skipWeekends: true, country: 'UK' });
  assert.equal(new Date(rolledSun).toISOString(), '2026-12-14T09:00:00.000Z');

  // Friday + 1 day lands on Saturday -> rolls to Monday
  const fri = Date.UTC(2026, 11, 11, 10, 0, 0);
  const rolledFromFri = scheduleNextSend(fri, 1, '10:00', { skipWeekends: true, country: 'UK' });
  assert.equal(new Date(rolledFromFri).toISOString(), '2026-12-14T10:00:00.000Z');

  // With skipWeekends: false, Saturday stays on Saturday
  const keepSat = scheduleNextSend(fri, 1, '10:00', { skipWeekends: false, country: 'UK' });
  assert.equal(new Date(keepSat).toISOString(), '2026-12-12T10:00:00.000Z');
});

test('scheduleNextSend applies recipient country timezone offsets', () => {
  // Monday 2026-12-07 04:00Z (08:00 in UAE +4) -> 09:00 UAE = 05:00Z
  const monEarly = Date.UTC(2026, 11, 7, 4, 0, 0);
  const uae = scheduleNextSend(monEarly, 0, '09:00', { skipWeekends: true, country: 'UAE' });
  assert.equal(new Date(uae).toISOString(), '2026-12-07T05:00:00.000Z');

  // Monday 2026-12-07 12:00Z (07:00 in US-East -5) -> 09:00 US-East = 14:00Z
  const monNoon = Date.UTC(2026, 11, 7, 12, 0, 0);
  const us = scheduleNextSend(monNoon, 0, '09:00', {
    skipWeekends: true,
    country: 'United States',
  });
  assert.equal(new Date(us).toISOString(), '2026-12-07T14:00:00.000Z');

  // Same-day local send_time already past in recipient country -> floor >= fromMs
  const uaeLate = Date.UTC(2026, 11, 7, 10, 0, 0); // 14:00 UAE
  assert.equal(
    scheduleNextSend(uaeLate, 0, '09:00', { skipWeekends: true, country: 'UAE' }),
    uaeLate,
  );

  // Unknown country falls back to local clock cleanly
  const localNoon = new Date(2026, 11, 7, 12, 0, 0, 0).getTime(); // Monday local
  const fallback = scheduleNextSend(localNoon, 1, '09:30', {
    skipWeekends: true,
    country: 'Unknownland',
  });
  const due = new Date(fallback);
  assert.equal(due.getHours(), 9);
  assert.equal(due.getMinutes(), 30);
  assert.ok(fallback > localNoon);
});

test('funnel CRUD defaults skip_weekends to true and allows updating it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track1-sched-'));
  const instance = createApp({
    dataDir: dir,
    origin: 'https://research.example.com',
  });
  const agent = request.agent(instance.app);
  const host = 'research.example.com';
  let csrf = '';
  const req = (method: 'get' | 'post' | 'put', url: string, body?: object) => {
    const call = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? call : call.send(body);
  };
  try {
    const setup = await req('post', '/auth/setup', {
      name: 'Admin',
      username: 'admin-sched',
      password: 'Disposable-sched-password-2026',
    });
    assert.equal(setup.status, 201, setup.text);
    csrf = setup.body.csrf_token;

    const project = (
      await req('post', '/projects', { name: 'Sched Test', website: 'https://example.org' })
    ).body as Project;
    const steps: FunnelStep[] = [
      {
        delay_days: 0,
        send_time: '09:00',
        subject: 'Hello {{company}}',
        body: 'Quick introduction from our engineering team regarding your operations.',
      },
      {
        delay_days: 2,
        send_time: '10:00',
        subject: 'Following up {{company}}',
        body: 'Following up briefly on my earlier message — would a short call make sense?',
      },
    ];
    const created = await req('post', `/projects/${project.id}/funnels`, {
      name: 'Default skip weekends',
      audience: 'Qualified leads',
      steps,
    });
    assert.equal(created.status, 201, created.text);
    const funnel = created.body as Funnel;
    assert.equal(funnel.skip_weekends, true);

    const updated = await req('put', `/projects/${project.id}/funnels/${funnel.id}`, {
      revision: funnel.revision,
      name: funnel.name,
      audience: funnel.audience,
      skip_weekends: false,
      steps,
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal((updated.body as Funnel).skip_weekends, false);

    const listed = await req('get', `/projects/${project.id}/funnels`);
    assert.equal(listed.status, 200, listed.text);
    assert.equal(listed.body.funnels[0].skip_weekends, false);
  } finally {
    instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
