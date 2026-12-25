import type { Express, Request, RequestHandler } from 'express';
import { z } from 'zod';
import { audit, now } from './database';
import { getLead, projectForWork } from './lead-query';
import { providerPrivacy, providerScreen } from './email-projection';
import { positiveId, HttpError } from './validation';
import { checkVideoAccess, canManageVideos, restriction, videoReply } from './video';
import { activeVideoRules } from './video-rules';
import { leadEffectiveBrandId, readBrandName } from './brands';
import {
  savedFacts,
  scriptInput,
  scriptProblems,
  scriptSchema,
  videoServices,
  videoWriter,
  writeScript,
  type VideoAI,
} from './intro-video-script';
import {
  changed,
  changeVideo,
  clearApproval,
  failed,
  findVideo,
  present,
  type IntroRow,
} from './intro-video-store';
import { discardMovie, renderConfig } from './intro-video-render';
import { installVideoSender } from './intro-video-sender';
import { sendMovie, share, useVideo } from './intro-video-share';
import { createVideoWorker } from './intro-video-worker';
import { spokenRange } from '../shared/intro-video-limits';
import { videoSeconds } from './video-length';

const revision = z.number().int().positive();
export function installIntroVideos(
  app: Express,
  options: VideoAI,
  aiLimit: RequestHandler,
  origin: string,
) {
  const { db } = options;
  const worker = createVideoWorker(options);
  installVideoSender(app, db);
  const root = '/api/projects/:projectId/leads/:leadId/intro-videos';
  const item = root + '/:id';
  function scope(req: Request, manage = false) {
    const project = projectForWork(db, positiveId(req.params.projectId), req.user);
    const lead = getLead(db, project, positiveId(req.params.leadId));
    if (!manage || project.archived_at || lead.archived_at || !canManageVideos(db, lead, req.user))
      checkVideoAccess(db, lead, req.user);
    return { project, lead, brand: leadEffectiveBrandId(db, lead) };
  }
  function find(req: Request, allowOld = false) {
    const current = scope(req, allowOld);
    const row = findVideo(db, current.project.id, current.lead.id, positiveId(req.params.id));
    if (!row) {
      if (/\/(?:retry|use)\/?$/i.test(req.path)) throw changed();
      throw new HttpError(404, 'Video not found.');
    }
    if (!allowOld && row.brand_id !== current.brand)
      throw new HttpError(409, 'The brand changed. Write a new script.');
    if (
      !allowOld &&
      !videoServices(db, current.project, current.lead, current.brand).some(
        (s) => s.name === row.service,
      )
    )
      throw new HttpError(409, 'The service changed. Choose a current service.');
    return { ...current, row };
  }

  app.get(root, (req, res) => {
    const { project, lead, brand } = scope(req, true);
    const rows = db
      .prepare('SELECT * FROM intro_videos WHERE project_id=? AND lead_id=? ORDER BY id')
      .all(project.id, lead.id) as IntroRow[];
    const eligible = !restriction(db, lead, req.user);
    const services = eligible ? videoServices(db, project, lead, brand) : [];
    const videos = rows.map((row) => ({
      ...present(row),
      other: row.brand_id !== brand || !services.some((s) => s.name === row.service),
    }));
    res.json({ eligible, services, videos, words: spokenRange(videoSeconds(db)) });
  });

  // The revision is the one the person saw. A script or video changed since then is never replaced.
  async function write(
    req: Request,
    service: string,
    id?: number,
    seen?: number,
    expectedSender?: string,
  ) {
    const { project, lead, brand } = scope(req);
    if (id !== undefined || seen !== undefined) {
      const target = id && findVideo(db, project.id, lead.id, id);
      if (!target || target.service !== service || target.revision !== seen) throw changed();
    }
    renderConfig();
    const context = scriptInput(db, project, lead, brand, service, expectedSender);
    const { input, displayName, senderHash } = context;
    const rules = activeVideoRules(db, project.id);
    const call = videoWriter(options, lead, req.user.name);
    const stamp = now(),
      facts_json = JSON.stringify(input.facts);
    const row = db
      .transaction(() => {
        const before = db
          .prepare('SELECT * FROM intro_videos WHERE project_id=? AND lead_id=? AND service=?')
          .get(project.id, lead.id, service) as IntroRow | undefined;
        if (before) {
          if (before.state === 'WRITING' || id !== before.id || seen !== before.revision)
            throw changed();
          return changeVideo(db, before, req.user.name, 'writing', {
            ...clearApproval,
            state: 'WRITING',
            brand_id: brand,
            display_name: displayName,
            sender_hash: senderHash,
            rules_id: rules.id,
            rules_version: rules.version,
            angle: '',
            script_json: '[]',
            script_source: 'AI',
            facts_json,
          });
        }
        if (id !== undefined || seen !== undefined) throw changed();
        const result = db
          .prepare(
            "INSERT INTO intro_videos(project_id,lead_id,brand_id,service,state,facts_json,display_name,sender_hash,rules_id,rules_version,created_by,created_at,updated_at) VALUES(?,?,?,?,'WRITING',?,?,?,?,?,?,?,?) RETURNING *",
          )
          .get(
            project.id,
            lead.id,
            brand,
            service,
            facts_json,
            displayName,
            senderHash,
            rules.id,
            rules.version,
            req.user.id,
            stamp,
            stamp,
          ) as IntroRow;
        audit(
          db,
          project.id,
          req.user.name,
          'intro_video.writing',
          'Video #' + result.id + ' for company #' + lead.id,
        );
        return result;
      })
      .immediate();
    try {
      const result = await writeScript(
        call,
        input,
        rules.body,
        () => {
          if (
            !db
              .prepare(
                'SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=? AND s.account_id=? AND s.view_as_account_id IS NULL AND s.expires_at>? AND a.role=? AND a.active=1 AND a.removed_at IS NULL',
              )
              .get(req.sessionHash, req.user.id, Date.now(), req.user.role)
          )
            throw changed();
          const fresh = scope(req);
          if (
            fresh.brand !== brand ||
            fresh.lead.revision !== lead.revision ||
            findVideo(db, project.id, lead.id, row.id)?.revision !== row.revision ||
            JSON.stringify(scriptInput(db, fresh.project, fresh.lead, brand, service)) !==
              JSON.stringify(context)
          )
            throw changed();
        },
        providerScreen(providerPrivacy(db, lead)),
      );
      if (!result.script) return failed(db, row, result.problems);
      return changeVideo(db, row, req.user.name, 'written', {
        state: 'SCRIPT',
        angle: result.script.angle,
        script_json: JSON.stringify(result.script.scenes),
      });
    } catch (error) {
      const failure = failed(db, row, ['Could not write the script. Try again.']);
      if (error instanceof HttpError) throw error;
      return failure;
    }
  }
  app.post(root, aiLimit, async (req, res) => {
    scope(req);
    const {
      service,
      id,
      revision: seen,
    } = z
      .strictObject({
        service: z.string().trim().min(1).max(80),
        id: revision.optional(),
        revision: revision.optional(),
      })
      .parse(req.body);
    res.status(201).json({ video: present(await write(req, service, id, seen)) });
  });
  app.put(item + '/script', (req, res) => {
    const { project, lead, brand, row } = find(req);
    const { revision: expected, ...script } = z
      .strictObject({ revision, angle: z.unknown(), scenes: z.unknown() })
      .parse(req.body);
    if (row.revision !== expected || row.state === 'WRITING') throw changed();
    const { input, displayName } = scriptInput(
      db,
      project,
      lead,
      brand,
      row.service,
      row.sender_hash,
    );
    if (displayName !== row.display_name)
      throw new HttpError(409, 'Company name changed. Write a new script.');
    const facts = savedFacts(row.facts_json, input.facts);
    if (!facts)
      throw new HttpError(409, 'Company facts changed. Write a new script.');
    input.facts = facts;
    const problems = scriptProblems(script, input, providerScreen(providerPrivacy(db, lead)));
    if (problems.length) return res.status(400).json({ error: problems[0], problems });
    const parsed = scriptSchema.parse(script);
    const edited = changeVideo(db, row, req.user.name, 'edited', {
      ...clearApproval,
      state: 'SCRIPT',
      script_source: 'PERSON',
      angle: parsed.angle,
      script_json: JSON.stringify(parsed.scenes),
    });
    res.json({ video: present(edited) });
  });
  function enqueue(req: Request, retry: boolean) {
    const { project, lead, brand, row } = find(req);
    if (
      retry
        ? row.state !== 'FAILED' || !row.script_approved_at
        : row.state !== 'SCRIPT' ||
          z.strictObject({ revision }).parse(req.body).revision !== row.revision
    )
      throw changed();
    renderConfig();
    const { input, displayName } = scriptInput(
      db,
      project,
      lead,
      brand,
      row.service,
      row.sender_hash,
    );
    if (displayName !== row.display_name)
      throw new HttpError(409, 'Company name changed. Write a new script.');
    const facts = savedFacts(row.facts_json, input.facts);
    if (!facts)
      throw new HttpError(409, 'Company facts or sender details changed. Write a new script.');
    input.facts = facts;
    const [wrong] = scriptProblems(
      { angle: row.angle, scenes: JSON.parse(row.script_json) },
      input,
      providerScreen(providerPrivacy(db, lead)),
    );
    if (wrong) throw new HttpError(409, 'This script needs a change first. ' + wrong);
    const queued = changeVideo(db, row, req.user.name, retry ? 'retried' : 'approved', {
      state: 'QUEUED',
      error: '',
      problems_json: '[]',
      board_json: null,
      approved_role: req.user.role,
      approved_brand: readBrandName(db, brand),
      script_approved_by: req.user.id,
      script_approved_at: now(),
    });
    void worker.resume().catch(() => undefined);
    return queued;
  }
  app.post(item + '/approve', aiLimit, (req, res) =>
    res.status(202).json({ video: present(enqueue(req, false)) }),
  );
  app.post(item + '/retry', aiLimit, async (req, res) => {
    const { row } = find(req);
    if (row.state !== 'FAILED' || req.body?.revision !== row.revision) throw changed();
    z.strictObject({ revision }).parse(req.body);
    if (!row.script_approved_at)
      return res.json({
        video: present(await write(req, row.service, row.id, row.revision, row.sender_hash)),
      });
    res.status(202).json({ video: present(enqueue(req, true)) });
  });
  app.delete(item, (req, res) => {
    const { row } = find(req, true);
    if (z.strictObject({ revision }).parse(req.body).revision !== row.revision) throw changed();
    db.transaction(() => {
      db.prepare('DELETE FROM intro_videos WHERE project_id=? AND lead_id=? AND id=?').run(
        row.project_id,
        row.lead_id,
        row.id,
      );
      audit(
        db,
        row.project_id,
        req.user.name,
        'intro_video.deleted',
        'Video #' + row.id + ' for company #' + row.lead_id,
      );
    })();
    discardMovie(db, row.file);
    res.json({ deleted: 1 });
  });
  app.get(item + '/file', (req, res) => {
    const { row } = find(req, true);
    sendMovie(db, res, row.state === 'READY' ? row.file : null);
  });
  app.put(item + '/share', (req, res) => {
    const { row } = find(req, req.body?.on === false);
    const { on, revision: seen } = z.strictObject({ on: z.boolean(), revision }).parse(req.body);
    if (seen !== row.revision) throw changed();
    const result = share(db, row, req.user.name, on, origin || 'http://' + req.headers.host);
    res.json({ video: present(result.row), url: result.url });
  });
  app.post(item + '/use', (req, res) => {
    const { row, lead } = find(req);
    if (req.body?.revision !== row.revision) throw changed();
    z.strictObject({ revision }).parse(req.body);
    res.json(
      useVideo(db, lead, row, req.user.name, (url) =>
        videoReply(db, lead, req.user, url, row.brand_id),
      ),
    );
  });
  return worker;
}
