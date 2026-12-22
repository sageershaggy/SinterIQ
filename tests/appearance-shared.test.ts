import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  contrastRatio,
  minimumTextContrast,
  normaliseHex,
  parseThemeId,
  projectInitials,
  projectSwatches,
  readableOnWhite,
  suggestReadableColour,
  themeIds,
  themeOptions,
} from '../shared/appearance';

test('every theme action colour and project swatch keeps white text readable', () => {
  for (const theme of themeOptions) assert.ok(readableOnWhite(theme.action), theme.id);
  for (const hex of projectSwatches) assert.ok(readableOnWhite(hex), hex);
});

function cssBlock(file: string, selector: string) {
  const css = readFileSync(new URL(`../src/${file}.css`, import.meta.url), 'utf8');
  const block = css.split('\n' + selector + ' {')[1]?.split('}')[0];
  assert.ok(block, selector);
  return Object.fromEntries(
    Array.from(block.matchAll(/([\w-]+):\s*([^;]+);/g), ([, name, value]) => [
      name.replace(/^--/, ''),
      value.trim(),
    ]),
  );
}

// Composite an rgba() layer over an opaque surface before measuring contrast.
function over(layer: string, surface: string) {
  const match = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(layer);
  assert.ok(match, layer);
  assert.ok(normaliseHex(surface), surface);
  const alpha = Number(match[4]);
  const channels = match.slice(1, 4).map((value, i) => {
    const base = parseInt(surface.slice(1 + 2 * i, 3 + 2 * i), 16);
    const mixed = Math.round(Number(value) * alpha + base * (1 - alpha));
    return mixed.toString(16).padStart(2, '0');
  });
  return '#' + channels.join('');
}

test('focus and switcher indicators use the tested theme colours', () => {
  for (const [file, selector] of [
    ['ProjectSwitcher', '.project-switcher-trigger'],
    ['AccountMenu', '.account-trigger'],
    ['Shell', '.sidebar-search-btn'],
    ['ViewAs', '.view-as-seg'],
    ['AnalysisIndicator', '.analysis-pill'],
  ]) {
    assert.equal(cssBlock(file, selector).border, '1px solid var(--muted)');
  }
  const sidebar = cssBlock('ProjectSwitcher', '.project-switcher-trigger.is-sidebar');
  assert.equal(sidebar['border-color'], 'var(--rail-muted)');
  assert.equal(sidebar.color, 'var(--rail-ink)');
  const editor = cssBlock('RichEmailEditor', '.rte:focus-within');
  assert.equal(editor['border-color'], 'var(--action)');
  assert.equal(editor['box-shadow'], 'var(--focus-ring)');
  const search = cssBlock('ProjectSwitcher', '.project-switcher-search:focus-within');
  assert.equal(search['box-shadow'], 'var(--focus-ring)');
  const input = cssBlock(
    'ProjectSwitcher',
    ".project-switcher-menu .project-switcher-search input[type='search']:focus-visible",
  );
  assert.equal(input['box-shadow'], 'none');
  assert.equal(input.outline, 'none');
  const dot = cssBlock(
    'ProjectSwitcher',
    '.project-switcher-trigger.is-sidebar .project-switcher-dot.is-active',
  );
  assert.equal(dot.background, 'var(--signal)');
  assert.equal(dot['box-shadow'], '0 0 0 3px var(--rail)');
});

test('text, focus and rail indicators pass contrast in every light and dark palette', () => {
  const colours = (selector: string) => cssBlock('index', selector);
  const sidebarMark = cssBlock('Shell', '.app-shell .sidebar .brand-mark');
  const loginMark = cssBlock('Login', '.login-page .login-story .brand-mark');

  const warning = cssBlock('Shell', '.nav-status-dot.is-warn');
  assert.equal(warning.background, 'var(--rail-warn)');
  const root = colours(':root');
  const dark = colours('[data-theme="dark"]');
  for (const id of themeIds) {
    const palette = `[data-palette="${id}"]`;
    const light = { ...root, ...colours(palette) };
    assert.equal(light.signal, themeOptions.find((theme) => theme.id === id)?.signal);
    const night = { ...light, ...dark, ...colours('[data-theme="dark"]' + palette) };
    for (const [mode, tokens] of Object.entries({ light, dark: night })) {
      function check(label: string, fg: string, bg: string, min = minimumTextContrast) {
        assert.ok(normaliseHex(fg) && normaliseHex(bg), label);
        const ratio = contrastRatio(fg, bg);
        assert.ok(ratio >= min, `${id} ${mode} ${label}: ${ratio}`);
      }

      const { action, signal, rail, panel, muted } = tokens;
      for (const bg of [panel, tokens['panel-2']]) {
        check('header border', muted, bg, 3);
        check('header label', muted, bg);
        check('project label', tokens.ink, bg);
      }
      for (const bg of [rail, over(tokens['rail-hover'], rail), over(tokens['rail-active-bg'], rail)]) {
        check('sidebar border', tokens['rail-muted'], bg, 3);
        check('sidebar label', tokens['rail-ink'], bg);
      }
      check('button and default project badge', tokens['action-ink'], action);
      check('signal text', tokens['signal-ink'], signal);
      assert.equal(tokens['rail-warn'], root['rail-warn']);
      check('training warning', tokens['rail-warn'], rail, 3);
      for (const state of ['rail-hover', 'rail-active-bg']) {
        check('training warning on ' + state, tokens['rail-warn'], over(tokens[state], rail), 3);
      }
      check('status and project dots', signal, rail, 3);
      check('hovered rail', signal, over(tokens['rail-hover'], rail), 3);
      check('active stripe', signal, over(tokens['rail-active-bg'], rail), 3);
      check('sidebar bars', signal, over(sidebarMark.background, rail), 3);
      check('login bars', signal, over(loginMark.background, rail), 3);
      assert.equal(tokens['focus-ring'], '0 0 0 2px var(--action)');
      check('focus ring and editor border', action, panel, 3);

      const tint = (base: string) => over(tokens['action-soft'], base);
      const surfaces = {
        panel: tint(panel),
        ground: tint(tokens.ground),
        'panel-2': tint(tokens['panel-2']),
        nested: tint(tint(panel)),
      };
      for (const [name, background] of Object.entries(surfaces)) {
        check(`action on tinted ${name}`, action, background);
        check(`muted on tinted ${name}`, muted, background);
      }
      assert.equal(tokens['later-bg'], root['later-bg']);
      assert.equal(tokens['later-ink'], root['later-ink']);
    }
  }
  assert.ok(contrastRatio(root['later-bg'], root['later-ink']) >= minimumTextContrast);
});

test('stale Good stays solid and Possible outlined with readable labels in both modes', () => {
  const stale = '.service-fit-cell.is-stale .service-chip';
  const good = cssBlock('LeadFilters', stale + '.is-good');
  const possible = {
    ...cssBlock('LeadFilters', '.service-chip.is-possible'),
    ...cssBlock('LeadFilters', stale + '.is-possible'),
  };
  assert.equal(good.background, 'var(--muted)');
  assert.equal(good.color, 'var(--action-ink)');
  assert.equal(possible.background, 'var(--card-surface)');
  assert.equal(possible['border-color'], 'var(--muted)');
  assert.equal(possible.color, 'var(--muted)');
  for (const mode of [':root', '[data-theme="dark"]']) {
    const tokens = cssBlock('index', mode);
    const surface = tokens['card-surface'] === 'var(--panel)' ? tokens.panel : tokens['card-surface'];
    assert.ok(contrastRatio(tokens['action-ink'], tokens.muted) >= minimumTextContrast);
    assert.ok(contrastRatio(tokens.muted, surface) >= minimumTextContrast);
  }
});

test('recommendations and review cards retain their light colours and dark overrides', () => {
  const guide = cssBlock('GuidedDecision', '.guided-queues');
  assert.equal(guide['guide-callout-bg'], '#edf6ff');
  assert.equal(guide['guide-callout-ink'], '#184b77');
  assert.equal(guide['guide-pass'], '#10745e');
  assert.equal(guide['guide-below'], '#b95421');
  const dark = cssBlock('GuidedDecision', '[data-theme="dark"] .guided-queues');
  assert.equal(dark['guide-callout-bg'], 'var(--info-bg)');
  assert.equal(dark['guide-callout-ink'], 'var(--info)');
  assert.equal(dark['guide-pass'], 'var(--ok-ink)');
  assert.equal(dark['guide-below'], 'var(--warn-ink)');
  assert.equal(cssBlock('AnalysisIndicator', '.analysis-indicator.is-stopped .analysis-pill').background, 'var(--notice-bg)');
  assert.equal(cssBlock('index', ':root')['notice-bg'], '#fbf5e5');
  assert.equal(cssBlock('index', '[data-theme="dark"]')['notice-bg'], 'var(--warn-bg)');
  assert.equal(cssBlock('LeadFilters', '.lead-count')['attention-bg'], '#fffcf3');
  assert.equal(cssBlock('LeadFilters', '[data-theme="dark"] .lead-count')['attention-bg'], 'var(--warn-bg)');
});

test('contrast ratio matches known values', () => {
  assert.equal(Math.round(contrastRatio('#000000', '#FFFFFF')), 21);
  assert.equal(contrastRatio('#FFFFFF', '#FFFFFF'), 1);
});

test('a light colour is refused and a readable darker one is suggested', () => {
  assert.equal(readableOnWhite('#FFD966'), false);
  const suggestion = suggestReadableColour('#FFD966');
  assert.ok(readableOnWhite(suggestion));
  assert.match(suggestion, /^#[0-9A-F]{6}$/);
});

test('theme ids and colours parse safely', () => {
  assert.equal(parseThemeId('berry'), 'berry');
  assert.equal(parseThemeId('nope'), 'teal');
  assert.equal(parseThemeId(undefined), 'teal');
  assert.equal(normaliseHex(' #6d4fc2 '), '#6D4FC2');
  assert.equal(normaliseHex('red'), null);
  assert.equal(normaliseHex('#fff'), null);
});

test('project initials', () => {
  assert.equal(projectInitials('Partner Program'), 'PP');
  assert.equal(projectInitials('uae'), 'UA');
  assert.equal(projectInitials('  '), '?');
});
