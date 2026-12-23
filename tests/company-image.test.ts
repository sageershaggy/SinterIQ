import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSvg, renderPng } from '../server/company-image';
import { imageSize } from '../server/email-files';

test('All three templates render locally with escaped text and no embedded external resources', async () => {
  const images = new Set<string>();
  for (const template of ['conversation', 'grid', 'timeline']) {
    const svg = buildSvg({
      template,
      brand_id: 1,
      headline: 'Test & verify',
      weak_text: '<image href="https://invalid.example"/>',
      weak_source: '<use href="x"/>',
      weak_date: '2026-12-13',
      offer_name: 'Service',
      brand_name: 'Example',
      company_name: 'Test <Co>',
      colour: 'url(https://invalid.example/color)',
    });
    assert.doesNotMatch(svg, /<(?:image|use|script|style)\b|url\(/i);
    assert.match(svg, /Test &amp; verify/);
    assert.match(svg, /&lt;image/);
    const png = await renderPng(svg);
    assert.deepEqual(imageSize(png, 'image/png'), { width: 1120, height: 630 });
    assert.ok(png.length < 400 * 1024);
    images.add(png.toString('base64'));
  }
  assert.equal(images.size, 3);
});

test('their logo replaces their name, on a dark plate when it is light', async () => {
  const facts = {
    template: 'conversation', brand_id: 1, headline: 'Check', weak_text: 'Slow', weak_source: 'Site',
    weak_date: '2026-12-13', offer_name: 'Service', brand_name: 'Example', company_name: 'Acme Pumps', colour: '#176358',
  };
  const png = await renderPng('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100"><rect width="200" height="90" fill="#fff"/></svg>');
  const logo = { png, sha: 'a', width: 400, height: 100, light: true };
  const light = buildSvg(facts, logo);
  assert.doesNotMatch(light, /Acme Pumps/);
  assert.match(light, /<image x="590" y="30" width="288" height="72" href="data:image\/png;base64,/);
  assert.match(light, /<rect x="578"/);
  assert.doesNotMatch(buildSvg(facts, { ...logo, light: false }), /<rect x="578"/);
  assert.match(buildSvg(facts, null), /Acme Pumps/);
  const plain = await renderPng(buildSvg(facts));
  assert.notDeepEqual(await renderPng(light), plain);
});
