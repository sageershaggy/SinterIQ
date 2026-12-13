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
