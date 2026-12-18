import { TipButton } from './ui/InfoTip';
import { useRef, useLayoutEffect, useState, type ReactNode } from 'react';
import {
  Calculator,
  ChevronDown,
  Download,
  Printer,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import {
  plannerDefaults,
  plannerCsv,
  plannerGroups,
  plannerModels,
  plannerBases,
  projectCosts,
  scenarios,
  type PlannerFeature,
  type PlannerState,
  type PlannerResult,
} from '../shared/cost-planner';
import { ActionWithTip } from './ui';
import './CostPlanner.css';

const shortNames = ['Flash-Lite', 'GPT-4.1 mini', 'Haiku 4.5'];
const fmt = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 3 });
const money = (n: number | null) =>
  n === null
    ? 'Unpriced'
    : n > 0 && n < 0.01
      ? '<$0.01'
      : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const references = [
  ['Google', 'https://ai.google.dev/gemini-api/docs/pricing'],
  ['OpenAI', 'https://developers.openai.com/api/docs/models/gpt-4.1-mini'],
  ['Anthropic', 'https://platform.claude.com/docs/en/models/haiku-4-5/overview'],
  ['OpenRouter fees', 'https://openrouter.ai/pricing'],
  ['Routed Gemini', 'https://openrouter.ai/google/gemini-3.1-flash-lite'],
  ['Routed GPT', 'https://openrouter.ai/openai/gpt-4.1-mini'],
  ['Routed Haiku', 'https://openrouter.ai/anthropic/claude-haiku-4.5'],
  ['Jev', 'https://openrouter.ai/typesafe/jev-1.13'],
  ['Tavily', 'https://docs.tavily.com/documentation/api-credits'],
];
function download(state: PlannerState) {
  const href = URL.createObjectURL(
    new Blob([plannerCsv(state)], { type: 'text/csv;charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = href;
  link.download = 'IMT-monthly-costs.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function NumberField({
  label,
  value,
  change,
  rate = false,
  max = 1e9,
  min = 0,
  owner = '',
}: {
  label: string;
  value: number | null;
  change: (value: number | null) => void;
  rate?: boolean;
  max?: number;
  min?: number;
  owner?: string;
}) {
  // Keep a blank entry while editing. Only blank prices mean unknown.
  const [blank, setBlank] = useState(false);
  return (
    <label className="cp-field">
      {label}
      <input
        type="number"
        aria-label={owner ? owner + ' ' + label : label}
        min={min}
        max={max}
        step="any"
        value={blank ? '' : (value ?? '')}
        placeholder={rate ? 'Unpriced' : undefined}
        onBlur={() => setBlank(false)}
        onChange={(e) => {
          const raw = e.target.value;
          setBlank(!raw);
          change(!raw && rate ? null : Math.min(max, Math.max(min, Number(raw))));
        }}
      />
    </label>
  );
}

function Comparison({ result }: { result: PlannerResult }) {
  const { totals, volume, selected, unpriced } = result;
  const values = totals.map((t) => t.total);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const incomplete = unpriced.some((row) => row.feature.kind === 'model');
  const winner = values.indexOf(low);
  const same = high - low < 1e-9;
  return (
    <div className="cp-summary" aria-live="polite" aria-atomic="true">
      <div className="cp-best">
        <span>{incomplete ? 'Incomplete rates' : 'Lowest monthly estimate'}</span>
        <strong>{incomplete ? '—' : money(low)}</strong>
        <span>
          {!selected.length
            ? 'No features selected'
            : incomplete
              ? 'Check model prices'
              : same
                ? 'All options equal'
                : shortNames[winner] +
                  (values[winner + 3] === low ? ' · both routes' : ' · direct')}
        </span>
        <small>
          {volume.lead && !incomplete ? money(low / volume.lead) + ' per lead' : 'Monthly USD'}
        </small>
      </div>
      <div className="cp-chart" aria-label="Monthly cost by route in USD">
        <div className="cp-chart-line cp-legend">
          <span>Monthly USD</span>
          <span>Direct API</span>
          <span>OpenRouter</span>
        </div>
        {plannerModels.map((name, i) => (
          <div key={name} className="cp-chart-line">
            <span>
              <span className="cp-full">{name}</span>
              <span className="cp-short">{shortNames[i]}</span>
            </span>
            {[i, i + 3].map((k) => (
              <span className="cp-amount" key={k}>
                <span className="cp-track">
                  <i style={{ width: (high ? (100 * values[k]) / high : 0) + '%' }} />
                </span>
                <b>{money(values[k])}</b>
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function FeatureEditor({
  f,
  update,
}: {
  f: PlannerFeature;
  update: (patch: Partial<PlannerFeature>) => void;
}) {
  const numeric = (key: 'input' | 'output' | 'uses' | 'price', label: string) => (
    <NumberField
      label={label}
      owner={f.name}
      rate={key === 'price'}
      value={f[key]}
      change={(n) => update({ [key]: n ?? (key === 'price' ? null : 0) })}
    />
  );
  return (
    <div className="cp-editor">
      {numeric('uses', 'Uses')}
      <label className="cp-field">
        Basis
        <select
          aria-label={f.name + ' basis'}
          value={f.basis}
          onChange={(e) => update({ basis: e.target.value as PlannerFeature['basis'] })}
        >
          {plannerBases.map((b) => (
            <option key={b} value={b}>
              Per {b}
            </option>
          ))}
        </select>
      </label>
      {f.kind === 'model' || f.kind === 'jev' ? (
        <>
          {numeric('input', 'Input tokens / use')}
          {numeric('output', 'Output tokens / use')}
        </>
      ) : f.kind === 'local' ? (
        <small>Rendered locally without model fees.</small>
      ) : (
        numeric('price', 'USD / use')
      )}
    </div>
  );
}
function Costs({ values }: { values: (number | null)[] }) {
  return (
    <>
      {values.map((value, i) => (
        <span className="cp-cell" key={i} title={scenarios[i].route + ' · ' + scenarios[i].model}>
          <span className="cp-short">
            {i < 3 ? 'Direct' : 'OR'} · {shortNames[i % 3]}
          </span>
          <b>{money(value)}</b>
        </span>
      ))}
    </>
  );
}

export function CostPlanner() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(plannerDefaults);
  const [expanded, setExpanded] = useState('');
  const [version, setVersion] = useState(0);
  const sticky = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = sticky.current;
    if (!panel) return;
    const topbar = document.querySelector('.app-shell .topbar');
    const resize = new ResizeObserver(() => {
      const top = topbar?.getBoundingClientRect().height ?? 0;
      panel.style.top = top + 'px';
      panel.parentElement?.style.setProperty('--cp-heading', top + panel.offsetHeight + 'px');
    });
    if (topbar) resize.observe(topbar);
    resize.observe(panel);
    return () => resize.disconnect();
  }, [open, version]);
  const result = projectCosts(state);
  const { rows, volume, totals, selected, unpriced } = result;
  const update = (patch: Partial<PlannerState>) => setState((prev) => ({ ...prev, ...patch }));
  const select = (mode: 'all' | 'clear' | 'current') =>
    update({
      features: state.features.map((f) => ({
        ...f,
        enabled: mode === 'all' || (mode === 'current' && f.source !== 'Proposed'),
      })),
    });
  function edit(f: PlannerFeature, patch: Partial<PlannerFeature>) {
    const edited =
      f.source === 'Measured sample' && (patch.input !== undefined || patch.output !== undefined);
    update({
      features: state.features.map((item) =>
        item === f ? { ...item, ...patch, source: edited ? 'Edited' : item.source } : item,
      ),
    });
  }
  function reset() {
    setState(plannerDefaults());
    setExpanded('');
    setVersion((v) => v + 1);
  }
  const field = (
    key: 'days' | 'leads' | 'ratio' | 'credits' | 'feePercent' | 'minimumFee',
    label: string,
    min = 0,
    max = 1e9,
  ) => (
    <NumberField
      label={label}
      value={state[key]}
      min={min}
      max={max}
      change={(n) => update({ [key]: n ?? min })}
    />
  );
  const action = (text: string, tip: string, fn: () => void, icon?: ReactNode) => (
    <TipButton tip={tip} type="button" className="button secondary small" onClick={fn}>
      {icon}
      {text}
    </TipButton>
  );
  return (
    <section className="panel cost-planner" id="cost-planner" aria-label="AI cost planner">
      <h2>
        <TipButton
          tip="Estimate the cost of your AI usage."
          type="button"
          className="cp-toggle"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls="cp-body"
        >
          <Calculator size={20} /> AI cost planner <ChevronDown size={18} />
        </TipButton>
      </h2>
      <p className="cp-intro">
        Compare six monthly estimates for the same team workload. Changes stay in this preview and
        make no paid calls.
      </p>
      {open && (
        <div id="cp-body" key={version}>
          <div className="cp-actions">
            {action('Reset defaults', 'Restore the original cost assumptions.', reset, <RotateCcw size={14} />)}
            {action('Print', 'Open the print dialog for this estimate.', () => window.print(), <Printer size={14} />)}
            <ActionWithTip id="settings.cost_planner_csv">
              <button type="button" className="button primary small" onClick={() => download(state)}>
                <Download size={14} />
                Download CSV
              </button>
            </ActionWithTip>
          </div>
          <div className="cp-sticky" ref={sticky}>
            <div className="cp-work">
              {field('leads', 'Leads / day')}
              {field('days', 'Workdays / month', 0, 31)}
              {field('ratio', 'Candidates / lead', 1)}
              <div className="cp-volume">
                <b>{fmt(volume.lead)} leads</b>
                <span>{fmt(volume.candidate)} candidates</span>
              </div>
            </div>
            <Comparison result={result} />
            <div className="cp-count">
              <b>
                {selected.length} of {rows.length} selected
              </b>
              {unpriced.length ? (
                <span>{unpriced.length} unpriced · excluded</span>
              ) : (
                <span>All active uses priced</span>
              )}
            </div>
          </div>
          <div className="cp-content">
            <div className="cp-toolbar">
              <h3>Cost by feature</h3>
              <div className="cp-actions">
                {action('Select all', 'Include every feature in the estimate.', () => select('all'))}
                {action('Exclude proposed', 'Estimate costs for current features only.', () => select('current'))}
                {action('Clear all', 'Exclude every feature from the estimate.', () => select('clear'))}
              </div>
            </div>
            <p>
              Uncheck a feature to exclude it. Use the sliders button beside its name to edit
              volumes, token counts and external rates.
            </p>
            <div className="cp-grid cp-header">
              <span>Feature</span>
              <span>Uses / mo</span>
              {scenarios.map((s, i) => (
                <span key={i}>
                  {s.route}
                  <br />
                  {shortNames[s.index]}
                </span>
              ))}
            </div>
            {rows.map(({ feature: f, uses, costs }, i) => (
              <div className={'cp-block' + (f.enabled ? '' : ' cp-off')} key={f.name}>
                {rows[i - 1]?.feature.group !== f.group && <h4>{plannerGroups[f.group]}</h4>}
                <div className="cp-grid cp-row">
                  <div className="cp-name">
                    <label>
                      <input
                        type="checkbox"
                        checked={f.enabled}
                        aria-label={f.name}
                        onChange={(e) => edit(f, { enabled: e.target.checked })}
                      />
                      <span>
                        {f.name}
                        {f.source !== 'Assumption' && <small>{f.source}</small>}
                      </span>
                    </label>
                    <button
                      type="button"
                      title={'Edit ' + f.name}
                      aria-label={'Edit ' + f.name}
                      aria-expanded={expanded === f.name}
                      onClick={() => setExpanded(expanded === f.name ? '' : f.name)}
                    >
                      <SlidersHorizontal size={15} />
                    </button>
                  </div>
                  {f.enabled ? (
                    <>
                      <span className="cp-uses">
                        {fmt(uses)}
                        <span className="cp-short"> uses / mo</span>
                      </span>
                      <Costs values={costs} />
                    </>
                  ) : (
                    <span className="cp-omitted">Excluded</span>
                  )}
                </div>
                {expanded === f.name && <FeatureEditor f={f} update={(patch) => edit(f, patch)} />}
              </div>
            ))}
            <div className="cp-totals">
              {(['subtotal', 'fee', 'total'] as const).map((key, i) => (
                <div key={key} className="cp-grid cp-total">
                  <strong>
                    {['Priced subtotal', 'OpenRouter card fee', 'Monthly estimate'][i]}
                  </strong>
                  <Costs values={totals.map((t) => t[key])} />
                </div>
              ))}
            </div>
            <details className="cp-rates">
              <summary>Edit model rates and search credits</summary>
              <p>
                USD per million text tokens. Each model uses the same list rates for direct and
                routed calls. Clear a rate to mark it unpriced.
              </p>
              {state.rates.map((rate, i) => {
                const name = plannerModels[i] ?? 'Jev 1.13';
                return (
                  <div className="cp-editor cp-rate" key={name}>
                    <b>{name}</b>
                    {(['input', 'output'] as const).map((key) => (
                      <NumberField
                        key={key}
                        owner={name}
                        label={key === 'input' ? 'Input' : 'Output'}
                        rate
                        value={rate[key]}
                        change={(n) =>
                          update({
                            rates: state.rates.map((r) => (r === rate ? { ...r, [key]: n } : r)),
                          })
                        }
                      />
                    ))}
                  </div>
                );
              })}
              <div className="cp-editor">
                {field('credits', 'Free Tavily credits')}
                {field('feePercent', 'Card fee (%)', 0, 100)}
                {field('minimumFee', 'Minimum fee ($)')}
              </div>
            </details>
            <label className="cp-fee">
              <input
                type="checkbox"
                checked={state.cardFee}
                onChange={(e) => update({ cardFee: e.target.checked })}
              />{' '}
              Include OpenRouter card fee
            </label>
            <p>
              One credit purchase per month costs {fmt(state.feePercent)}% of routed spend with a{' '}
              {money(state.minimumFee)} minimum when positive. Jev and web lookup use OpenRouter
              even for direct plans. Clear this option for prepaid credits.
            </p>
            <details>
              <summary>Assumptions and rate sources</summary>
              <p>
                Daily leads cover the whole team. Candidates are companies screened to obtain those
                leads. Monthly costs use the full token estimates before rounding. For each model,
                multiply input and output tokens by their respective rates, add them, then divide by
                one million and multiply by monthly uses.
              </p>
              <p>
                Baseline samples come from reference testing. One published training version
                generates reusable search templates. Budget one use per publication. Extra daily
                generation is a proposed alternative and starts at zero. DNA averages two runs on
                one company. Research is already included in qualification. Only budget extra
                research and repeat checks for separate calls.
              </p>
              <p>
                Other volumes and token counts are assumptions. Local images use no model tokens.
                Basic Tavily searches use one credit each. Prices for optional services can be added
                per use. A blank price excludes the item until supplied. Taxes, subscriptions,
                hosting, caching and other discounts are outside this comparison.
              </p>
              <p>
                Rates checked 14 December 2026. Verify access before buying. GPT-4.1 mini has a
                deprecated snapshot and Claude Haiku 4.5 is a legacy model. Comparing a provider
                here does not connect it.
              </p>
              <div className="cp-links">
                {references.map(([label, url]) => (
                  <a key={label} href={url} target="_blank" rel="noopener noreferrer">
                    {label}
                  </a>
                ))}
              </div>
            </details>
          </div>
        </div>
      )}
    </section>
  );
}
