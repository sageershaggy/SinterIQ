import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';
import { collectBrand } from '../server/company-brand';
import { cleanSvg, renderLogo } from '../server/brand-logo';
import { imageSize } from '../server/email-files';

function makePngFromSvg(svg: string): Buffer {
  return Buffer.from(
    new Resvg(svg, { font: { loadSystemFonts: false }, logLevel: 'off' }).render().asPng(),
  );
}

// Build a minimal valid PNG header with arbitrary dimensions (never decoded when rejected early).
function makeFakePngHeader(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const typeAndData = Buffer.concat([Buffer.from('IHDR', 'latin1'), ihdrData]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(13, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData) >>> 0, 0);
  return Buffer.concat([sig, len, typeAndData, crc]);
}

const svgLogo = (fill = '#18655a') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="40" height="40" fill="${fill}"/><circle cx="60" cy="20" r="12" fill="${fill}"/></svg>`;
const logo = Buffer.from(svgLogo());

/** Which image was chosen, when every one of them would render. */
async function chosen(html: string, page = 'https://acme.example/', company = '') {
  const asked: string[] = [];
  const { brand } = await collectBrand(html, page, async (url, kind) => {
    if (kind === 'image') asked.push(url);
    return logo;
  }, { company });
  return { url: brand.logo?.source_url ?? null, asked };
}
const styles = async (css: string, html = '') =>
  (await collectBrand(`<head><style>${css}</style>${html}</head>`, 'https://acme.example/', async () => null)).brand;

test('the header logo that links home wins over the declared one, icons come last', async () => {
  const icon = '<link rel="apple-touch-icon" href="/touch.png"><link rel="icon" sizes="16x16" href="/tiny.png">';
  const declared =
    '<script type="application/ld+json">{"@graph":[{"@type":"Organization","url":"https://www.acme.example","logo":{"url":"/declared.png"}}]}</script>';
  const header = '<header><a href="/en/"><img src="/img/top.png" class="site-logo"></a></header>';
  assert.equal((await chosen(icon + declared + header)).url, 'https://acme.example/img/top.png');
  assert.equal((await chosen(icon + declared)).url, 'https://acme.example/declared.png');
  assert.equal((await chosen(icon)).url, 'https://acme.example/touch.png');
  assert.equal((await chosen('<meta property="og:image" content="/og.png"><link rel="icon" sizes="16x16" href="/t.png">')).url, null);
});

test('declared logos beat an unmarked header image, and another organisation never wins', async () => {
  const ld = (graph: object[]) => `<script type="application/ld+json">${JSON.stringify({ '@graph': graph })}</script>`;
  const org = (logo: string, rest: object = {}) => ({ '@type': 'Organization', logo, ...rest });
  const own = org('/acme.png', { url: 'https://acme.example/' });
  const promo = '<header><a href="/"><img src="/hero.png" alt="Acme summer sale"></a></header>';
  assert.equal((await chosen(promo + ld([own]))).url, 'https://acme.example/acme.png');
  assert.equal((await chosen(ld([org('/other.png', { name: 'Other' }), own]))).url, 'https://acme.example/acme.png');
  assert.equal((await chosen(ld([org('/other.png', { name: 'Other' }), org('/a.png', { name: 'Acme LLC' })]))).url, 'https://acme.example/a.png');
  assert.equal((await chosen(ld([org('/x.png', { name: 'Other' })]))).url, null);
});

test('another company, a campaign or a nested publisher is never taken for the logo', async () => {
  for (const html of [
    // Shopify: a customer's logo in the page body.
    '<main><img src="/steve-madden-logo.svg" alt="Steve Madden logo"></main>',
    '<div class="customer-logos"><img src="/acme-logo.png" alt="Acme logo"></div>',
    // DEWA: a campaign logo in the header menu, linking to its own page.
    '<header><a href="/smart-response"><img src="/sr-logo.png" alt="Smart Response logo"></a></header>',
    '<header><img src="/iso-logo.png" alt="ISO 9001 logo"></header>',
    '<header><a href="https://other.example/"><img src="/x-logo.png"></a></header>',
    '<header><a href="/"><svg class="icon-menu"><path d="M0 0h9v9z"/></svg></a></header>',
    '<script type="application/ld+json">{"@type":"Review","publisher":{"@type":"Organization","logo":"/publisher.png"}}</script>',
    '<script type="application/ld+json">{"@type":"Organization","url":"https://other.example","logo":"/other.png"}</script>',
  ])
    assert.deepEqual((await chosen(html)).asked, [], html);
});

test('a sale in the menu corner or a shared common word does not beat the declared logo', async () => {
  const declared = (name: string) =>
    `<script type="application/ld+json">{"@type":"Organization","name":"${name}","logo":"/declared.png"}</script>`;
  const asked: string[] = [];
  const look = async (html: string, company: string) => {
    asked.length = 0;
    await collectBrand(html, 'https://acme.example/', async (url) => (asked.push(url), null), { company });
    return asked[0];
  };
  const corner = '<header><a class="navbar-brand" href="/"><img src="/sale.png" alt="Acme summer sale"></a></header>';
  assert.equal(await look(declared('Acme') + corner, 'Acme'), 'https://acme.example/declared.png');
  assert.equal(await look(corner, 'Acme'), 'https://acme.example/sale.png');
  for (const html of [
    corner.replace('navbar-brand', 'site-logo'),
    corner.replace('/sale.png', '/logos/sale.png'),
    '<header><a href="/"><img class="brand-banner" src="/sale.png"></a></header>',
  ])
    assert.equal(await look(declared('Acme') + html, 'Acme'), 'https://acme.example/declared.png');
  assert.equal(await look(declared('Other LLC'), 'Royal Group LLC'), undefined);
  assert.equal(await look(declared('Other SARL'), 'Royal Group SARL'), undefined);
  assert.equal(await look(declared('Other L.L.C'), 'Royal Trading L.L.C.'), undefined);
  assert.equal(await look(declared('The Other Group'), 'The Zenith Group'), undefined);
  assert.equal(await look(declared('Zenith LLC'), 'The Zenith Group'), 'https://acme.example/declared.png');
});
test('a logo elsewhere on the page needs the name of the company or its domain', async () => {
  const body = '<main><img src="/files/acme-logo.png"></main>';
  assert.equal((await chosen(body)).url, 'https://acme.example/files/acme-logo.png');
  assert.equal((await chosen(body, 'https://www.other.co.ae/')).url, null);
  const named = '<main><img src="/a.png" class="logo" alt="Blue Harbour"></main>';
  assert.equal((await chosen(named, 'https://bh.ae/', 'Blue Harbour LLC')).url, 'https://bh.ae/a.png');
});

test('addresses follow <base>, lazy images are read and an inline svg needs no request', async () => {
  const lazy = '<base href="https://cdn.example/v2/"><header><img class="logo" src="data:image/gif;base64,R0lGOD" data-src="a/logo.png"></header>';
  assert.equal((await chosen(lazy)).url, 'https://cdn.example/v2/a/logo.png');
  const inline = await chosen(`<header><a href="/" aria-label="Acme">${svgLogo()}</a></header>`);
  assert.equal(inline.url, '');
  assert.deepEqual(inline.asked, []);
});

test('colours: formats, variables, merging, and no greys, defaults or status colours', async () => {
  const brand = await styles(`
    :root { --a: var(--b); --b: var(--a); --base: 23 99 88; --brand-primary: rgb(var(--base)); --bs-blue: #0d6efd; }
    a { color: var(--a); background: var(--none, #1d4ed8); }
    .btn { background: #19685d; }
    .chip { color: hsl(355, 78%, 56%); background: #12345610; }
    .btn-primary { background: #0d6efd; } .error { color: #ff0000; }
    p { color: #333; background: #fafafa; }
  `);
  assert.deepEqual(brand.colours.slice(0, 1), ['#176358']);
  assert.deepEqual([...brand.colours].sort(), ['#176358', '#1d4ed8', '#e63746'].sort());
  assert.deepEqual((await styles('body{color:#222;background:#fff}')).colours, []);
});

test('theme comes from the page background, not from a dark-mode rule', async () => {
  assert.equal((await styles('html{background:#0b1120}')).theme, 'dark');
  assert.equal(
    (await styles('body{background:#fff} @media (prefers-color-scheme: dark){body{background:#000}}')).theme,
    'light',
  );
  assert.equal((await styles('h1{color:#176358}')).theme, null);
});

test('fonts skip icon, generic and system fonts, and fall back to Google Fonts', async () => {
  const link = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400&amp;family=Space+Grotesk">';
  const fonts = (await styles(
    'h1{font-family:"Font Awesome 6 Free","Playfair <i>Display</i>",serif} body{font-family:-apple-system,"Segoe UI",Roboto}', link,
  )).fonts;
  assert.match(fonts.heading, /^[A-Za-z0-9 -]{1,60}$/);
  assert.equal(fonts.body, 'Inter');
  assert.equal((await styles(`h2{font-family:"${'A'.repeat(80)}"}`)).fonts.heading.length, 60);
});

test('svg: nothing that loads files or multiplies work survives', () => {
  const wrap = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">${body}</svg>`;
  const clean = cleanSvg(
    wrap(`<image href="file:///etc/passwd"/><g filter="url(#f)" clip-path="url(#c)" onload="x()" style="fill:url(http://x/y);mask:url(#m)"><path d="M0 0h9" fill="url(#g)" stroke="url(data:x)"/></g>
      <pattern id="p"><rect/></pattern><clipPath id="c"><path clip-path="url(#d)" d="M0 0h9"/></clipPath><use xlink:href="https://x/y#z"/><style>.a{fill:url(#g)}.b{clip-path:url(#c)}@import "x"</style>`),
  );
  assert.doesNotMatch(clean, /image|passwd|filter|onload|http:\/\/x|https:|data:|pattern|import|url\(#[dm]\)/);
  assert.match(clean, /fill="url\(#g\)"/);
  assert.match(clean, /<g clip-path="url\(#c\)"/);
  assert.equal(cleanSvg(wrap('<use href="#a"/>'.repeat(13))), '');
  assert.equal(cleanSvg(wrap('<g/>'.repeat(5001))), '');
  assert.equal(cleanSvg('<svg><g></svg>'), '');
  assert.equal(cleanSvg('<svg></svg><svg></svg>'), '');
  assert.equal(cleanSvg('<p>no</p>'), '');
});

test('a white logo is marked as light, a dark logo on white is not', async () => {
  assert.equal((await renderLogo(Buffer.from(svgLogo('#ffffff'))))?.light, true);
  assert.equal((await renderLogo(logo))?.light, false);
  const onWhite = makePngFromSvg('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#fff"/><path d="M9 9h9v9z" fill="#777"/></svg>');
  assert.equal((await renderLogo(onWhite))?.light, false);
});

test('requests are limited, failures are skipped and logo colours are used', async () => {
  const sheets = ['a', 'b', 'c', 'theme', 'main', 'custom', 'global'].map((n) => `<link rel="stylesheet" href="/${n}.css">`).join('');
  const html = `${sheets}<link rel="stylesheet" media="print" href="/print.css"><link rel="stylesheet" href="/font-awesome.css">
    <header>${[1, 2, 3, 4, 5, 6, 7].map((n) => `<img class="logo" src="/${n}.png">`).join('')}</header>`;
  const asked: string[] = [];
  const { brand, logo_png } = await collectBrand(html, 'https://acme.example/', async (url) => {
    const name = new URL(url).pathname;
    asked.push(name);
    if (name === '/theme.css') throw new Error('offline');
    if (name.endsWith('.css')) return Buffer.from('@import url(/more.css); a{color:#176358}');
    if (name === '/1.png') throw new Error('timeout');
    return name === '/3.png' ? logo : null;
  });
  assert.deepEqual(asked.filter((n) => n.endsWith('.css')).sort(), ['/custom.css', '/global.css', '/main.css', '/theme.css']);
  assert.deepEqual(asked.filter((n) => n.endsWith('.png')), ['/1.png', '/2.png', '/3.png']);
  assert.ok(logo_png);
  assert.deepEqual(brand.colours, ['#176358']);
  const failed: string[] = [];
  const none = await collectBrand(html, 'https://acme.example/', async (url, kind) => (kind === 'image' && failed.push(url), null));
  assert.equal(failed.length, 5);
  assert.equal(none.brand.logo, null);
  const next = await collectBrand(html, 'https://acme.example/', async () => logo, { accept: () => false });
  assert.equal(next.brand.logo, null);
});

test('hostile pages, styles and images stay fast', async () => {
  const mb = 1024 * 1024;
  const fill = (text: string, size = 2 * mb) => text.repeat(Math.ceil(size / text.length));
  const pages = [
    fill('<div>') , fill('<a "'), fill('<a x="'), fill('<!--'), fill('<'), fill('<svg>'), fill('<style>'), fill('<div class=logo>') ,
    fill('</b><i>'), '<svg>' + fill('<title', 99_000) + '</svg>', fill('<header><a href="/"><img class="logo" src="x">'),
    '<style>' + fill('/*', mb), '<style>' + fill('a{', mb), '<style>' + fill('a{}', mb), '<style>' + fill('a{b:c}', mb), '<style>' + fill('a{color:rgb(', mb), '<style>' + fill('var(--a,(', mb),
    '<style>' + fill('a{--b:var(--b) var(--b) var(--b);color:var(--b)}', mb), '<style>' + fill('@media (', mb),
    `<style>${Array.from({ length: 40_000 }, (_, i) => `a{color:#${(i * 419).toString(16).padStart(6, '0')}}`).join('')}</style>`,
  ].map((page) => (page.startsWith('<style>') && !page.endsWith('</style>') ? page + '</style>' : page));
  for (const page of pages) {
    const start = performance.now();
    await collectBrand(page, 'https://acme.example/', async () => null);
    assert.ok(performance.now() - start < 4000, page.slice(0, 40) + ' took ' + Math.round(performance.now() - start));
  }
  for (const body of [fill('<g ', 250_000), fill('<g a="', 250_000), fill('<!--', 250_000), fill('<x>', 250_000), fill('<text>&', 250_000),
    '<style>' + fill('a:url(', 250_000),
    '<mask id="m">' + fill('<path d="M0 0h99v99"/>', 80_000) + '</mask>' + fill('<g mask="url(#m)"><path d="M0 0h99v99"/></g>', 80_000),
    '<clipPath id="m">' + fill('<path d="M0 0h99v99"/>', 9_000) + '</clipPath>' + fill('<path clip-path="url(#m)" d="M0 0h99v99"/>', 1_800)]) {
    const start = performance.now();
    await renderLogo(Buffer.from(`<svg width="99" height="99">${body}</svg>`));
    assert.ok(performance.now() - start < 4000, body.slice(0, 20));
  }
});

test('a picture that stops the drawing library costs only that logo', async () => {
  const logo = (extra: string) =>
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><path d="M9 9h90v60z" fill="#176358"/>${extra}</svg>`);
  // Both lie wholly outside the canvas, which ends the process that draws them.
  const faded = logo('<g opacity=".5"><rect x="500" width="20" height="20"/><rect x="530" width="20" height="20"/></g>');
  const clipped = logo('<clipPath id="c"><rect x="500" width="50" height="50"/></clipPath><g clip-path="url(#c)"><rect x="500" width="20" height="20"/></g>');
  const drawn = await Promise.all([faded, logo(''), clipped, logo('')].map(renderLogo));
  assert.deepEqual(drawn.map((image) => image?.width ?? null), [null, 400, null, 400]);
  assert.deepEqual(drawn[1], drawn[3]);
  const { brand } = await collectBrand(
    '<header><img class="logo" src="/bad.svg"><img class="logo" src="/good.svg"></header>',
    'https://acme.example/',
    async (url) => (url.endsWith('bad.svg') ? faded : url.endsWith('good.svg') ? logo('') : null),
  );
  assert.equal(brand.logo?.source_url, 'https://acme.example/good.svg');
});

test('renderLogo sanitizes hostile SVG, rejects DOCTYPE/ENTITY, and re-encodes images', async () => {
  // SVG with script, foreignObject, @import, external href/xlink:href/url() + valid local gradient #g
  const hostileSvg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 800 200">
      <style>
        @import url("https://evil.example/a.css");
        .x { fill: url("https://evil.example/evil.svg#f"); }
      </style>
      <script>alert("xss")</script>
      <foreignObject width="100" height="100"><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject>
      <image href="https://evil.example/track.png" width="50" height="50"/>
      <image xlink:href="file:///etc/passwd" width="50" height="50"/>
      <defs>
        <linearGradient id="g"><stop offset="0%" stop-color="#176358"/><stop offset="100%" stop-color="#176358"/></linearGradient>
      </defs>
      <rect width="500" height="200" fill="url(#g)" onload="alert(1)"/>
    </svg>
  `);
  const svgOut = await renderLogo(hostileSvg);
  assert.ok(svgOut);
  assert.equal(svgOut.width, 400);
  assert.equal(svgOut.height, 100);
  assert.deepEqual(imageSize(svgOut.png, 'image/png'), { width: 400, height: 100 });
  assert.equal(svgOut.colours.length, 1);

  // DOCTYPE and ENTITY must be refused.
  const doctypeSvg = Buffer.from(
    '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#176358"/></svg>',
  );
  assert.equal(await renderLogo(doctypeSvg), null);

  // Oversized SVG (> 300 KB) refused.
  const hugeSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><!--${'a'.repeat(310 * 1024)}--><rect width="40" height="40" fill="#176358"/></svg>`,
  );
  assert.equal(await renderLogo(hugeSvg), null);

  // Valid PNG re-encoded (scaled down from 600x300 -> 400x200, never returns original bytes).
  const bigPng = makePngFromSvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect x="0" y="0" width="300" height="300" fill="#e63946"/><rect x="300" y="0" width="300" height="300" fill="#1d4ed8"/></svg>',
  );
  const pngOut = await renderLogo(bigPng);
  assert.ok(pngOut);
  assert.equal(pngOut.width, 400);
  assert.equal(pngOut.height, 200);
  assert.ok(!pngOut.png.equals(bigPng));
  assert.equal(pngOut.colours.length, 2);

  // Cut-off and looping JPEG headers.
  for (const hex of ['ffd8ff', 'ffd8ffe00000ffe00000', 'ffd8ffc0ffff08'])
    assert.equal(await renderLogo(Buffer.from(hex, 'hex')), null);
  // A second frame, or fill bytes, must not hide the real size from the check.
  const frame = (side: string) => 'ffc0000b08' + side + side + '01011100';
  for (const hex of ['ffd8' + frame('0040') + frame('ffff') + 'ffda0008010100003f00', 'ffd8ffff' + frame('ffff').slice(2) + 'ffda0008010100003f00'])
    assert.equal(await renderLogo(Buffer.from(hex, 'hex')), null);
  // Oversized GIF header refused before decoding.
  const oversizedGif = Buffer.from('4749463839618813200000000000003b', 'hex');
  assert.equal(await renderLogo(oversizedGif), null);
  // Fully transparent, and one flat block: neither is a logo.
  const plain = (fill: string) =>
    makePngFromSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="${fill}"/></svg>`);
  assert.equal(await renderLogo(plain('none')), null);
  assert.equal(await renderLogo(plain('#176358')), null);
});

test('renderLogo refuses oversized/undersized PNG headers before decoding and wrong signatures', async () => {
  // 5000x5000 PNG header with no IDAT — refused before decoding by header check.
  const oversized = makeFakePngHeader(5000, 100);
  assert.equal(await renderLogo(oversized), null);

  // Too small (< 16 px).
  const tiny = makeFakePngHeader(12, 12);
  assert.equal(await renderLogo(tiny), null);

  // Over 1 MB refused.
  const over1Mb = Buffer.concat([makeFakePngHeader(64, 64), Buffer.alloc(1024 * 1024)]);
  assert.equal(await renderLogo(over1Mb), null);

  // Wrong signatures (HTML, random bytes, ICO).
  assert.equal(await renderLogo(Buffer.from('<html><body>not an image</body></html>')), null);
  assert.equal(await renderLogo(Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10])), null);
  assert.equal(await renderLogo(Buffer.alloc(0)), null);

  // WebP signature with valid header (16x16 VP8L) -> resvg cannot decode WebP, returns null cleanly.
  const webp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64');
  assert.equal(await renderLogo(webp), null);
});
