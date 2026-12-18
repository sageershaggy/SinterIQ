import { useState } from 'react';
import { Check, Palette } from 'lucide-react';
import { themeOptions, type ThemeId } from '../shared/appearance';
import { pageHelp } from '../shared/page-help';
import type { Role } from '../shared/roles';
import { api, json } from './api';
import { applyPalette, useDensityPreference, usePalette } from './palette';
import { useThemePreference } from './theme';
import { Alert, InfoTip, PageHelp, TipButton, TipLink } from './ui';
import './Appearance.css';

export function AppearanceSettings({
  role,
  readOnly,
  notify,
  scope,
}: {
  role: Role;
  readOnly: boolean;
  notify: (message: string) => void;
  scope?: 'personal' | 'company';
}) {
  const palette = usePalette();
  const [theme, setTheme] = useThemePreference();
  const [density, setDensity] = useDensityPreference();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function saveTheme(theme: ThemeId) {
    if (saving || theme === palette) return;
    setSaving(true);
    setError('');
    try {
      const saved = await api<{ theme: ThemeId }>('/workspace/theme', {
        method: 'PUT',
        body: json({ theme }),
      });
      applyPalette(saved.theme);
      notify('Saved');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel appearance-settings" id="settings-appearance" aria-label="Appearance">
      <div className="section-title">
        <h2>
          <Palette size={19} /> Appearance
        </h2>
      </div>
      <PageHelp id="settings:appearance" role={role} compact />
      {scope !== 'personal' && role === 'admin' && !readOnly && (
        <section>
          <h3>
            Company theme <InfoTip id="settings.company_theme" />
          </h3>
          <p className="muted">
            Choose a theme to apply it to everyone’s workspace and sign-in page.
          </p>
          <div className="appearance-themes" aria-busy={saving}>
            {themeOptions.map(({ id, name, note, rail, action, signal, ground }) => (
              <TipButton
                key={id}
                type="button"
                tip={palette === id ? 'Current company theme.' : 'Save ' + name + ' for everyone.'}
                aria-pressed={palette === id}
                disabled={saving}
                onClick={() => void saveTheme(id)}
              >
                <span className="appearance-preview" aria-hidden="true">
                  {[rail, action, signal, ground].map((colour) => (
                    <span key={colour} style={{ backgroundColor: colour }} />
                  ))}
                </span>
                <strong>
                  {name} {palette === id && <Check size={16} aria-hidden="true" />}
                </strong>
                <small>{note}</small>
              </TipButton>
            ))}
          </div>
          {error && <Alert>{error}</Alert>}
          <p className="muted">
            Change the company logo and app name in{' '}
            <TipLink href="#settings?section=workspace" tip={pageHelp['settings:workspace'].short}>
              Workspace → Company profile
            </TipLink>
            .
          </p>
        </section>
      )}
      {scope !== 'company' && (
        <section>
          <h3>Your view</h3>
          <p className="muted">Saved in this browser.</p>
          <div className="appearance-controls">
            <div role="group" aria-label="Light or dark">
              <strong>
                Mode <InfoTip id="settings.light_mode" />
              </strong>
              {(['light', 'dark', 'system'] as const).map((value) => (
                <TipButton
                  key={value}
                  type="button"
                  tip={
                    value === 'system'
                      ? 'Follow your computer’s light or dark setting.'
                      : 'Use ' + value + ' mode.'
                  }
                  data-readonly-allow="1"
                  className={'button small ' + (theme === value ? 'primary' : 'secondary')}
                  aria-pressed={theme === value}
                  onClick={() => setTheme(value)}
                >
                  {value === 'system' ? 'Match my computer' : value === 'light' ? 'Light' : 'Dark'}
                </TipButton>
              ))}
            </div>
            <div role="group" aria-label="Spacing">
              <strong>
                Spacing <InfoTip id="settings.density" />
              </strong>
              {(['comfortable', 'compact'] as const).map((value) => (
                <TipButton
                  key={value}
                  type="button"
                  tip={
                    value === 'compact'
                      ? 'Fit more rows on the screen.'
                      : 'Leave more room between rows.'
                  }
                  data-readonly-allow="1"
                  className={'button small ' + (density === value ? 'primary' : 'secondary')}
                  aria-pressed={density === value}
                  onClick={() => setDensity(value)}
                >
                  {value === 'compact' ? 'Compact' : 'Comfortable'}
                </TipButton>
              ))}
            </div>
          </div>
        </section>
      )}
    </section>
  );
}
