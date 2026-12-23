import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { DB } from './database';
import type { Lead, Project } from '../shared/types';
import { buildDna } from './company-dna';
import { leadEffectiveBrandId } from './brands';
import { recordAiUsage } from './ai-cost';
import { assertStageOpen } from './gate';
import { HttpError } from './validation';
import { imageSize } from './email-files';
import { companyLogo } from './company-brand-store';

const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const clean = (s: string, n: number) =>
  Array.from(
    s
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, n)
    .join('');
function xml(s: string) {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}
export function imageFacts(db: DB, project: Project, lead: Lead) {
  assertStageOpen(db, project.id, lead.id);
  if (lead.archived_at || lead.project_id !== project.id)
    throw new HttpError(409, 'Company is unavailable.');
  const dna = buildDna(db, project, lead);
  const weak = dna.facts.what_is_weak.find(
    (f) => !f.stale && f.quote?.trim() && !/@|\d[\d ()+-]{7,}\d/.test(f.quote),
  );
  if (!weak || dna.stale)
    throw new HttpError(409, 'No verified fact to show yet. Run the DNA check.');
  const offer = clean(
    dna.facts.what_to_offer.find((f) => !f.stale)?.text.split(' (')[0] || 'Website review',
    60,
  );
  const map = JSON.parse(
    String(
      db.prepare("SELECT value FROM settings WHERE key='image_template_map'").pluck().get() || '{}',
    ),
  ) as Record<string, string>;
  const kind = Object.entries(map).find(([key]) =>
    offer.toLowerCase().includes(key.toLowerCase()),
  )?.[1];
  const template = kind === 'grid' || kind === 'timeline' ? kind : 'conversation';
  const brand_id = leadEffectiveBrandId(db, lead);
  const brand = db
    .prepare('SELECT name,colour FROM brands WHERE id=? AND archived_at IS NULL')
    .get(brand_id) as { name: string; colour: string } | undefined;
  if (!brand) throw new HttpError(409, 'Choose an active brand first.');
  return {
    brand_id,
    template,
    headline:
      template === 'grid'
        ? 'Where could more leads come from?'
        : template === 'timeline'
          ? 'What could move faster?'
          : 'What do your visitors see?',
    weak_text: clean(weak.quote!, 110),
    weak_source: clean(weak.source_label, 60),
    weak_date: weak.date.slice(0, 10),
    offer_name: offer,
    brand_name: clean(brand.name, 60),
    colour: /^#[0-9a-f]{6}$/i.test(brand.colour) ? brand.colour : '#176358',
    company_name: /[^\u0020-\u00ff]/.test(lead.name) ? '' : clean(lead.name, 60),
  };
}
type Facts = ReturnType<typeof imageFacts>;
type Logo = NonNullable<ReturnType<typeof companyLogo>>;
export function buildSvg(f: Facts, logo?: Logo | null) {
  const ink = /^#[0-9a-f]{6}$/i.test(f.colour) ? f.colour : '#176358';
  function label(
    s: string,
    x: number,
    y: number,
    size: number,
    max: number,
    width: number,
    bold = false,
    fill = '#152336',
  ) {
    const text = clean(s, max);
    const pixels = [...text].reduce(
      (sum, c) => sum + (/[MW@%]/.test(c) ? 1 : /[il .,]/.test(c) ? 0.32 : 0.66) * size,
      0,
    );
    return `<text x="${x}" y="${y}" font-family="Inter" font-size="${Math.min(size, (width * size) / Math.max(1, pixels))}" font-weight="${bold ? 700 : 400}" fill="${fill}">${xml(text)}</text>`;
  }
  const motif =
    f.template === 'grid'
      ? Array.from(
          { length: 16 },
          (_, i) =>
            `<circle cx="${834 + (i % 4) * 56}" cy="${205 + Math.floor(i / 4) * 56}" r="${i % 5 === 0 ? 21 : 10}" fill="${ink}"/>`,
        ).join('')
      : f.template === 'timeline'
        ? [0, 1, 2]
            .map(
              (i) =>
                `<rect x="${810 + i * 30}" y="${210 + i * 68}" width="150" height="44" rx="16" fill="${ink}" opacity="${1 - i * 0.22}"/>`,
            )
            .join('')
        : `<path fill="${ink}" d="M810 184h165q24 0 24 24v62q0 24-24 24h-95l-38 32v-32h-32q-24 0-24-24v-62q0-24 24-24"/><path fill="#233756" d="M902 318h122q20 0 20 20v42q0 20-20 20h-10v24l-34-24h-78q-20 0-20-20v-42q0-20 20-20"/><g fill="white"><circle cx="851" cy="240" r="8"/><circle cx="891" cy="240" r="8"/><circle cx="931" cy="240" r="8"/></g>`;
  // Their logo takes the place of their name. A light one sits on a dark plate.
  const fit = logo && Math.min(1, 300 / logo.width, 72 / logo.height);
  const [w, h] = logo && fit ? [logo.width * fit, logo.height * fit] : [0, 0];
  const theirs = logo
    ? `${logo.light ? `<rect x="${590 - 12}" y="${66 - h / 2 - 10}" width="${w + 24}" height="${h + 20}" rx="10" fill="#152336"/>` : ''}<image x="590" y="${66 - h / 2}" width="${w}" height="${h}" href="data:image/png;base64,${logo.png.toString('base64')}"/>`
    : label(f.company_name, 590, 83, 28, 60, 460);
  const lines = clean(f.weak_text, 110).match(/.{1,37}(?:\s|$)|.{1,37}/gu) ?? [];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1120" height="630"><rect width="1120" height="630" fill="#f7f8f5"/><rect width="1120" height="14" fill="${ink}"/><rect x="60" y="120" width="1000" height="2" fill="#d6dcd9"/>${label(f.brand_name, 60, 83, 32, 60, 480, true)}${theirs}${label(f.headline, 60, 219, 47, 90, 680, true)}${lines.map((line, i) => label(line, 60, 300 + i * 44, 32, 38, 680)).join('')}${motif}<rect x="0" y="508" width="1120" height="122" fill="#152336"/>${label(f.offer_name, 60, 580, 34, 60, 590, true, '#ffffff')}${label(f.weak_source + '  ' + f.weak_date, 694, 578, 22, 72, 370, false, '#dee6eb')}</svg>`;
}
export async function renderPng(svg: string) {
  try {
    const { Resvg } = await import('@resvg/resvg-js');
    const fontFiles = ['400Regular', '700Bold'].map((n) =>
      resolve('server/assets/fonts/Inter_' + n + '.ttf'),
    );
    return new Resvg(svg, {
      font: { fontFiles, loadSystemFonts: false, defaultFontFamily: 'Inter' },
      fitTo: { mode: 'width', value: 1120 },
    })
      .render()
      .asPng();
  } catch {
    throw new HttpError(503, 'Image rendering is unavailable on this server.');
  }
}
type ImageRow = {
  id: number;
  file_id: number;
  facts_hash: string;
  facts_json: string;
  template: string;
  company_logo: string;
  lead_revision: number;
};
function current(db: DB, p: number, l: number) {
  const row = db
    .prepare(
      'SELECT * FROM company_images WHERE project_id=? AND lead_id=? AND superseded_at IS NULL ORDER BY id DESC LIMIT 1',
    )
    .get(p, l) as ImageRow | undefined;
  return (
    row && {
      company_logo: row.company_logo,
      revision: row.lead_revision,
      id: row.id,
      file_id: row.file_id,
      facts: JSON.parse(row.facts_json) as Facts,
      template: row.template,
      url: '/api/projects/' + p + '/email/files/' + row.file_id,
    }
  );
}
export function imageHistory(db: DB, p: number, l: number) {
  return {
    current: current(db, p, l) ?? null,
    history: db
      .prepare(
        'SELECT id,created_at,superseded_at FROM company_images WHERE project_id=? AND lead_id=? ORDER BY id DESC',
      )
      .all(p, l),
  };
}
export async function createCompanyImage(
  db: DB,
  project: Project,
  lead: Lead,
  actor: { id: number; name: string },
) {
  const p = project.id,
    l = lead.id;
  const facts = imageFacts(db, project, lead);
  const json = JSON.stringify(facts);
  const logo = companyLogo(db, lead);
  const logoId = logo?.sha ?? '';
  const previous = current(db, p, l);
  if (previous && previous.company_logo === logoId && previous.revision === lead.revision && JSON.stringify(previous.facts) === json)
    return { created: false, image: previous };
  const png = await renderPng(buildSvg(facts, logo));
  const size = imageSize(png, 'image/png');
  if (!size || size.width !== 1120 || size.height !== 630 || png.length > 400 * 1024)
    throw new HttpError(409, 'Image exceeded rendering limits.');
  return db
    .transaction(() => {
      if (
        !db
          .prepare(
            'SELECT 1 FROM leads WHERE project_id=? AND id=? AND revision=? AND archived_at IS NULL',
          )
          .get(p, l, lead.revision) ||
        JSON.stringify(imageFacts(db, project, lead)) !== json ||
        (companyLogo(db, lead)?.sha ?? '') !== logoId
      )
        throw new HttpError(409, 'Company changed. Refresh before creating the image.');
      const latest = current(db, p, l);
      if (latest && latest.company_logo === logoId && latest.revision === lead.revision && JSON.stringify(latest.facts) === json)
        return { created: false, image: latest };
      const stamp = new Date().toISOString();
      db.prepare(
        'UPDATE company_images SET superseded_at=? WHERE project_id=? AND lead_id=? AND superseded_at IS NULL',
      ).run(stamp, p, l);
      const file = db
        .prepare(
          "INSERT INTO email_files(project_id,kind,filename,content_type,size,sha256,data,width,height,account_id,created_by,created_at,generated) VALUES(?,'image',?,'image/png',?,?,?,?,?,?,?,?,1)",
        )
        .run(
          p,
          'company-' + l + '-' + hash(json).slice(0, 10) + '.png',
          png.length,
          hash(png),
          png,
          size.width,
          size.height,
          actor.id,
          actor.name,
          stamp,
        );
      db.prepare(
        'INSERT INTO company_images(project_id,lead_id,file_id,brand_id,template,facts_json,facts_hash,lead_revision,created_by,created_at,company_logo) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      ).run(
        p,
        l,
        file.lastInsertRowid,
        facts.brand_id,
        facts.template,
        json,
        hash(json),
        lead.revision,
        actor.name,
        stamp,
        logoId,
      );
      recordAiUsage(db, {
        feature: 'company_image',
        projectId: p,
        leadId: l,
        actor: actor.name,
        model: 'resvg',
        costMicros: 0,
        costSource: 'none',
      });
      return { created: true, image: current(db, p, l)! };
    })
    .immediate();
}
