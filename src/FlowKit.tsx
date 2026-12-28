import { useEffect, useState } from 'react';
import { Clapperboard } from 'lucide-react';
import { aiTaskInfo } from '../shared/ai-tasks';
import {
  isFlow,
  shotIds,
  uploadLimit,
  type FlowKit,
  type FlowResponse,
  type ShotId,
} from '../shared/flow-kit';
import { api, json } from './api';
import { ActionWithTip, Alert, ListLoadError, PageHelp, Skeleton } from './ui';

const titles = {
  s1: 'Customer at the counter',
  s3: 'Narration over the demo',
  s4: 'Advisor reply',
  s5: 'Closing line and end card',
};
function Shot({
  id,
  kit,
  disabled,
  copy,
  upload,
}: {
  id: ShotId;
  kit: FlowKit;
  disabled: boolean;
  copy: (s: string) => void;
  upload: (body: FormData) => void;
}) {
  const shot = kit.shots[id],
    edit = kit.edits[id],
    live = isFlow(id);
  const voice = shot.captions.join(' ');
  const [issue, setIssue] = useState('');
  return (
    <form
      className="video-fields intro-service"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const file = data.get('file');
        if (!(file instanceof File) || !file.size || file.size > uploadLimit) {
          setIssue('Choose one non-empty file up to 50 MB.');
          return;
        }
        const times = shot.captions.map((_, i) => data.get('start' + i));
        if (times.some(Boolean) && !times.every(Boolean)) {
          setIssue('Fill every caption start or leave all blank for automatic timing.');
          return;
        }
        const body = new FormData();
        body.set('file', file);
        body.set('revision', String(kit.revision));
        body.set('shot', id);
        body.set(
          'edit',
          json({
            in: Number(data.get('in')),
            gain: Number(data.get('gain')),
            frames: Number(data.get('frames')) || undefined,
            starts: times.every(Boolean) ? times.map(Number) : undefined,
            last: Number(data.get('last')) || undefined,
          }),
        );
        setIssue('');
        upload(body);
      }}
    >
      <h4>
        {id.toUpperCase()} · {titles[id]} {edit && <span className="muted"> · Uploaded</span>}
      </h4>
      <p className="muted">
        {live
          ? 'Flow · Omni Flash 1.2 · 9:16 · 720p · ' +
            (id === 's1' ? 6 : 8) +
            ' seconds · Native dialogue'
          : 'AI Studio · Gemini TTS · Nika · Warm, conversational English. Read once, with a short pause between phrases.'}
      </p>
      <div className="video-fields intro-scene">
        {live && <p>{shot.prompt}</p>}
        <p>
          <strong>{live ? 'Spoken line' : 'Voice line'}</strong> · {voice}
        </p>
        <div>
          <ActionWithTip id="flow.copy">
            <button
              type="button"
              className="button secondary"
              onClick={() => copy(shot.prompt ?? voice)}
            >
              Copy {live ? 'Flow prompt' : 'voice line'}
            </button>
          </ActionWithTip>
        </div>
      </div>
      {id === 's3' && (
        <p>
          Demo assistant · {kit.ask}
          <br />
          Customer · {kit.sample}
          <br />
          For team review · {kit.next}
        </p>
      )}
      <label>
        {live ? 'MP4 with sound' : 'WAV or MP3'} · up to 50 MB
        <input
          type="file"
          name="file"
          required
          disabled={disabled}
          accept={live ? 'video/mp4' : 'audio/wav,audio/mpeg,audio/mp3'}
        />
      </label>
      <details>
        <summary>Trim and caption timing</summary>
        <p className="muted">
          Times are in seconds from the original start. Leave marks blank to estimate from the
          audio. Keep 0.5 to 12 seconds from a source up to 20 seconds long. Upload the file again
          to change these settings.
        </p>
        <div className="flow-trim">
          <label>
            In-point
            <input
              type="number"
              step="0.001"
              min="0"
              max="15"
              name="in"
              defaultValue={edit?.in ?? 0}
            />
          </label>
          <label>
            Frames at 30 fps
            <input
              type="number"
              min="15"
              max="360"
              name="frames"
              placeholder="Full take"
              defaultValue={edit?.frames}
            />
          </label>
          <label>
            Gain after levelling (dB)
            <input
              type="number"
              min="-6"
              max="6"
              step=".1"
              name="gain"
              defaultValue={edit?.gain ?? 0}
            />
          </label>
        </div>
        {shot.captions.map((c, i) => (
          <label key={i}>
            Start · {c}
            <input
              type="number"
              step=".001"
              min="0"
              max="20"
              name={'start' + i}
              defaultValue={edit?.starts?.[i]}
              placeholder="Automatic"
            />
          </label>
        ))}
        <label>
          End of speech
          <input
            type="number"
            step=".001"
            min=".01"
            max="20"
            name="last"
            defaultValue={edit?.last}
            placeholder="Automatic"
          />
        </label>
      </details>
      {issue && <Alert>{issue}</Alert>}
      <div>
        <ActionWithTip id="flow.upload">
          <button type="submit" className="button secondary" disabled={disabled}>
            {edit ? 'Replace' : 'Upload'} {id.toUpperCase()}
          </button>
        </ActionWithTip>
      </div>
    </form>
  );
}

export function FlowKitPanel({
  base,
  disabled,
  notify,
}: {
  base: string;
  disabled: boolean;
  notify: (text: string) => void;
}) {
  const path = base + '/flow-kit';
  const [data, setData] = useState<FlowResponse>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [refresh, reload] = useState(0);
  const kit = data?.kit;
  const assembling = kit?.state === 'ASSEMBLING';
  const locked = disabled || !!busy || assembling;
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const result = await api<FlowResponse>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setData(result);
        setError('');
        if (result.kit?.state === 'ASSEMBLING') timer = window.setTimeout(load, 3000);
      } catch (e) {
        if (!controller.signal.aborted) {
          setData(undefined);
          setError((e as Error).message);
        }
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [path, refresh]);
  async function mutate(label: string, route: string, body: FormData | object, method = 'POST') {
    if (locked) return;
    if (
      kit?.shared &&
      (route === '/upload' || route === '/assemble') &&
      !window.confirm('This stops the current share link. Continue?')
    )
      return;
    setBusy(label);
    setError('');
    try {
      const result = await api<FlowResponse>(path + route, {
        method,
        body: body instanceof FormData ? body : json(body),
      });
      setData(result);
      if (result.kit?.state === 'ASSEMBLING') reload((n) => n + 1);
      if (route === '/upload') notify('Take saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  function copy(value: string) {
    if (!navigator.clipboard) {
      setError('Select and copy the text on this page.');
      return;
    }
    void navigator.clipboard.writeText(value).then(
      () => notify('Copied.'),
      () => setError('Select and copy the text on this page.'),
    );
  }
  const count = Object.keys(kit?.edits ?? {}).length;
  const file = '/api' + path + '/file?revision=' + kit?.revision;
  return (
    <section className="panel intro-videos video-fields" aria-label="Flow kit">
      <div className="section-title">
        <h3>
          <Clapperboard size={18} /> Flow kit
        </h3>
        <PageHelp
          compact
          id="company:outreach:email"
          entry={{
            title: 'Flow kit',
            short: 'Make a portrait video for one company.',
            what: 'IMT writes the story and assembles your four uploads. Nothing is sent.',
            how: [
              'Make the kit and check the illustrative details against Company DNA.',
              'Copy the two prompts into Flow and the two voice lines into AI Studio. Check the words and upload each take.',
              'Assemble, watch the result and check the captions before sharing.',
            ],
          }}
        />
      </div>
      <p className="muted">Humaira Khan · Sales Manager · Innovista Digital Solutions</p>
      <p>
        Nika is an AI Studio voice. Humaira does not appear or speak in this video. Nothing is sent.
      </p>
      {!data && !error && <Skeleton shape="lines" text="Loading Flow kit…" rows={4} />}
      {error && (
        <ListLoadError
          what="Flow kit"
          error={error}
          onRetry={() => {
            setError('');
            reload((n) => n + 1);
          }}
        />
      )}
      {data && (
        <div className="video-actions">
          <ActionWithTip id="flow.make">
            <button
              type="button"
              className="button primary"
              disabled={locked || !data.canMake}
              onClick={() => {
                if (
                  !kit ||
                  window.confirm('Replace this kit, all four uploads, the video and any link?')
                )
                  void mutate('Writing the kit…', '', { revision: kit?.revision });
              }}
            >
              {data.canMake ? 'Make kit' : 'Make kit · agy unavailable'}
            </button>
          </ActionWithTip>
          <small>AI · {aiTaskInfo.writing.name} · Claude via agy</small>
          {!data.canMake && (
            <p className="muted">
              This project needs the agy bridge enabled and selected. No paid API will be used.
            </p>
          )}
        </div>
      )}
      {kit && (
        <>
          <h4>{kit.story}</h4>
          <p className="muted">
            Illustrative example · Check the facts and the words in each recording. Use fictional
            adults only. Aim for five seconds of dialogue per clip and a total under 44 seconds,
            including the 15.5-second demo before the narration.
          </p>
          {shotIds.map((id) => (
            <Shot
              key={id + JSON.stringify(kit.edits[id]) + kit.story}
              kit={kit}
              id={id}
              disabled={locked}
              copy={copy}
              upload={(body) => void mutate('Uploading ' + id.toUpperCase() + '…', '/upload', body)}
            />
          ))}
          <div className="video-actions">
            <ActionWithTip id="flow.assemble">
              <button
                type="button"
                className="button primary"
                disabled={locked || count !== 4}
                onClick={() =>
                  void mutate('Starting assembly…', '/assemble', { revision: kit.revision })
                }
              >
                Assemble video
              </button>
            </ActionWithTip>
            <span>{count} of 4 uploaded</span>
          </div>
          {assembling && (
            <div role="status">
              <progress aria-label="Assembling video" /> Assembling the video, captions and sound…
            </div>
          )}
          {kit.error && <Alert>{kit.error}</Alert>}
          {kit.state === 'READY' && (
            <>
              <video className="flow-preview" controls playsInline preload="metadata" src={file} />
              <div className="video-actions">
                <ActionWithTip id="flow.download">
                  <a className="button secondary" download="innovista-flow.mp4" href={file}>
                    Download
                  </a>
                </ActionWithTip>
                <ActionWithTip id="video.share">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={locked}
                    onClick={() =>
                      void mutate(
                        'Creating link…',
                        '/share',
                        { revision: kit.revision, on: true },
                        'PUT',
                      )
                    }
                  >
                    {kit.shared ? 'Replace link' : 'Create share link'}
                  </button>
                </ActionWithTip>
                {kit.shared && (
                  <ActionWithTip id="video.stop">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={locked}
                      onClick={() =>
                        void mutate(
                          'Stopping sharing…',
                          '/share',
                          { revision: kit.revision, on: false },
                          'PUT',
                        )
                      }
                    >
                      Stop sharing
                    </button>
                  </ActionWithTip>
                )}
              </div>
              {kit.shared && (
                <p>
                  Anyone with the link can watch. Replacing a take or assembling again stops this
                  link.
                </p>
              )}
              {data?.url && (
                <div className="video-actions">
                  <input className="intro-link" aria-label="Share link" value={data.url} readOnly />
                  <ActionWithTip id="video.copy">
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => copy(data.url!)}
                    >
                      Copy link
                    </button>
                  </ActionWithTip>
                </div>
              )}
            </>
          )}
        </>
      )}
      <div role="status" aria-live="polite">
        {busy}
      </div>
    </section>
  );
}
