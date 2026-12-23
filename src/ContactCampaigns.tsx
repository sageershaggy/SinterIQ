import { defaultRecipients } from '../shared/contact-rank';
import { ContactPicker, useContactCampaigns } from './ContactPicker';
import { TipButton } from './ui/InfoTip';
import { isNonEmailStep, stepChannelLabels } from '../shared/funnels';
import { useState } from 'react';
import { CalendarClock, CircleCheck, GitBranch, MailCheck, X } from 'lucide-react';
import type { Lead } from '../shared/types';
import type { LeadContact } from '../shared/research';
import type { ContactCampaigns as Offer, ContactEnrolled } from '../shared/email';
import { api, json, label } from './api';
import { GateLock, isGateMessage, isLeadLocked, lockMessageFor } from './GateLock';
import { Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './ContactCampaigns.css';

/**
 * Light callout shown when the lead's primary contact_email is blank while researched contacts
 * already have verified emails ready to enroll in campaigns.
 */
export function ResearchedContactsPrompt({
  lead,
  contacts,
}: {
  lead: Lead;
  contacts: LeadContact[];
}) {
  if (isLeadLocked(lead)) return null;
  if (lead.contact_email?.trim()) return null;
  const readyCount = contacts.filter((c) => Boolean(c.email?.trim())).length;
  if (!readyCount) return null;
  return (
    <div className="researched-contacts-callout" role="status">
      <MailCheck size={16} aria-hidden="true" />
      <span>
        <strong>
          {readyCount} researched {readyCount === 1 ? 'contact is' : 'contacts are'} ready to
          enroll.
        </strong>{' '}
        This company’s primary contact email is blank, so you can enroll verified website contacts
        directly into an email sequence below.
      </span>
    </div>
  );
}

type Enrollment = NonNullable<Lead['campaigns']>[number];
const when = (value: string | number) =>
  new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** Where one person's sequence stands, in a line. */
function progressText(enrollment: Enrollment) {
  const steps = enrollment.step_count || 0;
  switch (enrollment.status) {
    case 'QUEUED':
    case 'SENDING':
      return (
        'message ' +
        Math.min(enrollment.next_step + 1, steps || 1) +
        ' of ' +
        steps +
        (enrollment.funnel_status === 'ACTIVE'
          ? ' on ' + when(enrollment.next_send_at)
          : ' · waits until the sequence is started again')
      );
    case 'COMPLETED':
      return 'all ' + steps + ' messages sent';
    default:
      return label(enrollment.status).toLowerCase();
  }
}

/**
 * A researched contact's campaigns on the "People at this company" card: where each of their
 * sequences stands, and "Add to campaign" for anyone with a published address. Joining is the
 * server's decision (qualification, opt-outs, bounces, the three-email limit and the rest are
 * checked there); this only shows the campaigns with the reason any of them is unavailable.
 */
export function ContactCampaigns({
  base,
  lead,
  contact,
  contacts,
  disabled,
  onEnrolled,
  onOpenCheck,
}: {
  /** The lead's API path. */
  base: string;
  lead: Lead;
  contact: LeadContact;
  contacts: LeadContact[];
  disabled?: boolean;
  onEnrolled?: (message: string) => void;
  onOpenCheck?: () => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const locked = isLeadLocked(lead) || Boolean(contact.locked);
  const enrollments = (lead.campaigns || []).filter((item) => item.contact_id === contact.id);
  const running = enrollments.some((item) => item.status === 'QUEUED' || item.status === 'SENDING');
  const [people, setPeople] = useState<LeadContact[]>([]);
  const [open, setOpen] = useState(false),
    [offer, setOffer] = useState<Offer | null>(null),
    [selected, setSelected] = useState<number | null>(null),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(''),
    [joined, setJoined] = useState<ContactEnrolled | null>(null);
  const projectBase = base.split('/leads/')[0];
  async function show() {
    setPeople(defaultRecipients(contacts, contact.email));
    setOpen(true);
    setJoined(null);
    setError('');
    setOffer(null);
    try {
      const data = await api<Offer>(base + '/contacts/' + contact.id + '/campaigns');
      setOffer(data);
      setSelected(data.campaigns.find((campaign) => !campaign.blocked)?.id ?? null);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function add() {
    if (selected === null) return;
    setSaving(true);
    setError('');
    try {
      const result = await api<ContactEnrolled>(
        projectBase + '/funnels/' + selected + '/enrollments',
        {
          method: 'POST',
          body: json({ lead_ids: [lead.id], contact_ids: people.map((c) => c.id) }),
        },
      );
      setJoined(result);
      onEnrolled?.(people.length + ' added to ' + result.funnel_name + '.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const campaigns = useContactCampaigns(base, people, offer?.campaigns ?? []);
  const chosen = campaigns.find((campaign) => campaign.id === selected);
  return (
    <div className="contact-campaigns">
      {!!enrollments.length && (
        <ul className="contact-campaign-status" aria-label={'Sequences for ' + contact.name}>
          {enrollments.map((item) => (
            <li
              key={item.id}
              className={'is-' + item.status.toLowerCase()}
              title={item.reason || undefined}
            >
              <GitBranch size={12} aria-hidden="true" />
              <strong>{item.funnel_name}</strong>
              <span>{progressText(item)}</span>
            </li>
          ))}
        </ul>
      )}
      {locked ? (
        <GateLock compact message={lockMessageFor(lead)} onOpenCheck={onOpenCheck} />
      ) : !contact.email ? (
        <small className="contact-campaign-none">
          No email address is published for this person, so they cannot join a sequence.
        </small>
      ) : (
        // A person is in one running sequence at a time, so there is nothing to add them to yet.
        !open &&
        !running && (
          <div className="contact-campaign-trigger">
            <TipButton
              tip="Choose a sequence for this contact."
              type="button"
              className="text-button contact-campaign-add"
              disabled={readOnly || disabled}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => void show()}
            >
              <GitBranch size={13} />
              Add to sequence
            </TipButton>
            {!lead.contact_email?.trim() && (
              <span className="contact-campaign-ready">Ready to enroll</span>
            )}
          </div>
        )
      )}
      {open && (
        <div
          className="contact-campaign-panel"
          role="group"
          aria-label={'Add ' + contact.name + ' to a sequence'}
        >
          <div className="contact-campaign-panel-head">
            <strong>
              {joined ? 'Added to ' + joined.funnel_name : 'Add ' + contact.name + ' to a sequence'}
            </strong>
            <button
              type="button"
              className="icon-button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              title="Close"
            >
              <X size={14} />
            </button>
          </div>
          {joined ? (
            <div className="contact-campaign-joined" role="status">
              <CircleCheck size={16} />
              <div>
                <p>
                  {people.map((c) => c.name).join(', ')} joined{' '}
                  <strong>{joined.funnel_name}</strong>.
                </p>
                {(joined.schedules ?? [joined.schedule]).map((schedule, i) => (
                  <div key={i}>
                    <strong>{people[i].name}</strong>
                    <ol>
                      {schedule.map((time, index) => {
                        const channel = chosen?.steps[index]?.channel ?? 'email';
                        return (
                          <li key={index}>
                            <CalendarClock size={12} aria-hidden="true" />
                            Step {index + 1} · {stepChannelLabels[channel]} on {when(time)}
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                ))}
                {chosen?.stop_on_reply && (
                  <p className="muted">It stops as soon as anyone at {lead.name} replies.</p>
                )}
              </div>
            </div>
          ) : !offer ? (
            error ? null : (
              <Spinner text="Loading sequences…" />
            )
          ) : !offer.campaigns.length ? (
            <p className="muted">
              This project has no sequences yet. A Manager creates them under Sequences.
            </p>
          ) : (
            <>
              <ContactPicker
                base={base}
                contacts={contacts}
                selected={people}
                disabled={saving}
                onChange={setPeople}
              />
              <div className="contact-campaign-options" role="radiogroup" aria-label="Sequence">
                {campaigns.map((campaign) => (
                  <label
                    key={campaign.id}
                    className={
                      'contact-campaign-option' +
                      (selected === campaign.id ? ' is-selected' : '') +
                      (campaign.blocked ? ' is-blocked' : '')
                    }
                  >
                    <input
                      type="radio"
                      name={'contact-campaign-' + contact.id}
                      checked={selected === campaign.id}
                      disabled={!!campaign.blocked}
                      onChange={() => setSelected(campaign.id)}
                    />
                    <span>
                      <strong>{campaign.name}</strong>
                      <small>
                        {campaign.steps.length}{' '}
                        {campaign.steps.some(isNonEmailStep)
                          ? campaign.steps.length === 1
                            ? 'step'
                            : 'steps'
                          : campaign.steps.length === 1
                            ? 'message'
                            : 'messages'}{' '}
                        · {label(campaign.status)}
                        {campaign.steps[0] ? ' · first: ' + campaign.steps[0].subject : ''}
                      </small>
                      {campaign.blocked && (
                        <small className="contact-campaign-blocked">{campaign.blocked}</small>
                      )}
                    </span>
                  </label>
                ))}
              </div>
              <div className="contact-campaign-actions">
                <TipButton
                  tip="Add the contact to the selected sequence."
                  type="button"
                  className="button primary"
                  disabled={!chosen || !!chosen.blocked || !people.length || saving}
                  onClick={() => void add()}
                >
                  {saving ? <Spinner text="Adding…" /> : 'Add to sequence'}
                </TipButton>
                <button type="button" className="button secondary" onClick={() => setOpen(false)}>
                  Cancel
                </button>
              </div>
            </>
          )}
          {error &&
            (isGateMessage(error) ? (
              <GateLock compact message={error} onOpenCheck={onOpenCheck} />
            ) : (
              <p className="contact-campaign-error" role="alert">
                {error}
              </p>
            ))}
        </div>
      )}
    </div>
  );
}
