import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import { Opportunities } from './Opportunities';
import type { DealList } from '../server/opportunities';
import { Pencil } from 'lucide-react';
import {
  dealConfidences,
  dealConfidenceLabels,
  type LeadDealFields,
  type DealTrackedField,
} from '../shared/deal-fields';
import type { RevenueTargetsResponse } from '../shared/revenue';
import type { User, Lead } from '../shared/types';
import { ActionWithTip, Alert, ListLoadError, RelatedList } from './ui';
import { api, json, ApiError } from './api';

const names: Record<DealTrackedField, string> = {
  expected_value: 'Expected value per month',
  expected_currency: 'Currency',
  expected_close_date: 'Close date',
  confidence: 'Confidence',
  sales_next_step: 'Next step',
};
export function DealFields({
  data,
  currencies,
  editDeal,
  editStep,
  onSave,
  onReload,
}: {
  data: LeadDealFields;
  currencies: string[];
  editDeal: boolean;
  editStep: boolean;
  onSave: (patch: Partial<LeadDealFields>) => Promise<void>;
  onReload?: () => void;
}) {
  const [editing, setEditing] = useState<DealTrackedField>(),
    [value, setValue] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [conflict, setConflict] = useState(false);
  const [stamp, setStamp] = useState<string | null>(null);
  return (
    <section className="crm-panel">
      <h2>{data.has_handoff ? 'Deal' : 'Sales'}</h2>
      <div className="deal-grid">
        {(Object.keys(names) as DealTrackedField[]).map((key) => {
          const step = key === 'sales_next_step';
          if (!data.has_handoff && !step) return null;
          const editable = step ? editStep : editDeal;
          const raw = data[key] ?? (key === 'expected_currency' ? currencies[0] : '');
          const title = names[key];
          return (
            <div key={key}>
              <small>{title}</small>
              {editing === key && editable ? (
                <form
                  className="crm-form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    setError('');
                    try {
                      await onSave({
                        [key]: value ? (key === 'expected_value' ? Number(value) : value) : null,
                        updated_at: stamp,
                      });
                      setEditing(undefined);
                    } catch (e) {
                      const is409 = e instanceof ApiError && e.status === 409;
                      const message = (e as Error).message || '';
                      const isConflict =
                        is409 && (!message || /someone else|refresh|reload|changed/i.test(message));
                      setConflict(isConflict);
                      setError(
                        message ||
                          (isConflict
                            ? 'Changed by someone else. Reload before editing again.'
                            : 'Could not save.'),
                      );
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {key === 'confidence' || key === 'expected_currency' ? (
                    <select
                      aria-label={title}
                      autoFocus
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                    >
                      {key === 'confidence' ? (
                        <>
                          <option value="">No confidence</option>
                          {dealConfidences.map((c) => (
                            <option key={c} value={c}>
                              {dealConfidenceLabels[c]}
                            </option>
                          ))}
                        </>
                      ) : (
                        currencies.map((c) => <option key={c}>{c}</option>)
                      )}
                    </select>
                  ) : (
                    <input
                      aria-label={title}
                      type={step ? 'text' : key === 'expected_value' ? 'number' : 'date'}
                      min={key === 'expected_value' ? 0 : undefined}
                      max={key === 'expected_value' ? 10000000 : undefined}
                      maxLength={200}
                      autoFocus
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                    />
                  )}
                  {error && <Alert>{error}</Alert>}
                  <div className="crm-line">
                    {conflict ? (
                      <TipButton
                        tip="Fetch the latest saved deal details."
                        type="button"
                        className="button secondary small"
                        onClick={() => {
                          setEditing(undefined);
                          onReload?.();
                        }}
                      >
                        Reload
                      </TipButton>
                    ) : (
                      <ActionWithTip id="company.deal_save">
                        <button disabled={busy} className="button primary small">
                          Save
                        </button>
                      </ActionWithTip>
                    )}
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={() => setEditing(undefined)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <div className="crm-line">
                  <strong>
                    {key === 'confidence' && data.confidence
                      ? dealConfidenceLabels[data.confidence]
                      : raw === ''
                        ? 'Not set'
                        : raw.toLocaleString()}
                  </strong>
                  {editable && (
                    <button
                      aria-label={'Edit ' + title.toLowerCase()}
                      className="icon-button"
                      disabled={busy}
                      onClick={() => {
                        setEditing(key);
                        setValue(String(raw));
                        setStamp(data.updated_at);
                        setConflict(false);
                        setError('');
                      }}
                    >
                      <Pencil size={14} />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function DealCard({
  lead,
  user,
  base,
  refresh,
  readOnly,
  onChanged,
}: {
  lead: Lead;
  user: User;
  base: string;
  refresh: number;
  readOnly: boolean;
  onChanged: () => void;
}) {
  const [rawData, set] = useState<DealList>(),
    [loadedUrl, setLoadedUrl] = useState(''),
    [codes, setCodes] = useState<string[]>([]),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  const url = base + '/deal-fields';
  const data = loadedUrl === url ? rawData : undefined;
  useEffect(() => {
    let live = true;
    Promise.all([
      api<DealList>(url),
      api<RevenueTargetsResponse>('/projects/' + lead.project_id + '/scorecard/revenue-targets'),
    ])
      .then(([d, t]) => {
        if (live) {
          setCodes(t.currencies);
          set(d);
          setLoadedUrl(url);
          setError('');
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [url, lead.project_id, refresh, retry]);
  if (!data)
    return (
      <RelatedList
        title="Deals"
        head={null}
        rows={[]}
        loading={!error}
        loadError={error || undefined}
        onRetry={
          error
            ? () => {
                setError('');
                setRetry((n) => n + 1);
              }
            : undefined
        }
        onAll={() => {}}
      />
    );
  const first = data.opportunities[0];
  const owner = first ? first.owner_id : data.owner_id;
  const canEdit =
    !readOnly && (user.role === 'admin' || (user.role === 'sales' && owner === user.id));
  const save = async (patch: object) => {
    set(await api<DealList>(url, { method: 'PATCH', body: json(patch) }));
    setLoadedUrl(url);
    onChanged();
  };
  return (
    <>
      {error && (
        <ListLoadError
          what="deals"
          error={error}
          onRetry={() => {
            setError('');
            setRetry((n) => n + 1);
          }}
        />
      )}
      <DealFields
        key={first?.id}
        data={data.opportunities.length > 1 ? { ...data, has_handoff: false } : data}
        currencies={codes}
        editDeal={canEdit && (!first || first.stage === 'OPEN')}
        editStep={!readOnly && (canEdit || user.id === lead.assigned_to)}
        onReload={onChanged}
        onSave={save}
      />
      <Opportunities
        data={data}
        user={user}
        readOnly={readOnly}
        currencies={codes}
        save={save}
        reload={onChanged}
      />
    </>
  );
}
