import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pageFacts } from '../server/company-page-facts';
import { openDatabase } from '../server/database';
import { savedFacts } from '../server/intro-video-script';

const site = 'https://larkfieldpantry.co.uk/';
const menu = 'Home Shop Offers Recipes Trade Contact My basket Sign in';
const footer = 'Subscribe for news from us Terms Sitemap Follow us on every channel you like today.';

test('a video gets sentences from pages its DNA answers did not quote, without menus or contact details', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-facts-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.pragma('foreign_keys = OFF');
  const add = (url: string, text: string, superseded: string | null = null, days = 0) =>
    db
      .prepare(
        "INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,superseded_at) VALUES(1,1,'website',?,?,'x',?,?)",
      )
      .run(url, `${menu} ${text} ${footer}`, new Date(Date.now() - days * 86_400_000).toISOString(), superseded);
  const known = 'Larkfield Pantry is a family shop that sells fresh food from farms close to town.';
  const trade = 'Our trade desk supplies cafes, hotels and schools across the county with fresh vegetables every morning.';
  add(site, known + ' We open early on market days so that people can shop before they go to work.');
  add(site + 'trade-orders?from=menu', trade + ' Ask Robin Ashdown about a trade account and the prices that go with it. Send your weekly order to orders@larkfieldpantry.co.uk before noon on Friday please. Call our trade desk on 01632 960 123 when your order changes on the day.');
  add(site + 'products/plums', 'These plums come from a small orchard and are picked by hand in late summer.');
  add(site + 'our-team', 'Morgan Peel has looked after the vegetable counter with great care since the shop first opened.');
  add(site + 'offers', 'A box of mixed vegetables for the whole week now costs only AED 40 for every family.');
  // Both pages share their first words. Without them the sentence would say the opposite.
  add(site + 'delivery-east', 'We can no longer accept orders for fresh bread and dairy from local farms for Thursday delivery.');
  add(site + 'delivery-west', 'We can no longer accept orders for whole cheeses and butter from the valley for Sunday delivery.');
  // A menu in capitals does not hide the words that turn the sentence round.
  for (const page of ['north', 'south'])
    add(site + 'delivery-' + page, `Home Shop Offers Contact We No Longer Offer Free Delivery to local businesses across the ${page} side of town.`);
  add(site + 'service', 'We used to offer a repair service for kitchen scales in the shop next door.');
  add(site + 'old', 'We used to run a second shop on the other side of the river until last year.', 'then');
  add(site + 'wholesale', 'Our wholesale counter supplies restaurants in the valley with whole cheeses every single week.', null, 45);
  add('https://another-pantry.co.uk/', 'Another company bakes its bread at night and brings it to shops before sunrise.');
  const lead = { id: 1, project_id: 1, website: site };
  const screen = (text: string) => text.replaceAll('Robin Ashdown', '[redacted]');
  const facts = pageFacts(db, lead, screen, [known]);
  assert.deepEqual(facts, [
    { id: 'P1', quote: trade, url: site + 'trade-orders' },
    { id: 'P2', quote: 'We open early on market days so that people can shop before they go to work.', url: site },
  ]);
  assert.deepEqual(pageFacts(db, { ...lead, website: '' }, screen, []), []);
});

test('a script written before page facts were added can still be approved', () => {
  const dna = [{ id: 'F1', quote: 'One', url: site }];
  const all = [...dna, { id: 'P1', quote: 'Two', url: site }];
  assert.deepEqual(savedFacts(JSON.stringify(all), all), all);
  // It keeps to what its reviewer saw.
  assert.deepEqual(savedFacts(JSON.stringify(dna), all), dna);
  assert.equal(savedFacts(JSON.stringify([{ ...dna[0], quote: 'Changed' }]), all), null);
  assert.equal(savedFacts(JSON.stringify([all[1]]), all), null);
});
