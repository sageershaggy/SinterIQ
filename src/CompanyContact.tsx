import { companyContactFields, companyContactLabels } from '../shared/company-contact';
import type { Lead } from '../shared/types';

const statusLabel = {
  FINDING: 'Finding contact',
  NOT_FOUND: 'Not found',
  NEEDS_AI: 'Needs AI',
};

export function CompanyContactPanel({ lead, onEdit }: { lead: Lead; onEdit?: () => void }) {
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
                ? 'On file'
                : (!lead.contact_locked && lead[field]) || 'Not recorded'}
            </dd>
          </div>
        ))}
        {lead.contact_status && (
          <div>
            <dt>Contact search</dt>
            <dd>{statusLabel[lead.contact_status]}</dd>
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
                  ? companyContactLabels[field] + ' on file'
                  : undefined
              }
            />
          </label>
        ))}
      </div>
      {lead?.contact_locked && (
        <small>Leave a hidden field empty to keep it, or enter a replacement.</small>
      )}
    </fieldset>
  );
}
