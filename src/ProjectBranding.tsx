import { useId, useRef, useState, type FormEvent } from 'react';
import { Check } from 'lucide-react';
import { projectSwatches } from '../shared/appearance';
import type { Project } from '../shared/types';
import { api, json } from './api';
import { ProjectBadge } from './ProjectBadge';
import { checkProjectColour } from './project-colour';
import { ActionWithTip, Alert, InfoTip, TipButton } from './ui';

export function ProjectBranding({
  project,
  busy,
  setBusy,
  disabled,
  onUpdated,
}: {
  project: Project;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  disabled: boolean;
  onUpdated: (project: Project) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const hint = useId();
  const [input, setInput] = useState(project.brand_colour ?? '');
  const [stripe, setStripe] = useState(project.show_stripe);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const { colour, valid, suggestion, message } = checkProjectColour(input);
  const path = '/projects/' + project.id;

  function changeColour(value: string) {
    setInput(value);
    setStatus('');
    setError('');
  }

  async function update(action: 'save' | 'remove' | File) {
    if (busy || disabled || (action === 'save' && !valid)) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (action === 'save') {
        const updated = await api<Project>(path + '/branding', {
          method: 'PUT',
          body: json({ brand_colour: colour, show_stripe: stripe }),
        });
        onUpdated(updated);
        setInput(updated.brand_colour ?? '');
        setStatus('Saved');
      } else {
        if (action === 'remove') {
          await api(path + '/logo', { method: 'DELETE' });
        } else {
          const body = new FormData();
          body.append('logo', action);
          await api(path + '/logo', { method: 'PUT', body });
        }
        // The logo endpoints need not return a project. Read the new cache version from detail.
        const detail = await api<{ project: Project }>(path);
        onUpdated(detail.project);
        setStatus(action === 'remove' ? 'Logo removed' : 'Logo saved');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void update('save');
  }

  return (
    <form className="project-branding" onSubmit={save} aria-label="Branding">
      <fieldset disabled={disabled || busy}>
        <legend>Branding</legend>
        <div className="project-logo-actions">
          <ProjectBadge
            project={{ ...project, brand_colour: valid ? colour : project.brand_colour }}
          />
          <input
            hidden
            ref={file}
            type="file"
            accept="image/png,image/jpeg"
            aria-label="Project logo"
            onChange={(event) => {
              const logo = event.target.files?.[0];
              event.target.value = '';
              if (logo) void update(logo);
            }}
          />
          <ActionWithTip id="project.logo_upload">
            <button
              type="button"
              className="button secondary"
              onClick={() => file.current?.click()}
            >
              {project.has_logo ? 'Replace logo' : 'Upload logo'}
            </button>
          </ActionWithTip>
          {project.has_logo && (
            <ActionWithTip id="project.logo_remove">
              <button type="button" className="text-button" onClick={() => void update('remove')}>
                Remove logo
              </button>
            </ActionWithTip>
          )}
        </div>
        <small className="muted">
          PNG or JPEG up to 200 KB and 1,200 px wide. Logo changes save immediately.
        </small>
        <strong>
          Project colour <InfoTip id="project.colour" />
        </strong>
        <div className="project-swatches" role="group" aria-label="Project colour">
          {projectSwatches.map((hex) => (
            <TipButton
              type="button"
              key={hex}
              tip={'Choose ' + hex + '.'}
              aria-label={hex}
              style={{ backgroundColor: hex }}
              aria-pressed={colour === hex}
              onClick={() => changeColour(hex)}
            >
              {colour === hex && <Check size={16} aria-hidden="true" />}
            </TipButton>
          ))}
          <TipButton
            type="button"
            className="button small secondary"
            tip="Use the company theme colour for this project."
            aria-pressed={valid && colour === null}
            onClick={() => changeColour('')}
          >
            Company theme
          </TipButton>
        </div>
        <label>
          Custom colour
          <input
            value={input}
            placeholder="#RRGGBB"
            spellCheck={false}
            aria-invalid={!valid}
            aria-describedby={hint}
            onChange={(event) => changeColour(event.target.value)}
          />
        </label>
        <div id={hint} aria-live="polite" className={valid ? 'muted' : 'project-colour-error'}>
          {message}{' '}
          {suggestion && (
            <TipButton
              type="button"
              className="text-button"
              tip="Choose a darker shade that passes the contrast check."
              onClick={() => changeColour(suggestion)}
            >
              Use {suggestion}
            </TipButton>
          )}
        </div>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={stripe}
            onChange={(event) => {
              setStripe(event.target.checked);
              setStatus('');
            }}
          />
          Show a thin project-colour stripe across the top of every page
        </label>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <span role="status">{busy ? 'Saving…' : status}</span>
          <ActionWithTip id="project.branding_save">
            <button className="button primary" type="submit" disabled={!valid}>
              Save branding
            </button>
          </ActionWithTip>
        </div>
      </fieldset>
    </form>
  );
}
