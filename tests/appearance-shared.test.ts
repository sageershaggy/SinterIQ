import test from 'node:test';
import assert from 'node:assert/strict';
import {
  contrastRatio,
  normaliseHex,
  parseThemeId,
  projectInitials,
  projectSwatches,
  readableOnWhite,
  suggestReadableColour,
  themeOptions,
} from '../shared/appearance';

test('every theme action colour and project swatch keeps white text readable', () => {
  for (const theme of themeOptions) assert.ok(readableOnWhite(theme.action), theme.id);
  for (const hex of projectSwatches) assert.ok(readableOnWhite(hex), hex);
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
