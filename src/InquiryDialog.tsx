import { TipButton } from './ui/InfoTip';
import { useEffect, useState, type FormEvent } from 'react';
import type { Assignee, Lead, User } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Modal, Spinner } from './ui';
import './AssignDialog.css';

type InquiryWay = 'phone' | 'email' | 'hand';

const inquiryWays: Array<{ value: InquiryWay; title: string; subtitle: string }> = [
  { value: 'phone', title: 'Phone call', subtitle: 'They called us' },
  { value: 'email', title: 'Email', subtitle: 'They wrote to us' },
  { value: 'hand', title: 'By hand', subtitle: 'A referral, a card, an event' },
];

/**
 * Step 1 inquiry form: records an inbound phone call, email or by-hand referral with at least
 * a phone number or email address, stores "What do they want?" as the first comment, and
 * optionally assigns a BDA to check it (Manager: any BDA or Decide later; BDA: Me or Decide
 * later; Sales: no assignment choice).
 */
export function InquiryDialog({
  projectId,
  user,
  onClose,
  onSaved,
}: {
  projectId: number;
  user: User;
  onClose: () => void;
  onSaved: (lead: Lead) => void;
}) {
  const isAdmin = user.role === 'admin';
  const isBda = user.role === 'researcher';
  const isSales = user.role === 'sales';

  const [way, setWay] = useState<InquiryWay>('phone');
  const [name, setName] = useState('');
  const [contactName, setContactName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [city, setCity] = useState('');
  const [website, setWebsite] = useState('');
  const [ask, setAsk] = useState('');
  const [people, setPeople] = useState<Assignee[] | null>(isAdmin ? null : []);
  const [assignTo, setAssignTo] = useState<number | null>(isBda ? user.id : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    api<Assignee[]>('/projects/' + projectId + '/assignees')
      .then((list) => {
        if (!cancelled) setPeople(list);
      })
      .catch(() => {
        if (!cancelled) setPeople([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, projectId]);

  const bdas = (people ?? []).filter((person) => person.role === 'researcher');

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    if (!name.trim()) {
      setError('Write the company name.');
      return;
    }
    if (!phone.trim() && !email.trim()) {
      setError('Write a phone number or an email address.');
      return;
    }
    setBusy(true);
    try {
      const created = await api<Lead>('/projects/' + projectId + '/leads', {
        method: 'POST',
        body: json({
          name: name.trim(),
          contact_name: contactName.trim(),
          contact_phone: phone.trim(),
          contact_email: email.trim(),
          city: city.trim(),
          website: website.trim(),
          intake: {
            channel: 'inquiry',
            way,
            ask: ask.trim(),
          },
          ...(!isSales && assignTo !== null ? { assign_to: assignTo } : {}),
        }),
      });
      onSaved(created);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Add an inquiry" onClose={onClose}>
      <form className="form-stack" onSubmit={(e) => void submit(e)} noValidate>
        <div className="assign-pick-grid" role="group" aria-label="How they reached us">
          {inquiryWays.map((item) => (
            <TipButton
              tip="Select how the inquiry arrived."
              key={item.value}
              type="button"
              className="assign-pick-card"
              aria-pressed={way === item.value}
              disabled={busy}
              onClick={() => setWay(item.value)}
            >
              <strong>{item.title}</strong>
              <span>{item.subtitle}</span>
            </TipButton>
          ))}
        </div>

        <div className="form-grid">
          <label>
            Company
            <input
              type="text"
              value={name}
              maxLength={200}
              autoFocus
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Person
            <input
              type="text"
              value={contactName}
              maxLength={200}
              disabled={busy}
              onChange={(e) => setContactName(e.target.value)}
            />
          </label>
        </div>

        <div className="form-grid">
          <label>
            Phone
            <input
              type="tel"
              value={phone}
              maxLength={40}
              placeholder="+971"
              disabled={busy}
              onChange={(e) => setPhone(e.target.value)}
            />
          </label>
          <label>
            Email
            <input
              type="email"
              value={email}
              maxLength={200}
              disabled={busy}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
        </div>

        <div className="form-grid">
          <label>
            City
            <input
              type="text"
              value={city}
              maxLength={120}
              disabled={busy}
              onChange={(e) => setCity(e.target.value)}
            />
          </label>
          <label>
            Website
            <input
              type="url"
              value={website}
              maxLength={2000}
              placeholder="https://example.com"
              disabled={busy}
              onChange={(e) => setWebsite(e.target.value)}
            />
          </label>
        </div>

        <label>
          What do they want?
          <textarea
            rows={3}
            value={ask}
            maxLength={2000}
            disabled={busy}
            onChange={(e) => setAsk(e.target.value)}
          />
        </label>

        {!isSales && (
          <div className="form-stack">
            <span className="field-label">Who checks it?</span>
            {isAdmin && people === null ? (
              <Spinner text="Loading the team…" />
            ) : (
              <div className="assign-pick-grid" role="group" aria-label="Who checks it?">
                {isAdmin &&
                  bdas.map((person) => (
                    <TipButton
                      tip="Assign the inquiry to this person."
                      key={person.id}
                      type="button"
                      className="assign-pick-card"
                      aria-pressed={assignTo === person.id}
                      disabled={busy}
                      onClick={() => setAssignTo(person.id)}
                    >
                      <strong>{person.name}</strong>
                      <span>{person.open_count} waiting for a check now</span>
                    </TipButton>
                  ))}
                {isBda && (
                  <TipButton
                    tip="Assign the inquiry to yourself."
                    type="button"
                    className="assign-pick-card"
                    aria-pressed={assignTo === user.id}
                    disabled={busy}
                    onClick={() => setAssignTo(user.id)}
                  >
                    <strong>Me</strong>
                    <span>{user.name}</span>
                  </TipButton>
                )}
                <TipButton
                  tip="Skip manual assignment. Project rules may still assign the company."
                  type="button"
                  className="assign-pick-card"
                  aria-pressed={assignTo === null}
                  disabled={busy}
                  onClick={() => setAssignTo(null)}
                >
                  <strong>Decide later</strong>
                  <span>Goes to the &ldquo;No person yet&rdquo; list</span>
                </TipButton>
              </div>
            )}
          </div>
        )}

        {error && <Alert>{error}</Alert>}

        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="companies.inquiry_save">
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? <Spinner text="Saving…" /> : 'Add inquiry'}
            </button>
          </ActionWithTip>
        </div>
      </form>
    </Modal>
  );
}
