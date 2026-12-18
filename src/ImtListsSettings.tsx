import { useEffect, useState, type FormEvent } from 'react';
import { ListChecks, Plus, X } from 'lucide-react';
import { isAdChannel, type ImtLists } from '../shared/campaigns';
import { api, json } from './api';
import { ActionWithTip, Alert, PageHelp, Spinner } from './ui';
import './ImtListsSettings.css';

export function ImtListsSettings({ notify }: { notify: (text: string) => void }) {
  const [lists, setLists] = useState<ImtLists | null>(null);
  const [laneDraft, setLaneDraft] = useState('');
  const [channelDraft, setChannelDraft] = useState('');
  const [consent, setConsent] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<ImtLists>('/settings/imt-lists')
      .then((data) => {
        if (cancelled) return;
        setLists(data);
        setConsent(data.consent_default);
        setError('');
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(next: ImtLists, message: string) {
    setBusy(true);
    setError('');
    try {
      const saved = await api<ImtLists>('/settings/imt-lists', {
        method: 'PUT',
        body: json(next),
      });
      setLists(saved);
      setConsent(saved.consent_default);
      notify(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function addLane(e: FormEvent) {
    e.preventDefault();
    if (!lists) return;
    const value = laneDraft.trim();
    if (!value) return;
    void save({ ...lists, lanes: [...lists.lanes, value] }, 'Lanes updated.');
    setLaneDraft('');
  }

  function removeLane(target: string) {
    if (!lists) return;
    void save(
      { ...lists, lanes: lists.lanes.filter((item) => item !== target) },
      'Lanes updated.',
    );
  }

  function addChannel(e: FormEvent) {
    e.preventDefault();
    if (!lists) return;
    const value = channelDraft.trim();
    if (!value) return;
    void save({ ...lists, channels: [...lists.channels, value] }, 'Channels updated.');
    setChannelDraft('');
  }

  function removeChannel(target: string) {
    if (!lists) return;
    void save(
      { ...lists, channels: lists.channels.filter((item) => item !== target) },
      'Channels updated.',
    );
  }

  function saveConsent(e: FormEvent) {
    e.preventDefault();
    if (!lists) return;
    void save({ ...lists, consent_default: consent.trim() }, 'Default consent wording saved.');
  }

  return (
    <section className="panel">
      <div className="section-title">
        <h2>
          <ListChecks size={20} />
          Lanes, channels and consent wording
        </h2>
      </div>
      <p className="muted">
        Lanes and channels classify companies across projects. Channels ending in “ad” are offered
        when creating an online campaign. Removing a lane keeps it visible on companies that already
        use it.
      </p>
      <PageHelp id="settings:lists" role="admin" compact />

      {error && <Alert>{error}</Alert>}

      {loading || !lists ? (
        <Spinner text="Loading lists…" />
      ) : (
        <div className="imt-lists-section">
          <div className="imt-lists-block">
            <h3>Lanes ({lists.lanes.length}/20)</h3>
            <div className="imt-lists-chips">
              {lists.lanes.map((item) => (
                <span key={item} className="imt-list-chip">
                  {item}
                  {lists.lanes.length > 1 && (
                    <button
                      type="button"
                      aria-label={'Remove ' + item}
                      disabled={busy}
                      onClick={() => removeLane(item)}
                    >
                      <X size={13} />
                    </button>
                  )}
                </span>
              ))}
            </div>
            <form className="imt-lists-add" onSubmit={addLane}>
              <input
                type="text"
                aria-label="New lane name"
                maxLength={40}
                value={laneDraft}
                disabled={busy || lists.lanes.length >= 20}
                placeholder="Add a lane (e.g. UAE SMEs)"
                onChange={(e) => setLaneDraft(e.target.value)}
              />
              <ActionWithTip id="settings.lists_save">
                <button
                  type="submit"
                  className="button secondary small"
                  disabled={busy || !laneDraft.trim() || lists.lanes.length >= 20}
                >
                  <Plus size={14} />
                  Add
                </button>
              </ActionWithTip>
            </form>
          </div>

          <div className="imt-lists-block">
            <h3>Channels ({lists.channels.length}/20)</h3>
            <div className="imt-lists-chips">
              {lists.channels.map((item) => (
                <span key={item} className="imt-list-chip">
                  {item}
                  {isAdChannel(item) && <small className="muted"> (ad)</small>}
                  {lists.channels.length > 1 && (
                    <button
                      type="button"
                      aria-label={'Remove ' + item}
                      disabled={busy}
                      onClick={() => removeChannel(item)}
                    >
                      <X size={13} />
                    </button>
                  )}
                </span>
              ))}
            </div>
            <form className="imt-lists-add" onSubmit={addChannel}>
              <input
                type="text"
                aria-label="New channel name"
                maxLength={40}
                value={channelDraft}
                disabled={busy || lists.channels.length >= 20}
                placeholder="Add a channel (end with “ad” for campaigns)"
                onChange={(e) => setChannelDraft(e.target.value)}
              />
              <ActionWithTip id="settings.lists_save">
                <button
                  type="submit"
                  className="button secondary small"
                  disabled={busy || !channelDraft.trim() || lists.channels.length >= 20}
                >
                  <Plus size={14} />
                  Add
                </button>
              </ActionWithTip>
            </form>
          </div>

          <form className="form-stack" onSubmit={saveConsent}>
            <label>
              Default consent wording
              <textarea
                rows={3}
                minLength={20}
                maxLength={600}
                value={consent}
                disabled={busy}
                onChange={(e) => setConsent(e.target.value)}
              />
              <small>
                Pre-filled when creating a new campaign. You may use {'{brand}'} and {'{service}'}.
                Plain text only, 20–600 characters.
              </small>
            </label>
            <div className="form-actions">
              <ActionWithTip id="settings.lists_save">
                <button
                  type="submit"
                  className="button secondary"
                  disabled={busy || consent.trim() === lists.consent_default}
                >
                  {busy ? 'Saving…' : 'Save consent wording'}
                </button>
              </ActionWithTip>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
