import { readFileSync } from 'node:fs';
import { readerShowsCountry } from '../server/reader-proof';

const path = process.argv[2];
if (!path) throw new Error('Usage: tsx scripts/check-country-corpus.ts country-corpus.json');
const { mustPass, mustFail } = JSON.parse(readFileSync(path, 'utf8')) as {
  mustPass: { country: string; quote: string }[];
  mustFail: [string, string][];
};
const refused = mustPass.filter(({ country, quote }) => !readerShowsCountry(country, quote));
const accepted = mustFail.filter(([country, quote]) => readerShowsCountry(country, quote));
console.log(`Accepted ${mustPass.length - refused.length}/${mustPass.length} locations`);
console.log(`Refused ${mustFail.length - accepted.length}/${mustFail.length} non-locations`);
if (refused.length || accepted.length) {
  console.error({ refused, accepted });
  process.exitCode = 1;
}
