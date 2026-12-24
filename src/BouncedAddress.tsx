import type { BounceNotice, NextAddress } from '../shared/email';
import { date } from './api';
import { leadLink } from './navigation';
import { ActionWithTip, Alert } from './ui';

/** Says that an address bounced and offers the company's other saved ones. It only fills in To. */
export function BouncedAddress({
  bounce,
  options,
  projectId,
  leadId,
  reply,
  disabled,
  disabledReason,
  onChoose,
}: {
  bounce: BounceNotice;
  options: NextAddress[];
  projectId: number;
  leadId: number;
  /** A reply goes to the person who wrote, so no other address is offered. */
  reply?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onChoose: (address: NextAddress) => void;
}) {
  return (
    <div>
      <Alert>
        Email to {bounce.recipient} bounced on {date(bounce.created_at)}, so it cannot be emailed
        again.
        {!reply && options.length > 0 && (
          <> Choose another saved address, then check that the greeting still fits.</>
        )}
        {!reply && !options.length && (
          <>
            {' '}
            No other saved address for this company can be emailed.{' '}
            <a className="text-button" href={leadLink(projectId, leadId, 'profile')}>
              Open the company profile
            </a>{' '}
            to add a contact, or choose Research missing details in its actions menu to look for
            one.
          </>
        )}
      </Alert>
      {!reply && options.length > 0 && (
        <ul className="compose-next-addresses" aria-label="Other saved addresses">
          {options.map((option) => (
            <li key={option.email.toLowerCase()}>
              <span>
                <strong>{option.name}</strong> &middot; {option.email}
                <br />
                <small>{option.source_label}</small>
              </span>
              <ActionWithTip id="company.email_next_address">
                <button
                  type="button"
                  className="button secondary small"
                  disabled={disabled}
                  title={disabled ? disabledReason : undefined}
                  aria-label={'Use this address: ' + option.email}
                  onClick={() => onChoose(option)}
                >
                  Use this address
                </button>
              </ActionWithTip>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
