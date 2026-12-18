import { ProjectChip } from './ProjectBadge';
import { TipButton } from './ui/InfoTip';
import { useEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  CheckCircle2,
  Database,
  Globe,
  RefreshCw,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import type { ApiUsageSummary, TavilySettings } from '../shared/api-usage';
import type { ApolloIndexStats, ApolloIndexUploadResult } from '../shared/apollo-index';
import { api, json } from './api';
import { ActionWithTip, Alert, PageHelp, Spinner } from './ui';
import './HybridDiscoverySettings.css';

export function HybridDiscoverySettings({ notify }: { notify: (text: string) => void }) {
  // 1. Tavily API key settings
  const [tavily, setTavily] = useState<TavilySettings | null>(null);
  const [tavilyInput, setTavilyInput] = useState('');
  const [tavilyBusy, setTavilyBusy] = useState('');
  const [tavilyErr, setTavilyErr] = useState('');

  // 2. Monthly API usage & hard caps
  const [usage, setUsage] = useState<ApiUsageSummary | null>(null);
  const [caps, setCaps] = useState({ tavily: 950, google_places: 950, openrouter_web: 0 });
  const [usageBusy, setUsageBusy] = useState('');
  const [usageErr, setUsageErr] = useState('');

  // 3. Local Apollo Contact Database
  const [apollo, setApollo] = useState<ApolloIndexStats | null>(null);
  const [apolloBusy, setApolloBusy] = useState('');
  const [apolloErr, setApolloErr] = useState('');

  async function loadAll() {
    const [tRes, uRes, aRes] = await Promise.allSettled([
      api<TavilySettings>('/settings/tavily'),
      api<ApiUsageSummary>('/settings/api-usage'),
      api<ApolloIndexStats>('/settings/apollo-index'),
    ]);
    if (tRes.status === 'fulfilled') setTavily(tRes.value);
    if (uRes.status === 'fulfilled') {
      setUsage(uRes.value);
      const next = { tavily: 950, google_places: 950, openrouter_web: 0 };
      for (const p of uRes.value.providers) next[p.provider] = p.monthly_cap;
      setCaps(next);
    }
    if (aRes.status === 'fulfilled') setApollo(aRes.value);
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function saveTavily(e: FormEvent) {
    e.preventDefault();
    if (!tavilyInput.trim()) return;
    setTavilyBusy('Saving…');
    setTavilyErr('');
    try {
      const updated = await api<TavilySettings>('/settings/tavily', {
        method: 'PUT',
        body: json({ api_key: tavilyInput.trim() }),
      });
      setTavily(updated);
      setTavilyInput('');
      notify('Tavily API key saved.');
    } catch (err) {
      setTavilyErr((err as Error).message);
    } finally {
      setTavilyBusy('');
    }
  }

  async function clearTavily() {
    setTavilyBusy('Clearing…');
    setTavilyErr('');
    try {
      const updated = await api<TavilySettings>('/settings/tavily', {
        method: 'PUT',
        body: json({ clear_api_key: true }),
      });
      setTavily(updated);
      notify('Tavily API key cleared.');
    } catch (err) {
      setTavilyErr((err as Error).message);
    } finally {
      setTavilyBusy('');
    }
  }

  async function testTavily() {
    setTavilyBusy('Testing…');
    setTavilyErr('');
    try {
      const updated = await api<TavilySettings>('/settings/tavily/test', { method: 'POST' });
      setTavily(updated);
      const freshUsage = await api<ApiUsageSummary>('/settings/api-usage');
      setUsage(freshUsage);
      if (updated.status?.ok) notify(updated.status.message);
      else setTavilyErr(updated.status?.message || 'Tavily test failed.');
    } catch (err) {
      setTavilyErr((err as Error).message);
    } finally {
      setTavilyBusy('');
    }
  }

  async function saveCaps(e: FormEvent) {
    e.preventDefault();
    setUsageBusy('Saving caps…');
    setUsageErr('');
    try {
      const updated = await api<ApiUsageSummary>('/settings/api-usage/caps', {
        method: 'PUT',
        body: json(caps),
      });
      setUsage(updated);
      notify('Monthly API hard caps saved.');
    } catch (err) {
      setUsageErr((err as Error).message);
    } finally {
      setUsageBusy('');
    }
  }

  async function uploadApollo(file: File) {
    setApolloBusy(`Indexing ${file.name}…`);
    setApolloErr('');
    try {
      const form = new FormData();
      form.set('file', file);
      const res = await api<ApolloIndexUploadResult>('/settings/apollo-index/upload', {
        method: 'POST',
        body: form,
      });
      setApollo({
        total_contacts: res.total_contacts,
        total_companies: res.total_companies,
        sources: res.sources,
      });
      notify(
        `Indexed ${res.contacts_added.toLocaleString('en-US')} contacts from ${file.name} (${res.total_contacts.toLocaleString('en-US')} total in local Apollo DB).`,
      );
    } catch (err) {
      setApolloErr((err as Error).message);
    } finally {
      setApolloBusy('');
    }
  }

  async function clearApollo(sourceFile?: string) {
    setApolloBusy('Removing…');
    setApolloErr('');
    try {
      const qs = sourceFile ? '?source_file=' + encodeURIComponent(sourceFile) : '';
      const updated = await api<ApolloIndexStats>('/settings/apollo-index' + qs, {
        method: 'DELETE',
      });
      setApollo(updated);
      notify(sourceFile ? `Removed ${sourceFile} from Apollo DB.` : 'Local Apollo database cleared.');
    } catch (err) {
      setApolloErr((err as Error).message);
    } finally {
      setApolloBusy('');
    }
  }

  return (
    <>
      <PageHelp id="settings:discovery" role="admin" compact />
      {/* 1. Tavily Web Search */}
      <section className="panel">
        <div className="section-title">
          <h2>
            <Globe size={19} />
            Tavily Web Search (Primary Free Discovery &amp; Research)
          </h2>
        </div>
        <p className="muted">
          Primary search engine for <strong>Discover companies</strong> (Digital Marketing, SEO, AI
          Automation), <strong>Lead Research</strong> website discovery, and{' '}
          <strong>Buying Signals</strong>. Free tier provides <strong>1,000 credits/month</strong>{' '}
          with no credit card required at <code>app.tavily.com</code>.
        </p>
        {tavilyErr && <Alert>{tavilyErr}</Alert>}
        <div className="hybrid-status-row">
          {tavily?.has_key ? (
            <span className="hybrid-pill is-ok">
              <CheckCircle2 size={14} />
              Key configured ({tavily.key_preview} · {tavily.source})
            </span>
          ) : (
            <span className="hybrid-pill">Not configured yet</span>
          )}
          {tavily?.status && (
            <span className={'hybrid-pill ' + (tavily.status.ok ? 'is-ok' : 'is-bad')}>
              {tavily.status.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
              {tavily.status.message}
            </span>
          )}
        </div>
        <form className="hybrid-key-form" onSubmit={saveTavily}>
          <input
            type="password"
            aria-label="Tavily API key"
            placeholder="tvly-..."
            value={tavilyInput}
            onChange={(e) => setTavilyInput(e.target.value)}
            disabled={Boolean(tavilyBusy)}
          />
          <ActionWithTip id="settings.discovery_save">
            <button
              type="submit"
              className="button primary"
              disabled={Boolean(tavilyBusy) || !tavilyInput.trim()}
            >
              {tavilyBusy === 'Saving…' ? <Spinner text="Saving…" /> : 'Save key'}
            </button>
          </ActionWithTip>
          {tavily?.has_key && (
            <>
              <ActionWithTip id="settings.discovery_save">
                <button
                  type="button"
                  className="button secondary"
                  disabled={Boolean(tavilyBusy)}
                  onClick={() => void testTavily()}
                >
                  {tavilyBusy === 'Testing…' ? <Spinner text="Testing…" /> : 'Test connection'}
                </button>
              </ActionWithTip>
              <ActionWithTip id="settings.discovery_save">
                <button
                  type="button"
                  className="button secondary"
                  disabled={Boolean(tavilyBusy)}
                  onClick={() => void clearTavily()}
                >
                  Clear
                </button>
              </ActionWithTip>
            </>
          )}
        </form>
      </section>

      {/* 2. Monthly API Usage Tracker & Hard Caps */}
      <section className="panel">
        <div className="section-title">
          <h2>
            <Activity size={19} />
            API Usage Tracker &amp; Monthly Hard Caps ({usage?.month || 'Current month'})
          </h2>
          <TipButton
            tip="Reload current discovery usage."
            type="button"
            className="text-button"
            onClick={() => void loadAll()}
          >
            <RefreshCw size={14} />
            Refresh
          </TipButton>
        </div>
        <p className="muted">
          Tracks credits and requests consumed this UTC month. When a provider hits its monthly hard
          cap, Innovista automatically blocks further calls so you never exceed free tiers (set a
          cap to <code>0</code> for unlimited tracking only).
        </p>
        {usageErr && <Alert>{usageErr}</Alert>}

        {usage && (
          <>
            <div className="usage-cards">
              {usage.providers.map((p) => (
                <div key={p.provider} className={'usage-card' + (p.capped ? ' is-capped' : '')}>
                  <div className="usage-card-head">
                    <strong>{p.label}</strong>
                    <span className="usage-card-count">
                      {p.used.toLocaleString('en-US')}
                      {p.monthly_cap > 0 ? ` / ${p.monthly_cap.toLocaleString('en-US')}` : ''}{' '}
                      {p.unit_label}
                    </span>
                  </div>
                  {p.monthly_cap > 0 && (
                    <div
                      className="usage-bar"
                      role="progressbar"
                      aria-label={`${p.label} monthly usage`}
                      aria-valuenow={p.percent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <span
                        className={p.capped ? 'is-capped' : p.percent >= 80 ? 'is-warn' : ''}
                        style={{ width: `${p.percent}%` }}
                      />
                    </div>
                  )}
                  <small className="muted">
                    {p.capped
                      ? 'Monthly hard cap reached — calls paused until next month or cap raised.'
                      : p.remaining !== null
                        ? `${p.remaining.toLocaleString('en-US')} ${p.unit_label} remaining this month. `
                        : 'No hard cap set. '}
                    {p.free_tier_hint}
                  </small>
                </div>
              ))}
            </div>

            <form className="usage-caps-form" onSubmit={saveCaps}>
              <label>
                Tavily monthly cap (free: 1,000)
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  value={caps.tavily}
                  onChange={(e) => setCaps({ ...caps, tavily: Number(e.target.value) || 0 })}
                />
              </label>
              <label>
                Google Places monthly cap (Global 950 / India 6,500)
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  value={caps.google_places}
                  onChange={(e) => setCaps({ ...caps, google_places: Number(e.target.value) || 0 })}
                />
              </label>
              <label>
                OpenRouter Web fallback cap (0 = unlimited)
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  value={caps.openrouter_web}
                  onChange={(e) => setCaps({ ...caps, openrouter_web: Number(e.target.value) || 0 })}
                />
              </label>
              <div className="usage-caps-actions">
                <ActionWithTip id="settings.discovery_save">
                  <button type="submit" className="button primary" disabled={Boolean(usageBusy)}>
                    {usageBusy ? <Spinner text={usageBusy} /> : 'Save monthly caps'}
                  </button>
                </ActionWithTip>
                <TipButton
                  tip="Apply the India preset for Google Places."
                  type="button"
                  className="text-button"
                  onClick={() => setCaps((c) => ({ ...c, google_places: 6500 }))}
                >
                  Set Google Places to India free cap (6,500)
                </TipButton>
                <TipButton
                  tip="Set the global limit to 950."
                  type="button"
                  className="text-button"
                  onClick={() => setCaps((c) => ({ ...c, google_places: 950 }))}
                >
                  Global free cap (950)
                </TipButton>
              </div>
            </form>

            {usage.breakdown.length > 0 && (
              <div className="usage-breakdown">
                <h3>This Month’s Breakdown by Project &amp; Action</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Provider</th>
                      <th>Project</th>
                      <th>Action</th>
                      <th>Units</th>
                      <th>Calls</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.breakdown.map((row, idx) => {
                      const providerLabel =
                        usage.providers.find((p) => p.provider === row.provider)?.label ??
                        row.provider.replaceAll('_', ' ');
                      const actionText = row.action.replaceAll('_', ' ');
                      return (
                        <tr key={idx}>
                          <td>{providerLabel}</td>
                          <td><ProjectChip id={row.project_id} name={row.project_name} /></td>
                          <td>{actionText.charAt(0).toUpperCase() + actionText.slice(1)}</td>
                          <td>{row.units.toLocaleString('en-US')}</td>
                          <td>{row.calls.toLocaleString('en-US')}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {/* 3. Workspace Local Contact Directory Auto-Matcher */}
      <section className="panel">
        <div className="section-title">
          <h2>
            <Database size={19} />
            Local Contact Directory (Auto-Matcher)
          </h2>
        </div>
        <p className="muted">
          Upload your offline contact CSV or Excel files once here. Whenever a team member discovers
          companies or imports a directory, IMT matches by website domain or company name and
          attaches decision-makers (Name, Job title, Email, Mobile, LinkedIn URL) locally without
          extra lookup fees. Uploaded contacts stay in your workspace database and are never sent to
          AI models.
        </p>
        {apolloErr && <Alert>{apolloErr}</Alert>}

        <div className="apollo-stats-bar">
          <div>
            <strong>{(apollo?.total_contacts ?? 0).toLocaleString('en-US')}</strong>
            <small>Indexed decision-makers</small>
          </div>
          <div>
            <strong>{(apollo?.total_companies ?? 0).toLocaleString('en-US')}</strong>
            <small>Distinct companies</small>
          </div>
          <div>
            <strong>{apollo?.sources.length ?? 0}</strong>
            <small>Uploaded database files</small>
          </div>
        </div>

        <div className="apollo-upload-row">
          <ActionWithTip id="settings.discovery_save">
            <label className="button primary apollo-upload-btn">
              <Upload size={15} />
              {apolloBusy ? apolloBusy : 'Upload contact CSV / XLSX (up to 50 MB)'}
              <input
                type="file"
                accept=".csv,.tsv,.txt,.xlsx,text/csv"
                disabled={Boolean(apolloBusy)}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void uploadApollo(file);
                }}
              />
            </label>
          </ActionWithTip>
          {apollo && apollo.total_contacts > 0 && (
            <ActionWithTip id="settings.discovery_save">
              <button
                type="button"
                className="button secondary"
                disabled={Boolean(apolloBusy)}
                onClick={() => void clearApollo()}
              >
                <Trash2 size={14} />
                Clear all
              </button>
            </ActionWithTip>
          )}
        </div>

        {apollo && apollo.sources.length > 0 && (
          <ul className="apollo-source-list">
            {apollo.sources.map((src) => (
              <li key={src.source_file}>
                <span>
                  <strong>{src.source_file}</strong>
                  <small className="muted">
                    {' '}
                    · {src.contacts.toLocaleString('en-US')} contacts across{' '}
                    {src.companies.toLocaleString('en-US')} companies
                  </small>
                </span>
                <TipButton
                  tip="Remove this entry from the list."
                  type="button"
                  className="text-button"
                  disabled={Boolean(apolloBusy)}
                  onClick={() => void clearApollo(src.source_file)}
                >
                  Remove
                </TipButton>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
