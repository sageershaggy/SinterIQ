import { pictureProblems, storyboardProblems } from '../shared/storyboard';
import type { User } from '../shared/types';
import { leadEffectiveBrandId, readBrandName } from './brands';
import { companyBrand, companyLogo, guardedBrandRequest, refreshCompanyBrand } from './company-brand-store';
import { companyPhotos } from './company-photos';
import { HttpError } from './validation';
import { canReach, projectForWork, getLead } from './lead-query';
import { providerPrivacy, providerScreen } from './email-projection';
import { storyboardPrompt } from './storyboard-prompt';
import { canManageVideos } from './video';
import { DEFAULT_VIDEO_RULES } from './video-rules';
import { videoSender, pngUri, pronunciations } from './intro-video-sender';
import {
  checkPlan,
  renderMovie,
  videoLook,
  discardMovie,
  cleanInterruptedFiles,
  renderConfig,
} from './intro-video-render';
import {
  savedFacts,
  scriptInput,
  introducedAt,
  scriptProblems,
  sentences,
  videoWriter,
  type IntroScript,
  type VideoAI,
} from './intro-video-script';
import { changed, changeVideo, failed, findVideo, type IntroRow } from './intro-video-store';

export function createVideoWorker(options: VideoAI) {
  const { db } = options;
  cleanInterruptedFiles(db);
  db.transaction(() => {
    const interrupted = db
      .prepare("SELECT * FROM intro_videos WHERE state IN ('WRITING','PLANNING','RENDERING')")
      .all() as IntroRow[];
    for (const row of interrupted) {
      if (row.state === 'WRITING') failed(db, row, ['Script writing was interrupted. Try again.']);
      else changeVideo(db, row, 'IMT', 'resumed', { state: 'QUEUED' });
    }
  })();

  function claim() {
    return db
      .transaction(() => {
        const row = db
          .prepare(
            "SELECT v.* FROM intro_videos v JOIN projects p ON p.id=v.project_id JOIN leads l ON l.project_id=p.id AND l.id=v.lead_id WHERE v.state='QUEUED' AND p.archived_at IS NULL AND l.archived_at IS NULL ORDER BY v.updated_at,v.id LIMIT 1",
          )
          .get() as IntroRow | undefined;
        return row && changeVideo(db, row, 'IMT', 'planning', { state: 'PLANNING' });
      })
      .immediate();
  }
  async function make(row: IntroRow) {
    const { project_id: p, lead_id: l, id } = row;
    let problem = 'Could not plan the video. Try again.';
    const current = () => {
      if (
        !db.open ||
        !db
          .prepare(
            'SELECT 1 FROM intro_videos v JOIN projects p ON p.id=v.project_id JOIN leads l ON l.project_id=p.id AND l.id=v.lead_id WHERE v.project_id=? AND v.lead_id=? AND v.id=? AND v.revision=? AND p.archived_at IS NULL AND l.archived_at IS NULL',
          )
          .get(p, l, id, row.revision)
      )
        throw changed();
    };
    let website: string | undefined;
    const active = () => {
      current();
      const user = db
        .prepare(
          'SELECT id,role,name,username FROM accounts WHERE id=? AND active=1 AND removed_at IS NULL',
        )
        .get(row.script_approved_by) as User | undefined;
      if (
        !user ||
        !row.script_approved_at ||
        user.role !== row.approved_role ||
        !canReach(db, user, p)
      )
        throw new HttpError(409, 'The approver no longer has access. Approve the script again.');
      const project = projectForWork(db, p),
        lead = getLead(db, project, l);
      if (!canManageVideos(db, lead, user))
        throw new HttpError(409, 'The approver no longer has access. Approve the script again.');
      if (
        leadEffectiveBrandId(db, lead) !== row.brand_id ||
        readBrandName(db, row.brand_id) !== row.approved_brand
      )
        throw new HttpError(409, 'The brand changed. Write a new script.');
      // The logo, colours and photos come from the website the work began with.
      website ??= lead.website ?? '';
      if (website !== (lead.website ?? ''))
        throw new HttpError(409, 'The company website changed. Approve the script again.');
      const { input, displayName } = scriptInput(
        db,
        project,
        lead,
        row.brand_id,
        row.service,
        row.sender_hash,
      );
      const scenes = JSON.parse(row.script_json) as IntroScript['scenes'];
      const facts = savedFacts(row.facts_json, input.facts);
      if (displayName !== row.display_name || !facts)
        throw new HttpError(409, 'The company facts changed. Write a new script.');
      input.facts = facts;
      const [wrong] = scriptProblems(
        { angle: row.angle, scenes },
        input,
        providerScreen(providerPrivacy(db, lead)),
      );
      if (wrong) throw new HttpError(409, 'This script needs a change first. ' + wrong);
      return { input, lead, user, scenes, brand: row.approved_brand };
    };
    try {
      renderConfig();
      const { input, lead, user, scenes, brand } = active();
      const script = {
        scenes: scenes.map((s) => ({ name: s.name, sentences: sentences(s.voice) })),
      };
      // A company checked before IMT kept its look has no logo or colours yet, so they are read now.
      if (!companyBrand(db, lead))
        await refreshCompanyBrand(db, p, l, options.brandRequest ?? guardedBrandRequest());
      active();
      let photos = await companyPhotos(
        db, lead, options.brandRequest ?? guardedBrandRequest(lead.website ?? ''),
      );
      active();
      const look = videoLook(companyBrand(db, lead));
      const logo = companyLogo(db, lead);
      const company = {
        name: input.company,
        logo_light: !!logo?.light,
        ...(logo ? { logo: pngUri(logo.png) } : {}),
      };
      const { title, person, say, fingerprint, ...details } = videoSender(db, p, lead.country);
      const sender = { ...details, brand, person: person + ', ' + title };
      const rules =
        row.rules_id === null && row.rules_version === 0
          ? DEFAULT_VIDEO_RULES
          : db
              .prepare(
                'SELECT body FROM video_rules WHERE (project_id=? OR project_id IS NULL) AND id=? AND version=?',
              )
              .pluck()
              .get(p, row.rules_id, row.rules_version);
      if (typeof rules !== 'string')
        throw new HttpError(409, 'Video rules unavailable. Write again.');
      const system = storyboardPrompt + '\n\nVideo rules\n\n' + rules;
      const call = videoWriter(options, lead, user.name, true);
      const cited = input.facts.filter((f) => scenes.some((s) => s.facts.includes(f.id)));
      const plan = {
        script: {
          scenes: script.scenes.map((s) => ({
            ...s,
            sentences: s.sentences.map((text, i) => ({ number: i + 1, text })),
          })),
        },
        // Only what the reviewer saw beside the script.
        company: { name: input.company, facts: cited },
        look,
      };
      let last: unknown,
        problems: string[] = [];
      const noNames = 'Remove the names, email addresses and phone numbers of real people from the screens.';
      /** Reads the contacts again each time, because one may have been added meanwhile. */
      const named = (value: unknown) => {
        const screen = providerScreen(providerPrivacy(db, active().lead));
        const shown: string[] = [];
        const scenes = (value as { scenes?: unknown } | null)?.scenes;
        const read = (part: unknown, key = '', depth = 0) => {
          if (typeof part === 'string') {
            if (!/^(kind|type|layout|from|drawing|status_kind)$/.test(key)) shown.push(part);
          } else if (part && typeof part === 'object' && depth < 12)
            for (const [name, inner] of Object.entries(part)) read(inner, Array.isArray(part) ? key : name, depth + 1);
        };
        read(scenes);
        return shown.some((text) => screen(text) !== text);
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        active();
        problem = 'Could not plan the video. Try again.';
        // Screened each time, because a contact may have been added while the photos loaded.
        const screen = providerScreen(providerPrivacy(db, lead));
        const fields = { ...plan, photos: photos.map((x) => ({ name: x.name, about: screen(x.about) })) };
        last = await call(system, attempt ? { ...fields, last_plan: last, problems } : fields);
        active();
        if (named(last)) {
          // The plan does not go back to the AI with the name in it.
          last = null;
          problems = [noNames];
          continue;
        }
        const result = storyboardProblems(
          last,
          script.scenes.map((s) => s.sentences.length),
          photos.map((x) => x.name),
        );
        const board = result.board;
        problems = board && !result.problems.length ? pictureProblems(board) : result.problems;
        if (!board) {
          // Avoid serializing an unbounded response into the repair request.
          if (problems.some((p) => p.includes('12 levels'))) last = null;
          continue;
        }
        const us = introducedAt(script.scenes);
        if (board.scenes[us]?.kind !== 'who') problems.push('Scene ' + (us + 1) + ' must introduce us.');
        for (const scene of board.scenes)
          if (scene.kind === 'demo')
            for (const shot of scene.shots)
              for (const block of shot.blocks)
                if (block.type === 'quote' && !cited.some((f) => f.quote === block.text))
                  problems.push('Copy the exact quote from a fact or omit the quote block.');
        if (problems.length) continue;
        const job = {
          script: { ...script, say: pronunciations(say) },
          seconds: input.length.seconds,
          company: {
            ...company,
            ...(photos.length ? { photos: Object.fromEntries(photos.map((x) => [x.name, x.data])) } : {}),
          },
          sender,
          look,
          storyboard: board,
        };
        problem = 'The video service could not check the plan. Try again.';
        problems = await checkPlan(job, active);
        active();
        // A broken photo is taken away, so the next plan is not asked to show it.
        photos = photos.filter((x) => !problems.some((text) => text.startsWith(x.name + ' ')));
        if (!problems.length && named(board)) {
          last = null;
          problems = [noNames];
        }
        if (problems.length) continue;
        row = changeVideo(db, row, 'IMT', 'rendering', {
          state: 'RENDERING',
          board_json: JSON.stringify(board),
        });
        problem = 'The video service could not make a valid MP4. Try again.';
        const movie = await renderMovie(
          db,
          id + '-' + (row.revision + 1) + '.mp4',
          job,
          active,
          current,
        );
        if ('problems' in movie && movie.problems) {
          problems = movie.problems;
          if (!attempt) row = changeVideo(db, row, 'IMT', 'repairing', { state: 'PLANNING' });
          continue;
        }
        try {
          active();
          changeVideo(db, row, 'IMT', 'ready', {
            state: 'READY',
            file: movie.file,
            bytes: movie.bytes,
            seconds: movie.seconds,
          });
        } catch (error) {
          discardMovie(db, movie.file);
          throw error;
        }
        discardMovie(db, row.file);
        return;
      }
      return failed(db, row, problems);
    } catch (error) {
      if (error instanceof HttpError) problem = error.message;
      if (db.open && findVideo(db, p, l, id)?.revision === row.revision) failed(db, row, [problem]);
    }
  }
  let running: Promise<void> | undefined;
  async function drain() {
    while (db.open) {
      const row = claim();
      if (!row) break;
      await make(row);
    }
  }
  function resume() {
    if (!running)
      running = drain().finally(() => {
        running = undefined;
      });
    return running;
  }
  return { resume };
}
