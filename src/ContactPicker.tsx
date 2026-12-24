import { useEffect, useRef, useState } from 'react';
import { defaultRecipients, rankedContacts, seniority } from '../shared/contact-rank';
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
    results: {
      id: number;
      campaigns: CampaignOption[] | null;
      contact?: ContactCampaigns['contact'];
    }[];
  }>();
  useEffect(() => {
    if (!people.length) return;
    let active = true;
    Promise.all(
      people.map(async ({ id }) => {
        try {
          const result = await api<ContactCampaigns>(base + '/contacts/' + id + '/campaigns');
          return { id, campaigns: result.campaigns, contact: result.contact };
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
  const results = current ? checked.results : [];
  const combined = campaignsForPeople(defaults, people, results);
  if (!people.length || !results.length) return combined;
  return combined.map((campaign) => {
    if (!campaign.blocked || campaign.blocked.startsWith('Checking ')) return campaign;
    const blockedContacts = people.flatMap((person) => {
      const entry = results.find((r) => r.id === person.id);
      const item = entry?.campaigns?.find((c) => c.id === campaign.id);
      if (!entry?.campaigns || item?.blocked) {
        const name = entry?.contact?.name?.trim() || '';
        const email = entry?.contact?.email?.trim() || person.email.trim();
        return [name && email ? `${name} (${email})` : email || name];
      }
      return [];
    });
    if (
      blockedContacts.length === 1 &&
      blockedContacts[0] &&
      (people.length > 1 || /^This (?:contact|person)\b/i.test(campaign.blocked))
    ) {
      return { ...campaign, blocked_recipient: blockedContacts[0] };
    }
    return campaign;
  });
}

export function ContactPicker({
  base,
  contacts,
  selected,
  onChange,
  disabled,
  preselect = false,
  first,
}: {
  base: string;
  contacts?: LeadContact[];
  selected: Recipient[];
  onChange: (contacts: LeadContact[]) => void;
  disabled?: boolean;
  /** Tick everyone (up to 3) once the contacts are known. The team then only unticks. */
  preselect?: boolean;
  /** The company's main contact. They stay the first recipient. */
  first?: string;
}) {
  const ticked = useRef(false);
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
  useEffect(() => {
    if (!preselect || disabled || ticked.current || !people.length) return;
    ticked.current = true;
    const everyone = defaultRecipients(contacts ?? loaded, first);
    if (!selected.length && everyone.length) onChange(everyone);
  });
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
        <small>
          {seniority(person).reason}
          {person.outreach?.note && ' · ' + person.outreach.note}
        </small>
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
              <small>
                {person.email}
                {person.outreach?.note && ' · ' + person.outreach.note}
              </small>
            </span>
          </label>
        );
      })}
      <small>
        Most senior first. Untick anyone who should not get it. Up to 3 people get separate emails,
        two working hours apart.
      </small>
    </fieldset>
  );
}
