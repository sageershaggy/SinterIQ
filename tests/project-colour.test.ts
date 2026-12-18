import assert from 'node:assert/strict';
import test from 'node:test';
import { checkProjectColour } from '../src/project-colour';

test('only an empty project colour restores the company theme', () => {
  const empty = checkProjectColour('  ');
  assert.equal(empty.valid, true);
  assert.equal(empty.colour, null);
  for (const value of ['#fff', '123456', '#00zz00', '#12345678']) {
    assert.equal(checkProjectColour(value).valid, false);
  }
});

test('readability uses the unrounded contrast and offers a usable replacement', () => {
  const dark = checkProjectColour(' #00000a ');
  assert.equal(dark.valid, true);
  assert.equal(dark.colour, '#00000A');
  assert.equal(dark.message, 'Readable: white text passes 20.9 : 1');
  const light = checkProjectColour('#777777');
  assert.equal(light.valid, false);
  assert.ok(light.suggestion);
  assert.equal(light.message, 'Too light for white text. Try ' + light.suggestion);
  assert.equal(checkProjectColour(light.suggestion).valid, true);
  assert.equal(checkProjectColour('#767676').valid, true);
});
