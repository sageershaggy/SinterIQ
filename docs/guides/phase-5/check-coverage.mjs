#!/usr/bin/env node
/**
 * Phase 5 guide coverage and hygiene checker.
 *
 * Modeled on docs/guides/phase-2/check-coverage.mjs.
 *
 * Verifies:
 * 1. Every acceptance item in docs/plans/imt-v2/phase-5/task-01..03-*.md has at least one
 *    test case row in docs/guides/phase-5/test-guide.md citing its ID (e.g. 5.1-A1) and
 *    task acceptance reference (e.g. "5.1, acceptance 1").
 * 2. Every local screenshot referenced via Markdown image syntax in user-guide.md or
 *    test-guide.md exists under docs/guides/phase-5/img/. (Pass --require-screenshots after
 *    sandbox deployment to also require at least one local screenshot.)
 * 3. test-companies.csv uses only fictional example.com / example.org / example.net domains
 *    and 555 phone numbers.
 * 4. Neither guide contains obvious secrets, credentials, or passwords.
 *
 * Usage:
 *   node docs/guides/phase-5/check-coverage.mjs
 *   node docs/guides/phase-5/check-coverage.mjs --require-screenshots
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const phaseDir = path.join(repoRoot, 'docs', 'plans', 'imt-v2', 'phase-5');
const guidesDir = __dirname;
const testGuidePath = path.join(guidesDir, 'test-guide.md');
const userGuidePath = path.join(guidesDir, 'user-guide.md');
const csvPath = path.join(guidesDir, 'test-companies.csv');
const requireScreenshots = process.argv.includes('--require-screenshots');

const errors = [];

// 1. Collect acceptance items from Phase 5 feature tasks (task-01 through task-03).
const taskFiles = fs
  .readdirSync(phaseDir)
  .filter((name) => /^task-0[1-3]-.*\.md$/.test(name))
  .sort();

if (taskFiles.length !== 3) {
  errors.push(`Expected 3 Phase 5 feature task files (task-01..03), found ${taskFiles.length}.`);
}

function extractAcceptanceItems(filePath, taskNum) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const items = [];
  let inAcceptance = false;
  let current = null;

  for (const line of lines) {
    if (/^##\s+Acceptance\s*$/i.test(line)) {
      inAcceptance = true;
      continue;
    }
    if (inAcceptance && /^##\s+/.test(line)) {
      break;
    }
    if (!inAcceptance) continue;

    const match = line.match(/^\s*-\s+\[[ xX]\]\s+(.+)$/);
    if (match) {
      if (current) items.push(current);
      current = match[1].trim();
    } else if (current && /^\s{2,}\S/.test(line)) {
      current += ' ' + line.trim();
    }
  }
  if (current) items.push(current);

  return items.map((text, idx) => {
    const index = idx + 1;
    return {
      task: `5.${taskNum}`,
      index,
      id: `5.${taskNum}-A${index}`,
      citation: `5.${taskNum}, acceptance ${index}`,
      text,
    };
  });
}

const acceptanceItems = [];
for (const file of taskFiles) {
  const match = file.match(/^task-0([1-3])-/);
  const taskNum = Number(match[1]);
  const items = extractAcceptanceItems(path.join(phaseDir, file), taskNum);
  if (items.length === 0) {
    errors.push(`No acceptance items found in ${file}.`);
  }
  acceptanceItems.push(...items);
}

// 2. Verify test-guide.md covers every acceptance item.
if (!fs.existsSync(testGuidePath)) {
  errors.push(`Missing ${testGuidePath}`);
} else {
  const testGuide = fs.readFileSync(testGuidePath, 'utf8');
  const tableRows = testGuide
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('|'));

  console.log(`Phase 5 acceptance coverage (${acceptanceItems.length} items across ${taskFiles.length} tasks):`);
  console.log('');

  let covered = 0;
  for (const item of acceptanceItems) {
    const escapedId = item.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedCitation = item.citation.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const idRe = new RegExp(`\\|\\s*${escapedId}\\s*\\|`);
    const citeRe = new RegExp(escapedCitation, 'i');

    const matchedRow = tableRows.find((row) => idRe.test(row) && citeRe.test(row));
    if (matchedRow) {
      covered += 1;
      console.log(`  [OK]   ${item.id.padEnd(7)} (${item.citation}) — ${item.text}`);
    } else {
      errors.push(`Missing test case row for ${item.id} (${item.citation}): ${item.text}`);
      console.log(`  [MISS] ${item.id.padEnd(7)} (${item.citation}) — ${item.text}`);
    }
  }
  console.log('');
  console.log(`Covered: ${covered}/${acceptanceItems.length}`);
}

// 3. Verify image references in both guides exist, and run secret / credential checks.
const guideFiles = [userGuidePath, testGuidePath];
let localScreenshotCount = 0;

for (const guidePath of guideFiles) {
  if (!fs.existsSync(guidePath)) {
    errors.push(`Missing ${guidePath}`);
    continue;
  }
  const content = fs.readFileSync(guidePath, 'utf8');
  const imgMatches = [...content.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)];
  for (const m of imgMatches) {
    const rel = m[1].trim();
    if (/^https?:\/\//i.test(rel)) continue;
    localScreenshotCount += 1;
    const resolved = path.resolve(guidesDir, rel);
    if (!fs.existsSync(resolved)) {
      errors.push(`Broken image link in ${path.basename(guidePath)}: ${rel}`);
    }
  }

  // 4. Secret / credential sanity check.
  const secretPatterns = [
    { name: 'OpenRouter/OpenAI key', re: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
    { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
    { name: 'Private key header', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    { name: 'Hardcoded password assignment', re: /\bpassword\s*[:=]\s*['"][^'"]{6,}['"]/i },
    { name: 'Bearer token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/ },
  ];
  for (const check of secretPatterns) {
    if (check.re.test(content)) {
      errors.push(`Possible secret (${check.name}) found in ${path.basename(guidePath)}.`);
    }
  }
}

if (requireScreenshots && localScreenshotCount === 0) {
  errors.push('No local screenshots referenced in user-guide.md or test-guide.md (--require-screenshots).');
} else if (localScreenshotCount === 0) {
  console.log('Screenshots: 0 linked (pending sandbox deploy and capture).');
} else {
  console.log(`Screenshots: ${localScreenshotCount} local reference(s) verified.`);
}

// 5. Verify test-companies.csv uses only fictional domains and 555 phone numbers.
if (!fs.existsSync(csvPath)) {
  errors.push(`Missing ${csvPath}`);
} else {
  const csvLines = fs.readFileSync(csvPath, 'utf8').trim().split(/\r?\n/);
  if (csvLines.length < 2) {
    errors.push('test-companies.csv has no data rows.');
  }
  const headers = csvLines[0].split(',');
  const siteIdx = headers.indexOf('website');
  const emailIdx = headers.indexOf('contact_email');
  const phoneIdx = headers.indexOf('contact_phone');

  if (siteIdx === -1 || emailIdx === -1 || phoneIdx === -1) {
    errors.push('test-companies.csv is missing one of website, contact_email, or contact_phone headers.');
  } else {
    for (let i = 1; i < csvLines.length; i++) {
      const cols = csvLines[i].split(',');
      const site = (cols[siteIdx] || '').trim();
      const email = (cols[emailIdx] || '').trim();
      const phone = (cols[phoneIdx] || '').trim();

      if (site && !/^https:\/\/[a-z0-9-]+\.example\.(com|org|net)$/i.test(site)) {
        errors.push(`Row ${i + 1}: website "${site}" must use example.com/org/net.`);
      }
      if (email && !/^[a-z0-9._-]+@[a-z0-9-]+\.example\.(com|org|net)$/i.test(email)) {
        errors.push(`Row ${i + 1}: email "${email}" must use example.com/org/net.`);
      }
      if (phone && !/\b555\b/.test(phone)) {
        errors.push(`Row ${i + 1}: phone "${phone}" must use a 555 number.`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error('\nCoverage check FAILED:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log('All Phase 5 acceptance items, screenshot checks, CSV rules, and secret checks passed.');
