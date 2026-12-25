import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { companyPhotos, pagePhotos } from '../server/company-photos';
import { openDatabase } from '../server/database';

const site = 'https://kestrel.example/';
const webp = (size = 20_000, width = 1200, height = 800) => {
  const b = Buffer.alloc(size, 7);
  b.write('RIFF', 0, 'latin1');
  b.write('WEBPVP8X', 8, 'latin1');
  b[20] = 0;
  b.writeUIntLE(width - 1, 24, 3);
  b.writeUIntLE(height - 1, 27, 3);
  return b;
};

test('only pictures of the work on their own website are taken', () => {
  const html = `<img src="/pump.webp" alt="A pump being tested on a bench">
    <img src="data:image/gif;base64,AA" data-src="/hall.jpg" alt="">
    <img src="/logo.png" alt="Kestrel logo"><img src="/clients/other.jpg" alt="A happy client site here">
    <img src="/people/founder.jpg" alt="Portrait of our founder smiling"><img src="/small.jpg" width="80">
    <img src="https://cdn.other.example/stock.jpg" alt="A stock picture of some pump">
    <img src="/drawing.svg" alt="A line drawing of one pump"><img alt="no address">`;
  assert.deepEqual(
    pagePhotos(html, site + 'work').map((p) => [p.url, p.described]),
    [[site + 'pump.webp', true], [site + 'hall.jpg', false]],
  );
});

test('a small file that unpacks to a huge picture is refused, and odd markup stays cheap', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-size-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.pragma('foreign_keys = OFF');
  db.prepare(
    "INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz) VALUES(1,1,'website',?,'x','x','x',?)",
  ).run(site, zlib.gzipSync('<img src="/a.webp" alt="A pump on a bench">'));
  const take = (photo: Buffer) => companyPhotos(db, { id: 1, project_id: 1, website: site }, async () => photo);
  assert.equal((await take(webp())).length, 1);
  assert.equal((await take(webp(20_000, 16_000, 16_000))).length, 0);
  assert.equal((await take(webp(20_000, 5900, 5900))).length, 0);
  assert.equal((await take(webp(20_000, 200, 150))).length, 0);
  const started = Date.now();
  pagePhotos('<img'.repeat(400_000), site);
  pagePhotos('<img ' + 'a'.repeat(1_500_000) + '>', site);
  pagePhotos('<img src="/a.jpg">'.repeat(80_000), site);
  assert.ok(Date.now() - started < 1500);
});

test('a moving picture is refused, because it would run on its own clock', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.pragma('foreign_keys = OFF');
  db.prepare("INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz) VALUES(1,1,'website',?,'x','x','x',?)").run(
    site, zlib.gzipSync('<img src="/turning.webp" alt="A pump turning on the bench">'),
  );
  const moving = webp();
  moving[20] = 2;
  const take = (photo: Buffer) => companyPhotos(db, { id: 1, project_id: 1, website: site }, async () => photo);
  assert.equal((await take(webp())).length, 1);
  assert.equal((await take(moving)).length, 0);
  // A PNG with long text before the part that says it is animated.
  const part = (kind: string, data: Buffer) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    return Buffer.concat([size, Buffer.from(kind, 'latin1'), data, Buffer.alloc(4)]);
  };
  const head = Buffer.from([0, 0, 4, 176, 0, 0, 3, 32, 8, 2, 0, 0, 0]);
  const png = (...extra: Buffer[]) => Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), part('IHDR', head), part('tEXt', Buffer.alloc(14_000, 97)), ...extra, part('IDAT', Buffer.alloc(9000)), part('IEND', Buffer.alloc(0)),
  ]);
  assert.equal((await take(png())).length, 1);
  assert.equal((await take(png(part('acTL', Buffer.alloc(8))))).length, 0);
});

test('only described photos are used, each is checked, and a failed one is skipped', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const stamp = new Date().toISOString();
  db.pragma('foreign_keys = OFF');
  const add = (url: string, html: string, superseded: string | null = null) =>
    db
      .prepare(
        "INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,html_gz,superseded_at) VALUES(1,1,'website',?,'x','x',?,?,?)",
      )
      .run(url, stamp, zlib.gzipSync(html), superseded);
  add(site, '<img src="/plain.webp"><img src="/bench.webp" alt="Hannah tests a pump on the bench"><img src="/gone.webp" alt="A pump that is no longer online"><img src="/unknown.webp">');
  add(site + 'about', '<img src="/plain.webp" alt="Two people packing a pump"><img src="/text.webp" alt="A page and not a picture"><img src="/cut.png" alt="A pump picture that broke off"><img src="/tiny.webp" alt="A very small thumbnail picture">');
  add(site + 'old', '<img src="/old.webp" alt="A pump from the old website">', stamp);
  add('https://other.example/', '<img src="/x.webp" alt="A pump of another company">');
  const asked: string[] = [];
  const photos = await companyPhotos(
    db,
    { id: 1, project_id: 1, website: site },
    async (url) => {
      asked.push(url);
      if (url.endsWith('gone.webp')) throw new Error('offline');
      // A PNG that ends in the middle of its header.
      if (url.endsWith('cut.png')) return Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      if (url.endsWith('text.webp')) return Buffer.alloc(20_000, 60);
      return webp(url.endsWith('tiny.webp') ? 900 : undefined);
    },
  );
  assert.deepEqual(
    photos.map((p) => [p.name, p.about]),
    [['photo1', 'Two people packing a pump'], ['photo2', 'Hannah tests a pump on the bench']],
  );
  assert.ok(photos.every((p) => p.data.startsWith('data:image/webp;base64,')));
  assert.ok(!asked.some((url) => /old|other|unknown/.test(url)));
  assert.deepEqual(await companyPhotos(db, { id: 1, project_id: 1, website: '' }, async () => webp()), []);
});
