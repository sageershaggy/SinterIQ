import { useEffect, useState } from 'react';
import { Clapperboard } from 'lucide-react';
import { aiTaskInfo } from '../shared/ai-tasks';
import { flowCheckHelp } from '../shared/action-help';
import {
  flowBand,
  internalStory,
  openingBand,
  lanes,
  storyType,
  type FlowScreen,
  isFlow,
  shotIds,
  uploadLimit,
  type FlowKit,
  type FlowResponse,
  type ShotId,
} from '../shared/flow-kit';
import { api, json } from './api';
import { ActionWithTip, Alert, InfoTip, ListLoadError, PageHelp, Skeleton } from './ui';

export function FlowKitBalance({ remaining }: Pick<FlowResponse, 'remaining'>) {
  if (!remaining) return null;
  return (
    <div className="video-actions" role="status">
      <span>
        Estimated usage <InfoTip id="flow.balance" label="About kit usage" />
      </span>
      <strong className={remaining.flow.warning ? 'flow-warning' : undefined}>
        {remaining.flow.clips === undefined
          ? `Flow credits left this month: ${remaining.flow.left ?? 'Set the limit'}`
          : `${remaining.flow.clips} ${remaining.flow.clips === 1 ? 'clip' : 'clips'} made this month; set the credit rate to see credits`}
      </strong>
      <strong className={remaining.voice.warning ? 'flow-warning' : undefined}>
        Voice lines left today: {remaining.voice.left ?? 'Set the limit'}
      </strong>
    </div>
  );
}

const titles = {
  s1: 'Customer enquiry',
  s3: 'Narration over the demo',
  s4: 'Team review',
  s5: 'Closing line and end card',
};
function screenLines(s: FlowScreen) {
  if ('items' in s) return s.items.map((i) => i.source + ' · ' + i.detail);
  if ('services' in s)
    return [s.headline || 'How can we help?', ...s.services, 'Enquire', s.enquiry, s.preference];
  if ('steps' in s)
    return [
      s.task || 'General enquiry',
      ...s.steps.map((step, i) => i + 1 + '. ' + step.label + ' · ' + step.choice),
      'Done',
    ];
  if ('area' in s) return [[s.offer || 'Services', s.area].filter(Boolean).join(' '), s.enquiry];
  if ('message' in s)
    return [s.offer || 'General enquiry', s.headline, s.reference, s.message].filter(Boolean);
  if ('tasks' in s) return s.tasks;
  return s.updates.map((u, i) => [lanes[i], u.source, u.task, u.owner, u.date].join(' · '));
}

export function FlowEngines({ review }: Pick<FlowKit, 'review'>) {
  if (!review?.writerEngine) return null;
  const names = { agy: 'Claude via agy', codex: 'Codex' };
  return (
    <small>
      Written by {names[review.writerEngine]} ·{' '}
      {review.check?.engine
        ? 'Checked by ' + names[review.check.engine]
        : review.check
          ? 'Check incomplete'
          : 'Check skipped'}
    </small>
  );
}

export function FlowDraftNotice({ review }: Pick<FlowKit, 'review'>) {
  if (!review?.draftOnly) return null;
  return (
    <Alert>
      <strong>Draft only.</strong>{' '}
      {!review.check && review.illustrative && <>{review.illustrative} </>}
      {review.check
        ? 'You can edit takes, but you need a new kit that passes review to assemble or share.'
        : 'Check the website evidence and intake answers, then make a new kit before assembly.'}
      {review.check?.problems.map(({ where, why, quote }, i) => (
        <span key={i}>
          <br />
          <strong>{where}</strong> · {why}
          {quote && <q style={{ display: 'block', overflowWrap: 'anywhere' }}>{quote}</q>}
        </span>
      ))}
    </Alert>
  );
}

export function FlowServicePicker({
  services,
  value,
  disabled,
  onChange,
}: {
  services: FlowResponse['services'];
  value: string;
  disabled: boolean;
  onChange: (name: string) => void;
}) {
  const selected = services.find((s) => s.name === value);
  const type = selected && storyType(selected.name);
  return (
    <div className="video-fields">
      <ActionWithTip className="flow-service" id="flow.service" label="About the Flow kit service">
        <label>
          Service
          <select
            required
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="">Choose a service</option>
            {services.map((s) => (
              <option key={s.name} value={s.name} disabled={!storyType(s.name)}>
                {s.name}
                {!storyType(s.name)
                  ? ' · No template'
                  : s.fit === 'GOOD'
                    ? ' · Good fit'
                    : s.fit === 'POSSIBLE'
                      ? ' · Possible fit'
                      : ''}
              </option>
            ))}
          </select>
        </label>
      </ActionWithTip>
      {type && (
        <p>
          <strong>{flowBand(type)}</strong>
          {selected.description && ' · ' + selected.description}
        </p>
      )}
      {selected?.reason && <p className="muted">{selected.reason}</p>}
      {!services.some((s) => storyType(s.name)) && (
        <p className="muted">This brand has no services with a Flow template.</p>
      )}
    </div>
  );
}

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
        {id.toUpperCase()} ·{' '}
        {id === 's1' && internalStory(kit.story_type) ? 'Owner’s update' : titles[id]}{' '}
        {edit && <span className="muted"> · Uploaded</span>}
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
      {live && (
        <p className="muted">
          {id === 's1'
            ? openingBand(kit.story_type, kit.demo)
            : [kit.demo.nextDay, kit.demo.nextTime, kit.demo.staffRole].filter(Boolean).join(' · ')}
        </p>
      )}
      {id === 's3' && (
        <div className="video-fields intro-scene">
          <strong>
            {[flowBand(kit.story_type, kit.demo.channel), kit.demo.day].filter(Boolean).join(' · ')}
          </strong>
          {kit.demo.siteLine && <p>{kit.demo.siteLine}</p>}
          {kit.demo.screen && screenLines(kit.demo.screen).map((line, i) => <p key={i}>{line}</p>)}
          {kit.demo.chat.map((message, i) => (
            <p key={i}>
              <strong>
                {message.time} · {message.sender === 'customer' ? 'Customer' : 'Demo assistant'}
              </strong>
              {' · '}
              {message.text}
              {message.attachments?.map((file, j) => (
                <span key={j}>
                  <br />
                  Sample {file.kind === 'pdf' ? 'PDF' : 'photo'} · {file.label}
                </span>
              ))}
            </p>
          ))}
          <strong>For team review · {kit.demo.title}</strong>
          {kit.demo.rows.map((row, i) => (
            <p key={i}>{[row.label, row.value, row.note].filter(Boolean).join(' · ')}</p>
          ))}
          <p>Next · {kit.next}</p>
        </div>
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
  const [choice, choose] = useState('');
  const service = data?.services.some((s) => s.name === choice && storyType(s.name)) ? choice : '';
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
              'Choose a service from the current brand. Good and possible fits appear first. The service sets the demo shown between the two live scenes.',
              'Make the kit and check the illustrative details against Company DNA. Replacing the kit removes all takes and links.',
              flowCheckHelp,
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
      <FlowKitBalance remaining={data?.remaining} />
      {data && (
        <FlowServicePicker
          services={data.services}
          value={service}
          disabled={locked}
          onChange={choose}
        />
      )}
      {data && (
        <div className="video-actions">
          <ActionWithTip id="flow.make">
            <button
              type="button"
              className="button primary"
              disabled={locked || !data.canMake || !service}
              onClick={() => {
                if (
                  !kit ||
                  window.confirm('Replace this kit, all four uploads, the video and any link?')
                )
                  void mutate('Writing and checking the kit…', '', {
                    revision: kit?.revision,
                    service,
                  });
              }}
            >
              {data.canMake ? 'Make kit' : 'Make kit · agy unavailable'}
            </button>
          </ActionWithTip>
          <small>AI · {aiTaskInfo.writing.name} · Claude via agy, or Codex at the weekly limit if enabled.</small>
          {!data.canMake && (
            <p className="muted">
              This project needs the agy bridge enabled and selected. No paid API will be used.
            </p>
          )}
        </div>
      )}
      {kit && (
        <>
          <h4>
            {kit.service} · {flowBand(kit.story_type, kit.demo.channel)}
          </h4>
          <p>{kit.story}</p>
          <FlowEngines review={kit.review} />
          <FlowDraftNotice review={kit.review} />
          {kit.review && (
            <details>
              <summary>Review website quotes and illustrative details</summary>
              <p>{kit.review.illustrative}</p>
              {kit.review.basis && <p>Task from the website · {kit.review.basis}</p>}
              {kit.review.evidence.map(({ key, quote, url, source_id, uses }) => (
                <p key={source_id + quote}>
                  {key === 'tone' ? 'Headline style only' : uses.join(', ') || 'Context'} · “{quote}
                  ” <br />
                  {url}
                </p>
              ))}
            </details>
          )}
          <p className="muted">
            Illustrative example · Check the facts and the words in each recording. Use fictional
            adults only. Aim for five seconds of dialogue per clip and a total under 44 seconds,
            including up to 15.5 seconds of demo and a 4–4.5 second end card. The times and sample
            details are illustrative.
          </p>
          {shotIds.map((id) => (
            <Shot
              key={kit.service + id + JSON.stringify(kit.edits[id]) + kit.story}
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
                disabled={locked || count !== 4 || kit.review?.draftOnly}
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
