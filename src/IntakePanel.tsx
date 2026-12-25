import { TipButton } from './ui/InfoTip';
import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import {
  formatIntakeTime,
  intakeHowLabels,
  isStageBeforeContact,
  type LeadIntakeRow,
} from '../shared/intake';
import type { Lead, User } from '../shared/types';
import { api, json } from './api';
import { intakeLabel } from './CompanyFacts';
import { Alert, CameToUsChip, ListLoadError, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './IntakePanel.css';

const UTM_LABELS: ReadonlyArray<readonly [keyof Pick<LeadIntakeRow, 'utm_source' | 'utm_medium' | 'utm_campaign' | 'utm_content' | 'utm_term'>, string]> = [
  ['utm_source', 'Source'],
  ['utm_medium', 'Medium'],
  ['utm_campaign', 'Campaign'],
  ['utm_content', 'Content'],
  ['utm_term', 'Term'],
];

export function IntakeUtmTags({ item }: { item: LeadIntakeRow }) {
  const tags = UTM_LABELS.flatMap(([key, label]) => {
    const val = item[key]?.trim();
    return val ? [[label, val] as const] : [];
  });
  if (!tags.length) return null;
  return (
    <ul className="intake-utm-tags" aria-label="UTM tags">
      {tags.map(([label, val]) => (
        <li key={label} className="intake-utm-tag">
          <span>{label}:</span> {val}
        </li>
      ))}
    </ul>
  );
}

/**
 * Company page panel "Where it came from": shows how the company came in, the time (in the
 * viewer's time zone), the campaign name, and the company's own words (hidden when erased).
 * Visible to every role that can see the company. Manager and owning BDA see a small menu item
 * "It did not come to us" / "It came to us" while the company is before Contacted.
 */
export function IntakePanel({
  base,
  lead,
  user,
  onChanged,
  notify,
  initialRows,
}: {
  base: string;
  lead: Lead;
  user?: User;
  onChanged?: () => void;
  notify?: (text: string) => void;
  initialRows?: LeadIntakeRow[] | null;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [rawRows, setRows] = useState<LeadIntakeRow[] | null>(initialRows ?? null);
  const [loadedBase, setLoadedBase] = useState(initialRows !== undefined ? base : '');
  const rows = loadedBase === base ? rawRows : null;
  const [loadError, setLoadError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const prevBase = useRef(base);

  const stage = lead.stage ?? 'NEW';
  const canToggle =
    !readOnly &&
    Boolean(user) &&
    isStageBeforeContact(stage) &&
    (user!.role === 'admin' || (user!.role === 'researcher' && lead.assigned_to === user!.id));

  useEffect(() => {
    let cancelled = false;
    setLoadError('');
    if (prevBase.current !== base) {
      prevBase.current = base;
      setError('');
    }
    api<LeadIntakeRow[]>(base + '/intake')
      .then((data) => {
        if (!cancelled) {
          setRows(data);
          setLoadedBase(base);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setLoadError((e as Error).message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [base, lead.came_to_us_at, lead.updated_at, retryKey]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  async function toggleCameToUs() {
    if (readOnly) return;
    const next = !lead.came_to_us_at;
    setSaving(true);
    setError('');
    setMenuOpen(false);
    try {
      await api<Lead>(base + '/came-to-us', {
        method: 'PUT',
        body: json({ came_to_us: next }),
      });
      notify?.(next ? 'Marked as came to us.' : 'Removed came to us.');
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const fallbackSource = intakeLabel(lead);
  const hasContent =
    (rows && rows.length > 0) || Boolean(lead.came_to_us_at) || Boolean(fallbackSource);
  if (rows !== null && !hasContent && !canToggle) return null;

  return (
    <section className="company-card intake-panel" aria-label="Where it came from">
      <div className="intake-panel-head">
        <div className="intake-panel-title">
          <h3>Where it came from</h3>
          <CameToUsChip lead={lead} />
        </div>
        {canToggle && (
          <div className="intake-menu-wrap" ref={menuRef}>
            <button
              type="button"
              className="icon-button"
              aria-label="Where it came from options"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title={readOnly ? readOnlyTip : undefined} disabled={readOnly || saving}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MoreHorizontal size={16} />
            </button>
            {menuOpen && (
              <div className="intake-menu" role="menu">
                <TipButton
                  tip="Change whether this company approached your team first."
                  type="button"
                  role="menuitem"
                  title={readOnly ? readOnlyTip : undefined} disabled={readOnly || saving}
                  onClick={() => void toggleCameToUs()}
                >
                  {lead.came_to_us_at ? 'It did not come to us' : 'It came to us'}
                </TipButton>
              </div>
            )}
          </div>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {loadError && rows !== null && (
        <ListLoadError
          what="intake history"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}
      {rows === null ? (
        loadError ? (
          <ListLoadError
            what="intake history"
            error={loadError}
            onRetry={() => {
              setLoadError('');
              setRetryKey((n) => n + 1);
            }}
          />
        ) : (
          <Spinner text="Loading…" />
        )
      ) : rows.length > 0 ? (
        <ul className="intake-list">
          {rows.map((item) => {
            const when = formatIntakeTime(item.created_at);
            return (
              <li key={item.id} className="intake-item">
                <div className="intake-item-head">
                  {intakeHowLabels[item.how]}
                  {when ? ' · ' + when : ''}
                </div>
                {item.campaign_name && (
                  <div className="intake-item-campaign">{item.campaign_name}</div>
                )}
                {item.detail && <p className="intake-item-detail">{item.detail}</p>}
                <IntakeUtmTags item={item} />
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="intake-item">
          <div className="intake-item-head">
            {lead.came_to_us_at
              ? 'Came to us' +
                (formatIntakeTime(lead.came_to_us_at)
                  ? ' · ' + formatIntakeTime(lead.came_to_us_at)
                  : '')
              : fallbackSource || 'Found by us'}
          </div>
        </div>
      )}
    </section>
  );
}
