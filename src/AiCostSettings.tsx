import { ProjectChip } from './ProjectBadge';
import { useEffect, useState, type FormEvent } from 'react';
import { Coins, Plus, Trash2 } from 'lucide-react';
import {
  aiFeatureLabels,
  formatUsd,
  type AiCostFeatureRow,
  type AiCostSummary,
  type AiFeature,
  type AiFunding,
  type AiPriceTable,
} from '../shared/ai-cost';
import { api, json } from './api';
import { ActionWithTip, Alert, Spinner } from './ui';
import './AiCostSettings.css';

const CORE_FEATURES: AiFeature[] = ['video_script', 'company_image', 'video', 'qualification'];
const payerLabels: Record<AiFunding, string> = {
  workspace: 'Innovista',
  project: 'Client key',
  agy: 'agy subscription',
};

interface PriceRowDraft {
  model: string;
  in_per_m: string;
  out_per_m: string;
}

function currentMonthUtc(): string {
  return new Date().toISOString().slice(0, 7);
}

function tableToRows(prices: AiPriceTable): PriceRowDraft[] {
  return Object.entries(prices)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([model, entry]) => ({
      model,
      in_per_m: String(entry.in_per_m),
      out_per_m: String(entry.out_per_m),
    }));
}

function formatTokens(input: number, output: number): string {
  if (input === 0 && output === 0) return '—';
  return `${input.toLocaleString('en-US')} in / ${output.toLocaleString('en-US')} out`;
}

/**
 * Settings -> Data & AI (Manager only): monthly AI cost by feature and project, plus the
 * model price table. Blank prices stay unpriced ("Not priced"), never $0.00.
 */
export function AiCostSettings({
  notify,
  onPricesSaved,
}: {
  notify: (message: string) => void;
  onPricesSaved?: () => void;
}) {
  const [month, setMonth] = useState<string>(currentMonthUtc);
  const [summary, setSummary] = useState<AiCostSummary | null>(null);
  const [rows, setRows] = useState<PriceRowDraft[]>([]);
  const [builtIn, setBuiltIn] = useState<PriceRowDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function loadSummary(targetMonth: string) {
    const data = await api<AiCostSummary>('/settings/ai-cost?month=' + encodeURIComponent(targetMonth));
    setSummary(data);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    Promise.all([
      api<AiCostSummary>('/settings/ai-cost?month=' + encodeURIComponent(month)),
      api<{ prices: AiPriceTable; built_in: AiPriceTable }>('/settings/ai-cost/prices'),
    ])
      .then(([costData, priceData]) => {
        if (cancelled) return;
        setSummary(costData);
        setRows(tableToRows(priceData.prices));
        setBuiltIn(tableToRows(priceData.built_in));
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [month]);

  function addModelRow(modelName = '') {
    setRows((current) => [...current, { model: modelName, in_per_m: '', out_per_m: '' }]);
  }

  function updateRow(index: number, patch: Partial<PriceRowDraft>) {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function removeRow(index: number) {
    setRows((current) => current.filter((_, i) => i !== index));
  }

  async function savePrices(event: FormEvent) {
    event.preventDefault();
    setError('');
    const next: AiPriceTable = {};
    for (const row of rows) {
      const model = row.model.trim();
      const inStr = row.in_per_m.trim();
      const outStr = row.out_per_m.trim();
      if (!model && !inStr && !outStr) continue;
      if (!model) {
        setError('Enter a model name for each priced row.');
        return;
      }
      if (!inStr && !outStr) continue;
      if (!inStr || !outStr) {
        setError(`Enter both input and output prices for ${model}, or leave both blank.`);
        return;
      }
      const inVal = Number(inStr);
      const outVal = Number(outStr);
      if (!Number.isFinite(inVal) || inVal < 0 || !Number.isFinite(outVal) || outVal < 0) {
        setError(`Prices for ${model} must be non-negative numbers.`);
        return;
      }
      if (Object.prototype.hasOwnProperty.call(next, model)) {
        setError(`Model "${model}" is listed more than once.`);
        return;
      }
      next[model] = { in_per_m: inVal, out_per_m: outVal };
    }

    setSaving(true);
    try {
      const saved = await api<{ prices: AiPriceTable }>('/settings/ai-cost/prices', {
        method: 'PUT',
        body: json({ prices: next }),
      });
      setRows(tableToRows(saved.prices));
      await loadSummary(month);
      notify('AI model prices saved.');
      onPricesSaved?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const featureRows: AiCostFeatureRow[] = (() => {
    const ordered: AiCostFeatureRow[] = [];
    for (const feature of CORE_FEATURES) {
      const matches = summary?.by_feature.filter((row) => row.feature === feature) ?? [];
      if (matches.length) ordered.push(...matches);
      else {
        ordered.push({
          feature,
          funding: 'workspace',
          events: 0,
          units: 0,
          input_tokens: 0,
          output_tokens: 0,
          cost_usd: null,
        });
      }
    }
    for (const row of summary?.by_feature ?? []) {
      if (!CORE_FEATURES.includes(row.feature)) ordered.push(row);
    }
    return ordered;
  })();

  const existingModels = new Set(rows.map((row) => row.model.trim()).filter(Boolean));
  const defaults = builtIn.filter((row) => !existingModels.has(row.model));
  const unseenModels = (summary?.models_seen ?? []).filter(
    (model) => !existingModels.has(model) && !defaults.some((row) => row.model === model),
  );

  return (
    <section className="panel" aria-labelledby="ai-cost-heading">
      <div className="section-title">
        <h2 id="ai-cost-heading">
          <Coins size={19} />
          AI cost
        </h2>
        <label className="ai-cost-month">
          <span>Month</span>
          <input
            type="month"
            aria-label="AI cost month"
            value={month}
            onChange={(e) => {
              if (e.target.value) setMonth(e.target.value);
            }}
          />
        </label>
      </div>
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading…" />
      ) : (
        <>
          <div className="table-scroll">
            <table className="ai-cost-table">
              <thead>
                <tr>
                  <th>Feature</th>
                  <th>Payer</th>
                  <th className="num">Count</th>
                  <th className="num">Tokens</th>
                  <th className="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                {featureRows.map((row) => (
                  <tr key={`${row.feature}:${row.funding}`}>
                    <td>{aiFeatureLabels[row.feature] ?? row.feature}</td>
                    <td>{row.events ? payerLabels[row.funding] : '—'}</td>
                    <td className="num">{row.units.toLocaleString('en-US')}</td>
                    <td className="num">{formatTokens(row.input_tokens, row.output_tokens)}</td>
                    <td className="num">
                      {row.cost_usd !== null ? formatUsd(row.cost_usd) : 'Not priced'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {summary && summary.by_project.length > 0 && (
            <>
              <h3 className="ai-cost-subhead">By project</h3>
              <div className="table-scroll">
                <table className="ai-cost-table">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Payer</th>
                      <th className="num">Count</th>
                      <th className="num">Tokens</th>
                      <th className="num">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.by_project.map((row) => (
                      <tr key={`${row.project_id}:${row.funding}`}>
                        <td><ProjectChip id={row.project_id} name={row.project_name} /></td>
                        <td>{payerLabels[row.funding]}</td>
                        <td className="num">{row.units.toLocaleString('en-US')}</td>
                        <td className="num">{formatTokens(row.input_tokens, row.output_tokens)}</td>
                        <td className="num">
                          {row.cost_usd !== null ? formatUsd(row.cost_usd) : 'Not priced'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div className="ai-cost-prices">
            <h3 className="ai-cost-subhead">Model prices</h3>
            <p className="muted">
              Price per million tokens, in US dollars. Leave blank if unknown.
            </p>
            {unseenModels.length > 0 && (
              <div className="ai-cost-seen">
                <span className="muted">Models seen:</span>
                {unseenModels.map((model) => (
                  <button
                    key={model}
                    type="button"
                    className="text-button"
                    onClick={() => addModelRow(model)}
                  >
                    + {model}
                  </button>
                ))}
              </div>
            )}
            <form className="form-stack" onSubmit={savePrices}>
              {defaults.map((row) => (
                <div className="ai-cost-price-row" key={row.model}>
                  <span>{row.model} (built-in)</span>
                  <span>Input ${row.in_per_m}</span>
                  <span>Output ${row.out_per_m}</span>
                  <button
                    type="button"
                    className="text-button"
                    disabled={saving || rows.length >= 50}
                    onClick={() => setRows((current) => [...current, row])}
                  >
                    Override
                  </button>
                </div>
              ))}
              {rows.map((row, index) => (
                <div className="ai-cost-price-row" key={index}>
                  <label>
                    Model
                    <input
                      type="text"
                      maxLength={120}
                      placeholder="gemini-2.5-flash"
                      disabled={saving}
                      value={row.model}
                      onChange={(e) => updateRow(index, { model: e.target.value })}
                    />
                  </label>
                  <label>
                    Input ($ / 1M)
                    <input
                      type="number"
                      min={0}
                      step="any"
                      placeholder="Blank"
                      disabled={saving}
                      value={row.in_per_m}
                      onChange={(e) => updateRow(index, { in_per_m: e.target.value })}
                    />
                  </label>
                  <label>
                    Output ($ / 1M)
                    <input
                      type="number"
                      min={0}
                      step="any"
                      placeholder="Blank"
                      disabled={saving}
                      value={row.out_per_m}
                      onChange={(e) => updateRow(index, { out_per_m: e.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    className="text-button danger"
                    disabled={saving}
                    aria-label="Remove model price"
                    onClick={() => removeRow(index)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
              <div className="form-actions">
                <ActionWithTip id="settings.ai_cost_save">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={saving || rows.length >= 50}
                    onClick={() => addModelRow()}
                  >
                    <Plus size={15} />
                    Add model
                  </button>
                </ActionWithTip>
                <ActionWithTip id="settings.ai_cost_save">
                  <button type="submit" className="button primary" disabled={saving}>
                    {saving ? <Spinner text="Saving…" /> : 'Save prices'}
                  </button>
                </ActionWithTip>
              </div>
            </form>
          </div>
        </>
      )}
    </section>
  );
}
