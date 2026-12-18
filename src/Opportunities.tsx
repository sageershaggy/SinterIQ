import { TipButton } from './ui/InfoTip';
import { useState } from 'react';
import type { DealList, Opportunity } from '../server/opportunities';
import { dealConfidences, dealConfidenceLabels } from '../shared/deal-fields';
import { LOST_REASON_OPTIONS, WON_REASON_OPTIONS } from '../shared/sales';
import type { User } from '../shared/types';
import { ActionWithTip, Alert, Badge, DataTable, FormField, Modal, RelatedList } from './ui';

type Props = {
  data: DealList;
  user: User;
  readOnly: boolean;
  currencies: string[];
  save: (change: object) => Promise<void>;
  reload: () => void;
};
function money(row: Opportunity) {
  const value = row.stage === 'OPEN' ? row.expected_value : row.monthly_value;
  const code = row.stage === 'OPEN' ? row.expected_currency : row.currency;
  return value == null ? '—' : (code ?? '') + ' ' + value.toLocaleString();
}
const stageLabels = { OPEN: 'Open', WON: 'Won', LOST: 'Lost' };
export const historyFieldLabels: Record<string, string> = {
  expected_value: 'Expected value per month',
  expected_currency: 'Currency',
  expected_close_date: 'Expected close date',
  confidence: 'Confidence',
  sales_next_step: 'Next step',
  name: 'Deal name',
  owner_id: 'Sales owner',
  stage: 'Stage',
};
export function formatHistoryValue(field: string, value: string | null | undefined): string {
  if (!value) return '—';
  if (field === 'confidence' && value in dealConfidenceLabels) {
    return dealConfidenceLabels[value as keyof typeof dealConfidenceLabels];
  }
  if (field === 'stage' && value in stageLabels) {
    return stageLabels[value as keyof typeof stageLabels];
  }
  return value;
}
export function Opportunities({ data, user, readOnly, currencies, save, reload }: Props) {
  const [all, showAll] = useState(false);
  const [selected, select] = useState<Opportunity | 'new'>();
  const [closing, close] = useState<'WON' | 'LOST'>();
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState('');
  function open(deal?: Opportunity | 'new') {
    if (busy) return;
    if (deal === 'new') setRequestId(crypto.randomUUID());
    setDirty(false);
    select(deal);
    close(undefined);
    setError('');
  }
  const row = selected === 'new' ? undefined : selected;
  const owns = (id: number | null) =>
    !readOnly && (user.role === 'admin' || (user.role === 'sales' && user.id === id));
  const canCreate = data.has_handoff && owns(data.owner_id);
  const editable = row ? owns(row.owner_id) && row.stage === 'OPEN' : canCreate;
  const head = (
    <>
      <th>Deal</th>
      <th>Stage</th>
      <th>Monthly value</th>
      <th>Close date</th>
      <th>Owner</th>
    </>
  );
  const rows = data.opportunities.map((deal) => (
    <tr key={deal.id}>
      <td>
        <TipButton tip="View the details of this deal." type="button" className="text-button" onClick={() => open(deal)}>
          {deal.name}
        </TipButton>
      </td>
      <td data-label="Stage">
        <Badge
          tone={deal.stage === 'WON' ? 'positive' : deal.stage === 'LOST' ? 'negative' : 'neutral'}
        >
          {stageLabels[deal.stage]}
        </Badge>
      </td>
      <td data-label="Monthly value">{money(deal)}</td>
      <td data-label="Close date">
        {deal.closed_at?.slice(0, 10) ?? deal.expected_close_date ?? '—'}
      </td>
      <td data-label="Owner">{deal.owner_name ?? 'Unassigned'}</td>
    </tr>
  ));
  const history = data.history.filter(
    (change) => 'deal_id' in change && change.deal_id === row?.id,
  );
  const token = row ? { deal_id: row.id, updated_at: row.updated_at } : {};
  const newButton = canCreate && (
    <ActionWithTip id="company.deal_new">
      <button type="button" className="button secondary small" onClick={() => open('new')}>
        New deal
      </button>
    </ActionWithTip>
  );
  return (
    <>
      <RelatedList title="Deals" head={head} rows={rows} onAll={() => showAll(true)} />
      <div className="crm-line">
        {newButton}
        {!rows.length && (
          <small>
            {data.has_handoff ? 'No deals yet.' : 'Give this company to Sales to add a deal.'}
          </small>
        )}
      </div>
      {all && !selected && (
        <Modal title={'Deals (' + rows.length + ')'} wide onClose={() => showAll(false)}>
          {newButton}
          <DataTable label="All deals" head={head}>
            {rows}
          </DataTable>
        </Modal>
      )}
      {selected && (
        <Modal
          title={
            closing ? 'Close as ' + stageLabels[closing].toLowerCase() : (row?.name ?? 'New deal')
          }
          onClose={() => open()}
        >
          <form
            className="crm-form"
            onChange={() => {
              if (!closing) setDirty(true);
            }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!editable || busy) return;
              const values = new FormData(e.currentTarget);
              const value = (key: string) => String(values.get(key) ?? '').trim();
              const change = closing
                ? {
                    ...token,
                    action: 'close',
                    outcome: closing,
                    reason_code: value('reason'),
                    competitor_name: value('competitor'),
                  }
                : {
                    ...token,
                    action: row ? 'edit' : 'create',
                    ...(!row ? { request_id: requestId } : {}),
                    name: value('name'),
                    expected_value: value('amount') ? Number(value('amount')) : null,
                    expected_currency: value('currency'),
                    expected_close_date: value('date') || null,
                    confidence: value('confidence') || null,
                    sales_next_step: value('step'),
                    ...(user.role === 'admin' ? { owner_id: Number(value('owner')) || null } : {}),
                  };
              setBusy(true);
              setError('');
              try {
                await save(change);
                select(undefined);
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {closing ? (
              <>
                <p>
                  {row?.name} · {row && money(row)} per month
                </p>
                <FormField label="Reason">
                  <select name="reason" required defaultValue="">
                    <option value="">Choose a reason</option>
                    {(closing === 'WON' ? WON_REASON_OPTIONS : LOST_REASON_OPTIONS).map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </FormField>
                <FormField label="Competitor (optional)">
                  <input name="competitor" maxLength={80} />
                </FormField>
              </>
            ) : (
              <>
                {row && (
                  <div className="crm-line">
                    <Badge>{stageLabels[row.stage]}</Badge>
                    {row.closed_at && (
                      <span>
                        Closed {row.closed_at.slice(0, 10)} · {money(row)} per month
                      </span>
                    )}
                    {row.reason_code && <span>{row.reason_code}</span>}
                    {row.lost_reason && <span>{row.lost_reason}</span>}
                    {row.competitor_name && <span>Competitor · {row.competitor_name}</span>}
                  </div>
                )}
                <FormField label="Deal name">
                  <input
                    name="name"
                    required
                    maxLength={120}
                    defaultValue={row?.name}
                    disabled={!editable}
                  />
                </FormField>
                <div className="deal-grid">
                  <FormField label="Expected value per month">
                    <input
                      name="amount"
                      type="number"
                      step="1"
                      min={0}
                      max={10000000}
                      defaultValue={row?.expected_value ?? ''}
                      disabled={!editable}
                    />
                  </FormField>
                  <FormField label="Currency">
                    <select
                      name="currency"
                      disabled={!editable}
                      defaultValue={row?.expected_currency ?? currencies[0]}
                    >
                      {currencies.map((code) => (
                        <option key={code}>{code}</option>
                      ))}
                    </select>
                  </FormField>
                  <FormField
                    label="Expected close date"
                    hint={
                      row?.close_date_pushes
                        ? row.close_date_pushes === 1
                          ? 'Pushed later once'
                          : 'Pushed later ' + row.close_date_pushes + ' times'
                        : undefined
                    }
                  >
                    <input
                      type="date"
                      name="date"
                      defaultValue={row?.expected_close_date ?? ''}
                      disabled={!editable}
                    />
                  </FormField>
                  <FormField label="Confidence">
                    <select
                      name="confidence"
                      disabled={!editable}
                      defaultValue={row?.confidence ?? ''}
                    >
                      <option value="">No confidence</option>
                      {dealConfidences.map((c) => (
                        <option key={c} value={c}>
                          {dealConfidenceLabels[c]}
                        </option>
                      ))}
                    </select>
                  </FormField>
                </div>
                {user.role === 'admin' && editable ? (
                  <FormField label="Sales owner">
                    <select name="owner" defaultValue={(row ? row.owner_id : data.owner_id) ?? ''}>
                      <option value="">Unassigned</option>
                      {data.sales_people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </FormField>
                ) : (
                  <span>Owner · {row ? (row.owner_name ?? 'Unassigned') : user.name}</span>
                )}
                <FormField label="Next step">
                  <input
                    name="step"
                    maxLength={200}
                    defaultValue={row?.sales_next_step}
                    disabled={!editable}
                  />
                </FormField>
                {row && !!history.length && (
                  <details>
                    <summary>Field history</summary>
                    {history.map((c) => (
                      <p key={c.id}>
                        {c.changed_at.slice(0, 10)} · {c.changed_by} ·{' '}
                        {historyFieldLabels[c.field] ?? c.field.replaceAll('_', ' ')} ·{' '}
                        {formatHistoryValue(c.field, c.previous_value)} →{' '}
                        {formatHistoryValue(c.field, c.new_value)}
                      </p>
                    ))}
                  </details>
                )}
              </>
            )}
            {error && (
              <Alert>
                {error}{' '}
                <TipButton
                  tip="Fetch the latest saved deal details."
                  type="button"
                  className="text-button"
                  onClick={() => {
                    open();
                    reload();
                  }}
                >
                  Reload
                </TipButton>
              </Alert>
            )}
            <div className="crm-line">
              {editable && (
                <ActionWithTip
                  id={
                    closing === 'WON'
                      ? 'company.deal_won'
                      : closing === 'LOST'
                        ? 'company.deal_lost'
                        : 'company.deal_save'
                  }
                >
                  <button disabled={busy} className="button primary small">
                    {closing ? 'Confirm ' + stageLabels[closing].toLowerCase() : 'Save deal'}
                  </button>
                </ActionWithTip>
              )}
              {editable && row && dirty && (
                <small>Save your changes before closing the deal.</small>
              )}
              {editable && row && !dirty && !closing && (
                <>
                  <ActionWithTip id="company.deal_won">
                    <button
                      className="button secondary small"
                      type="button"
                      onClick={() => close('WON')}
                      disabled={busy}
                    >
                      Mark won
                    </button>
                  </ActionWithTip>
                  <ActionWithTip id="company.deal_lost">
                    <button
                      type="button"
                      className="button secondary small"
                      onClick={() => close('LOST')}
                      disabled={busy}
                    >
                      Mark lost
                    </button>
                  </ActionWithTip>
                </>
              )}
              <button
                className="text-button"
                type="button"
                disabled={busy}
                onClick={() => (closing ? close(undefined) : open())}
              >
                {editable ? 'Cancel' : 'Done'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
