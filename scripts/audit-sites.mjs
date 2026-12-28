// Public GET diagnostics only. No app, jobs, model calls or existing company data.
// node --import tsx --import ./tests/env.ts scripts/audit-sites.mjs
import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectAudit } from '../server/audit-company.ts';
import { openDatabase } from '../server/database.ts';
import { fetchWebsite, publicRequest } from '../server/network.ts';

const urls = readFileSync('failsites.txt', 'utf8')
  .split(/\r?\n/)
  .filter((line) => /^0 (200|30[127]) /.test(line))
  .map((line) => new URL(line.split(' ')[2]));
const trace = new AsyncLocalStorage();
channel('http.client.response.finish').subscribe(({ request, response }) => {
  const headers = response.headers;
  trace.getStore()?.push({
    host: request.host,
    robots: request.path === '/robots.txt',
    status: response.statusCode,
    type: headers['content-type'],
    length: headers['content-length'],
    encoding: headers['content-encoding'],
  });
});

async function probe(db, url) {
  const log = trace.getStore();
  const lead = {
    id: 1,
    project_id: 1,
    name: url.hostname.replace(/^www\./, '').split('.')[0],
    website: url.href,
    city: '',
    country: '',
    industry: '',
    contact_name: '',
    contact_email: '',
    contact_phone: '',
    company_phone: '',
    company_linkedin: '',
    address: '',
    notes: '',
    run: null,
  };
  try {
    const result = await collectAudit(db, lead, {
      robotsRequest: publicRequest,
      fetchWebsite: async (target, options) => {
        const page = await fetchWebsite(target, {
          ...options,
          onShortPage(text) {
            log.push({
              short: text.length,
              javascript: /javascript/i.test(text),
              cookies: /cookie/i.test(text),
            });
            options.onShortPage(text);
          },
        });
        log.push({ visible: page.content.length });
        return page;
      },
    });
    log.push(
      result.reason ?? {
        proofPages: result.data.fresh.length,
        firstChars: result.data.input.pages[0].text.length,
      },
    );
  } catch (error) {
    log.push({ code: error.code, error: error.message.slice(0, 120) });
  }
  console.log(url.hostname, JSON.stringify(log));
}

const dir = mkdtempSync(join(tmpdir(), 'imt-audit-probe-'));
const { db } = openDatabase(dir);
try {
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (urls.length) await trace.run([], () => probe(db, urls.shift()));
    }),
  );
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
