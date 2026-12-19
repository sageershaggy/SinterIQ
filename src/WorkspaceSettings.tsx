import { useEffect, useState, type FormEvent } from 'react';
import { Building2 } from 'lucide-react';
import { stageLabels, stages } from '../shared/stages';
import type { WorkspaceProfile, WorkspaceSetting } from '../shared/workspace-profile';
import { api, json } from './api';
import { ActionWithTip, Alert } from './ui';
import { YourPlan } from './YourPlan';
import { YourData } from './YourData';
import './WorkspaceSettings.css';

export function WorkspaceSettings({
  notify,
  readOnly,
}: {
  notify: (message: string) => void;
  readOnly: boolean;
}) {
  const [profile, setProfile] = useState<WorkspaceProfile>();
  const [showPlan, setShowPlan] = useState(false);
  const [settings, setSettings] = useState<WorkspaceSetting[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [logoVersion, setLogoVersion] = useState(0);
  const [failedLogo, setFailedLogo] = useState<number>();
  const [tab, setTab] = useState<'Identity' | 'Pipeline' | 'Targets' | 'Lists' | 'Your data'>('Identity');
  useEffect(() => {
    let ignore = false;
    Promise.all([
      api<WorkspaceProfile & { has_plan?:boolean }>('/workspace'),
      api<WorkspaceSetting[]>('/workspace/settings'),
    ])
      .then(([p, s]) => {
        if (!ignore) {
          setProfile(p);
          setShowPlan(p.has_plan === true);
          setSettings(s);
        }
      })
      .catch((e) => {
        if (!ignore) setError(e.message);
      });
    return () => {
      ignore = true;
    };
  }, []);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!profile || busy || readOnly) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      const {
        company_name,
        product_name,
        support_email,
        footer_address,
        footer_note,
        time_zone,
        stage_labels,
      } = profile;
      if (tab === 'Identity' || tab === 'Pipeline') {
        const updated = await api<WorkspaceProfile>('/workspace', {
          method: 'PUT',
          body: json(
            tab === 'Identity'
              ? {
                  company_name,
                  product_name,
                  support_email,
                  footer_address,
                  footer_note,
                  time_zone,
                }
              : { stage_labels },
          ),
        });
        setProfile(updated);
        const file = form.get('logo');
        if (file instanceof File && file.size) {
          const upload = new FormData();
          upload.append('logo', file);
          await api('/workspace/logo', { method: 'PUT', body: upload });
          setProfile({ ...updated, has_logo: true });
          setLogoVersion(Date.now());
        }
        window.dispatchEvent(new Event('imt:workspace'));
      }
      for (const item of settings.filter((x) => x.group === tab)) {
        const value =
          typeof item.value === 'boolean'
            ? form.has(item.key)
            : Array.isArray(item.value)
              ? String(form.get(item.key))
                  .split(/\r?\n/)
                  .map((v) => v.trim())
                  .filter(Boolean)
              : typeof item.value === 'object'
                ? Object.fromEntries(
                    Object.keys(item.value).map((k) => [k, Number(form.get(item.key + '.' + k))]),
                  )
                : Number(form.get(item.key));
        if (JSON.stringify(value) === JSON.stringify(item.value)) continue;
        const saved = await api<WorkspaceSetting>('/workspace/settings/' + item.key, {
          method: 'PUT',
          body: json({ value }),
        });
        setSettings((list) => list.map((x) => (x.key === item.key ? saved : x)));
      }
      notify('Workspace saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section id="settings-workspace" className="panel workspace-profile" aria-label="Workspace">
      <div className="section-title">
        <h2>
          <Building2 size={19} />
          Workspace
        </h2>
      </div>
      {showPlan && <YourPlan />}
      <div className="workspace-choices">
        {(['Identity', 'Pipeline', 'Targets', 'Lists', 'Your data'] as const).map((name) => (
          <button
            key={name}
            type="button"
            className={'button small ' + (tab === name ? 'primary' : 'secondary')}
            aria-pressed={tab === name}
            disabled={busy}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </div>
      {error && <Alert>{error}</Alert>}
      {tab === 'Your data' && <YourData notify={notify} readOnly={readOnly} />}
      {profile && tab !== 'Your data' && (
        <form key={tab} onSubmit={save}>
          <fieldset disabled={busy || readOnly} className="workspace-fields">
            {tab === 'Identity' && (
              <>
                {(
                  [
                    ['company_name', 'Company name'],
                    ['product_name', 'Product name'],
                    ['support_email', 'Support email'],
                    ['time_zone', 'Workspace time zone'],
                    ['footer_address', 'Postal address'],
                    ['footer_note', 'Footer note'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      type={key === 'support_email' ? 'email' : 'text'}
                      required={key === 'product_name' || key === 'time_zone'}
                      value={profile[key] ?? ''}
                      onChange={(e) => setProfile({ ...profile, [key]: e.target.value })}
                    />
                  </label>
                ))}
                <small>
                  Printed under every email unless the mailbox signature already has an address.
                </small>
                <label>
                  Logo (PNG or JPEG up to 200 KB)
                  <input key={logoVersion} type="file" accept="image/png,image/jpeg" name="logo" />
                </label>
                {profile.has_logo && failedLogo !== logoVersion && (
                  <img
                    key={logoVersion}
                    alt="Workspace logo"
                    src={'/api/workspace/logo?v=' + logoVersion}
                    onError={() => setFailedLogo(logoVersion)}
                  />
                )}
              </>
            )}
            {tab === 'Pipeline' &&
              stages.map((key) => (
                <label key={key}>
                  {stageLabels[key]}
                  <input
                    required
                    maxLength={30}
                    value={profile.stage_labels[key]}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        stage_labels: { ...profile.stage_labels, [key]: e.target.value },
                      })
                    }
                  />
                </label>
              ))}
            {settings
              .filter((x) => x.group === tab)
              .map((item) =>
                item.key === 'scorecard_targets' ? (
                  <fieldset key={item.key}>
                    <legend>{item.label}</legend>
                    {Object.entries(item.value).map(([name, value]) => (
                      <label key={name}>
                        {name.replaceAll('_', ' ')}
                        <input
                          required
                          min={0}
                          step={name.endsWith('_rate') ? 'any' : 1}
                          max={name.endsWith('_rate') ? 100 : 100000}
                          type="number"
                          name={item.key + '.' + name}
                          defaultValue={value}
                        />
                        <small>
                          {item.source === 'saved' ? 'Saved' : 'Default'} (default{' '}
                          {(item.default as Record<string, number>)[name]})
                        </small>
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <label key={item.key}>
                    {item.label}
                    {typeof item.value === 'boolean' ? (
                      <input type="checkbox" name={item.key} defaultChecked={item.value} />
                    ) : Array.isArray(item.value) ? (
                      <textarea
                        name={item.key}
                        rows={5}
                        placeholder="One entry per line"
                        defaultValue={item.value.join('\n')}
                      />
                    ) : (
                      <input
                        type="number"
                        name={item.key}
                        required
                        min={
                          item.key === 'audit_weekly_cap' || item.key === 'video_min_score' ? 0 : 1
                        }
                        max={100}
                        defaultValue={Number(item.value)}
                      />
                    )}
                    <small>
                      {item.source === 'saved' ? 'Saved' : 'Default'} · Default value{' '}
                      {String(item.default)}
                    </small>
                  </label>
                ),
              )}
            <div>
              <ActionWithTip id="settings.workspace_save">
                <button className="button primary" type="submit">
                  {busy ? 'Saving...' : 'Save workspace'}
                </button>
              </ActionWithTip>
            </div>
          </fieldset>
        </form>
      )}
    </section>
  );
}
