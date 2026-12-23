import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { IntroVideo } from '../src/IntroVideos';
import type { Project } from '../shared/types';
import { readRoute } from '../src/navigation';

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const { IntroVideos, ServiceVideo, ScriptEditor, VideoProblem, spokenWords, inProgress } =
  await import('../src/IntroVideos');
const { activeRulesLabel, rulePayload, readVideoLogo } = await import('../src/VideoSettings');
const { leadCostDetail } = await import('../src/LeadAiCostLine');
const { default: Settings } = await import('../src/Settings');
hooks.deregister();

const service = { name: 'Support', fit: 'GOOD' as const, reason: 'We answer calls.' };
const video: IntroVideo = {
  id: 4,
  revision: 7,
  service: service.name,
  state: 'SCRIPT',
  share_on: false,
  seconds: 84,
  angle: 'Help with calls',
  scenes: ['Their moment', 'Who we are', 'The service at work', 'The hard case', 'The call'].map(
    (name, i) => ({
      name,
      voice: '  Two   words.\n',
      facts: i ? [] : ['F1', 'F2', 'F3'],
    }),
  ),
  facts: [
    { id: 'F1', quote: 'Live support', url: 'https://example.org/support' },
    { id: 'F2', quote: '<unsafe>', url: 'javascript:alert(1)' },
    { id: 'F3', quote: 'Uncited', url: 'data:text/html,x' },
  ],
  problems: [],
  error: '',
};
const noop = () => {};
const props = {
  base: '/projects/3/leads/8',
  projectId: 3,
  leadId: 8,
  refresh: 0,
  notify: noop,
  onUse: async () => {},
  service,
  update: noop,
  onRefresh: noop,
};
function row(changes: Partial<IntroVideo>) {
  return render(h(ServiceVideo, { ...props, video: { ...video, ...changes } }));
}

test('service rows show the fit, reason and correct action, with help collapsed', () => {
  const html = render(h(IntroVideos, props));
  assert.match(html, /How this page works/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /Nothing is sent to the company/);
  const empty = render(h(ServiceVideo, props));
  assert.match(empty, /Good fit/);
  assert.match(empty, /We answer calls/);
  assert.match(empty, /Write script/);
  assert.doesNotMatch(
    render(h(ServiceVideo, { ...props, service: { ...service, fit: 'NONE' } })),
    /Good fit|Possible fit/,
  );
  assert.match(
    render(h(ServiceVideo, { ...props, service: { ...service, fit: 'POSSIBLE' } })),
    /Possible fit/,
  );
});

test('script counts spoken words, keeps quotes as text and links only to web pages', () => {
  const html = row({});
  assert.equal((html.match(/<textarea/g) ?? []).length, 5);
  assert.match(html, /10 words, aim for 130 to 175/);
  assert.equal(spokenWords([{ name: 'Silent', voice: '  ', facts: [] }]), 0);
  assert.match(
    html,
    /href="https:\/\/example.org\/support" target="_blank" rel="noopener noreferrer"/,
  );
  assert.match(html, /&lt;unsafe&gt;/);
  assert.doesNotMatch(html, /javascript:|data:text|Save changes/);
  assert.match(html, /Approve and make video/);
});

test('an unsaved script stays visible after a different revision arrives and cannot be approved', () => {
  const html = render(
    h(ScriptEditor, {
      saved: { ...video, revision: 8 },
      script: { ...video, angle: 'My edits' },
      dirty: true,
      disabled: false,
      onChange: noop,
      onSave: noop,
      onDiscard: noop,
      onApprove: noop,
    }),
  );
  assert.match(html, /My edits/);
  assert.match(html, /Save changes/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Approve and make video/);
});

test('progress and failures use plain labels and point to the matching company', () => {
  for (const state of ['FAILED', 'SCRIPT', 'READY'] as const)
    assert.equal(inProgress({ ...video, state }), false);
  for (const [state, label] of [
    ['QUEUED', 'Waiting its turn'],
    ['PLANNING', 'Designing the screens'],
    ['RENDERING', 'Making the video'],
  ] as const) {
    const html = row({ state });
    assert.equal(inProgress({ ...video, state }), true);
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /Try again|Approve and make video/);
  }
  const html = row({ state: 'FAILED', problems: ['Run Company DNA first', 'Check again.'] });
  assert.match(html, /Try again/);
  assert.match(html, /Check again\./);
  const href = html.match(/href="([^"]+)"/)?.[1];
  assert.ok(href);
  assert.equal(readRoute(href).section, 'dna');
  assert.equal(readRoute(href).leadId, 8);
  const sender = render(h(VideoProblem, { ...props, message: 'Fill in the sender details first' }));
  assert.match(sender, /Ask your Manager/);
  assert.doesNotMatch(sender, /settings/);
});

test('ready preview uses the authenticated file route and sharing gates email', () => {
  const off = row({ state: 'READY' });
  assert.match(
    off,
    /<video[^>]*controls=""[^>]*preload="metadata"[^>]*src="\/api\/projects\/3\/leads\/8\/intro-videos\/4\/file"/,
  );
  assert.match(off, /84 seconds/);
  assert.match(off, /Share by private link/);
  assert.match(off, /<button[^>]*disabled=""[^>]*>Use in email/);
  const on = row({ state: 'READY', share_on: true });
  for (const label of [
    'Make a new link',
    'Stop sharing',
    'Use in email',
    'Edit script',
    'Write again',
    'Delete',
  ])
    assert.ok(on.includes(label));
  assert.doesNotMatch(on, /\/v\/|>Copy<|disabled=""[^>]*>Use in email/);
});

test('only Managers see the combined settings entry and its project selection', () => {
  const page = (role: 'admin' | 'researcher' | 'sales') =>
    render(
      h(Settings, {
        user: { id: 1, name: 'Alex', username: 'alex', role },
        projects: [
          { id: 1, name: 'One' },
          { id: 3, name: 'Three' },
        ] as Project[],
        query: 'section=video&project=3',
        notify: noop,
        onCreateProject: noop,
      }),
    );
  const html = page('admin');
  assert.match(html, /href="#settings\?section=video" aria-current="page">Company videos/);
  assert.match(html, /value="3" selected="">Three/);
  assert.match(html, /Sender details/);
  assert.match(html, /Video rules/);
  assert.match(html, /Video hosts/);
  assert.match(html, /Fixed safety rules always win/);
  for (const role of ['researcher', 'sales'] as const)
    assert.doesNotMatch(page(role), /Company videos|Sender details|Video rules/);
});

test('inherited rule version is separate from the version used to detect conflicts', () => {
  assert.equal(
    activeRulesLabel({ scope: 'workspace', version: 8, id: 5, title: 'A', body: 'x' }),
    'The workspace · Version 8 · A',
  );
  assert.deepEqual(rulePayload(3, 2, 'Text', '  ', true), {
    project_id: 3,
    base_version: 2,
    title: 'Company video',
    body: 'Text',
    source: 'UPLOADED',
  });
  assert.equal(rulePayload(null, 8, 'Text', ' New ', false).title, 'New');
});

test('oversized and non-PNG files fail before reading the logo', async () => {
  await assert.rejects(readVideoLogo(new File(['x'], 'x.jpg', { type: 'image/jpeg' })), /PNG/);
  await assert.rejects(
    readVideoLogo(new File([new Uint8Array(1024 * 1024 + 1)], 'x.png', { type: 'image/png' })),
    /1 MB/,
  );
});

test('other videos allow watching, stopping sharing and deleting only', () => {
  const html = row({ state: 'READY', share_on: true, other: true });
  assert.match(html, /<video/);
  assert.match(html, /Stop sharing/);
  assert.match(html, /Delete/);
  assert.doesNotMatch(html, /Use in email|Make a new link|Edit script|Write again/);
  for (const state of ['FAILED', 'SCRIPT', 'PLANNING'] as const) {
    const old = row({ state, other: true });
    assert.match(old, /Delete/);
    assert.doesNotMatch(old, /Approve|Write again|Try again|textarea/);
  }
});

test('priced scripts include both types and count storyboard calls separately', () => {
  const features = ['intro_video_script', 'video_script', 'intro_video_storyboard'] as const;
  const line = leadCostDetail({
    cost_usd: 1,
    input_tokens: 0,
    output_tokens: 0,
    events: [],
    by_feature: features.map((feature, i) => ({
      feature,
      units: i + 2,
      events: 1,
      funding: 'workspace',
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: 1,
    })),
  });
  assert.match(line, /script 5, storyboard 4/);
});
