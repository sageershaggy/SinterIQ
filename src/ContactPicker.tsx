import { useEffect, useState } from 'react';
import { rankedContacts, seniority } from '../shared/contact-rank';
import type { LeadContact } from '../shared/research';
import type { CampaignOption, ContactCampaigns } from '../shared/email';
import { api } from './api';
import { InfoTip } from './ui/InfoTip';

type Recipient = Pick<LeadContact, 'id' | 'email'>;

/** The primary address may be missing, suppressed or in a different sequence. */
export function useContactCampaigns(base: string, people: Recipient[], defaults: CampaignOption[]) {
  const [options, setOptions] = useState<CampaignOption[] | null>(null);
  useEffect(() => {
    setOptions(null);
    if (!people.length) return;
    let active = true;
    Promise.all(people.map((c) => api<ContactCampaigns>(base + '/contacts/' + c.id + '/campaigns')))
      .then((results) => {
        if (active)
          setOptions(
            results[0].campaigns.map((campaign) => ({
              ...campaign,
              blocked:
                results
                  .map((r) => r.campaigns.find((c) => c.id === campaign.id)?.blocked)
                  .find(Boolean) || '',
            })),
          );
      })
      .catch(() => {
        if (active) setOptions([]);
      });
    return () => {
      active = false;
    };
  }, [base, people]);
  if (!people.length) return defaults;
  return defaults.map(
    (c) =>
      options?.find((item) => item.id === c.id) ?? {
        ...c,
        blocked: options ? 'Could not check the selected contacts.' : 'Checking selected contacts…',
      },
  );
}

export function ContactPicker({
  base,
  contacts,
  selected,
  onChange,
  disabled,
}: {
  base: string;
  contacts?: LeadContact[];
  selected: Recipient[];
  onChange: (contacts: LeadContact[]) => void;
  disabled?: boolean;
}) {
  const [loaded, setLoaded] = useState<LeadContact[]>([]);
  useEffect(() => {
    if (contacts) return;
    let active = true;
    api<LeadContact[]>(base + '/contacts')
      .then((rows) => {
        if (active) setLoaded(rows);
      })
      .catch(() => {
        if (active) setLoaded([]);
      });
    return () => {
      active = false;
    };
  }, [base, contacts]);
  const people = rankedContacts(contacts ?? loaded);
  if (!people.length) return null;
  if (people.length === 1 && !selected.length) {
    const person = people[0];
    return (
      <label>
        Company contacts <InfoTip id="company.email_contacts" />
        <select
          value=""
          disabled={disabled}
          onChange={(event) => {
            if (Number(event.target.value) === person.id) onChange([person]);
          }}
        >
          <option value="" disabled>
            Choose a contact
          </option>
          <option value={person.id}>
            {person.name} · {person.email.trim()}
          </option>
        </select>
        <small>{seniority(person).reason}</small>
      </label>
    );
  }
  return (
    <fieldset className="form-stack" disabled={disabled}>
      <legend>
        Company contacts &middot; {selected.length}/3 <InfoTip id="company.email_contacts" />
      </legend>
      {people.map((person) => {
        const checked = selected.some((c) => c.id === person.id);
        const duplicate = selected.some(
          (c) => c.email.trim().toLowerCase() === person.email.trim().toLowerCase(),
        );
        return (
          <label key={person.id} className="checkbox-label">
            <input
              type="checkbox"
              checked={checked}
              disabled={!checked && (selected.length >= 3 || duplicate)}
              onChange={() =>
                onChange(
                  people.filter((c) =>
                    c.id === person.id ? !checked : selected.some((s) => s.id === c.id),
                  ),
                )
              }
            />
            <span>
              {person.name} &middot; {seniority(person).reason}
              <br />
              <small>{person.email}</small>
            </span>
          </label>
        );
      })}
      <small>
        Most senior first. Select up to 3 people for separate emails, two working hours apart.
      </small>
    </fieldset>
  );
}
