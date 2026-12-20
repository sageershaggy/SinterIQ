import type { QualificationConfirmation } from '../shared/qualification-jobs';
import { useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, Database, ExternalLink, Globe, Phone, Search } from 'lucide-react';
import type {
  DiscoveryProposal,
  DiscoveryCandidate,
  DiscoveryCapabilities,
  DiscoveryImportResponse,
  DiscoveryMode,
  DiscoveryPreviewResponse,
} from '../shared/discovery';
import { discoveryPlan, discoveryQueryLimit } from '../shared/discovery';
import type { Project } from '../shared/types';
import { api, json, label, safeHref } from './api';
import { ActionWithTip, Alert, Badge, DataTable, Modal, Spinner, TipButton } from './ui';
import { QualificationConfirm } from './QualificationConfirm';
import './LeadDiscovery.css';
import './WorkspaceLists.css';

type DiscoveryFilter =
  'likely' | 'review' | 'unlikely' | 'all' | 'no_website' | 'weak_website' | 'new_only';

function isWeakSite(candidate: DiscoveryCandidate): boolean {
  if (!candidate.website) return false;
  return candidate.site_health_findings.length > 0;
}

export function LeadDiscovery({
  project,
  onClose,
  onImported,
}: {
  project: Project;
  onClose: () => void;
  onImported: (message: string, startedJob: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [mode, setMode] = useState<DiscoveryMode>('web_services');
  const [includeWeakSites, setIncludeWeakSites] = useState(false);
  const [caps, setCaps] = useState<DiscoveryCapabilities | null>(null);
  const [services, setServices] = useState<string[]>([]);
  const [otherSelected, setOtherSelected] = useState(false);
  const [other, setOther] = useState('');
  const [query, setQuery] = useState('');
  const [location, setLocation] = useState('');
  const [maxResults, setMaxResults] = useState<10 | 20 | 40 | 60>(20);
  const [aiPlanning, setAiPlanning] = useState(true);
  const [proposal, setProposal] = useState<DiscoveryProposal | null>(null);
  const [chosenQueries, setChosenQueries] = useState<number[]>([]);
  const [separate, setSeparate] = useState(false);
  const [briefs, setBriefs] = useState(false);
  const [screen, setScreen] = useState(true);
  const [checkHealth, setCheckHealth] = useState(true);
  const [preview, setPreview] = useState<DiscoveryPreviewResponse | null>(null);
  const [filter, setFilter] = useState<DiscoveryFilter>('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<'plan' | 'search' | 'import' | ''>('');
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');

  useEffect(() => {
    let alive = true;
    api<DiscoveryCapabilities>(`/projects/${project.id}/leads/discover/status`)
      .then((res) => {
        if (!alive) return;
        setCaps(res);
        // Default to Tavily (web_services); only pre-select website_design if only Google Places is configured.
        if (!res.tavily.configured && res.google_places.configured) {
          setMode('website_design');
        }
      })
      .catch(() => {
        if (alive)
          setError('Could not load published services. Choose Other or reopen Discover companies.');
      });
    return () => {
      alive = false;
    };
  }, [project.id]);

  const web = mode === 'web_services';
  const screening = !!(web && screen && caps?.screening_model && caps.training_version);
  const available = caps?.services ?? [];
  const custom = web && otherSelected ? other.trim() : '';
  const zones = [
    ...new Set(
      location
        .split(/[;\n]+/)
        .map((z) => z.trim())
        .filter(Boolean),
    ),
  ];
  const canPlan = !!(
    web &&
    (caps?.screening_model || caps?.templates_ready) &&
    caps.training_version &&
    services.length
  );
  const planning = canPlan && aiPlanning;
  const generating = planning && !proposal;
  const split = !planning && separate && services.length + Number(!!custom) > 1;
  const queries = planning
    ? chosenQueries.map((i) => proposal!.queries[i].query)
    : web
      ? discoveryPlan(services, custom, query, zones, split, briefs).map((x) => x.query)
      : zones.map((zone) => query.trim() + ' in ' + zone);
  const units = web ? queries.length : zones.length * Math.ceil(maxResults / 20);
  const remaining = (web ? caps?.tavily : caps?.google_places)?.usage.remaining;
  const invalid =
    zones.length > 6 || zones.some((zone) => zone.length > 120)
      ? 'Enter up to six locations of 120 characters each.'
      : planning && (services.length + Number(!!custom)) * zones.length > discoveryQueryLimit
        ? 'Choose up to 12 service and location combinations for AI planning.'
        : web && units > discoveryQueryLimit
          ? 'Use up to 12 queries. Combine searches or choose fewer zones.'
          : web && queries.some((q) => q.length > 380)
            ? 'Shorten the search or select fewer services. Each search can have up to 380 characters.'
            : remaining != null && units > remaining
              ? 'This search exceeds the remaining monthly allowance.'
              : '';
  const needsService = web && available.length > 0 && !services.length && !otherSelected;
  const canSearch =
    !invalid &&
    !needsService &&
    (generating || (web ? !!queries.length : !!query.trim())) &&
    !!zones.length &&
    !(web && otherSelected && !custom);
  const selectedNames = [...services, ...(otherSelected ? ['Other'] : [])];

  async function runSearch(event: FormEvent) {
    event.preventDefault();
    if (!canSearch || busy) return;
    setBusy(generating ? 'plan' : 'search');
    setPreview(null);
    setSelected(new Set());
    setError('');
    setWarning('');
    try {
      const path = `/projects/${project.id}/leads/discover`;
      const request = {
        method: 'POST',
        body: json({
          mode,
          ...(planning
            ? {
                training_version: caps?.training_version,
                ...(generating
                  ? { prepare_queries: true }
                  : { search_plan: { id: proposal!.id, indices: chosenQueries } }),
              }
            : {}),
          ...(web ? { buyer_briefs: briefs, separate_services: split } : {}),
          ...(screening ? { ai_screen: true, training_version: caps?.training_version } : {}),
          query: query.trim(),
          ...(web && services.length ? { services, training_version: caps?.training_version } : {}),
          ...(custom ? { other_service: custom } : {}),
          ...(zones.length > 1 ? { locations: zones } : { location: zones[0] || location.trim() }),
          max_results: mode === 'web_services' ? Math.min(20, maxResults) : maxResults,
          check_site_health: mode === 'website_design' ? includeWeakSites : checkHealth,
          ...(mode === 'website_design' ? { include_weak_websites: includeWeakSites } : {}),
        }),
      };
      if (generating) {
        const p = await api<DiscoveryProposal>(path, request);
        setCaps((prev) => (prev ? { ...prev, templates_ready: true } : prev));
        setProposal(p);
        setChosenQueries(p.queries.map((_, i) => i));
        return;
      }
      const res = await api<DiscoveryPreviewResponse>(path, request);
      setPreview(res);
      if (res.usage) {
        setCaps((prev) =>
          prev
            ? {
                ...prev,
                [res.usage!.provider]: {
                  ...prev[res.usage!.provider],
                  usage: res.usage!,
                },
              }
            : prev,
        );
      }
      setFilter(res.screening ? 'likely' : 'all');
      setSelected(
        new Set(
          res.candidates
            .filter(
              (c) =>
                c.existing_lead_id === null && (!res.screening || c.screen?.decision === 'likely'),
            )
            .map((c) => c.place_id),
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const allCandidates = preview?.candidates ?? [];
  const screenedFilters = preview?.screening
    ? (['likely', 'review', 'unlikely'] as const).map(
        (key) =>
          [
            key,
            { likely: 'Likely buyers', review: 'Review', unlikely: 'Unlikely' }[key] +
              ' (' +
              allCandidates.filter((c) => c.screen?.decision === key).length +
              ')',
          ] as const,
      )
    : [];
  const visible = allCandidates.filter((c) => {
    if (filter === 'likely' || filter === 'review' || filter === 'unlikely')
      return c.screen?.decision === filter;
    if (filter === 'no_website') return !c.website;
    if (filter === 'weak_website') return isWeakSite(c);
    if (filter === 'new_only') return c.existing_lead_id === null;
    return true;
  });

  const selectableVisible = visible.filter((c) => c.existing_lead_id === null);
  const allVisibleSelected =
    selectableVisible.length > 0 && selectableVisible.every((c) => selected.has(c.place_id));

  function toggleAllVisible() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const c of selectableVisible) next.delete(c.place_id);
      } else {
        for (const c of selectableVisible) next.add(c.place_id);
      }
      return next;
    });
  }

  function toggleOne(placeId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(placeId)) next.delete(placeId);
      else next.add(placeId);
      return next;
    });
  }

  const selectedLeads = allCandidates.filter(
    (c) => c.existing_lead_id === null && selected.has(c.place_id),
  ).map((c) => ({
    place_id: c.place_id,
    name: c.name,
    website: c.website,
    phone: c.phone,
    city: c.city,
    country: c.country,
    industry: c.industry,
    rating: c.rating,
    review_count: c.review_count,
    google_maps_url: c.google_maps_url,
  }));

  async function importSelected(qualify: boolean, confirmation?: QualificationConfirmation) {
    if (!selectedLeads.length) return;
    setBusy('import');
    setError('');
    setWarning('');
    try {
      const res = await api<DiscoveryImportResponse>(
        `/projects/${project.id}/leads/discover/import`,
        {
          method: 'POST',
          body: json({
            leads: selectedLeads,
            qualify,
            ...confirmation,
          }),
        },
      );
      const count = res.created_ids.length;
      const parts = [
        `Imported ${count} ${count === 1 ? 'company' : 'companies'}` +
          (res.skipped_count ? ` (${res.skipped_count} already in project)` : '') +
          (res.apollo_matched_contacts
            ? ` · ${res.apollo_matched_contacts} decision-maker(s) matched from your contact directory`
            : '') +
          '.',
      ];
      if (res.job_id) parts.push(`Started qualification job #${res.job_id}.`);
      if (res.qualify_warning) {
        setWarning(res.qualify_warning);
        onImported([...parts, res.qualify_warning].join(' '), false);
      } else {
        onImported(parts.join(' '), Boolean(res.job_id));
        onClose();
      }
    } catch (e) {
      if (confirmation) throw e;
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const selectedCount = selectedLeads.length;
  const noWebsiteCount = allCandidates.filter((c) => !c.website).length;
  const weakWebsiteCount = allCandidates.filter(isWeakSite).length;
  const newCount = allCandidates.filter((c) => c.existing_lead_id === null).length;

  return (
    <Modal title="Discover companies" onClose={onClose}>
      {confirming && (
        <QualificationConfirm
          projectId={project.id}
          title="Import and qualify"
          count={selectedCount}
          label="Import and start checks"
          onClose={() => setConfirming(false)}
          selection={{ leads: selectedLeads }}
          onConfirm={(token) => importSelected(true, token)}
        >
          <p>Import the selection and check the new companies. The estimate includes every selection. Duplicates are skipped.</p>
        </QualificationConfirm>
      )}
      <div className="discovery-modal">
        <div className="discovery-modes" role="tablist" aria-label="Discovery mode">
          <TipButton
            type="button"
            role="tab"
            tip="Search the web for active companies with websites matching your project services."
            disabled={!!busy}
            aria-selected={mode === 'web_services'}
            className={'discovery-mode-btn' + (mode === 'web_services' ? ' is-active' : '')}
            onClick={() => {
              setMode('web_services');
              setPreview(null);
              setError('');
            }}
          >
            <span className="discovery-mode-head">
              <strong>Find service buyers</strong>
              <span className="discovery-mode-indicator" aria-hidden="true" />
            </span>
            <span className="discovery-mode-desc">Find active companies with websites</span>
            {caps && (
              <span className="discovery-mode-quota">
                {caps.tavily.usage.cap > 0
                  ? `${caps.tavily.usage.used}/${caps.tavily.usage.cap} web searches this month`
                  : `${caps.tavily.usage.used} web searches this month`}
              </span>
            )}
          </TipButton>
          <TipButton
            type="button"
            role="tab"
            tip="Find local businesses that have no website listed yet."
            disabled={!!busy}
            aria-selected={mode === 'website_design'}
            className={'discovery-mode-btn' + (mode === 'website_design' ? ' is-active' : '')}
            onClick={() => {
              setMode('website_design');
              setPreview(null);
              setError('');
            }}
          >
            <span className="discovery-mode-head">
              <strong>Website Design — Businesses without a website</strong>
              <span className="discovery-mode-indicator" aria-hidden="true" />
            </span>
            <span className="discovery-mode-desc">
              Shows only businesses with no website listed
            </span>
            {caps && (
              <span className="discovery-mode-quota">
                {caps.google_places.usage.cap > 0
                  ? `${caps.google_places.usage.used}/${caps.google_places.usage.cap} business lookups this month`
                  : `${caps.google_places.usage.used} business lookups this month`}
              </span>
            )}
          </TipButton>
        </div>

        {caps && caps.apollo_index_contacts > 0 && (
          <div className="discovery-apollo-banner">
            <Database size={14} />
            <span>
              <strong>Local contact directory match active:</strong>{' '}
              {caps.apollo_index_contacts.toLocaleString('en-US')} indexed decision-makers will be
              matched automatically on import at no extra search cost.
            </span>
          </div>
        )}

        <form className="discovery-form" onSubmit={runSearch}>
          <fieldset
            className="discovery-inputs"
            disabled={!!busy}
            onChange={(e) => {
              if (!(e.target instanceof HTMLElement && e.target.hasAttribute('data-keep-plan'))) {
                setProposal(null);
                setChosenQueries([]);
              }
              setPreview(null);
              setError('');
              setWarning('');
            }}
          >
            {web && (
              <div className="discovery-services">
                <div className="discovery-label-row">
                  <strong>Services to sell</strong>
                  {caps?.training_version && (
                    <span className="discovery-label-hint">
                      Published training v{caps.training_version}
                    </span>
                  )}
                </div>
                <details
                  className="discovery-picker"
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && e.currentTarget.open) {
                      e.preventDefault();
                      e.stopPropagation();
                      e.currentTarget.open = false;
                      e.currentTarget.querySelector('summary')?.focus();
                    }
                  }}
                >
                  <summary aria-label="Services to sell">
                    <span>
                      {selectedNames.length
                        ? selectedNames.join(' · ')
                        : 'Choose one or more services'}
                    </span>
                    <ChevronDown size={16} aria-hidden="true" />
                  </summary>
                  <div className="discovery-options">
                    {available.map((name) => (
                      <label key={name}>
                        <input
                          type="checkbox"
                          checked={services.includes(name)}
                          onChange={(e) =>
                            setServices(
                              e.target.checked
                                ? [...services, name]
                                : services.filter((s) => s !== name),
                            )
                          }
                        />
                        {name}
                      </label>
                    ))}
                    <label>
                      <input
                        type="checkbox"
                        checked={otherSelected}
                        onChange={(e) => setOtherSelected(e.target.checked)}
                      />
                      Other
                    </label>
                  </div>
                  <div className="discovery-picker-actions">
                    <TipButton
                      tip="Deselect the companies you picked."
                      type="button"
                      className="text-button"
                      disabled={!selectedNames.length}
                      onClick={() => {
                        setProposal(null);
                        setChosenQueries([]);
                        setServices([]);
                        setOtherSelected(false);
                        setOther('');
                        setPreview(null);
                        setError('');
                        setWarning('');
                      }}
                    >
                      Clear selection
                    </TipButton>
                    <button
                      type="button"
                      className="button secondary small"
                      onClick={(event) => {
                        const picker = event.currentTarget.closest('details');
                        if (picker) {
                          picker.open = false;
                          picker.querySelector('summary')?.focus();
                        }
                      }}
                    >
                      Done
                    </button>
                  </div>
                </details>
                {otherSelected && (
                  <label className="discovery-field">
                    Other service or buyer requirement
                    <input
                      value={other}
                      required
                      maxLength={120}
                      onChange={(e) => setOther(e.target.value)}
                      placeholder="e.g. companies seeking ERP migration support"
                    />
                  </label>
                )}
                {caps && !available.length && (
                  <span className="discovery-label-hint">
                    No published services yet. Choose Other or enter a niche below.
                  </span>
                )}
              </div>
            )}
            <div className="discovery-form-row">
              <label className="discovery-field">
                <span>
                  Business type / niche{' '}
                  {web && <span className="discovery-label-hint">(optional)</span>}
                </span>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  required={!web}
                  maxLength={120}
                  placeholder={
                    mode === 'website_design'
                      ? 'e.g. small trading companies, clinics, salons, restaurants'
                      : 'e.g. building materials trading companies, logistics companies'
                  }
                />
              </label>
              <label className="discovery-field">
                <span>Max results per zone</span>
                <select
                  data-keep-plan
                  value={mode === 'web_services' ? Math.min(20, maxResults) : maxResults}
                  onChange={(e) => setMaxResults(Number(e.target.value) as 10 | 20 | 40 | 60)}
                >
                  {mode === 'web_services' ? (
                    <>
                      <option value={10}>10 (1 credit/zone)</option>
                      <option value={20}>20 (1 credit/zone)</option>
                    </>
                  ) : (
                    <>
                      <option value={20}>20 (1 req/zone)</option>
                      <option value={40}>40 (2 req/zone)</option>
                      <option value={60}>60 (3 req/zone)</option>
                    </>
                  )}
                </select>
              </label>
            </div>
            <label className="discovery-field">
              <span className="discovery-label-row">
                <span>Location(s)</span>
                <span className="discovery-label-hint">Separate multiple zones with ;</span>
              </span>
              <input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                required
                maxLength={400}
                placeholder="e.g. Deira, Dubai; Al Quoz, Dubai; Jebel Ali, Dubai"
              />
            </label>
            {mode === 'website_design' ? (
              <label className="discovery-check">
                <input
                  type="checkbox"
                  checked={includeWeakSites}
                  onChange={(e) => setIncludeWeakSites(e.target.checked)}
                />
                <span>
                  Also include weak / broken websites (otherwise strictly NO website only)
                </span>
              </label>
            ) : (
              <label className="discovery-check">
                <input
                  type="checkbox"
                  data-keep-plan
                  checked={checkHealth}
                  onChange={(e) => setCheckHealth(e.target.checked)}
                />
                <span>Run free website health &amp; phone check (first 20 websites)</span>
              </label>
            )}
            {canPlan && (
              <label className="discovery-check">
                <input
                  type="checkbox"
                  checked={aiPlanning}
                  onChange={(e) => setAiPlanning(e.target.checked)}
                />
                <span>
                  Use AI search templates from training v{caps?.training_version}.{' '}
                  {caps?.templates_ready
                    ? 'Preview different locations and niches at no extra AI cost.'
                    : 'Creating missing templates takes one paid AI call for the whole project version.'}{' '}
                  Review searches before using search credits.
                </span>
              </label>
            )}
            {web && services.length > 0 && (
              <>
                <label className="discovery-check">
                  <input
                    type="checkbox"
                    checked={briefs}
                    onChange={(e) => setBriefs(e.target.checked)}
                  />
                  <span>
                    Look for requests for proposals instead of operational needs. Custom terms guide
                    AI suggestions.
                  </span>
                </label>
                {!planning && services.length + Number(!!custom) > 1 && (
                  <label className="discovery-check">
                    <input
                      type="checkbox"
                      checked={separate}
                      onChange={(e) => setSeparate(e.target.checked)}
                    />
                    <span>
                      Search each service separately in every zone. Each query uses one search
                      credit.
                    </span>
                  </label>
                )}
              </>
            )}
            {web &&
              caps &&
              (caps.screening_model && caps.training_version ? (
                <label className="discovery-check">
                  <input
                    type="checkbox"
                    data-keep-plan
                    checked={screen}
                    onChange={(e) => setScreen(e.target.checked)}
                  />
                  <span>
                    AI buyer screening with {caps.screening_model} (up to 3 paid AI calls). Checks
                    the first 20 new companies against published training using search snippets and
                    available website text. A second pass checks positive signals. Only likely
                    buyers are preselected.
                  </span>
                </label>
              ) : (
                <small>
                  AI screening is off.{' '}
                  {caps.training_version
                    ? 'Configure a model in AI settings.'
                    : 'Publish project training first.'}
                </small>
              ))}
          </fieldset>
          {planning && proposal && (
            <div className="discovery-plan" aria-live="polite">
              <strong>AI search preview</strong>
              <span>
                {units} search {units === 1 ? 'credit' : 'credits'} selected
              </span>
              <small>
                Choose the searches to run. The limit per zone applies across the selected searches.
                The search area is a target and is not saved as a verified location. Suggestions
                expire in 15 minutes.
              </small>
              {proposal.queries.map((item, index) => (
                <label className="discovery-check discovery-suggestion" key={item.query}>
                  <input
                    type="checkbox"
                    disabled={!!busy}
                    checked={chosenQueries.includes(index)}
                    onChange={(e) => {
                      setChosenQueries(
                        e.target.checked
                          ? [...chosenQueries, index].sort((a, b) => a - b)
                          : chosenQueries.filter((i) => i !== index),
                      );
                      setPreview(null);
                      setError('');
                      setWarning('');
                    }}
                  />
                  <span>
                    <strong>
                      {item.industry} / {item.zone}
                    </strong>{' '}
                    &middot; {item.service}
                    <br />
                    <code>{item.query}</code>
                    <small>{item.reason}</small>
                  </span>
                </label>
              ))}
              <TipButton
                tip="Remove these suggestions from the current search."
                type="button"
                className="button secondary"
                disabled={!!busy}
                onClick={() => {
                  setProposal(null);
                  setChosenQueries([]);
                  setPreview(null);
                  setError('');
                }}
              >
                Discard suggestions
              </TipButton>
            </div>
          )}
          {invalid ? (
            <Alert>{invalid}</Alert>
          ) : (
            !planning &&
            canSearch && (
              <div className="discovery-plan" aria-live="polite">
                <strong>Search preview</strong>
                <span>
                  {web
                    ? units + (units === 1 ? ' search credit' : ' search credits')
                    : 'Up to ' + units + (units === 1 ? ' business lookup' : ' business lookups')}
                </span>
                {queries.map((q) => (
                  <div key={q}>{q}</div>
                ))}
                {web && selectedNames.length > 0 && (
                  <small>
                    Results with evidence of buyer needs appear first. Confirm the fit during
                    qualification.
                  </small>
                )}
              </div>
            )
          )}
          <div className="discovery-search-action">
            {!preview && (
              <button
                type="button"
                className="button secondary"
                onClick={onClose}
                disabled={!!busy}
              >
                Cancel
              </button>
            )}
            <ActionWithTip id="companies.discover_search">
              <button type="submit" className="button primary" disabled={!!busy || !canSearch}>
                {busy === 'plan' ? (
                  <Spinner text="Planning searches..." />
                ) : generating ? (
                  caps?.templates_ready ? (
                    'Preview searches'
                  ) : (
                    'Create templates & preview'
                  )
                ) : busy === 'search' ? (
                  <Spinner text="Searching…" />
                ) : (
                  <>
                    <Search size={15} />
                    Search companies
                  </>
                )}
              </button>
            </ActionWithTip>
          </div>
        </form>

        {error && <Alert>{error}</Alert>}
        {warning && <Alert>{warning}</Alert>}

        {preview && (
          <div className="discovery-results">
            <p className="discovery-summary">
              Source:{' '}
              <strong>
                {preview.provider === 'tavily'
                  ? 'Web Search'
                  : 'Business Directory (No-Website Mode)'}
              </strong>
              {preview.credits_used
                ? ` · ${preview.credits_used} ${preview.provider === 'tavily' ? (preview.credits_used === 1 ? 'search credit' : 'search credits') : (preview.credits_used === 1 ? 'lookup' : 'lookups')} used`
                : ''}
              {preview.usage
                ? preview.usage.cap > 0
                  ? ` (${preview.usage.used}/${preview.usage.cap} this month)`
                  : ` (${preview.usage.used} this month)`
                : ''}
              {preview.filtered_out_with_website
                ? ` · Filtered out ${preview.filtered_out_with_website} companies that already have a website`
                : ''}
              {preview.filtered_out_providers
                ? ` · Skipped ${preview.filtered_out_providers} likely competing providers`
                : ''}
              {preview.filtered_out_listings
                ? ` · Skipped ${preview.filtered_out_listings} list articles, directories and job pages`
                : ''}
              {preview.zones_searched && preview.zones_searched.length > 1
                ? ` · ${preview.zones_searched.length} zones (${preview.zones_searched.join(' · ')})`
                : ''}
            </p>
            {!preview.weak_site_opportunity && mode === 'website_design' && (
              <div className="discovery-tip">
                <strong>Tip:</strong> “A missing or weak website is an opportunity” is off in
                Project settings. Ask an administrator to enable it if you want qualification to
                score missing or weak websites positively.
              </div>
            )}

            {preview.screening && (
              <div className="discovery-tip">
                <strong>
                  AI screening with {preview.screening.model} using training v
                  {preview.screening.version}.{' '}
                </strong>
                A likely buyer still needs qualification. Review other matches before selecting
                them.
                {preview.screening.unavailable > 0 && (
                  <strong>
                    {' '}
                    Screening was unavailable for {preview.screening.unavailable} companies. See
                    Review.
                  </strong>
                )}
              </div>
            )}
            <div className="discovery-toolbar">
              <div
                className="discovery-pills"
                role="group"
                aria-label="Filter discovered companies"
              >
                {(
                  [
                    ...screenedFilters,
                    ['all', `All (${allCandidates.length})`],
                    ['no_website', `No website (${noWebsiteCount})`],
                    ['weak_website', `Weak website (${weakWebsiteCount})`],
                    ['new_only', `New only (${newCount})`],
                  ] as const
                ).map(([key, text]) => (
                  <button
                    key={key}
                    type="button"
                    className={'discovery-pill' + (filter === key ? ' is-active' : '')}
                    onClick={() => setFilter(key)}
                  >
                    {text}
                  </button>
                ))}
              </div>
              {selectableVisible.length > 0 && (
                <label className="discovery-select-all">
                  <input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} />
                  <span>Select visible ({selectableVisible.length})</span>
                </label>
              )}
            </div>

            {visible.length === 0 ? (
              <p className="muted">
                {filter === 'likely'
                  ? 'No new likely buyers found. Check Review for evidence gaps or try another search.'
                  : 'No discovered businesses match this filter.'}
              </p>
            ) : (
              <DataTable
                className="workspace-list discovery-list"
                label="Discovered companies"
                head={
                  <>
                    <th>Select</th>
                    <th>Company</th>
                    <th>Details</th>
                  </>
                }
              >
                {visible.map((c) => {
                  const isDup = c.existing_lead_id !== null;
                  return (
                    <tr key={c.place_id} className={isDup ? 'is-duplicate' : ''}>
                      <td data-label="Select">
                        <input
                          type="checkbox"
                          disabled={isDup || !!busy}
                          checked={!isDup && selected.has(c.place_id)}
                          onChange={() => toggleOne(c.place_id)}
                          aria-label={`Select ${c.name}`}
                        />
                      </td>
                      <td data-label="Company">
                        <div className="discovery-row-body">
                          <div className="discovery-row-head">
                            <strong>{c.name}</strong>
                            {c.industry && <span className="muted">· {c.industry}</span>}
                            {c.rating !== null && (
                              <span className="muted">
                                · {c.rating.toFixed(1)}★
                                {c.review_count !== null ? ` (${c.review_count})` : ''}
                              </span>
                            )}
                            {isDup && (
                              <Badge value="draft">
                                Already in project · {label(c.existing_status || 'RAW')}
                                {c.existing_score !== null ? ` (${c.existing_score})` : ''}
                              </Badge>
                            )}
                          </div>
                          {c.screen && (
                            <div className="discovery-screen">
                              <strong>
                                {
                                  {
                                    likely: 'Likely buyer',
                                    review: 'Review',
                                    unlikely: 'Unlikely buyer',
                                  }[c.screen.decision]
                                }
                                {c.screen.service && ' - ' + c.screen.service}
                              </strong>
                              <div>{c.screen.reason}</div>
                              {c.screen.quote && (
                                <small>
                                  {c.screen.url ? (
                                    <a
                                      href={safeHref(c.screen.url)}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      {c.screen.source}
                                    </a>
                                  ) : (
                                    c.screen.source
                                  )}{' '}
                                  <q>{c.screen.quote}</q>
                                </small>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                      <td data-label="Details">
                        <div>
                          <div className="discovery-row-meta">
                            {(c.city || c.country || c.address) && (
                              <span>
                                {[c.city, c.country].filter(Boolean).join(', ') ||
                                  (proposal ? 'Search area: ' + c.address : c.address)}
                              </span>
                            )}
                            {c.website ? (
                              <a href={safeHref(c.website)} target="_blank" rel="noreferrer">
                                <Globe size={13} /> {c.website}
                              </a>
                            ) : (
                              <span className="discovery-health-pill is-missing">No website</span>
                            )}
                            {c.phone && (
                              <span>
                                <Phone size={13} /> {c.phone}
                              </span>
                            )}
                            {c.google_maps_url && (
                              <a
                                href={safeHref(c.google_maps_url)}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Maps <ExternalLink size={12} />
                              </a>
                            )}
                          </div>
                          {(c.site_health_findings.length > 0 || c.site_unreachable) &&
                            c.website && (
                              <div className="discovery-findings">
                                {c.site_health_findings.map((finding) => (
                                  <span key={finding} className="discovery-health-pill">
                                    {finding}
                                  </span>
                                ))}
                                {c.site_unreachable && (
                                  <span
                                    className="discovery-health-pill is-unknown"
                                    title="The site blocked or did not answer the automated check. Open it yourself before calling it weak."
                                  >
                                    Couldn't check site
                                  </span>
                                )}
                              </div>
                            )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}

            <div className="discovery-footer">
              <span className="muted">
                {selectedCount} {selectedCount === 1 ? 'company' : 'companies'} selected for import
              </span>
              <div className="discovery-footer-actions">
                <ActionWithTip id="companies.discover_import">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={!!busy || selectedCount === 0}
                    onClick={() => void importSelected(false)}
                  >
                    {busy === 'import' ? 'Importing…' : `Import selected (${selectedCount})`}
                  </button>
                </ActionWithTip>
                <ActionWithTip id="companies.discover_qualify">
                  <button
                    type="button"
                    className="button primary"
                    disabled={!!busy || selectedCount === 0}
                    onClick={() => setConfirming(true)}
                  >
                    Import &amp; qualify ({selectedCount})
                  </button>
                </ActionWithTip>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
