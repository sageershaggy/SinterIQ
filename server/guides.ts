import express, { type Express } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DB } from './database';
import { SANDBOX_GUIDES_ORIGIN, type GuideMode } from '../shared/guides';

export { SANDBOX_GUIDES_ORIGIN };

const DEFAULT_GUIDES_DIR = fileURLToPath(new URL('../docs/guides', import.meta.url));
const ALLOWED_PHASES = [
  'phase-1',
  'phase-2',
  'phase-3',
  'phase-4',
  'phase-5',
  'phase-6',
  'assistant',
  'parity',
] as const;
type AllowedPhase = (typeof ALLOWED_PHASES)[number];

function isAllowedPhase(phase: string): phase is AllowedPhase {
  return ALLOWED_PHASES.some((allowed) => allowed === phase);
}

function allowsAssets(phase: string): boolean {
  return phase !== 'parity' && isAllowedPhase(phase);
}

const SIMPLE_PNG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.png$/;
const LOCAL_IMAGE_TARGET_RE = /^(?:\.\/)?img\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.png)$/;
const ANCHOR_RE = /^#[a-zA-Z0-9_-]{1,80}$/;
const CROSS_GUIDE_RE =
  /^(?:\.\.\/){0,2}(?:(imt-guide-book)\.md|([a-z0-9-]+)\/(user-guide|test-guide|release-notes)\.md)(#[^#]*)?$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ESCAPABLE_PUNCT = new Set('\\|`*_{}[]()#+-.!><');

export function isSandboxGuidesOrigin(configuredOrigin: string | undefined): boolean {
  if (!configuredOrigin) return false;
  try {
    return new URL(configuredOrigin).origin === SANDBOX_GUIDES_ORIGIN;
  } catch {
    return false;
  }
}

export function guideBookEnabled(db: DB): boolean {
  return db.prepare("SELECT value FROM settings WHERE key='guide_book_enabled'").pluck().get() === '1';
}

// Only the configured origin can grant access to test material. Never use request headers.
export function guideMode(db: DB, origin: string): GuideMode {
  if (isSandboxGuidesOrigin(origin)) return 'sandbox';
  return guideBookEnabled(db) ? 'reader' : 'off';
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
}

function routeParam(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : '';
}

function phaseLabel(phase: string): string {
  if (phase === 'assistant') return 'Assistant';
  if (phase === 'parity') return 'Parity';
  const num = phase.slice('phase-'.length);
  return `Phase ${num}`;
}

function resolveContainedFile(guidesDir: string, segments: string[]): string | null {
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(guidesDir);
  } catch {
    return null;
  }
  const candidate = path.resolve(rootReal, ...segments);
  let targetReal: string;
  try {
    targetReal = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
  if (!targetReal.startsWith(prefix)) return null;
  try {
    return fs.statSync(targetReal).isFile() ? targetReal : null;
  } catch {
    return null;
  }
}

function readGuideText(
  guidesDir: string,
  ...segments:
    | ['imt-guide-book.md']
    | [AllowedPhase, 'user-guide.md' | 'test-guide.md' | 'test-companies.csv' | 'release-notes.md']
): string | null {
  if (segments[1] === 'release-notes.md' && segments[0] !== 'parity') return null;
  if (segments[1] === 'test-companies.csv' && !allowsAssets(segments[0])) return null;
  const resolved = resolveContainedFile(guidesDir, segments);
  if (!resolved) return null;
  try {
    return fs.readFileSync(resolved, 'utf8');
  } catch {
    return null;
  }
}

function readGuidePng(guidesDir: string, phase: string, imageName: string): Buffer | null {
  if (!allowsAssets(phase) || !SIMPLE_PNG_RE.test(imageName)) return null;
  const resolved = resolveContainedFile(guidesDir, [phase, 'img', imageName]);
  if (!resolved) return null;
  try {
    const data = fs.readFileSync(resolved);
    if (data.length < PNG_SIGNATURE.length) return null;
    if (!data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return null;
    return data;
  } catch {
    return null;
  }
}

interface PhaseEntry {
  phase: AllowedPhase;
  label: string;
  title: string;
  hasUserGuide: boolean;
  hasTestGuide: boolean;
  hasReleaseNotes: boolean;
  hasCsv: boolean;
}

function extractHeading(markdown: string | null): string {
  if (!markdown) return '';
  const match = /^#\s+(.+?)\s*#*$/m.exec(markdown.replace(/\r\n?/g, '\n'));
  return match ? match[1].trim() : '';
}

function discoverPhases(guidesDir: string, sandbox: boolean): PhaseEntry[] {
  const entries: PhaseEntry[] = [];
  for (const phase of ALLOWED_PHASES) {
    const userPath = resolveContainedFile(guidesDir, [phase, 'user-guide.md']);
    const testPath = sandbox && resolveContainedFile(guidesDir, [phase, 'test-guide.md']);
    const csvPath = sandbox && allowsAssets(phase) && resolveContainedFile(guidesDir, [phase, 'test-companies.csv']);
    const notesPath = phase === 'parity' && resolveContainedFile(guidesDir, [phase, 'release-notes.md']);
    if (!userPath && !testPath && !csvPath && !notesPath) continue;

    const label = phaseLabel(phase);
    const primary = userPath ? 'user-guide.md' : testPath ? 'test-guide.md' : null;
    const title = primary && phase !== 'parity' && extractHeading(readGuideText(guidesDir, phase, primary));
    entries.push({
      phase,
      label,
      title: title || `${label} Guides`,
      hasUserGuide: Boolean(userPath),
      hasTestGuide: Boolean(testPath),
      hasReleaseNotes: Boolean(notesPath),
      hasCsv: Boolean(csvPath),
    });
  }
  return entries;
}

interface RenderOptions {
  sandbox?: boolean;
  images?: Set<string>;
}

// Only record images recognized by the Markdown parser, never examples inside code blocks.
function localImage(target: string, phase: string, options: RenderOptions) {
  if (!allowsAssets(phase)) return null;
  const image = LOCAL_IMAGE_TARGET_RE.exec(target.trim())?.[1];
  if (!image) return null;
  options.images?.add(image);
  return `/api/guides/${phase}/img/${image}`;
}

function resolveAllowedLink(
  target: string,
  phase: string,
  options: RenderOptions,
): { href: string; download: boolean } | null {
  const { sandbox } = options;
  const trimmed = target.trim();
  if (!trimmed || /[\s\\<>]/.test(trimmed)) return null;
  if (ANCHOR_RE.test(trimmed)) return { href: trimmed, download: false };
  // Links between the served guides: the book, or a user guide, test guide or release notes of
  // an allowlisted folder, written relative to the linking guide, with an optional section.
  const cross = CROSS_GUIDE_RE.exec(trimmed);
  if (cross) {
    const [, book, folder, doc, section = ''] = cross;
    if (!sandbox && doc === 'test-guide') return null;
    if (section && !ANCHOR_RE.test(section)) return null;
    if (book) return { href: '/api/guides/book' + section, download: false };
    if (!isAllowedPhase(folder) || (doc === 'release-notes' && folder !== 'parity')) return null;
    return { href: `/api/guides/${folder}/${doc}` + section, download: false };
  }
  if (!isAllowedPhase(phase)) return null;
  const cleaned = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
  if (sandbox && allowsAssets(phase) && cleaned === 'test-companies.csv') {
    return { href: `/api/guides/${phase}/test-companies.csv`, download: true };
  }
  if (cleaned === 'user-guide.md') {
    return { href: `/api/guides/${phase}/user-guide`, download: false };
  }
  if (sandbox && cleaned === 'test-guide.md') {
    return { href: `/api/guides/${phase}/test-guide`, download: false };
  }
  const href = localImage(trimmed, phase, options);
  return href ? { href, download: false } : null;
}

function findClosingInline(raw: string, start: number, marker: '**' | '*'): number {
  let i = start;
  while (i < raw.length) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      i += 2;
      continue;
    }
    if (raw[i] === '`') {
      let ticks = 1;
      while (i + ticks < raw.length && raw[i + ticks] === '`') ticks++;
      const close = raw.indexOf('`'.repeat(ticks), i + ticks);
      if (close !== -1) {
        i = close + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (marker === '**') {
      if (raw.startsWith('**', i)) return i;
    } else {
      if (raw.startsWith('**', i)) {
        i += 2;
        continue;
      }
      if (raw[i] === '*' && i > start && !/\s/.test(raw[i - 1])) return i;
    }
    i++;
  }
  return -1;
}

function parseBracketLink(
  raw: string,
  openBracket: number,
): { label: string; target: string; end: number } | null {
  let i = openBracket + 1;
  let bracketDepth = 1;
  while (i < raw.length && bracketDepth > 0) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      i += 2;
      continue;
    }
    if (raw[i] === '`') {
      let ticks = 1;
      while (i + ticks < raw.length && raw[i + ticks] === '`') ticks++;
      const close = raw.indexOf('`'.repeat(ticks), i + ticks);
      if (close !== -1) {
        i = close + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (raw[i] === '[') bracketDepth++;
    else if (raw[i] === ']') bracketDepth--;
    i++;
  }
  if (bracketDepth !== 0) return null;
  const closeBracket = i - 1;
  if (raw[closeBracket + 1] !== '(') return null;
  const closeParen = raw.indexOf(')', closeBracket + 2);
  if (closeParen === -1) return null;
  const target = raw.slice(closeBracket + 2, closeParen);
  if (target.includes('\n')) return null;
  return {
    label: raw.slice(openBracket + 1, closeBracket),
    target,
    end: closeParen + 1,
  };
}

function renderInline(raw: string, phase: string, options: RenderOptions, depth = 0): string {
  if (depth > 6) return escapeHtml(raw);
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];

    // Backslash escape for punctuation
    if (ch === '\\' && i + 1 < raw.length && ESCAPABLE_PUNCT.has(raw[i + 1])) {
      out += escapeHtml(raw[i + 1]);
      i += 2;
      continue;
    }

    // Inline code span (`...` or ``...``)
    if (ch === '`') {
      let ticks = 1;
      while (i + ticks < raw.length && raw[i + ticks] === '`') ticks++;
      const delim = '`'.repeat(ticks);
      const close = raw.indexOf(delim, i + ticks);
      if (close !== -1) {
        const inner = raw.slice(i + ticks, close);
        out += `<code>${escapeHtml(inner)}</code>`;
        i = close + ticks;
        continue;
      }
      out += escapeHtml(delim);
      i += ticks;
      continue;
    }

    // Inline image ![alt](target) — allowlisted local PNG only
    if (ch === '!' && raw[i + 1] === '[') {
      const parsed = parseBracketLink(raw, i + 1);
      if (parsed) {
        const src = localImage(parsed.target, phase, options);
        if (src) {
          out += `<img class="guide-inline-img" src="${src}" alt="${escapeHtml(parsed.label)}" loading="lazy">`;
        } else {
          out += escapeHtml(parsed.label);
        }
        i = parsed.end;
        continue;
      }
    }

    // Inline link [label](target) — allowlisted local guide files or fragment only
    if (ch === '[') {
      const parsed = parseBracketLink(raw, i);
      if (parsed) {
        const resolved = resolveAllowedLink(parsed.target, phase, options);
        const labelHtml = renderInline(parsed.label, phase, options, depth + 1);
        if (resolved) {
          const dl = resolved.download ? ' download' : '';
          out += `<a href="${escapeHtml(resolved.href)}"${dl}>${labelHtml}</a>`;
        } else {
          out += labelHtml;
        }
        i = parsed.end;
        continue;
      }
    }

    // Strong (**...**)
    if (raw.startsWith('**', i)) {
      const close = findClosingInline(raw, i + 2, '**');
      if (close > i + 2) {
        out += `<strong>${renderInline(raw.slice(i + 2, close), phase, options, depth + 1)}</strong>`;
        i = close + 2;
        continue;
      }
      out += '**';
      i += 2;
      continue;
    }

    // Emphasis (*...*)
    if (ch === '*' && i + 1 < raw.length && !/\s/.test(raw[i + 1])) {
      const close = findClosingInline(raw, i + 1, '*');
      if (close > i + 1) {
        out += `<em>${renderInline(raw.slice(i + 1, close), phase, options, depth + 1)}</em>`;
        i = close + 1;
        continue;
      }
    }

    out += escapeHtml(ch);
    i++;
  }
  return out;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const HR_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const STANDALONE_IMG_RE = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const UL_ITEM_RE = /^(\s*)[-*+]\s+(.*)$/;
const OL_ITEM_RE = /^(\s*)(\d+)\.\s+(.*)$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += trimmed[i];
  }
  cells.push(current.trim());
  return cells;
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index];
  if (!line || !line.trim()) return true;
  if (/^\s*```/.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (STANDALONE_IMG_RE.test(line)) return true;
  if (UL_ITEM_RE.test(line) || OL_ITEM_RE.test(line)) return true;
  if (line.includes('|') && index + 1 < lines.length && TABLE_SEP_RE.test(lines[index + 1])) {
    return true;
  }
  return false;
}

function slugifyHeading(raw: string, used: Set<string>): string {
  const base =
    raw
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-') || 'section';
  let slug = base;
  let n = 2;
  while (used.has(slug)) {
    slug = `${base}-${n++}`;
  }
  used.add(slug);
  return slug;
}

export function renderGuideMarkdown(
  markdown: string,
  phase: string,
  options: RenderOptions = {},
  depth = 0,
  usedSlugs = new Set<string>(),
): string {
  if (depth > 4) return `<p>${escapeHtml(markdown)}</p>`;
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      blocks.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push('<hr>');
      i++;
      continue;
    }

    // Heading
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const id = slugifyHeading(text, usedSlugs);
      blocks.push(`<h${level} id="${id}">${renderInline(text, phase, options)}</h${level}>`);
      i++;
      continue;
    }

    // Standalone image line
    const imgMatch = STANDALONE_IMG_RE.exec(line);
    if (imgMatch) {
      const alt = imgMatch[1];
      const target = imgMatch[2];
      const src = localImage(target, phase, options);
      if (src) {
        const escapedAlt = escapeHtml(alt);
        const caption = alt.trim() ? `<figcaption>${escapedAlt}</figcaption>` : '';
        blocks.push(
          `<figure class="guide-figure"><img src="${src}" alt="${escapedAlt}" loading="lazy">${caption}</figure>`,
        );
      } else {
        blocks.push(`<p>${escapeHtml(alt)}</p>`);
      }
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push(
        `<blockquote>${renderGuideMarkdown(quoteLines.join('\n'), phase, options, depth + 1, usedSlugs)}</blockquote>`,
      );
      continue;
    }

    // GFM pipe table
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2; // skip header and separator
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (HEADING_RE.test(lines[i]) || HR_RE.test(lines[i]) || /^\s*```/.test(lines[i])) {
          break;
        }
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead =
        '<thead><tr>' +
        headers.map((cell) => `<th>${renderInline(cell, phase, options)}</th>`).join('') +
        '</tr></thead>';
      const tbody =
        '<tbody>' +
        rows
          .map((row) => {
            const cols = headers.map((_, idx) => row[idx] ?? '');
            return (
              '<tr>' +
              cols.map((cell) => `<td>${renderInline(cell, phase, options)}</td>`).join('') +
              '</tr>'
            );
          })
          .join('') +
        '</tbody>';
      blocks.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Lists (ordered and unordered, with nesting)
    if (UL_ITEM_RE.test(line) || OL_ITEM_RE.test(line)) {
      const stack: Array<{ tag: 'ul' | 'ol'; indent: number; liOpen: boolean }> = [];
      let html = '';

      const closeTop = () => {
        const top = stack.pop();
        if (!top) return;
        if (top.liOpen) html += '</li>';
        html += `</${top.tag}>`;
      };

      while (i < lines.length) {
        const current = lines[i];
        const ul = UL_ITEM_RE.exec(current);
        const ol = ul ? null : OL_ITEM_RE.exec(current);
        if (!ul && !ol) break;

        const tag: 'ul' | 'ol' = ul ? 'ul' : 'ol';
        const rawIndent = (ul ? ul[1] : ol![1]).replace(/\t/g, '  ').length;
        const startNum = ol ? Number(ol[2]) : 1;
        const content = ul ? ul[2] : ol![3];

        while (stack.length > 0 && rawIndent < stack[stack.length - 1].indent) {
          closeTop();
        }
        const top = stack[stack.length - 1];
        if (!top || rawIndent > top.indent) {
          const startAttr = tag === 'ol' && startNum !== 1 ? ` start="${startNum}"` : '';
          html += `<${tag}${startAttr}>`;
          stack.push({ tag, indent: rawIndent, liOpen: false });
        } else if (top.tag !== tag) {
          closeTop();
          const startAttr = tag === 'ol' && startNum !== 1 ? ` start="${startNum}"` : '';
          html += `<${tag}${startAttr}>`;
          stack.push({ tag, indent: rawIndent, liOpen: false });
        } else if (top.liOpen) {
          html += '</li>';
          top.liOpen = false;
        }

        html += `<li>${renderInline(content, phase, options)}`;
        stack[stack.length - 1].liOpen = true;
        i++;
      }
      while (stack.length > 0) closeTop();
      blocks.push(html);
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push(`<p>${paraLines.map((l) => renderInline(l, phase, options)).join('<br>\n')}</p>`);
    } else {
      // Defensive advance in case a line matched isBlockStarter without a branch above.
      blocks.push(`<p>${renderInline(lines[i].trim(), phase, options)}</p>`);
      i++;
    }
  }

  return blocks.join('\n');
}

const GUIDES_CSS = `
:root {
  --bg: #eef1ee;
  --panel: #fbfcfb;
  --panel-2: #f4f6f4;
  --line: #d5ddd8;
  --line-soft: #e3e8e4;
  --ink: #17211e;
  --ink-2: #3b4744;
  --muted: #5a6763;
  --action: #0f6e6a;
  --action-hover: #0b5855;
  --action-soft: rgba(15, 110, 106, 0.1);
  --code-bg: #eef2ef;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121815;
    --panel: #1a211e;
    --panel-2: #212a26;
    --line: #2c3632;
    --line-soft: #252e2a;
    --ink: #e8edea;
    --ink-2: #b9c4bf;
    --muted: #8e9a95;
    --action: #3fb4ac;
    --action-hover: #53c6be;
    --action-soft: rgba(63, 180, 172, 0.14);
    --code-bg: #232d29;
  }
}
*, *::before, *::after { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 15px;
  line-height: 1.65;
}
.guide-topbar {
  position: sticky;
  top: 0;
  z-index: 10;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
}
.guide-topbar-inner {
  max-width: 1040px;
  margin: 0 auto;
  padding: 12px 20px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.guide-crumb {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--muted);
}
.guide-crumb a {
  color: var(--action);
  text-decoration: none;
  font-weight: 600;
}
.guide-crumb a:hover { text-decoration: underline; }
.guide-crumb strong { color: var(--ink); font-weight: 600; }
.guide-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--action-soft);
  color: var(--action);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.guide-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 13px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--ink);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  transition: background 120ms ease, border-color 120ms ease;
}
.btn:hover { background: var(--panel-2); }
.btn-primary {
  background: var(--action);
  border-color: var(--action);
  color: #ffffff;
}
.btn-primary:hover {
  background: var(--action-hover);
  border-color: var(--action-hover);
}
@media (prefers-color-scheme: dark) {
  .btn-primary { color: #0d120f; }
}
.guide-shell {
  max-width: 1040px;
  margin: 24px auto 56px;
  padding: 0 20px;
}
.guide-hero {
  margin-bottom: 24px;
}
.guide-hero h1 {
  margin: 0 0 6px;
  font-size: 28px;
  line-height: 1.2;
}
.guide-hero p {
  margin: 0;
  color: var(--ink-2);
}
.phase-grid {
  display: grid;
  gap: 16px;
}
.phase-card {
  min-width: 0;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 20px 22px;
  overflow-wrap: anywhere;
}
.phase-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}
.phase-card h2 {
  margin: 0;
  font-size: 19px;
  line-height: 1.3;
}
.phase-links {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.guide-prose {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 28px 32px;
  overflow-wrap: anywhere;
}
.guide-prose [id], .phase-card { scroll-margin-top: 5rem; }
@media (max-width: 680px) {
  .guide-prose [id], .phase-card { scroll-margin-top: 9rem; }
  .guide-prose { padding: 20px 16px; }
}
.guide-prose h1 {
  margin: 0 0 14px;
  font-size: 28px;
  line-height: 1.25;
}
.guide-prose h2 {
  margin: 30px 0 12px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--line-soft);
  font-size: 21px;
  line-height: 1.3;
}
.guide-prose h3 {
  margin: 24px 0 10px;
  font-size: 17px;
  line-height: 1.35;
}
.guide-prose h4, .guide-prose h5, .guide-prose h6 {
  margin: 18px 0 8px;
  font-size: 15px;
  line-height: 1.4;
}
.guide-prose p { margin: 0 0 14px; color: var(--ink); }
.guide-prose a { color: var(--action); text-decoration: underline; text-underline-offset: 2px; }
.guide-prose hr { border: 0; border-top: 1px solid var(--line); margin: 24px 0; }
.guide-prose ul, .guide-prose ol { margin: 0 0 14px; padding-left: 24px; }
.guide-prose li { margin: 5px 0; }
.guide-prose li > ul, .guide-prose li > ol { margin: 6px 0 4px; }
.guide-prose code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.88em;
  background: var(--code-bg);
  padding: 1px 5px;
  border-radius: 5px;
}
.guide-prose pre {
  margin: 0 0 16px;
  padding: 14px 16px;
  overflow-x: auto;
  overflow-wrap: normal;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--panel-2);
}
.guide-prose pre code {
  background: none;
  padding: 0;
  font-size: 13px;
  line-height: 1.5;
}
.guide-prose blockquote {
  margin: 0 0 16px;
  padding: 12px 16px;
  border-left: 4px solid var(--action);
  border-radius: 0 10px 10px 0;
  background: var(--panel-2);
}
.guide-prose blockquote > :last-child { margin-bottom: 0; }
.table-wrap {
  margin: 0 0 18px;
  overflow-x: auto;
  overflow-wrap: normal;
  border: 1px solid var(--line);
  border-radius: 10px;
}
.table-wrap table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  line-height: 1.5;
}
.table-wrap th, .table-wrap td {
  padding: 10px 12px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--line-soft);
}
.table-wrap th {
  background: var(--panel-2);
  font-weight: 600;
  white-space: nowrap;
}
.table-wrap tbody tr:last-child td { border-bottom: 0; }
.guide-figure {
  margin: 18px 0;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel-2);
}
.guide-figure img, .guide-inline-img {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  border: 1px solid var(--line-soft);
}
.guide-figure figcaption {
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--muted);
}
.guide-empty {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 24px;
  color: var(--ink-2);
}
`;

function htmlShell(title: string, topbar: string, body: string, sandbox: boolean): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    `<title>${escapeHtml(title)} — IMT${sandbox ? ' Sandbox' : ''}</title>`,
    '<link rel="stylesheet" href="/api/guides/styles.css">',
    '</head>',
    '<body>',
    `<header class="guide-topbar"><div class="guide-topbar-inner">${topbar}</div></header>`,
    `<main class="guide-shell">${body}</main>`,
    '</body>',
    '</html>',
  ].join('\n');
}

function renderIndexPage(phases: PhaseEntry[], hasBook: boolean, sandbox: boolean): string {
  const title = sandbox ? 'Testing guides' : 'Guide book';
  const topbar = [
    '<div class="guide-crumb">',
    sandbox ? '<span class="guide-badge">Sandbox only</span>' : '',
    `<strong>${title}</strong>`,
    '</div>',
    '<div class="guide-actions">',
    '<a class="btn" href="/">Back to IMT</a>',
    '</div>',
  ].join('');

  const cards =
    hasBook || phases.length > 0
      ? '<div class="phase-grid">' +
        (hasBook
          ? '<section class="phase-card" id="book">' +
            '<div class="phase-card-head"><h2>Team Guide Book</h2></div>' +
            '<a class="btn btn-primary" href="/api/guides/book">Open book</a></section>'
          : '') +
        phases
          .map((entry) => {
            const links: string[] = [];
            if (entry.hasUserGuide) {
              links.push(
                `<a class="btn btn-primary" href="/api/guides/${entry.phase}/user-guide">Team guide</a>`,
              );
              links.push(
                `<a class="btn" href="/api/guides/${entry.phase}/user-guide.md" download>Team guide (.md)</a>`,
              );
            }
            if (entry.hasTestGuide) {
              links.push(
                `<a class="btn btn-primary" href="/api/guides/${entry.phase}/test-guide">Test guide</a>`,
              );
              links.push(
                `<a class="btn" href="/api/guides/${entry.phase}/test-guide.md" download>Test guide (.md)</a>`,
              );
            }
            if (entry.hasReleaseNotes) {
              links.push(
                '<a class="btn btn-primary" href="/api/guides/parity/release-notes">Release notes</a>',
                '<a class="btn" href="/api/guides/parity/release-notes.md" download>Release notes (.md)</a>',
              );
            }
            if (entry.hasCsv) {
              links.push(
                `<a class="btn" href="/api/guides/${entry.phase}/test-companies.csv" download>Download test-companies.csv</a>`,
              );
            }
            return [
              `<section class="phase-card" id="${entry.phase}">`,
              '<div class="phase-card-head">',
              `<span class="guide-badge">${escapeHtml(entry.label)}</span>`,
              `<h2>${escapeHtml(entry.title)}</h2>`,
              '</div>',
              `<div class="phase-links">${links.join('')}</div>`,
              '</section>',
            ].join('');
          })
          .join('\n') +
        '</div>'
      : sandbox
        ? '<div class="guide-empty">No testing guides are packaged in this sandbox build.</div>'
        : '<div class="guide-empty">No guides are available.</div>';

  const body = [
    '<div class="guide-hero">',
    `<h1>${title}</h1>`,
    sandbox
      ? '<p>Team guides, sandbox test guides, and fictional CSV test data for signed-in sandbox users.</p>'
      : '<p>Team guides and release notes for this workspace.</p>',
    '</div>',
    cards,
  ].join('\n');

  return htmlShell(title, topbar, body, sandbox);
}

const docLabels = {
  book: 'Team Guide Book',
  'user-guide': 'Team guide',
  'test-guide': 'Test guide',
  'release-notes': 'Release notes',
};

function renderGuidePage(options: {
  sandbox: boolean;
  phase: AllowedPhase | 'book';
  doc: keyof typeof docLabels;
  markdown: string;
  sibling?: 'user-guide' | 'test-guide';
  hasCsv?: boolean;
}): string {
  const { sandbox, phase, doc, markdown, sibling, hasCsv } = options;
  const label = phase === 'book' ? '' : phaseLabel(phase);
  const docLabel = docLabels[doc];
  const title = extractHeading(markdown) || `${label} ${docLabel}`.trim();

  const topbar = [
    '<nav class="guide-crumb" aria-label="Breadcrumb">',
    `<a href="/api/guides">${sandbox ? 'Testing guides' : 'Guide book'}</a>`,
    '<span aria-hidden="true">/</span>',
    label ? `<span>${escapeHtml(label)}</span><span aria-hidden="true">/</span>` : '',
    `<strong>${escapeHtml(docLabel)}</strong>`,
    '</nav>',
    '<div class="guide-actions">',
    sibling
      ? `<a class="btn" href="/api/guides/${phase}/${sibling}">${docLabels[sibling]}</a>`
      : '',
    doc !== 'book'
      ? `<a class="btn" href="/api/guides/${phase}/${doc}.md" download>Download Markdown</a>`
      : '',
    hasCsv
      ? `<a class="btn" href="/api/guides/${phase}/test-companies.csv" download>Download CSV</a>`
      : '',
    '<a class="btn" href="/">Back to IMT</a>',
    '</div>',
  ].join('');

  const body = `<article class="guide-prose">${renderGuideMarkdown(markdown, phase, { sandbox })}</article>`;
  return htmlShell(title, topbar, body, sandbox);
}

export function installGuides(
  app: Express,
  options: { db: DB; origin: string; guidesDir?: string },
) {
  const sandbox = isSandboxGuidesOrigin(options.origin);

  const guidesDir = options.guidesDir ?? DEFAULT_GUIDES_DIR;
  const router = express.Router();

  // At most one entry per allowlisted phase, refreshed if its user guide changes.
  const imageLists = new Map<AllowedPhase, { markdown: string; images: Set<string> }>();
  function readerImageAllowed(phase: string, image: string): boolean {
    if (!isAllowedPhase(phase) || !allowsAssets(phase) || !SIMPLE_PNG_RE.test(image)) return false;
    const markdown = readGuideText(guidesDir, phase, 'user-guide.md');
    if (!markdown) return false;
    const cached = imageLists.get(phase);
    if (cached?.markdown === markdown) return cached.images.has(image);
    const images = new Set<string>();
    renderGuideMarkdown(markdown, phase, { images });
    imageLists.set(phase, { markdown, images });
    return images.has(image);
  }

  // Reject any path traversal markers, backslashes, null bytes, or encoded separators up front.
  router.use((req, res, next) => {
    const rawPath = req.originalUrl.split('?')[0] ?? '';
    if (
      (!sandbox && !guideBookEnabled(options.db)) ||
      rawPath.includes('..') ||
      rawPath.includes('\\') ||
      rawPath.includes('\0') ||
      /%(?:2e|2f|5c|00)/i.test(rawPath)
    ) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  router.get('/', (_req, res) => {
    const phases = discoverPhases(guidesDir, sandbox);
    const hasBook = Boolean(resolveContainedFile(guidesDir, ['imt-guide-book.md']));
    res.type('text/html; charset=utf-8').send(renderIndexPage(phases, hasBook, sandbox));
  });

  router.get('/styles.css', (_req, res) => {
    res.type('text/css; charset=utf-8').send(GUIDES_CSS);
  });

  router.get('/:phase', (req, res) => {
    const phase = routeParam(req.params.phase);
    if (phase === 'book') {
      const markdown = readGuideText(guidesDir, 'imt-guide-book.md');
      if (markdown === null) {
        res.status(404).json({ error: 'Guide not found.' });
        return;
      }
      res.type('text/html; charset=utf-8').send(renderGuidePage({ sandbox, phase, doc: 'book', markdown }));
      return;
    }
    if (!isAllowedPhase(phase)) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }
    const exists = discoverPhases(guidesDir, sandbox).some((entry) => entry.phase === phase);
    if (!exists) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }
    res.redirect(302, `/api/guides#${phase}`);
  });

  router.get('/:phase/:file', (req, res) => {
    const phase = routeParam(req.params.phase);
    const file = routeParam(req.params.file);
    if (!isAllowedPhase(phase)) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }

    const doc = file.endsWith('.md') ? file.slice(0, -3) : file;
    if (
      doc === 'user-guide' ||
      (sandbox && doc === 'test-guide') ||
      (phase === 'parity' && doc === 'release-notes')
    ) {
      const markdown = readGuideText(guidesDir, phase, `${doc}.md`);
      if (markdown === null) {
        res.status(404).json({ error: 'Guide not found.' });
        return;
      }
      if (file !== doc) {
        res.setHeader('Content-Disposition', `attachment; filename="${phase}-${file}"`);
        res.type('text/markdown; charset=utf-8').send(markdown);
        return;
      }
      const other = doc === 'user-guide' ? 'test-guide' : 'user-guide';
      const sibling =
        (sandbox || other === 'user-guide') && resolveContainedFile(guidesDir, [phase, `${other}.md`])
          ? other
          : undefined;
      const hasCsv =
        sandbox && allowsAssets(phase) && Boolean(resolveContainedFile(guidesDir, [phase, 'test-companies.csv']));
      res.type('text/html; charset=utf-8')
        .send(renderGuidePage({ sandbox, phase, doc, markdown, sibling, hasCsv }));
      return;
    }

    if (sandbox && file === 'test-companies.csv') {
      const csv = readGuideText(guidesDir, phase, 'test-companies.csv');
      if (csv === null) {
        res.status(404).json({ error: 'Guide not found.' });
        return;
      }
      res.setHeader('Content-Disposition', `attachment; filename="${phase}-test-companies.csv"`);
      res.type('text/csv; charset=utf-8').send(csv);
      return;
    }

    res.status(404).json({ error: 'Guide not found.' });
  });

  router.get('/:phase/img/:image', (req, res) => {
    const phase = routeParam(req.params.phase);
    const image = routeParam(req.params.image);
    if (!sandbox && !readerImageAllowed(phase, image)) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }
    const data = readGuidePng(guidesDir, phase, image);
    if (!data) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }
    res.setHeader('Content-Disposition', `inline; filename="${image}"`);
    res.type('image/png').send(data);
  });

  router.use((_req, res) => {
    res.status(404).json({ error: 'Guide not found.' });
  });

  app.use('/api/guides', router);
}
