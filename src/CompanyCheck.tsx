import { CircleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { Lead } from '../shared/types';
import { auditReaderFor, familyNames, readerFamily } from '../shared/data-audit';
import { api, json } from './api';
import { Alert } from './ui';
import { ActionWithTip, InfoTip, TipButton } from './ui/InfoTip';

const siteVerdict = {
  own: 'Company’s own website',
  related: 'Related company',
  other: 'Different company',
  hacked: 'Possible hacking',
  parked: 'Parked domain',
  unreadable: 'Unreadable',
  unclear: 'Unclear',
};

export function CompanyCheckNotice({ lead, onOpen }: { lead: Lead; onOpen: () => void }) {
  if (lead.stage !== 'QUALIFIED' || lead.company_check?.checked !== false) return null;
  return (
    <div className="inline-notice" role="status">
      <CircleAlert size={18} />
      <span>Check the company before sending</span>
      <TipButton
        tip="Go to the company check in Profile to review the website and email addresses."
        type="button"
        className="text-button"
        onClick={onOpen}
      >
        View company check
      </TipButton>
    </div>
  );
}

export function CompanyCheck({
  lead,
  base,
  writable,
  refresh,
}: {
  lead: Lead;
  base: string;
  writable: boolean;
  refresh: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const check = lead.company_check;
  if (!check) return null;
  const evidence = lead.contact_locked ? [] : check.evidence;
  const recipients = lead.contact_locked ? [] : check.recipients;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (key: string) => String(data.get(key) ?? '').trim();
    setBusy(true);
    setError('');
    try {
      await api(base + '/company-check', {
        method: 'POST',
        body: json({
          revision: lead.revision,
          name: lead.name,
          website: lead.website,
          country: lead.country,
          dna_run_id: check.dna_run_id,
          dna_confirmed: data.has('dna'),
          evidence: ['website', 'country'].map((field) => ({
            field,
            url: text(field),
            quote: text(field + '_quote'),
          })),
          recipients: text('emails')
            .split(/[,;\s]+/)
            .filter(Boolean),
          note: text('note'),
        }),
      });
      form.reset();
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="stack">
      <summary>
        {check.checked && check.checked_at
          ? 'Checked on ' +
            new Date(check.checked_at).toLocaleDateString() +
            (check.reason ? ' · ' + check.reason : '')
          : 'Not checked: ' + check.reason}
      </summary>
      {check.checked_at && (
        <p className="muted">
          {check.method === 'reader' ? 'Reader' : check.checked_by || 'Team member'} ·{' '}
          {new Date(check.checked_at).toLocaleString()}
        </p>
      )}
      {!lead.contact_locked && !!check.readings?.length && (
        <section className="stack">
          <div>
            <strong>Reader verdicts</strong>{' '}
            <InfoTip id="companies.audit_readings" label="How reader verdicts work" />
          </div>
          {check.readings.map((reading, index) => {
            const reader = auditReaderFor(reading.model);
            return (
              <div key={reading.model}>
                <strong>
                  Reader {index + 1} · {reader && familyNames[readerFamily[reader]] + ' · '}
                  {reading.model}
                </strong>
                <p>
                  Website · {siteVerdict[reading.site_v]}
                  {reading.site_quote && <> — “{reading.site_quote}”</>}
                </p>
                <p>
                  Office in the saved country · {reading.country_v}
                  {reading.country_quote && <> — “{reading.country_quote}”</>}
                </p>
                {reading.why && <p>{reading.why}</p>}
              </div>
            );
          })}
        </section>
      )}
      {evidence.map((item, index) => (
        <p key={index}>
          <strong>
            {item.field === 'dna'
              ? 'DNA'
              : item.field === 'website'
                ? 'Website'
                : item.field === 'country'
                  ? 'Country'
                  : 'Address'}
          </strong>
          {' · '}
          {new Date(item.date).toLocaleDateString()} · {item.url}
          <br />“{item.quote}”
        </p>
      ))}
      {recipients.length > 0 && <p>Confirmed at this check · {recipients.join(', ')}</p>}
      {writable &&
        !lead.contact_locked &&
        (!lead.website || !lead.country ? (
          <p>Save the website and country first.</p>
        ) : (
          <form className="stack" onSubmit={save}>
            <strong>Check {lead.name}</strong>
            <label>
              Page that names the company
              <input name="website" type="url" required defaultValue={lead.website} />
            </label>
            <label>
              Company quote
              <input
                name="website_quote"
                required
                maxLength={1200}
                placeholder="Copy a sentence from that page that names the company"
              />
            </label>
            <label>
              Page that shows the company is based in {lead.country}
              <input name="country" type="url" required defaultValue={lead.website} />
            </label>
            <label>
              Country quote
              <input
                name="country_quote"
                required
                maxLength={1200}
                placeholder={'Copy a sentence from that page that shows the office in ' + lead.country}
              />
            </label>
            <label>
              Email addresses you confirmed, separated by commas
              <input name="emails" required />
            </label>
            <label>
              How did you confirm these addresses?
              <input name="note" required maxLength={1000} />
            </label>
            {check.dna_run_id != null && (
              <label className="checkbox-label">
                <input type="checkbox" name="dna" required /> I checked the latest DNA against the
                website
              </label>
            )}
            {error && <Alert>{error}</Alert>}
            <ActionWithTip id="companies.record_check">
              <button type="submit" className="button secondary small" disabled={busy}>
                Record company check
              </button>
            </ActionWithTip>
          </form>
        ))}
    </details>
  );
}
