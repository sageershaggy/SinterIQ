import type { Express } from 'express';
import multer from 'multer';
import { createHash } from 'node:crypto';
import { videoLimits as limits } from '../shared/intro-video-limits';
import { z } from 'zod';
import { audit, type DB } from './database';
import { adminOnly } from './auth';
import { getProject } from './lead-query';
import { validPng } from './logo';
import { HttpError, positiveId } from './validation';

export const pngUri = (data: Buffer) => 'data:image/png;base64,' + data.toString('base64');
const line = z.string().trim().min(1).max(limits.line);
function sayLines(text: string) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const pairs = lines.map((l) =>
    /^([\p{L}\p{N}][\p{L}\p{N} .'-]{0,39}?)\s*=\s*(\S.{0,59})$/u.exec(l),
  );
  return lines.length <= 20 && pairs.every((p) => p)
    ? pairs.map((p) => [p![1], p![2]] as const)
    : null;
}
/** Written name to spoken name, for the narrator. */
export const pronunciations = (text: string) => Object.fromEntries(sayLines(text) ?? []);
const details = z
  .strictObject({
    facts: z.array(line.max(limits.approved)).min(1).max(3),
    reply: line,
    person: line,
    title: line,
    website: line.regex(/^(?:https?:\/\/)?[\w.-]+\.[a-z]{2,}(?:\/[^\s]*)?$/i),
    email: z.string().trim().email().max(limits.email),
    also: z.string().trim().max(limits.also).default(''),
    /** How to say names, one per line: Shahmin = Shah-meen. */
    say: z
      .string()
      .trim()
      .max(1000)
      .default('')
      .refine(
        (text) => sayLines(text) !== null,
        'Write one name per line, like Name = Nay-m. Up to 20.',
      ),
    meeting_uae: line.default("We're based in the UAE and happy to meet you in person."),
    meeting_other: line.default('We can meet on a video call in your business hours.'),
    logo: z.string().nullable().optional(),
  })
  .refine(
    ({ person, title }) => person.length + title.length <= limits.personAndTitle,
    'Keep the person and job title to ' + limits.personAndTitle + ' characters combined.',
  );
const prefix = 'data:image/png;base64,';
function decodeLogo(uri: string) {
  const data = Buffer.from(uri.slice(prefix.length), 'base64');
  if (data.length > 1024 * 1024) throw new HttpError(413, 'Choose a PNG up to 1 MB.');
  if (
    pngUri(data) !== uri ||
    !data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
    !validPng(data, 4096) ||
    data.readUInt32BE(20) > 4096 ||
    data.toString('latin1', data.length - 8, data.length - 4) !== 'IEND'
  )
    throw new HttpError(400, 'Choose a valid PNG up to 4096 pixels on each side.');
  return data;
}

function readSender(db: DB, id: number) {
  const row = db.prepare('SELECT * FROM video_sender WHERE project_id=?').get(id) as
    (z.infer<typeof details> & { facts_json: string; logo_png: Buffer | null }) | undefined;
  return {
    facts: JSON.parse(row?.facts_json ?? '[]') as string[],
    reply: row?.reply ?? '',
    person: row?.person ?? '',
    title: row?.title ?? '',
    website: row?.website ?? '',
    email: row?.email ?? '',
    also: row?.also ?? '',
    say: row?.say ?? '',
    meeting_uae: row?.meeting_uae ?? '',
    meeting_other: row?.meeting_other ?? '',
    logo: row?.logo_png ? pngUri(row.logo_png) : '',
  };
}
/** Where we can meet a company in this country, in the Manager's own words. Emails use it too. */
export function meetingLine(db: DB, id: number, country: string) {
  const { meeting_uae, meeting_other } = readSender(db, id);
  return /^(?:AE|U\.?A\.?E\.?|United Arab Emirates)$/i.test(country.trim())
    ? meeting_uae
    : meeting_other;
}
export function videoSender(db: DB, id: number, country: string) {
  const { meeting_uae, meeting_other, ...sender } = readSender(db, id);
  if (!sender.facts.length || !sender.logo)
    throw new HttpError(409, 'Fill in the sender details first');
  const meeting = meetingLine(db, id, country);
  const { facts, reply, person, title } = sender;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([facts, reply, person, title, meeting_uae, meeting_other]))
    .digest('hex');
  return { ...sender, meeting, fingerprint };
}

export function installVideoSender(app: Express, db: DB) {
  const route = '/api/projects/:projectId/video-sender';
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 1024 * 1024 + 1, fields: 10, fieldSize: 4096 },
  }).single('logo');
  app.get(route, adminOnly, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (project.archived_at)
      throw new HttpError(409, 'This project is archived. Restore it first.');
    res.json(readSender(db, project.id));
  });
  app.put(route, adminOnly, upload, (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    if (req.file) {
      req.body.logo = pngUri(req.file.buffer);
      if (typeof req.body.facts === 'string') {
        try {
          req.body.facts = JSON.parse(req.body.facts);
        } catch {
          throw new HttpError(400, 'Send the approved lines as a JSON list.');
        }
      }
    }
    const input = details.parse(req.body);
    const logo =
      input.logo === undefined
        ? (db
            .prepare('SELECT logo_png FROM video_sender WHERE project_id=?')
            .pluck()
            .get(project.id) ?? null)
        : input.logo
          ? decodeLogo(input.logo)
          : null;
    db.prepare(
      'INSERT OR REPLACE INTO video_sender(project_id,facts_json,reply,person,title,website,email,also,say,meeting_uae,meeting_other,logo_png) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      project.id,
      JSON.stringify(input.facts),
      input.reply,
      input.person,
      input.title,
      input.website,
      input.email,
      input.also,
      input.say,
      input.meeting_uae,
      input.meeting_other,
      logo,
    );
    audit(db, project.id, req.user.name, 'video.sender', 'Updated the video sender details.');
    res.json(readSender(db, project.id));
  });
}
