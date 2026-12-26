import { spokenRange, videoLength } from '../shared/intro-video-limits';
import type { VideoPrefill } from '../shared/video';
import { useEffect, useRef, useState } from 'react';
import { Clapperboard } from 'lucide-react';
import { api, cancelRequest, endRequest, json, safeHref, startRequest } from './api';
import { leadLink } from './navigation';
import { ActionWithTip, Alert, Badge, ListLoadError, Modal, PageHelp, Skeleton, Spinner } from './ui';
import { ProgressSteps } from './CheckProgress';
import { useViewAs } from './viewAsContext';
import './CompanyVideo.css';
import './IntroVideos.css';

interface Service {
  name: string;
  fit: 'GOOD' | 'POSSIBLE' | 'NONE';
  reason: string;
}
interface Scene {
  name: string;
  voice: string;
  facts: string[];
}
export interface IntroVideo {
  id: number;
  service: string;
  revision: number;
  state: 'WRITING' | 'SCRIPT' | 'QUEUED' | 'PLANNING' | 'RENDERING' | 'READY' | 'FAILED';
  angle: string;
  scenes: Scene[];
  facts: { id: string; quote: string; url: string }[];
  problems: string[];
  error: string;
  seconds: number | null;
  share_on: boolean;
  other?: boolean;
}
interface VideoList {
  eligible: boolean;
  services: Service[];
  videos: IntroVideo[];
  /** The fewest and most spoken words that fit the length set by a Manager. */
  words: [number, number];
}
interface Props {
  base: string;
  projectId: number;
  leadId: number;
  refresh: number;
  notify: (message: string) => void;
  onUse: (draft: VideoPrefill) => Promise<void>;
}

const status: Record<IntroVideo['state'], string> = {
  SCRIPT: 'Script',
  READY: 'Ready',
  FAILED: 'Failed',
  WRITING: 'Writing the script',
  QUEUED: 'Waiting its turn',
  PLANNING: 'Designing the screens',
  RENDERING: 'Making the video',
};
export const inProgress = ({ state }: IntroVideo) =>
  state === 'WRITING' || state === 'QUEUED' || state === 'PLANNING' || state === 'RENDERING';

const steps = [status.WRITING, 'Your approval', status.PLANNING, status.RENDERING, status.READY];
const stepNow: Partial<Record<IntroVideo['state'], number>> = { WRITING: 0, PLANNING: 2, RENDERING: 3 };
export interface VideoSteps {
  id: number;
  completed: number;
  current?: number;
  stopped?: number;
}
/** Only what the server says, or what this page saw it say before. Undefined when there is nothing to show. */
export function videoSteps(
  { id, state }: Pick<IntroVideo, 'id' | 'state'>,
  seen?: VideoSteps,
): VideoSteps | undefined {
  const before = seen?.id === id ? seen : undefined;
  if (state === 'FAILED') {
    const stopped = before?.stopped ?? before?.current;
    return before && stopped !== undefined
      ? { id, completed: Math.min(before.completed, stopped), stopped }
      : undefined;
  }
  if (state === 'WRITING') return { id, completed: 0, current: 0 };
  if (state === 'SCRIPT' || state === 'READY') return;
  // A repair goes back to the screens. What was done stays done.
  const again = before?.stopped === undefined ? (before?.completed ?? 0) : 0;
  return { id, completed: Math.max(state === 'RENDERING' ? 3 : 2, again), current: stepNow[state] };
}
export const spokenWords = (scenes: Scene[]) =>
  scenes.reduce((count, scene) => count + (scene.voice.match(/\S+/g)?.length ?? 0), 0);

export function IntroVideos(props: Props) {
  const path = props.base + '/intro-videos';
  const [data, setData] = useState<VideoList>();
  const [loadedPath, setLoadedPath] = useState<string | null>(null);
  const view = loadedPath !== null && loadedPath !== path ? undefined : data;
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const activeReq = useRef<AbortController | null>(null);
  const prevPath = useRef(path);
  const polling = view?.videos.some(inProgress) ?? false;

  useEffect(() => {
    if (prevPath.current !== path) {
      prevPath.current = path;
      setError('');
    }
    const controller = startRequest(activeReq);
    api<VideoList>(path, { signal: controller.signal })
      .then((result) => {
        if (activeReq.current === controller) {
          setData(result);
          setLoadedPath(path);
          setError('');
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && activeReq.current === controller) setError(e.message);
      })
      .finally(() => {
        endRequest(activeReq, controller);
      });
    return () => {
      controller.abort();
      endRequest(activeReq, controller);
    };
  }, [path, props.refresh, reload]);

  useEffect(() => {
    if (!polling) return;
    let timer: number | undefined;
    function schedule() {
      window.clearInterval(timer);
      if (document.visibilityState === 'visible')
        timer = window.setInterval(() => {
          if (!activeReq.current) setReload((n) => n + 1);
        }, 10000);
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [polling]);

  function update(service: string, video?: IntroVideo) {
    // A list request started before this mutation may still be in flight.
    cancelRequest(activeReq);
    setData(
      (prev) =>
        prev && {
          ...prev,
          videos: [...prev.videos.filter((v) => v.service !== service), ...(video ? [video] : [])],
        },
    );
  }

  const others = view?.videos.filter((v) => v.other) ?? [];
  if (view && !view.eligible && !others.length && !error) return null;
  return (
    <section className="panel video-fields intro-videos" aria-label="Intro videos">
      <div className="section-title">
        <h3>
          <Clapperboard size={18} /> Intro videos
        </h3>
        <PageHelp
          compact
          id="company:outreach:email"
          entry={{
            title: 'Intro videos',
            short: 'Make a short video for one service.',
            what: 'IMT uses Company DNA and approved sender details to write five scenes.',
            how: [
              'Choose a service and write a script.',
              'Check the quotes, save any changes and approve the script.',
              'Watch the video before sharing a link or preparing an email.',
            ],
          }}
        />
      </div>
      <p className="muted">Nothing is sent to the company when you make a video.</p>
      {error && !view ? (
        <ListLoadError
          what="intro videos"
          error={error}
          onRetry={() => {
            setError('');
            setReload((n) => n + 1);
          }}
        />
      ) : (
        error && <Alert>{error}</Alert>
      )}
      {!view && !error && <Skeleton shape="lines" text="Loading services…" rows={3} />}
      {view?.eligible && view.services.length === 0 && (
        <p className="muted">This brand has no services yet. Ask a Manager to add one in Brands.</p>
      )}
      {view?.services
        .filter((s) => !others.some((v) => v.service.toLowerCase() === s.name.toLowerCase()))
        .map((service) => (
          <ServiceVideo
            key={service.name}
            {...props}
            onRefresh={() => setReload((n) => n + 1)}
            service={service}
            video={view.videos.find((v) => v.service === service.name)}
            words={view.words}
            update={(video) => update(service.name, video)}
          />
        ))}
      {others.length > 0 && (
        <section className="video-fields">
          <h4>Other videos</h4>
          {others.map((video) => (
            <ServiceVideo
              key={video.id}
              {...props}
              service={{ name: video.service, reason: '', fit: 'NONE' }}
              video={video}
              words={view?.words}
              onRefresh={() => setReload((n) => n + 1)}
              update={(next) => {
                update(video.service, next && { ...next, other: true });
                if (!next) setReload((n) => n + 1);
              }}
            />
          ))}
        </section>
      )}
      {error && view && (
        <ActionWithTip id="video.refresh">
          <button type="button" className="text-button" onClick={() => setReload((n) => n + 1)}>
            Refresh
          </button>
        </ActionWithTip>
      )}
    </section>
  );
}

export function VideoProblem({
  message,
  projectId,
  leadId,
}: {
  message: string;
  projectId: number;
  leadId: number;
}) {
  const { effectiveUser, readOnly } = useViewAs();
  return (
    <>
      {message}{' '}
      {message === 'Run Company DNA first' && (
        <ActionWithTip id="video.dna">
          <a href={leadLink(projectId, leadId, 'profile', false, 'dna')}>Open Company DNA</a>
        </ActionWithTip>
      )}
      {message === 'Fill in the sender details first' &&
        (effectiveUser.role === 'admin' && !readOnly ? (
          <ActionWithTip id="video.sender">
            <a href={'#settings?section=video&project=' + projectId}>Sender details</a>
          </ActionWithTip>
        ) : (
          'Ask your Manager.'
        ))}
    </>
  );
}

const changeTips = {
  'Edit script': 'video.edit',
  'Write again': 'video.rewrite',
  Delete: 'video.delete',
  'Make a new link': 'video.share',
  'Stop sharing': 'video.stop',
  'Discard changes': 'video.discard',
} as const;
type Change = keyof typeof changeTips;
type RowProps = Omit<Props, 'refresh'> & {
  service: Service;
  video?: IntroVideo;
  words?: VideoList['words'];
  update: (video?: IntroVideo) => void;
  onRefresh: () => void;
};

export function ServiceVideo({
  base,
  projectId,
  leadId,
  service,
  video,
  words,
  update,
  onUse,
  notify,
  onRefresh,
}: RowProps) {
  const { readOnly } = useViewAs();
  const [draft, setDraft] = useState<IntroVideo>();
  const [link, setLink] = useState<{ revision: number; id: number; url: string }>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ action: Change; id?: number; revision?: number }>();
  const confirm = pending?.action;
  function setConfirm(action?: Change) {
    setPending(action && { action, id: video?.id, revision: video?.revision });
  }
  const disabled = readOnly || !!busy;
  const seenSteps = useRef<VideoSteps>(undefined);
  const progress = video && !video.other ? videoSteps(video, seenSteps.current) : undefined;
  useEffect(() => {
    seenSteps.current = progress;
  });
  const root = base + '/intro-videos';
  const item = root + '/' + video?.id;
  const url =
    video?.share_on && link?.id === video.id && link.revision === video.revision ? link.url : '';
  const changed = !!draft && (video?.id !== draft.id || video.revision !== draft.revision);
  const other = video?.other;
  const script = draft ?? (video?.state === 'SCRIPT' ? video : undefined);

  async function run(label: string, action: () => Promise<void>) {
    if (disabled) return;
    setBusy(label);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  async function save(path: string, method = 'POST', body: object = {}) {
    const result = await api<{ video: IntroVideo; url?: string }>(path, {
      method,
      body: json(body),
    });
    update(result.video);
    setDraft(undefined);
    setLink(
      result.url
        ? { url: result.url, id: result.video.id, revision: result.video.revision }
        : undefined,
    );
  }
  function saveScript({ revision, angle, scenes }: IntroVideo) {
    return save(item + '/script', 'PUT', { revision, angle, scenes });
  }
  // Each change names the version on screen, so a newer one is never replaced unseen.
  const seen = video && { revision: video.revision };
  const write = () => save(root, 'POST', { service: service.name, id: video?.id, ...seen });
  const share = (on: boolean) => save(item + '/share', 'PUT', { on, ...seen });
  function apply(action: Change) {
    setConfirm(undefined);
    if (
      pending &&
      action !== 'Discard changes' &&
      (pending.id !== video?.id || pending.revision !== video?.revision)
    ) {
      setError('The video changed. Refresh and try again.');
      return;
    }
    void run(action, async () => {
      switch (action) {
        case 'Edit script':
          if (video) await saveScript(video);
          break;
        case 'Write again':
          await write();
          break;
        case 'Delete':
          await api(item, { method: 'DELETE', body: json(seen!) });
          update();
          setLink(undefined);
          break;
        case 'Make a new link':
          await share(true);
          break;
        case 'Stop sharing':
          await share(false);
          break;
        case 'Discard changes':
          setDraft(undefined);
          break;
      }
    });
  }
  const rewrite = (
    <ActionWithTip id="video.rewrite">
      <button
        type="button"
        className="button secondary"
        disabled={disabled || !!draft}
        onClick={() => setConfirm('Write again')}
      >
        Write again
      </button>
    </ActionWithTip>
  );

  return (
    <article className="video-fields intro-service" aria-label={service.name}>
      <div className="video-actions">
        <h4>{service.name}</h4>
        {service.fit === 'GOOD' && <Badge tone="positive">Good fit</Badge>}
        {service.fit === 'POSSIBLE' && <Badge tone="warning">Possible fit</Badge>}
        <span className="muted" role="status">
          {video ? status[video.state] : 'No video yet'}
        </span>
      </div>
      {service.reason && <blockquote>“{service.reason}”</blockquote>}
      {progress && <ProgressSteps labels={steps} {...progress} />}
      {!video && !draft && (
        <div>
          <ActionWithTip id="video.write">
            <button
              type="button"
              className="button primary"
              disabled={disabled}
              onClick={() => void run('Writing the script', write)}
            >
              Write script
            </button>
          </ActionWithTip>
        </div>
      )}
      {!other && script && (
        <ScriptEditor
          saved={video}
          script={script}
          words={words}
          dirty={!!draft}
          disabled={disabled}
          onChange={setDraft}
          onSave={() => void run('Saving changes', () => saveScript(script))}
          onApprove={() =>
            void run('Approving the script', () =>
              save(item + '/approve', 'POST', { revision: script.revision }),
            )
          }
          onDiscard={() => setConfirm('Discard changes')}
        />
      )}
      {changed && (
        <Alert>
          The video changed. Your edits are still here. Copy them before discarding changes.
        </Alert>
      )}
      {!draft && video?.state === 'READY' && (
        <>
          <video
            controls
            playsInline
            preload="metadata"
            src={'/api' + item + '/file'}
            aria-label={service.name + ' intro video'}
          />
          <p>
            {video.seconds} seconds ·{' '}
            {video.share_on ? 'Sharing by private link' : 'Sharing is off'}
          </p>
          {!other && (
            <p className="muted">
              Anyone with the link can watch. If you make a new link, the old one stops working.
            </p>
          )}
          {!other && url && (
            <div className="video-actions">
              <label className="intro-link">
                Private link · Copy it now. It appears only once.
                <input readOnly value={url} onFocus={(e) => e.target.select()} />
              </label>
              <ActionWithTip id="video.copy">
                <button
                  type="button"
                  className="button secondary"
                  disabled={disabled}
                  onClick={() =>
                    void run('Copying', async () => {
                      await navigator.clipboard.writeText(url);
                      notify('Link copied.');
                    })
                  }
                >
                  Copy
                </button>
              </ActionWithTip>
            </div>
          )}
          <div className="video-actions">
            {!other && (
              <ActionWithTip id="video.share">
                <button
                  type="button"
                  className="button secondary"
                  disabled={disabled}
                  onClick={() =>
                    video.share_on
                      ? setConfirm('Make a new link')
                      : void run('Creating link', () => share(true))
                  }
                >
                  {video.share_on ? 'Make a new link' : 'Share by private link'}
                </button>
              </ActionWithTip>
            )}
            {video.share_on && (
              <ActionWithTip id="video.stop">
                <button
                  type="button"
                  className="button secondary"
                  disabled={disabled}
                  onClick={() => setConfirm('Stop sharing')}
                >
                  Stop sharing
                </button>
              </ActionWithTip>
            )}
            {!other && (
              <ActionWithTip id="video.use">
                <button
                  type="button"
                  className="button primary"
                  disabled={disabled || !video.share_on}
                  onClick={() =>
                    void run('Preparing email', async () => {
                      const result = await api<VideoPrefill>(item + '/use', {
                        method: 'POST',
                        body: json(seen!),
                      });
                      await onUse(result);
                    })
                  }
                >
                  Use in email
                </button>
              </ActionWithTip>
            )}
          </div>
          {!other && !video.share_on && (
            <small className="muted">Turn on sharing to use this video in email.</small>
          )}
        </>
      )}
      {!other && !draft && video?.state === 'FAILED' && (
        <>
          <ul>
            {(video.problems.length ? video.problems : [video.error]).map((message, i) => (
              <li key={i}>
                <VideoProblem message={message} projectId={projectId} leadId={leadId} />
              </li>
            ))}
          </ul>
          <div>
            <ActionWithTip id="video.retry">
              <button
                type="button"
                className="button primary"
                disabled={disabled}
                onClick={() => void run('Trying again', () => save(item + '/retry', 'POST', seen))}
              >
                Try again
              </button>
            </ActionWithTip>
          </div>
        </>
      )}
      {video && (
        <div className="video-actions">
          {!other && video.state === 'READY' && !draft && (
            <ActionWithTip id="video.edit">
              <button
                type="button"
                className="button secondary"
                disabled={disabled}
                onClick={() => (video.share_on ? setConfirm('Edit script') : apply('Edit script'))}
              >
                Edit script
              </button>
            </ActionWithTip>
          )}
          {!other && !inProgress(video) && rewrite}
          {!draft && (
            <ActionWithTip id="video.delete">
              <button
                type="button"
                className="button danger"
                disabled={disabled}
                onClick={() => setConfirm('Delete')}
              >
                Delete
              </button>
            </ActionWithTip>
          )}
        </div>
      )}
      {busy && <Spinner text={busy + '…'} />}
      {error && (
        <Alert>
          <VideoProblem message={error} projectId={projectId} leadId={leadId} />{' '}
          <ActionWithTip id="video.refresh">
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setError('');
                onRefresh();
              }}
            >
              Refresh
            </button>
          </ActionWithTip>
        </Alert>
      )}
      {confirm && (
        <Modal title={confirm + '?'} onClose={() => setConfirm(undefined)}>
          <p>
            {service.name} ·{' '}
            {confirm === 'Discard changes' ? (
              'Your unsaved text will be lost.'
            ) : (
              <>
                {video?.share_on &&
                  'The private link stops working, including any link already sent. '}
                {confirm === 'Delete' && 'The video and script will be deleted.'}
                {confirm === 'Write again' && 'This replaces the current script and video.'}
                {confirm === 'Edit script' && 'Approve the script again to make a new video.'}
              </>
            )}
          </p>
          <div className="video-actions">
            <ActionWithTip id="video.cancel">
              <button
                type="button"
                className="button secondary"
                onClick={() => setConfirm(undefined)}
              >
                Cancel
              </button>
            </ActionWithTip>
            <ActionWithTip id={changeTips[confirm]}>
              <button
                type="button"
                className="button primary"
                disabled={disabled}
                onClick={() => apply(confirm)}
              >
                {confirm}
              </button>
            </ActionWithTip>
          </div>
        </Modal>
      )}
    </article>
  );
}

export function ScriptEditor({
  saved,
  script,
  words = spokenRange(videoLength.usual),
  dirty,
  disabled,
  onChange,
  onSave,
  onApprove,
  onDiscard,
}: {
  saved?: IntroVideo;
  script: IntroVideo;
  words?: readonly [number, number];
  dirty: boolean;
  disabled: boolean;
  onChange: (value?: IntroVideo) => void;
  onSave: () => void;
  onApprove: () => void;
  onDiscard: () => void;
}) {
  function change(next: IntroVideo) {
    onChange(
      saved?.revision === next.revision &&
        saved.id === next.id &&
        saved.angle === next.angle &&
        saved.scenes.every((s, i) => s.voice === next.scenes[i].voice)
        ? undefined
        : next,
    );
  }
  return (
    <>
      <label>
        Angle
        <input
          maxLength={400}
          disabled={disabled}
          value={script.angle}
          onChange={(e) => change({ ...script, angle: e.target.value })}
        />
      </label>
      {script.scenes.map((scene, i) => (
        <div key={i} className="video-fields intro-scene">
          <label>
            {i + 1}. {scene.name}
            <textarea
              rows={3}
              maxLength={2500}
              disabled={disabled}
              value={scene.voice}
              onChange={(e) =>
                change({
                  ...script,
                  scenes: script.scenes.map((s, j) =>
                    j === i ? { ...s, voice: e.target.value } : s,
                  ),
                })
              }
            />
          </label>
          {scene.facts.map((id, index) => {
            const fact = script.facts.find((f) => f.id === id);
            if (!fact) return null;
            const href = safeHref(fact.url);
            return (
              <blockquote key={index}>
                “{fact.quote}”{' '}
                {href && (
                  <ActionWithTip id="video.source">
                    <a href={href} target="_blank" rel="noopener noreferrer">
                      View source
                    </a>
                  </ActionWithTip>
                )}
              </blockquote>
            );
          })}
        </div>
      ))}
      <p role="status">{spokenWords(script.scenes)} words, aim for {words[0]} to {words[1]}</p>
      <div className="video-actions">
        {dirty && (
          <ActionWithTip id="video.save">
            <button
              type="button"
              className="button primary"
              disabled={disabled || saved?.id !== script.id || saved.revision !== script.revision}
              onClick={onSave}
            >
              Save changes
            </button>
          </ActionWithTip>
        )}
        <ActionWithTip id="video.approve">
          <button
            type="button"
            className="button primary"
            disabled={disabled || dirty}
            onClick={onApprove}
          >
            Approve and make video
          </button>
        </ActionWithTip>
        {dirty && (
          <ActionWithTip id="video.discard">
            <button type="button" className="text-button" disabled={disabled} onClick={onDiscard}>
              Discard changes
            </button>
          </ActionWithTip>
        )}
      </div>
    </>
  );
}
