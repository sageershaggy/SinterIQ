import { companyContactFields, companyContactLabels } from '../shared/company-contact';
import type { FieldChange, TrackedField } from '../shared/field-history';
import type { WebsiteEmail } from '../shared/research';
import type { Lead } from '../shared/types';
import { ExternalLink } from './ui';

const statusLabel = {
  FINDING: 'Finding contact',
  NOT_FOUND: 'Not found',
  NEEDS_AI: 'Needs AI',
};

export function ContactSearchStatus({ lead }: { lead: Lead }) {
  return (
    <>
      {lead.contact_status && statusLabel[lead.contact_status]}
      {lead.contact_reason && ' \u00b7 ' + lead.contact_reason}
    </>
  );
}

export function ContactSource({
  history,
  field,
}: {
  history?: FieldChange[];
  field: TrackedField;
}) {
  const latest = history?.find((change) => change.field === field);
  if (latest?.origin !== 'website') return null;
  return (
    <small className="muted">
      Contact found on the website{latest.source_url && ': ' + latest.source_url}
    </small>
  );
}

export function CompanyContactPanel({
  lead,
  history,
  websiteEmails = [],
  onEdit,
}: {
  lead: Lead;
  history?: FieldChange[];
  websiteEmails?: WebsiteEmail[];
  onEdit?: () => void;
}) {
  return (
    <section className="company-card" aria-label="Company contact details">
      <div className="section-title">
        <h3>Company contact details</h3>
        {onEdit && (
          <button type="button" className="text-button" onClick={onEdit}>
            Edit details
          </button>
        )}
      </div>
      <dl className="company-contact-details">
        {companyContactFields.map((field) => (
          <div key={field}>
            <dt>{companyContactLabels[field]}</dt>
            <dd>
              {lead.contact_locked && lead[`has_${field}`]
                ? 'Saved · hidden until qualified'
                : (!lead.contact_locked && lead[field]) || 'Not recorded'}
              {(lead[field] || lead[`has_${field}`]) && (
                <ContactSource history={history} field={field} />
              )}
            </dd>
          </div>
        ))}
        {!lead.contact_locked && websiteEmails.length > 0 && (
          <div className="website-emails">
            <dt>Website addresses</dt>
            <dd>
              <ul>
                {websiteEmails.map((item) => (
                  <li key={item.email}>
                    {item.email}
                    {!item.own_domain && <small className="muted">On another domain</small>}
                    {!item.for_sales && <small className="muted">Not used for sales</small>}
                    {item.source_url && <ExternalLink url={item.source_url}>Page</ExternalLink>}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
        {lead.contact_status && (
          <div>
            <dt>Contact search</dt>
            <dd>
              <ContactSearchStatus lead={lead} />
            </dd>
          </div>
        )}
      </dl>
    </section>
  );
}

export function CompanyContactInputs({ lead }: { lead?: Lead }) {
  return (
    <fieldset className="form-fieldset">
      <legend>Company contact details</legend>
      <div className="form-grid">
        {(
          [
            ['company_email', 'email', 200],
            ['company_phone', 'tel', 40],
            ['company_linkedin', 'url', 2000],
            ['address', 'text', 300],
          ] as const
        ).map(([field, type, maxLength]) => (
          <label key={field}>
            {companyContactLabels[field]}
            <input
              name={field}
              type={type}
              maxLength={maxLength}
              defaultValue={lead?.contact_locked ? '' : lead?.[field]}
              placeholder={
                lead?.contact_locked && lead[`has_${field}`]
                  ? 'Saved · hidden until qualified'
                  : undefined
              }
            />
          </label>
        ))}
      </div>
      {lead?.contact_locked && (
        <small>
          Saved details stay hidden until the company qualifies. Leave a hidden field empty to keep
          it, or enter a replacement.
        </small>
      )}
    </fieldset>
  );
}

/** What an edit form opened with, so a blank nobody touched keeps what the website filled meanwhile. */
export const shownDetails = (lead: Lead) => ({
  contacts_visible: !lead.contact_locked,
  ...(lead.contact_locked ? {} : { contact_email: lead.contact_email, contact_phone: lead.contact_phone }),
  ...Object.fromEntries(
    companyContactFields.map((field) => [
      field,
      // A hidden one is not blank.
      lead.contact_locked && lead[`has_${field}`] ? null : (lead[field] ?? ''),
    ]),
  ),
});
