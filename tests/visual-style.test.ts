import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  laneToneClass,
  parseThemePreference,
  resolveTheme,
  stageProgressItems,
} from '../src/theme';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROTOTYPE_PATH = join(ROOT, 'docs', 'design', 'imt-prototype', 'IMT-prototype.html');
const INDEX_CSS_PATH = join(ROOT, 'src', 'index.css');
const INDEX_HTML_PATH = join(ROOT, 'index.html');
const SRC_DIR = join(ROOT, 'src');
const PUBLIC_FONTS_DIR = join(ROOT, 'public', 'fonts');
const DIST_DIR = join(ROOT, 'dist');

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function normalizeValue(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function extractBlockTokens(css: string, selectorRe: RegExp): Map<string, string> {
  const clean = stripComments(css);
  const tokens = new Map<string, string>();
  const globalRe = new RegExp(selectorRe.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = globalRe.exec(clean)) !== null) {
    const body = match[1] ?? '';
    const propRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
    let prop: RegExpExecArray | null;
    while ((prop = propRe.exec(body)) !== null) {
      tokens.set(prop[1], normalizeValue(prop[2]));
    }
  }
  return tokens;
}

function extractPrototypeCss(): string {
  const html = readFileSync(PROTOTYPE_PATH, 'utf8');
  const styleMatch = /<style>([\s\S]*?)<\/style>/i.exec(html);
  assert.ok(styleMatch, 'prototype should contain an inline <style> block');
  return styleMatch[1];
}

const ROOT_RE = /(?:^|[\s}]):root\s*\{([^}]*)\}/;
const DARK_RE = /(?:^|[\s}])\[data-theme=(?:"dark"|'dark')\]\s*\{([^}]*)\}/;

function parseHexColor(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  assert.match(clean, /^[0-9a-fA-F]{6}$/, `expected 6-digit hex colour, got "${hex}"`);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(parseHexColor(fgHex));
  const l2 = relativeLuminance(parseHexColor(bgHex));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

test('every mock-up :root and dark-theme token exists in src/index.css with the same value', () => {
  const protoCss = extractPrototypeCss();
  const appCss = readFileSync(INDEX_CSS_PATH, 'utf8');

  const protoRoot = extractBlockTokens(protoCss, ROOT_RE);
  const appRoot = extractBlockTokens(appCss, ROOT_RE);
  assert.ok(protoRoot.size > 40, `expected >40 mock-up :root tokens, found ${protoRoot.size}`);

  // Redesigned for the colour themes: the deep sidebar (its ink is checked below), a lighter tint so
  // tinted chips stay readable, and a stronger focus ring. tests/appearance-shared.test.ts checks them.
  const redesigned = new Set(['--rail', '--action-soft', '--focus-ring']);
  for (const [name, expected] of protoRoot) {
    if (redesigned.has(name)) continue;
    assert.ok(appRoot.has(name), `missing :root token ${name} in src/index.css`);
    assert.equal(
      appRoot.get(name),
      expected,
      `:root token ${name} mismatch: expected "${expected}", got "${appRoot.get(name)}"`,
    );
  }

  const protoDark = extractBlockTokens(protoCss, DARK_RE);
  const appDark = extractBlockTokens(appCss, DARK_RE);
  assert.ok(protoDark.size > 25, `expected >25 mock-up dark tokens, found ${protoDark.size}`);

  for (const [name, expected] of protoDark) {
    // Dark muted text was lightened so it stays readable on tinted rows.
    if (name === '--muted' || redesigned.has(name)) continue;
    assert.ok(appDark.has(name), `missing [data-theme="dark"] token ${name} in src/index.css`);
    assert.equal(
      appDark.get(name),
      expected,
      `[data-theme="dark"] token ${name} mismatch: expected "${expected}", got "${appDark.get(name)}"`,
    );
  }

  // Legacy app token names stay defined as aliases so existing screen CSS continues working.
  for (const alias of [
    '--canvas',
    '--surface',
    '--surface-subtle',
    '--ink-secondary',
    '--brand',
    '--brand-hover',
    '--brand-soft',
    '--green',
    '--forest',
    '--success',
    '--success-bg',
    '--warning',
    '--warning-bg',
    '--danger',
    '--danger-bg',
    '--shadow-sm',
    '--shadow-md',
  ]) {
    assert.ok(appRoot.has(alias), `missing legacy alias token ${alias} in src/index.css :root`);
  }
});

test('fonts are self-hosted woff2 files with zero external Google Fonts requests', () => {
  const appCss = readFileSync(INDEX_CSS_PATH, 'utf8');
  assert.match(appCss, /@font-face[\s\S]*?Schibsted Grotesk[\s\S]*?\/fonts\/schibsted-grotesk\.woff2/);
  assert.match(appCss, /@font-face[\s\S]*?IBM Plex Sans[\s\S]*?\/fonts\/ibm-plex-sans\.woff2/);
  assert.match(appCss, /font-family:\s*var\(--font-display\)/);
  assert.match(appCss, /font-family:\s*var\(--font-body\)/);

  // Check index.html and every CSS file in src/ for external font requests.
  const indexHtml = readFileSync(INDEX_HTML_PATH, 'utf8');
  assert.doesNotMatch(indexHtml, /fonts\.googleapis\.com|fonts\.gstatic\.com/i);

  for (const file of readdirSync(SRC_DIR)) {
    if (!file.endsWith('.css')) continue;
    const text = readFileSync(join(SRC_DIR, file), 'utf8');
    assert.doesNotMatch(
      text,
      /fonts\.googleapis\.com|fonts\.gstatic\.com/i,
      `src/${file} must not request external Google Fonts`,
    );
  }

  // Self-hosted font binaries provided in public/fonts/.
  for (const fontFile of ['schibsted-grotesk.woff2', 'ibm-plex-sans.woff2']) {
    const full = join(PUBLIC_FONTS_DIR, fontFile);
    assert.ok(existsSync(full), `expected self-hosted font ${full} to exist`);
    const bytes = readFileSync(full);
    assert.ok(bytes.length > 1000, `expected ${fontFile} to be non-empty`);
    assert.equal(bytes.subarray(0, 4).toString('ascii'), 'wOF2', `${fontFile} must be valid WOFF2`);
  }

  // When a production build exists in dist/, verify built assets too.
  const builtIndexPath = join(DIST_DIR, 'index.html');
  if (existsSync(builtIndexPath)) {
    const builtHtml = readFileSync(builtIndexPath, 'utf8');
    assert.doesNotMatch(builtHtml, /fonts\.googleapis\.com|fonts\.gstatic\.com/i);
    for (const fontFile of ['schibsted-grotesk.woff2', 'ibm-plex-sans.woff2']) {
      const builtFont = join(DIST_DIR, 'fonts', fontFile);
      assert.ok(existsSync(builtFont), `expected built font ${builtFont} in dist/fonts/`);
    }
    const assetsDir = join(DIST_DIR, 'assets');
    if (existsSync(assetsDir)) {
      for (const file of readdirSync(assetsDir)) {
        if (!file.endsWith('.css')) continue;
        const css = readFileSync(join(assetsDir, file), 'utf8');
        assert.doesNotMatch(
          css,
          /fonts\.googleapis\.com|fonts\.gstatic\.com/i,
          `dist/assets/${file} must not reference Google Fonts`,
        );
      }
    }
  }
});

test('body text, buttons, hero, chips and lane tags meet WCAG AA contrast in light and dark', () => {
  const appCss = readFileSync(INDEX_CSS_PATH, 'utf8');
  const light = extractBlockTokens(appCss, ROOT_RE);
  const darkOverrides = extractBlockTokens(appCss, DARK_RE);
  const dark = new Map(light);
  for (const [k, v] of darkOverrides) dark.set(k, v);

  const pairs: ReadonlyArray<readonly [string, string, string, number]> = [
    ['body ink on ground', '--ink', '--ground', 4.5],
    ['body ink on panel', '--ink', '--panel', 4.5],
    ['body ink on panel-2', '--ink', '--panel-2', 4.5],
    ['sidebar ink on rail', '--rail-ink', '--rail', 4.5],
    ['secondary ink on ground', '--ink-2', '--ground', 4.5],
    ['secondary ink on panel', '--ink-2', '--panel', 4.5],
    ['sidebar active ink on rail', '--rail-active-ink', '--rail', 4.5],
    ['muted ink on ground', '--muted', '--ground', 4.5],
    ['muted ink on panel', '--muted', '--panel', 4.5],
    ['muted ink on panel-2', '--muted', '--panel-2', 4.5],
    ['sidebar muted ink on rail', '--rail-muted', '--rail', 4.5],
    ['primary button text on action', '--action-ink', '--action', 4.5],
    ['primary button text on action-hover', '--action-ink', '--action-hover', 4.5],
    ['secondary button text on panel', '--ink', '--panel', 4.5],
    ['danger button text on panel', '--bad-ink', '--panel', 4.5],
    ['danger button hover text on bad-bg', '--bad-ink', '--bad-bg', 4.5],
    ['action link on panel', '--action', '--panel', 4.5],
    ['action link on ground', '--action', '--ground', 4.5],
    ['today hero title on deep', '--deep-ink', '--deep', 4.5],
    ['today hero muted on deep', '--deep-muted', '--deep', 4.5],
    ['today hero signal on deep', '--signal', '--deep', 4.5],
    ['signal chip ink on signal', '--signal-ink', '--signal', 4.5],
    ['ok chip ink on ok-bg', '--ok-ink', '--ok-bg', 4.5],
    ['warn chip ink on warn-bg', '--warn-ink', '--warn-bg', 4.5],
    ['bad chip ink on bad-bg', '--bad-ink', '--bad-bg', 4.5],
    ['partner lane tag', '--lane-partner-ink', '--lane-partner-bg', 4.5],
    ['uae lane tag', '--lane-uae-ink', '--lane-uae-bg', 4.5],
    ['agency lane tag', '--lane-agency-ink', '--lane-agency-bg', 4.5],
  ];

  for (const [themeName, tokens] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    for (const [label, fgToken, bgToken, minRatio] of pairs) {
      const fg = tokens.get(fgToken);
      const bg = tokens.get(bgToken);
      assert.ok(fg, `${themeName}: missing ${fgToken}`);
      assert.ok(bg, `${themeName}: missing ${bgToken}`);
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= minRatio,
        `${themeName} contrast fail for ${label} (${fgToken}=${fg} on ${bgToken}=${bg}): ${ratio.toFixed(2)}:1 < ${minRatio}:1`,
      );
    }
  }
});

test('theme preference, lane tones and company stage progress helpers behave predictably', () => {
  assert.equal(parseThemePreference('light'), 'light');
  assert.equal(parseThemePreference('dark'), 'dark');
  assert.equal(parseThemePreference('system'), 'system');
  assert.equal(parseThemePreference('invalid'), 'light');
  assert.equal(parseThemePreference(null), 'light');

  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');

  assert.equal(laneToneClass('Partner Tech'), 'lane-partner');
  assert.equal(laneToneClass('UAE SMEs'), 'lane-uae');
  assert.equal(laneToneClass('US/UK agencies'), 'lane-agency');
  assert.equal(laneToneClass('Custom lane'), '');
  assert.equal(laneToneClass(null), '');

  const contactedSteps = stageProgressItems('CONTACTED');
  assert.equal(contactedSteps.find((s) => s.stage === 'NEW')?.state, 'done');
  assert.equal(contactedSteps.find((s) => s.stage === 'QUALIFIED')?.state, 'done');
  assert.equal(contactedSteps.find((s) => s.stage === 'CONTACTED')?.state, 'current');
  assert.equal(contactedSteps.find((s) => s.stage === 'REPLIED')?.state, 'upcoming');

  const lostSteps = stageProgressItems('LOST');
  assert.equal(lostSteps.at(-1)?.stage, 'LOST');
  assert.equal(lostSteps.at(-1)?.state, 'current-bad');

  const notFitSteps = stageProgressItems('NOT_A_FIT');
  assert.equal(notFitSteps.find((s) => s.stage === 'NOT_A_FIT')?.state, 'current-bad');

  const laterSteps = stageProgressItems('LATER');
  assert.equal(laterSteps.find((s) => s.stage === 'LATER')?.state, 'current-warn');
});
