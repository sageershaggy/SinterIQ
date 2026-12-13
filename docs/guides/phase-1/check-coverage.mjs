#!/usr/bin/env node
/**
 * Phase 1 guide coverage and hygiene checker.
 *
 * Verifies:
 * 1. Every acceptance item in docs/plans/imt-v2/phase-1/task-01..14,16,17-*.md has at least one
 *    test case row in docs/guides/phase-1/test-guide.md citing its ID (e.g. 1.1-A1) and
 *    task acceptance reference (e.g. "1.1, acceptance 1").
 * 2. Every local screenshot referenced in user-guide.md or test-guide.md exists under
 *    docs/guides/phase-1/img/.
 * 3. test-companies.csv uses only fictional example.com / example.org / example.net domains
 *    and 555 phone numbers.
 * 4. Neither guide contains obvious secrets or credentials.
 *
 * Usage: node docs/guides/phase-1/check-coverage.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const phaseDir = path.join(repoRoot, 'docs', 'plans', 'imt-v2', 'phase-1');
const guidesDir = __dirname;
const testGuidePath = path.join(guidesDir, 'test-guide.md');
const userGuidePath = path.join(guidesDir, 'user-guide.md');
const csvPath = path.join(guidesDir, 'test-companies.csv');

const errors = [];

// 1. Collect acceptance items from Phase 1 feature tasks (task-01..14, task-16, task-17).
const taskFileRe = /^task-(0[1-9]|1[0-4]|1[67])-.*\.md$/;
const taskFiles = fs
  .readdirSync(phaseDir)
  .filter((name) => taskFileRe.test(name))
  .sort((a, b) => {
    const numA = Number(a.match(/^task-(\d+)-/)[1]);
    const numB = Number(b.match(/^task-(\d+)-/)[1]);
    return numA - numB;
  });

if (taskFiles.length !== 16) {
  errors.push(
    `Expected 16 Phase 1 feature task files (task-01..14, 16, 17), found ${taskFiles.length}.`,
  );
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
      task: `1.${taskNum}`,
      index,
      id: `1.${taskNum}-A${index}`,
      citation: `1.${taskNum}, acceptance ${index}`,
      text,
    };
  });
}

const acceptanceItems = [];
for (const file of taskFiles) {
  const match = file.match(/^task-(\d+)-/);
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

  console.log(
    `Phase 1 acceptance coverage (${acceptanceItems.length} items across ${taskFiles.length} tasks):`,
  );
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
      console.log(`  [OK]   ${item.id.padEnd(8)} (${item.citation}) — ${item.text}`);
    } else {
      errors.push(`Missing test case row for ${item.id} (${item.citation}): ${item.text}`);
      console.log(`  [MISS] ${item.id.padEnd(8)} (${item.citation}) — ${item.text}`);
    }
  }
  console.log('');
  console.log(`Covered: ${covered}/${acceptanceItems.length}`);
}

// 3. Verify image references in both guides exist.
const guideFiles = [userGuidePath, testGuidePath];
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
  ];
  for (const check of secretPatterns) {
    if (check.re.test(content)) {
      errors.push(`Possible secret (${check.name}) found in ${path.basename(guidePath)}.`);
    }
  }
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

if (errors.length > 0) {
  console.error('\nCoverage check FAILED:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log('All Phase 1 acceptance items, screenshots, CSV rules, and secret checks passed.');
