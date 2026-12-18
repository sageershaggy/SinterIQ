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

test('action and signal text pass contrast in every light and dark palette', () => {
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  function colours(selector: string) {
    const block = css.split('\n' + selector + ' {')[1]?.split('}')[0];
    assert.ok(block, selector);
    return Object.fromEntries(
      Array.from(block.matchAll(/--([\w-]+):\s*(#[\da-f]{6});/gi), ([, name, hex]) => [name, hex]),
    );
  }

  const root = colours(':root');
  const dark = colours('[data-theme="dark"]');
  for (const id of themeIds) {
    const palette = `[data-palette="${id}"]`;
    const light = { ...root, ...colours(palette) };
    const night = { ...light, ...dark, ...colours('[data-theme="dark"]' + palette) };
    for (const [mode, tokens] of Object.entries({ light, dark: night })) {
      for (const name of ['action', 'signal']) {
        const ratio = contrastRatio(tokens[name], tokens[name + '-ink']);
        assert.ok(ratio >= minimumTextContrast, `${id} ${mode} ${name}: ${ratio}`);
      }
      assert.equal(tokens['later-bg'], root['later-bg']);
      assert.equal(tokens['later-ink'], root['later-ink']);
    }
  }
  assert.ok(contrastRatio(root['later-bg'], root['later-ink']) >= minimumTextContrast);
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
