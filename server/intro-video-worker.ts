import { storyboardProblems } from '../shared/storyboard';
import type { User } from '../shared/types';
import { leadEffectiveBrandId } from './brands';
import { companyBrand, companyLogo } from './company-brand-store';
import { getProject, getLead } from './lead-query';
import { providerPrivacy, providerScreen } from './email-projection';
import { storyboardPrompt } from './storyboard-prompt';
import { checkVideoAccess } from './video';
import { activeVideoRules } from './video-rules';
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
  scriptInput,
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
    const active = () => {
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
    try {
      renderConfig();
      const user = db
        .prepare(
          'SELECT id,role,name,username FROM accounts WHERE id=? AND active=1 AND removed_at IS NULL',
        )
        .get(row.script_approved_by) as User | undefined;
      if (!user || !row.script_approved_at) throw changed();
      const project = getProject(db, p, user),
        lead = getLead(db, project, l);
      checkVideoAccess(db, lead, user);
      if (leadEffectiveBrandId(db, lead) !== row.brand_id) throw changed();
      const input = scriptInput(db, project, lead, row.brand_id, row.service);
      const scenes = JSON.parse(row.script_json) as IntroScript['scenes'];
      if (
        JSON.stringify(input.facts) !== row.facts_json ||
        scriptProblems(
          { angle: row.angle, scenes },
          input,
          providerScreen(providerPrivacy(db, lead)),
        ).length
      )
        return failed(db, row, ['The facts or sender details changed. Write a new script.']);
      const script = {
        scenes: scenes.map((s) => ({ name: s.name, sentences: sentences(s.voice) })),
      };
      const look = videoLook(companyBrand(db, lead));
      const logo = companyLogo(db, lead);
      const company = {
        name: input.company,
        logo_light: !!logo?.light,
        ...(logo ? { logo: pngUri(logo.png) } : {}),
      };
      const { title, person, say, ...details } = videoSender(db, p, lead.country);
      const sender = { ...details, person: person + ', ' + title };
      const system = storyboardPrompt + '\n\nVideo rules\n\n' + activeVideoRules(db, p).body;
      const call = videoWriter(options, lead, user.name, true);
      const plan = {
        script: {
          scenes: script.scenes.map((s) => ({
            ...s,
            sentences: s.sentences.map((text, i) => ({ number: i + 1, text })),
          })),
        },
        company: { name: input.company, facts: input.facts },
        look,
      };
      let last: unknown,
        problems: string[] = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        active();
        problem = 'Could not plan the video. Try again.';
        last = await call(system, attempt ? { ...plan, last_plan: last, problems } : plan);
        active();
        const result = storyboardProblems(
          last,
          script.scenes.map((s) => s.sentences.length),
        );
        const board = result.board;
        problems = result.problems;
        if (!board) continue;
        if (board.scenes[1]?.kind !== 'who') problems.push('Scene 2 must introduce us.');
        for (const scene of board.scenes)
          if (scene.kind === 'demo')
            for (const shot of scene.shots)
              for (const block of shot.blocks)
                if (block.type === 'quote' && !input.facts.some((f) => f.quote === block.text))
                  problems.push('Copy the exact quote from a fact or omit the quote block.');
        if (problems.length) continue;
        const job = { script: { ...script, say: pronunciations(say) }, company, sender, look, storyboard: board };
        problem = 'The video service could not check the plan. Try again.';
        problems = await checkPlan(job, active);
        active();
        if (problems.length) continue;
        row = changeVideo(db, row, 'IMT', 'rendering', {
          state: 'RENDERING',
          board_json: JSON.stringify(board),
        });
        problem = 'The video service could not make a valid MP4. Try again.';
        const movie = await renderMovie(db, id + '-' + (row.revision + 1) + '.mp4', job, active);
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
    } catch {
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
