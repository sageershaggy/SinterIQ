import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import { Video } from 'lucide-react';
import type { Project } from '../shared/types';
import type { CompanyVideoResponse, CompanyVideoRecord, VideoPrefill } from '../shared/video';
import { api, discardSeenOnError, date, json } from './api';
import {
  ActionWithTip,
  Alert,
  Badge,
  ListLoadError,
  Modal,
  PageHelp,
  RefreshLine,
  Skeleton,
} from './ui';
import { lastSeen, projectScope, rememberSeen } from './lastSeen';
import { useViewAs } from './ViewAs';
import { videoLength } from '../shared/intro-video-limits';
import { CompanyBrand } from './CompanyBrand';
import './CompanyDna.css';
import { VideoEmailComposer } from './EmailComposer';
import { IntroVideos } from './IntroVideos';
import { FlowKitPanel } from './FlowKit';
import './CompanyVideo.css';

interface CompanyVideoProps {
  locked?: boolean;
  base: string;
  project: Pick<Project, 'id' | 'created_at'>;
  leadId: number;
  refresh: number;
  isSales: boolean;
  notify: (text: string) => void;
  onChanged: () => void;
}

export function CompanyVideo(props: CompanyVideoProps) {
  const { realUser, viewAs } = useViewAs();
  const scope =
    projectScope(props.project, 'video') +
    [realUser.id, viewAs?.id, props.base + '/video'].join(':');
  return <VideoPanel key={scope} {...props} scope={scope} />;
}

function VideoPanel({
  scope,
  base,
  project,
  leadId,
  refresh,
  isSales,
  notify,
  onChanged,
  locked,
}: CompanyVideoProps & { scope: string }) {
  const { readOnly } = useViewAs();
  const [flow, setFlow] = useState(false);
  const cached = () => lastSeen<CompanyVideoResponse>(scope);
  const [data, setData] = useState(cached);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const stale = loading || !!loadError;
  const [editor, setEditor] = useState<CompanyVideoRecord>();
  const [editedUrl, setUrl] = useState<string>();
  const [message, setMessage] = useState<VideoPrefill>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, reload] = useState(0);
  const path = base + '/video';
  const video = data?.video;
  const url = editedUrl ?? video?.video_url ?? '';
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    api<CompanyVideoResponse>(path, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) {
          rememberSeen(scope, value);
          setData(value);
        }
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (discardSeenOnError(scope, e)) {
          setData(undefined);
          setEditor(undefined);
          setMessage(undefined);
          setUrl(undefined);
        }
        setLoadError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [scope, path, refresh, revision]);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(kind: 'script' | 'link', payload?: object) {
    const result = await api<{ video: CompanyVideoRecord }>(path + '/' + kind, {
      method: payload ? 'PUT' : 'POST',
      body: json(payload ?? {}),
    });
    setData((prev) => prev && { ...prev, video: result.video });
    setUrl(undefined);
    setEditor(payload ? undefined : result.video);
    if (payload) notify(kind === 'script' ? 'Video script saved.' : 'Video link saved.');
  }
  const failure = loadError && (
    <ListLoadError what="company video" error={loadError} onRetry={() => reload((n) => n + 1)} />
  );
  if (!data) return failure || <Skeleton shape="lines" text="Loading company video…" rows={4} />;
  const disabled = stale || readOnly || busy || !data.eligible || video?.pending;
  const sent = video?.status === 'SENT';
  const intro = video && video.status !== 'SCRIPT' && !video.video_url;
  const replyCard = (
    <section className="panel video-fields" aria-label="Company video">
      <div className="section-title">
        <h3>
          <Video size={18} /> Company video
        </h3>
        {video && <Badge value={video.status} />}
        <PageHelp
          compact
          id="company:outreach:email"
          entry={{
            title: 'Company video',
            short: 'Prepare a reply with a video you made elsewhere.',
            what: 'IMT can draft a script and check a link from an allowed video host.',
            how: [
              'Draft and check the script.',
              'Record the video and save its link.',
              'Review the email before sending.',
            ],
          }}
        />
      </div>
      {data.reason ? (
        <p className="muted">{data.reason}</p>
      ) : video?.pending ? (
        <Alert>
          Check the mailbox before contacting this company again. Delivery is unconfirmed.
        </Alert>
      ) : (
        <>
          <p className="muted">
            {intro
              ? 'This reply uses an intro video.'
              : 'For a video made outside IMT, paste the link here.'}
          </p>
          {data.brand && !sent && <CompanyBrand base={base} brand={data.brand} />}
          <div className="video-actions">
            {video && !intro && (
              <TipButton
                tip="Open the script for this company video."
                type="button"
                className="button secondary"
                disabled={stale}
                onClick={() => setEditor(video)}
              >
                {sent ? 'View script' : 'Edit script'}
              </TipButton>
            )}
            <ActionWithTip id="company.video_prepare">
              <button
                type="button"
                className="button secondary"
                disabled={disabled}
                onClick={() => void run(() => save('script'))}
              >
                {busy ? 'Working…' : video ? 'Draft a new script' : 'Draft video script'}
              </button>
            </ActionWithTip>
          </div>
          {video && !sent && !intro && (
            <>
              <label>
                Video link
                <input
                  type="url"
                  placeholder="https://"
                  value={url}
                  disabled={disabled}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <small className="muted">
                {data.hosts.length
                  ? 'Allowed hosts include ' + data.hosts.join(', ') + '.'
                  : 'Ask a Manager to add a video host.'}
              </small>
              <div className="video-actions">
                <ActionWithTip id="company.video_prepare">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={disabled || !url.trim() || url === video.video_url}
                    onClick={() =>
                      void run(() => save('link', { url, expected_updated_at: video.updated_at }))
                    }
                  >
                    Save video link
                  </button>
                </ActionWithTip>
                <ActionWithTip id="company.video_prepare">
                  <button
                    type="button"
                    className="button primary"
                    disabled={disabled || video.status !== 'READY' || url !== video.video_url}
                    onClick={() =>
                      void run(async () => setMessage(await api<VideoPrefill>(path + '/prefill')))
                    }
                  >
                    Send the video
                  </button>
                </ActionWithTip>
                {(video.status !== 'READY' || url !== video.video_url) && (
                  <small>Save the video link first.</small>
                )}
              </div>
            </>
          )}
          {video?.sent_at && (
            <p>
              Sent {date(video.sent_at)}
              {video.video_url && (
                <>
                  {' '}
                  ·{' '}
                  <a href={video.video_url} target="_blank" rel="noopener noreferrer">
                    Open video
                  </a>
                </>
              )}
            </p>
          )}
        </>
      )}
      {error && !editor && <Alert>{error}</Alert>}
      {editor && (
        <Modal
          title="Video script"
          onClose={() => {
            if (!busy) {
              setEditor(undefined);
              setError('');
            }
          }}
        >
          <div className="video-fields">
            <p className="muted">
              {editor.script_source === 'AI'
                ? 'AI draft'
                : editor.script_source === 'PERSON'
                  ? 'Edited by your team'
                  : 'Template draft'}{' '}
              · 90 seconds · Keep the greeting placeholder and use only numbers from the company
              facts.
            </p>
            {editor.script.map((scene, i) => (
              <label key={i}>
                {scene.at}
                <textarea
                  rows={3}
                  maxLength={600}
                  readOnly={disabled || sent}
                  value={scene.text}
                  onChange={(e) =>
                    setEditor({
                      ...editor,
                      script: editor.script.map((s, index) =>
                        i === index ? { ...s, text: e.target.value } : s,
                      ),
                    })
                  }
                />
              </label>
            ))}
            {error && <Alert>{error}</Alert>}
            <div className="video-actions">
              <TipButton
                tip="Copy the script to the clipboard."
                type="button"
                className="button secondary"
                onClick={() =>
                  void run(async () => {
                    await navigator.clipboard.writeText(
                      editor.script.map((s) => s.at + ' ' + s.text).join('\n\n'),
                    );
                    notify('Script copied.');
                  })
                }
              >
                Copy script
              </TipButton>
              {!sent && (
                <ActionWithTip id="company.video_prepare">
                  <button
                    type="button"
                    className="button primary"
                    disabled={disabled}
                    onClick={() =>
                      void run(() =>
                        save('script', {
                          script: editor.script,
                          expected_updated_at: editor.updated_at,
                        }),
                      )
                    }
                  >
                    Save script
                  </button>
                </ActionWithTip>
              )}
            </div>
          </div>
        </Modal>
      )}
      {message && (
        <VideoEmailComposer
          base={base}
          initial={message}
          isSales={isSales}
          onClose={() => setMessage(undefined)}
          onSent={() => {
            setMessage(undefined);
            reload((n) => n + 1);
            onChanged();
            notify('Video sent and logged.');
          }}
        />
      )}
    </section>
  );

  return (
    <>
      <RefreshLine active={loading} />
      {failure}
      {data.can_manage && data.eligible && (
        <div className="video-actions" role="group" aria-label="Video type">
          <TipButton
            type="button"
            tip="Make a narrated intro from a service and Company DNA."
            className={'button ' + (!flow ? 'primary' : 'secondary')}
            aria-pressed={!flow}
            onClick={() => setFlow(false)}
          >
            Intro videos
          </TipButton>
          <TipButton
            type="button"
            tip="Make a portrait video with your Flow and AI Studio uploads."
            className={'button ' + (flow ? 'primary' : 'secondary')}
            aria-pressed={flow}
            onClick={() => setFlow(true)}
          >
            Flow kit
          </TipButton>
        </div>
      )}
      {data.can_manage && data.eligible && flow ? (
        <FlowKitPanel base={base} notify={notify} disabled={stale || readOnly} />
      ) : (
        data.can_manage && (
          <IntroVideos
            base={base}
            projectId={project.id}
            leadId={leadId}
            refresh={refresh}
            notify={notify}
            onUse={async (draft) => {
              setEditor(undefined);
              setUrl(undefined);
              reload((n) => n + 1);
              setMessage(draft);
            }}
          />
        )
      )}
      {!locked && !(flow && data.eligible && data.can_manage) && replyCard}
    </>
  );
}

export function VideoHostSettings({ notify }: { notify: (text: string) => void }) {
  const { readOnly } = useViewAs();
  const [text, setText] = useState('');
  const [score, setScore] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const path = '/settings/video-hosts';
  const [shortest, setShortest] = useState('');
  const [longest, setLongest] = useState('');
  type Config = { hosts: string[]; min_score: number; seconds: [number, number] };
  function apply(value: Config) {
    setText(value.hosts.join('\n'));
    setScore(String(value.min_score));
    setShortest(String(value.seconds[0]));
    setLongest(String(value.seconds[1]));
  }
  useEffect(() => {
    api<Config>(path)
      .then(apply)
      .catch((e) => setError(e.message))
      .finally(() => setBusy(false));
  }, []);
  return (
    <section className="panel" aria-label="Video hosts">
      <div className="section-title">
        <h2>
          <Video size={20} />
          Video hosts
        </h2>
        <PageHelp
          compact
          id="settings:outreach"
          entry={{
            title: 'Video hosts',
            short: 'Choose which outside video links the team can use.',
            what: 'The score sets when the team can prepare videos before a company replies.',
            how: [
              'List allowed domains, one per line.',
              'Choose a minimum score.',
              'Set the shortest and longest company video, in seconds.',
              'Save these settings for the workspace.',
            ],
          }}
        />
      </div>
      <form
        className="video-fields"
        onSubmit={async (e) => {
          e.preventDefault();
          if (readOnly || busy) return;
          setBusy(true);
          setError('');
          try {
            const hosts = text
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean);
            apply(
              await api<Config>(path, {
                method: 'PUT',
                body: json({
                  hosts,
                  min_score: Number(score),
                  seconds: [Number(shortest), Number(longest)],
                }),
              }),
            );
            notify('Video settings saved.');
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Allowed domains and their subdomains
          <textarea
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={busy || readOnly}
          />
        </label>
        <small className="muted">
          Enter up to 30 domains, one per line. Leave the list empty to block video links.
        </small>
        <label>
          Minimum score before a reply
          <input
            type="number"
            min={0}
            max={100}
            required
            value={score}
            onChange={(e) => setScore(e.target.value)}
            disabled={busy || readOnly}
          />
        </label>
        <fieldset className="video-length" disabled={busy || readOnly}>
          <legend>Length of company videos</legend>
          <label>
            Shortest, in seconds
            <input
              type="number"
              min={videoLength.min}
              max={videoLength.max - videoLength.gap}
              required
              value={shortest}
              onChange={(e) => setShortest(e.target.value)}
            />
          </label>
          <label>
            Longest, in seconds
            <input
              type="number"
              min={videoLength.min + videoLength.gap}
              max={videoLength.max}
              required
              value={longest}
              onChange={(e) => setLongest(e.target.value)}
            />
          </label>
        </fieldset>
        <small className="muted">
          From {videoLength.min} to {videoLength.max} seconds, at least {videoLength.gap} apart. New
          scripts are written to fit. A script outside the new range needs a change before its video
          is made.
        </small>
        {error && <Alert>{error}</Alert>}
        <div>
          <ActionWithTip id="settings.video_save">
            <button className="button primary" disabled={busy || readOnly}>
              Save video settings
            </button>
          </ActionWithTip>
        </div>
      </form>
    </section>
  );
}
