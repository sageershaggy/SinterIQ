import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { CheckProgress } from '../shared/check-progress';
import { forgetSeen, projectScope, rememberSeen } from '../src/lastSeen';
import type { IntroVideo, VideoSteps } from '../src/IntroVideos';

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const { CheckProgressBar, stoppedAt } = await import('../src/CheckProgress');
const { CompanyDna } = await import('../src/CompanyDna');
const { CompanyVideo } = await import('../src/CompanyVideo');
const { videoSteps } = await import('../src/IntroVideos');
hooks.deregister();

const reading: CheckProgress = {
  id: 'run',
  qualify: false,
  step: 'reading',
  step_ms: 0,
  pages: { read: 2, total: 5 },
  waiting: false,
  usual_ms: 30000,
};

test('DNA shows pages on its current step and keeps page counts out of live updates', () => {
  const html = render(h(CheckProgressBar, { progress: reading }));
  assert.equal(html.match(/<li\b/g)?.length, 3);
  assert.match(html, /aria-current="step".*2 of 5 pages<\/span><\/span><\/li>/);
  assert.match(html, /Step 1 of 3/);
  assert.match(html, /You can leave this page/);
  const status = (s: string) => s.match(/role="status">([^<]+)/)?.[1];
  assert.match(status(html)!, /Reading the website/);
  const next = { ...reading, pages: { read: 4, total: 5 } };
  assert.equal(status(render(h(CheckProgressBar, { progress: next }))), status(html));
});

test('a waiting company check retains the real step in the list and on failure', () => {
  const progress = {
    ...reading,
    qualify: true,
    step: 'scoring' as const,
    waiting: true,
    step_ms: 4000,
  };
  const html = render(h(CheckProgressBar, { progress }));
  assert.equal(html.match(/<li\b/g)?.length, 5);
  assert.equal(html.match(/Done\. /g)?.length, 4);
  assert.match(html, /Step 5 of 5/);
  assert.match(html, /Waiting for a free AI slot/);
  assert.match(html, /0:04/);
  assert.match(stoppedAt(progress, 'Lost connection.'), /scoring the company.*Lost connection/);
  assert.equal(stoppedAt(null, 'Failed.'), 'Failed.');
});

test('a video shows only the steps the server reported', () => {
  const at = (state: IntroVideo['state'], seen?: VideoSteps, id = 1) => videoSteps({ id, state }, seen);
  assert.deepEqual(at('WRITING'), { id: 1, completed: 0, current: 0 });
  assert.equal(at('SCRIPT'), undefined);
  assert.equal(at('READY'), undefined);
  assert.deepEqual(at('QUEUED'), { id: 1, completed: 2, current: undefined }, 'no step has begun');
  const making = at('RENDERING', at('PLANNING'));
  assert.deepEqual(making, at('RENDERING'), 'the server already validated the plan');
  assert.deepEqual(at('PLANNING', making), { id: 1, completed: 3, current: 2 }, 'repair');
  assert.deepEqual(making, { id: 1, completed: 3, current: 3 });
  assert.deepEqual(at('FAILED', making), { id: 1, completed: 3, stopped: 3 });
  assert.deepEqual(at('FAILED', at('FAILED', making)), { id: 1, completed: 3, stopped: 3 }, 'still known');
  assert.equal(at('FAILED'), undefined, 'where it stopped is not known');
  assert.equal(at('FAILED', making, 2), undefined, 'another video');
  assert.equal(at('FAILED', at('QUEUED')), undefined, 'no step was seen running');
});

test('first visits use lines and only matching saved answers appear with writes disabled', (t) => {
  t.after(forgetSeen);
  const base = '/projects/3/leads/8';
  const project = { id: 3, created_at: '2026-12-24T00:00:00Z' };
  const user = { id: 7, name: 'Alex', username: 'alex', role: 'admin' as const };
  const lead = { id: 8, name: 'Sample', assigned_to: 7, website: '' };
  const dna = () => render(h(CompanyDna, { project, base, user, lead }));
  const video = () =>
    render(
      h(CompanyVideo, {
        base,
        project,
        leadId: 8,
        refresh: 0,
        isSales: false,
        notify() {},
        onChanged() {},
      }),
    );
  const answer = { run: null, missing: [], source_counts: { pages: 0, notes: 0 } };
  rememberSeen(projectScope(project, 'dna') + '0:2:7:' + base + '/dna', answer);
  rememberSeen(projectScope({ ...project, created_at: 'earlier' }, 'video') + '0::' + base + '/video', { eligible: true, video: null, hosts: [] });
  assert.match(dna(), /skeleton-lines/);
  assert.match(video(), /skeleton-lines/);
  rememberSeen(projectScope(project, 'dna') + '0::7:' + base + '/dna', answer);
  rememberSeen(projectScope(project, 'video') + '0::' + base + '/video', { eligible: true, video: null, hosts: [] });
  assert.match(dna(), /refresh-line.*<button[^>]*disabled=""[^>]*>Run the DNA check/s);
  assert.match(video(), /refresh-line.*<button[^>]*disabled=""[^>]*>Draft video script/s);
});
