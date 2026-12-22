import { useEffect, useState } from 'react';
import { rankedContacts, seniority } from '../shared/contact-rank';
import type { LeadContact } from '../shared/research';
import { campaignsForPeople, type CampaignOption, type ContactCampaigns } from '../shared/email';
import { api } from './api';
import { InfoTip } from './ui/InfoTip';

type Recipient = Pick<LeadContact, 'id' | 'email'>;

/** The primary address may be missing, suppressed or in a different sequence. */
export function useContactCampaigns(base: string, people: Recipient[], defaults: CampaignOption[]) {
  const [checked, setChecked] = useState<{
    base: string;
    people: Recipient[];
    results: { id: number; campaigns: CampaignOption[] | null }[];
  }>();
  useEffect(() => {
    if (!people.length) return;
    let active = true;
    Promise.all(
      people.map(async ({ id }) => {
        try {
          const result = await api<ContactCampaigns>(base + '/contacts/' + id + '/campaigns');
          return { id, campaigns: result.campaigns };
        } catch {
          return { id, campaigns: null };
        }
      }),
    ).then((results) => {
      if (active) setChecked({ base, people, results });
    });
    return () => {
      active = false;
    };
  }, [base, people]);
  const current = checked?.base === base && checked.people === people;
  return campaignsForPeople(defaults, people, current ? checked.results : []);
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
