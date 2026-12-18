import { TipButton } from './ui/InfoTip';
import { useEffect, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import type { ImtLists } from '../shared/campaigns';
import type { Lead, User } from '../shared/types';
import { api, json } from './api';
import { laneToneClass } from './theme';
import { useViewAs } from './ViewAs';
import './LaneChannelChips.css';

/**
 * Lane and channel chips for the company page header.
 * Editable by Manager or the owning BDA; read-only for Sales and other BDAs.
 */
export function LaneChannelChips({
  base,
  lead,
  user,
  onSaved,
  notify,
}: {
  base: string;
  lead: Lead;
  user: User;
  onSaved: (lead: Lead) => void;
  notify?: (text: string) => void;
}) {
  const { readOnly } = useViewAs();
  const canEdit =
    !readOnly &&
    (user.role === 'admin' || (user.role === 'researcher' && lead.assigned_to === user.id));

  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<ImtLists | null>(null);
  const [lane, setLane] = useState<string>(lead.lane ?? '');
  const [channel, setChannel] = useState<string>(lead.channel ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLane(lead.lane ?? '');
    setChannel(lead.channel ?? '');
  }, [lead.id, lead.lane, lead.channel]);

  useEffect(() => {
    if (!open) return;
    if (!lists) {
      api<ImtLists>('/settings/imt-lists')
        .then(setLists)
        .catch((e) => setError((e as Error).message));
    }
    const onOutside = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !wrapRef.current?.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onOutside);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onOutside);
    };
  }, [open, lists]);

  const laneOptions = lists
    ? lead.lane && !lists.lanes.includes(lead.lane)
      ? [lead.lane, ...lists.lanes]
      : lists.lanes
    : lead.lane
      ? [lead.lane]
      : [];

  const channelOptions = lists
    ? lead.channel && !lists.channels.includes(lead.channel)
      ? [lead.channel, ...lists.channels]
      : lists.channels
    : lead.channel
      ? [lead.channel]
      : [];

  async function save() {
    if (readOnly) return;
    setBusy(true);
    setError('');
    try {
      const updated = await api<Lead>(base + '/lane-channel', {
        method: 'PUT',
        body: json({
          lane: lane || null,
          channel: channel || null,
        }),
      });
      onSaved(updated);
      setOpen(false);
      notify?.('Lane and channel saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const laneLabel = lead.lane || 'No lane';
  const channelLabel = lead.channel || 'Not set';
  const laneTone = laneToneClass(lead.lane);
  const laneChipClass =
    'lane-channel-chip' + (lead.lane ? (laneTone ? ' lane-tag ' + laneTone : '') : ' is-empty');

  if (readOnly || !canEdit) {
    return (
      <span className="lane-channel-wrap">
        <span className={laneChipClass}>{laneLabel}</span>
        <span className={'lane-channel-chip' + (lead.channel ? '' : ' is-empty')}>
          {channelLabel}
        </span>
      </span>
    );
  }

  return (
    <div className="lane-channel-wrap" ref={wrapRef}>
      <button
        type="button"
        className={laneChipClass}
        aria-expanded={open}
        onClick={() => {
          setError('');
          setOpen((v) => !v);
        }}
      >
        {laneLabel}
        <Pencil size={11} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={'lane-channel-chip' + (lead.channel ? '' : ' is-empty')}
        aria-expanded={open}
        onClick={() => {
          setError('');
          setOpen((v) => !v);
        }}
      >
        {channelLabel}
        <Pencil size={11} aria-hidden="true" />
      </button>

      {open && (
        <div className="lane-channel-popover" role="dialog" aria-label="Edit lane and channel">
          <label>
            Lane
            <select value={lane} disabled={busy} onChange={(e) => setLane(e.target.value)}>
              <option value="">No lane</option>
              {laneOptions.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>

          <label>
            Channel
            <select value={channel} disabled={busy} onChange={(e) => setChannel(e.target.value)}>
              <option value="">Not set</option>
              {channelOptions.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>

          {error && (
            <p className="lane-channel-error" role="alert">
              {error}
            </p>
          )}

          <div className="lane-channel-popover-actions">
            <button
              type="button"
              className="button secondary small"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <TipButton
              tip="Save the selected lane and channel."
              type="button"
              className="button primary small"
              disabled={busy}
              onClick={() => void save()}
            >
              {busy ? 'Saving…' : 'Save'}
            </TipButton>
          </div>
        </div>
      )}
    </div>
  );
}
