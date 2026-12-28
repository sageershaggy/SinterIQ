import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import type { Express, Request, RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  flowName,
  flowServices,
  storyType,
  shotIds,
  isFlow,
  uploadLimit,
  type ShotEdit,
  type FlowAssembly,
  type FlowScript,
  type FlowKit,
  type ShotId,
} from '../shared/flow-kit';
import { audit, hash, type DB } from './database';
import { recheckWrite } from './auth';
import { resolveProjectAi } from './ai-task-config';
import { getLead, projectForWork } from './lead-query';
import { HttpError, positiveId } from './validation';
import { checkVideoAccess } from './video';
import { videoServices, type VideoAI } from './intro-video-script';
import { leadEffectiveBrandId } from './brands';
import { changed } from './intro-video-store';
import {
  discardMovie,
  fileDirectory,
  moviePath,
  renderConfig,
  renderMovie,
} from './intro-video-render';
import { sendMovie } from './intro-video-share';
import { flowContext, writeFlow } from './flow-script';
import { flowRemaining, recordFlowTake } from './flow-usage';
import { companyLogo } from './company-brand-store';
import { pngUri } from './intro-video-sender';
import type { Lead } from '../shared/types';

interface Row {
  project_id: number;
  lead_id: number;
  revision: number;
  state: FlowKit['state'];
  script_json: string;
  uploads_json: string;
  file: string | null;
  share_hash: string | null;
  error: string;
}
type Uploads = Partial<Record<ShotId, { file: string; edit: ShotEdit }>>;
const uploads = (row: Row): Uploads => JSON.parse(row.uploads_json);
function script(row: Row): FlowScript {
  const saved = JSON.parse(row.script_json);
  const legacy = { service: flowServices[1], story_type: 1 as const };
  if (saved.demo) return { ...legacy, ...saved };
  // Existing recordings and edit marks still refer to the original captions.
  // Supply illustrative labels in memory without changing the saved kit or its share.
  const { company, story, shots, ask, sample, next } = saved;
  return {
    ...legacy,
    company,
    story,
    shots,
    next,
    demo: {
      day: '',
      nextDay: 'Next morning',
      channel: 'Message',
      staffRole: 'Advisor',
      chat: [
        { sender: 'customer', time: '10:40', text: shots.s1.captions.join(' ') },
        { sender: 'assistant', time: '10:40', text: ask },
        { sender: 'customer', time: '10:41', text: sample },
        {
          sender: 'assistant',
          time: '10:41',
          text: 'Thank you. Your request is ready for review.',
        },
      ],
      title: 'Customer enquiry',
      rows: [{ icon: 'detail', label: 'Details supplied', value: sample, note: '' }],
    },
  };
}
const filename = (ext: string) => 'flow-' + randomBytes(16).toString('hex') + '.' + ext;
function present(row?: Row): FlowKit | null {
  if (!row) return null;
  const edits: FlowKit['edits'] = {};
  for (const [id, take] of Object.entries(uploads(row))) edits[id as ShotId] = take.edit;
  return {
    ...script(row),
    revision: row.revision,
    state: row.state,
    shared: !!row.share_hash,
    error: row.error,
    edits,
  };
}
const editSchema = z.strictObject({
  in: z.number().min(0).max(15),
  gain: z.number().min(-6).max(6),
  frames: z.number().int().min(15).max(360).optional(),
  starts: z.array(z.number().min(0).max(20)).min(2).max(3).optional(),
  last: z.number().positive().max(20).optional(),
});
function validateEdit(edit: ShotEdit, n: number) {
  const { starts, last, frames } = edit;
  const end = edit.in + (frames ?? 360) / 30;
  if (
    (starts &&
      (starts.length !== n ||
        starts[0] < edit.in ||
        starts.some((t, i) => t >= (starts[i + 1] ?? last ?? end)))) ||
    (last !== undefined && (last <= edit.in || last > end))
  )
    throw new HttpError(400, 'Use one start per caption, in order, inside the trim.');
}
// Check container bytes as well as the browser media type. The isolated worker checks streams and decodes them.
function format(file: Express.Multer.File | undefined, id: ShotId) {
  if (file && file.size >= 32) {
    const { buffer: b, mimetype: m } = file;
    const tag = (at: number) => b.toString('latin1', at, at + 4);
    if (isFlow(id)) {
      if (
        m === 'video/mp4' &&
        tag(4) === 'ftyp' &&
        /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(tag(8)) &&
        b.readUInt32BE(0) >= 16 &&
        b.readUInt32BE(0) < b.length &&
        b.includes('moov') &&
        b.includes('mdat') &&
        b.includes('vide') &&
        b.includes('soun')
      )
        return 'mp4';
    } else {
      if (
        m === 'audio/wav' &&
        tag(0) === 'RIFF' &&
        tag(8) === 'WAVE' &&
        b.includes('fmt ') &&
        b.includes('data')
      )
        return 'wav';
      if (m === 'audio/mpeg' || m === 'audio/mp3') {
        const offset = tag(0).startsWith('ID3')
          ? 10 + b.subarray(6, 10).reduce((n, x) => n * 128 + (x & 127), 0)
          : 0;
        if (
          b[offset] === 255 &&
          (b[offset + 1] & 0xe6) === 0xe2 &&
          (b[offset + 2] & 0xf0) !== 0xf0 &&
          (b[offset + 2] & 12) !== 12
        )
          return 'mp3';
      }
    }
  }
  throw new HttpError(
    400,
    isFlow(id) ? 'Choose an MP4 with native sound.' : 'Choose a WAV or MP3 voice file.',
  );
}

export function buildAssembly(db: DB, row: Row, lead: Lead): FlowAssembly {
  const { company, demo, next, shots, story_type, review } = script(row);
  if (review?.draftOnly)
    throw new HttpError(
      409,
      review.check
        ? 'This kit is a draft. Review the problems and make a new kit before assembly.'
        : 'Run Company DNA and make a kit with a supported task before assembly.',
    );
  const files = uploads(row);
  const takes = shotIds.map((id) => {
    const take = files[id];
    if (!take) throw new HttpError(409, 'Upload all four takes first.');
    const { file, edit } = take;
    const { captions } = shots[id];
    validateEdit(edit, captions.length);
    if (!flowName.test(file)) throw changed();
    const data = fs.readFileSync(moviePath(db, file)).toString('base64');
    return { id, ...edit, captions, format: file.split('.')[1], data };
  });
  const logo = company === 'your team' ? null : companyLogo(db, lead);
  return {
    story_type,
    company,
    demo,
    next,
    takes,
    ...(logo ? { logo: pngUri(logo.png), logoLight: logo.light } : {}),
  };
}

function recover(db: DB) {
  const keep = new Set<string>();
  for (const row of db.prepare('SELECT * FROM flow_kits').all() as Row[]) {
    const files = uploads(row);
    let missing = false;
    for (const id of shotIds) {
      const file = files[id]?.file;
      if (!file) continue;
      if (fs.existsSync(moviePath(db, file))) keep.add(file);
      else {
        delete files[id];
        missing = true;
      }
    }
    if (!missing && row.file && fs.existsSync(moviePath(db, row.file))) keep.add(row.file);
    else if (row.state === 'READY') missing = true;
    if (missing || row.state === 'ASSEMBLING')
      db.prepare(
        `UPDATE flow_kits SET state='FAILED', revision=revision+1, uploads_json=?, file=NULL, share_hash=NULL, error=?
   WHERE project_id=? AND lead_id=? AND revision=?`,
      ).run(
        JSON.stringify(files),
        missing
          ? 'A file is missing. Replace missing takes and assemble again.'
          : 'Assembly was interrupted. Assemble again.',
        row.project_id,
        row.lead_id,
        row.revision,
      );
  }
  const dir = fileDirectory(db);
  if (fs.existsSync(dir))
    for (const name of fs.readdirSync(dir)) {
      if (flowName.test(name.replace(/\.tmp$/, '')) && !keep.has(name)) {
        try {
          fs.unlinkSync(dir + '/' + name);
        } catch {
          // Retry at startup if a previous download still holds the file open.
        }
      }
    }
}

export function installFlowKits(
  app: Express,
  options: VideoAI,
  aiLimit: RequestHandler,
  origin: string,
) {
  const { db } = options;
  const root = '/api/projects/:projectId/leads/:leadId/flow-kit';
  const revision = z.number().int().positive();
  recover(db);
  function scope(req: Request, live = false) {
    const user = live ? recheckWrite(db, req) : req.user;
    const project = projectForWork(db, positiveId(req.params.projectId), user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    checkVideoAccess(db, lead, user);
    const row = db
      .prepare('SELECT * FROM flow_kits WHERE project_id=? AND lead_id=?')
      .get(project.id, lead.id) as Row | undefined;
    return { project, lead, row, viewAs: req.viewAs };
  }
  function editable(row: Row | undefined, seen: number) {
    if (!row || row.revision !== seen || row.state === 'ASSEMBLING') throw changed();
    return row;
  }
  function update(
    row: Row,
    actor: string,
    event: string,
    patch: Partial<
      Pick<Row, 'state' | 'uploads_json' | 'share_hash' | 'file' | 'error' | 'script_json'>
    >,
  ) {
    return db.transaction(() => {
      const result = db
        .prepare(
          'UPDATE flow_kits SET ' +
            Object.keys(patch)
              .map((k) => k + '=?')
              .join(',') +
            ',revision=revision+1 WHERE project_id=? AND lead_id=? AND revision=? RETURNING *',
        )
        .get(...Object.values(patch), row.project_id, row.lead_id, row.revision) as Row | undefined;
      if (!result) throw changed();
      audit(db, row.project_id, actor, 'flow_kit.' + event, 'Company #' + row.lead_id);
      return result;
    })();
  }
  const reset = { file: null, share_hash: null, error: '' };
  const writing = new Set<string>();
  type Access = ReturnType<typeof scope>;
  function choices({ project, lead }: Access) {
    return videoServices(db, project, lead, leadEffectiveBrandId(db, lead));
  }
  function response(access: Access, row = access.row) {
    const canMake = resolveProjectAi(
      db,
      options.secrets,
      'writing',
      access.project.id,
      'video_kit',
    ).ok;
    return {
      kit: present(row),
      canMake,
      services: choices(access),
      remaining: access.viewAs ? undefined : flowRemaining(db),
    };
  }
  app.get(root, (req, res) => {
    res.json(response(scope(req)));
  });
  app.post(root, aiLimit, async (req, res) => {
    const access = scope(req);
    const { lead, row } = access;
    const { revision: seen, service } = z
      .strictObject({ revision: revision.optional(), service: z.string().min(1).max(80) })
      .parse(req.body ?? {});
    const key = lead.project_id + '/' + lead.id;
    if (row?.revision !== seen || row?.state === 'ASSEMBLING' || writing.has(key)) throw changed();
    const chosen = choices(access).find((s) => s.name === service);
    const type = storyType(service);
    if (!chosen || !type)
      throw new HttpError(400, 'Choose a supported service from the current brand.');
    const brand = leadEffectiveBrandId(db, lead);
    writing.add(key);
    try {
      const input = flowContext(db, lead, chosen, type);
      const recheck = () => {
        const fresh = scope(req, true);
        const currentService = choices(fresh).find((s) => s.name === service);
        if (
          fresh.row?.revision !== seen ||
          fresh.lead.name !== lead.name ||
          fresh.lead.website !== lead.website ||
          leadEffectiveBrandId(db, fresh.lead) !== brand ||
          !currentService ||
          JSON.stringify(flowContext(db, fresh.lead, currentService, type)) !==
            JSON.stringify(input)
        )
          throw changed();
        return fresh;
      };
      const script_json = JSON.stringify(
        await writeFlow(options, lead, req.user.name, input, recheck),
      );
      const fresh = recheck();
      const saved = row
        ? update(row, req.user.name, 'replaced', {
            ...reset,
            script_json,
            uploads_json: '{}',
            state: 'DRAFT',
          })
        : db.transaction(() => {
            const result = db
              .prepare(
                'INSERT INTO flow_kits(project_id,lead_id,script_json) VALUES(?,?,?) RETURNING *',
              )
              .get(lead.project_id, lead.id, script_json) as Row;
            audit(db, lead.project_id, req.user.name, 'flow_kit.made', 'Company #' + lead.id);
            return result;
          })();
      if (row) {
        discardMovie(db, row.file);
        for (const item of Object.values(uploads(row))) discardMovie(db, item.file);
      }
      res.status(201).json(response(fresh, saved));
    } finally {
      writing.delete(key);
    }
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fileSize: uploadLimit, fields: 3, fieldSize: 1024, parts: 5 },
  }).single('file');
  app.post(
    root + '/upload',
    (req, res, next) => {
      scope(req);
      upload(req, res, (error) => {
        if (error instanceof multer.MulterError)
          return next(new HttpError(400, 'Choose one supported file up to 50 MB.'));
        next(error);
      });
    },
    (req, res) => {
      const {
        shot,
        revision: seen,
        edit: raw,
      } = z
        .strictObject({
          shot: z.enum(shotIds),
          revision: z.coerce.number().int().positive(),
          edit: z.string(),
        })
        .parse(req.body);
      const access = scope(req, true);
      const row = editable(access.row, seen);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new HttpError(400, 'Check the trim and caption times.');
      }
      const edit = editSchema.parse(parsed);
      validateEdit(edit, script(row).shots[shot].captions.length);
      const file = filename(format(req.file, shot));
      const files = uploads(row);
      const old = files[shot]?.file;
      files[shot] = { file, edit };
      fs.mkdirSync(fileDirectory(db), { recursive: true, mode: 0o700 });
      fs.writeFileSync(moviePath(db, file), req.file!.buffer, { flag: 'wx', mode: 0o600 });
      let result;
      try {
        result = db.transaction(() => {
          const saved = update(row, req.user.name, 'uploaded_' + shot, {
            ...reset,
            state: 'DRAFT',
            uploads_json: JSON.stringify(files),
          });
          recordFlowTake(db, row.project_id, row.lead_id, req.user.id, shot);
          return saved;
        })();
      } catch (e) {
        discardMovie(db, file);
        throw e;
      }
      if (old) discardMovie(db, old);
      discardMovie(db, row.file);
      res.json(response(access, result));
    },
  );
  let running = false;
  const current = db.prepare(`SELECT 1 FROM flow_kits k
    JOIN leads l ON l.project_id=k.project_id AND l.id=k.lead_id
    WHERE k.project_id=? AND k.lead_id=? AND k.revision=? AND k.state='ASSEMBLING'`);
  async function assemble(row: Row, input: FlowAssembly) {
    const file = filename('mp4');
    const isCurrent = () => db.open && current.get(row.project_id, row.lead_id, row.revision);
    function active() {
      if (!isCurrent()) throw changed();
    }
    try {
      const result = await renderMovie(db, file, input, active);
      if (result.problems) throw new HttpError(409, result.problems[0]);
      active();
      update(row, 'IMT', 'ready', { state: 'READY', file });
    } catch (e) {
      discardMovie(db, file);
      if (isCurrent())
        update(row, 'IMT', 'failed', {
          state: 'FAILED',
          error:
            e instanceof HttpError
              ? e.message
              : 'Assembly failed. Check the media and the video worker, then try again.',
        });
    } finally {
      running = false;
    }
  }
  app.post(root + '/assemble', (req, res) => {
    const access = scope(req, true);
    const row = editable(access.row, z.strictObject({ revision }).parse(req.body).revision);
    if (running) throw new HttpError(409, 'Another kit is assembling. Try again shortly.');
    const input = buildAssembly(db, row, access.lead);
    renderConfig();
    const job = update(row, req.user.name, 'assembling', { ...reset, state: 'ASSEMBLING' });
    discardMovie(db, row.file);
    running = true;
    void assemble(job, input).catch(() => undefined);
    res.status(202).json(response(access, job));
  });
  app.get(root + '/file', (req, res) => {
    const { row } = scope(req);
    if (row?.state !== 'READY') throw new HttpError(404, 'No finished video.');
    sendMovie(db, res, row.file);
  });
  app.put(root + '/share', (req, res) => {
    const access = scope(req, true);
    const { revision: seen, on } = z.strictObject({ revision, on: z.boolean() }).parse(req.body);
    const row = editable(access.row, seen);
    if (on && script(row).review?.draftOnly) throw new HttpError(409, 'This kit is a draft only.');
    if (on && (row.state !== 'READY' || !row.file || !fs.existsSync(moviePath(db, row.file))))
      throw new HttpError(409, 'Assemble a video first.');
    const token = on ? randomBytes(32).toString('hex') : null;
    const result = update(row, req.user.name, on ? 'shared' : 'unshared', {
      share_hash: token ? hash(token) : null,
    });
    res.json({
      ...response(access, result),
      url: token ? origin + '/v/' + token : undefined,
    });
  });
}
