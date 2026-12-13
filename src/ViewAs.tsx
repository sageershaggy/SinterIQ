import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { roleLabels } from '../shared/roles';
import type { Account, User } from '../shared/types';
import {
  VIEW_AS_READ_ONLY_TIP,
  viewAsBarText,
  type ViewAsTarget,
} from '../shared/view-as';
import { initials } from './AccountMenu';
import './ViewAs.css';

export interface ViewAsContextValue {
  /** Signed-in account from `/api/auth/me` (never changed by View as). */
  realUser: User;
  /** Currently viewed person, or null when in the signed-in user's own view. */
  viewAs: ViewAsTarget | null;
  /** True while the Manager is viewing IMT as someone else. */
  readOnly: boolean;
  /** Identity used for display (nav, lists, greeting, account chip). */
  effectiveUser: User;
  /** Tooltip for write controls disabled while viewing as someone else. */
  readOnlyTip: string;
  /** Active BDA and Sales accounts available to view as (Manager only; empty otherwise). */
  people: Account[];
  /** True while a start/switch/end request is in flight. */
  switching: boolean;
  startViewAs: (accountId: number) => Promise<void>;
  endViewAs: () => Promise<void>;
}

const defaultUser: User = { id: 0, username: '', name: '', role: 'researcher' };

export const ViewAsContext = createContext<ViewAsContextValue>({
  realUser: defaultUser,
  viewAs: null,
  readOnly: false,
  effectiveUser: defaultUser,
  readOnlyTip: VIEW_AS_READ_ONLY_TIP,
  people: [],
  switching: false,
  startViewAs: async () => undefined,
  endViewAs: async () => undefined,
});

export function useViewAs(): ViewAsContextValue {
  return useContext(ViewAsContext);
}

/** Top status bar shown whenever the Manager is viewing IMT as someone else. */
export function ViewAsBar() {
  const { viewAs, switching, endViewAs } = useViewAs();
  if (!viewAs) return null;
  return (
    <div className="view-as-bar" role="status" data-readonly-bar="1">
      <span>{viewAsBarText(viewAs)}</span>
      <button
        type="button"
        className="button secondary small"
        data-back-to-my-view="1"
        data-readonly-allow="1"
        disabled={switching}
        onClick={() => void endViewAs()}
      >
        Back to my view
      </button>
    </div>
  );
}

/**
 * Sidebar footer three-part switch (Manager · BDA · Sales).
 * Rendered only for Managers (`realUser.role === 'admin'`); absent from the DOM for BDA and Sales.
 * When a role has more than one active person, clicking opens a person picker above the switch.
 */
export function ViewAsFooter() {
  const { realUser, viewAs, people, switching, startViewAs, endViewAs } = useViewAs();
  const [picker, setPicker] = useState<'researcher' | 'sales' | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const pickerId = useId();

  useEffect(() => {
    if (!picker) return;
    const onOutside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setPicker(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPicker(null);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [picker]);

  if (realUser.role !== 'admin') return null;

  const bdaPeople = people
    .filter((p) => p.role === 'researcher' && p.status === 'active')
    .sort((a, b) => a.name.localeCompare(b.name));
  const salesPeople = people
    .filter((p) => p.role === 'sales' && p.status === 'active')
    .sort((a, b) => a.name.localeCompare(b.name));

  function chooseRole(role: 'admin' | 'researcher' | 'sales') {
    if (role === 'admin') {
      setPicker(null);
      if (viewAs) void endViewAs();
      return;
    }
    const list = role === 'researcher' ? bdaPeople : salesPeople;
    if (list.length === 0) return;
    if (list.length === 1) {
      setPicker(null);
      if (viewAs?.id !== list[0].id) void startViewAs(list[0].id);
      return;
    }
    setPicker((current) => (current === role ? null : role));
  }

  const pickerList = picker === 'researcher' ? bdaPeople : picker === 'sales' ? salesPeople : [];
  const pickerHeading = picker === 'researcher' ? 'Business development' : 'Sales';

  return (
    <div className="view-as" ref={root}>
      {picker && pickerList.length > 0 && (
        <div
          id={pickerId}
          className="view-as-picker"
          role="menu"
          aria-label={`View as ${pickerHeading}`}
        >
          <div className="view-as-picker-heading" role="none">
            {pickerHeading}
          </div>
          {pickerList.map((person) => {
            const active = viewAs?.id === person.id;
            return (
              <button
                key={person.id}
                type="button"
                role="menuitem"
                className={'view-as-picker-item' + (active ? ' is-current' : '')}
                data-readonly-allow="1"
                disabled={switching}
                onClick={() => {
                  setPicker(null);
                  if (!active) void startViewAs(person.id);
                }}
              >
                <span className="account-avatar small" aria-hidden="true">
                  {initials(person.name)}
                </span>
                <span className="view-as-picker-name">{person.name}</span>
                {active && <Check size={14} className="view-as-check" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
      <span id={labelId} className="view-as-label">
        View as
      </span>
      <div className="view-as-seg" role="group" aria-labelledby={labelId}>
        <button
          type="button"
          className={!viewAs ? 'is-selected' : ''}
          aria-pressed={!viewAs}
          title={`${roleLabels.admin}: ${realUser.name}`}
          data-view-as="self"
          data-readonly-allow="1"
          disabled={switching}
          onClick={() => chooseRole('admin')}
        >
          {roleLabels.admin}
        </button>
        <button
          type="button"
          className={viewAs?.role === 'researcher' ? 'is-selected' : ''}
          aria-pressed={viewAs?.role === 'researcher'}
          aria-expanded={bdaPeople.length > 1 ? picker === 'researcher' : undefined}
          aria-controls={bdaPeople.length > 1 && picker === 'researcher' ? pickerId : undefined}
          title={
            bdaPeople.length === 0
              ? 'No active BDA accounts'
              : bdaPeople.length === 1
                ? `Business development: ${bdaPeople[0].name}`
                : 'Choose a BDA person'
          }
          data-view-as="bda"
          data-readonly-allow="1"
          disabled={switching || bdaPeople.length === 0}
          onClick={() => chooseRole('researcher')}
        >
          {roleLabels.researcher}
        </button>
        <button
          type="button"
          className={viewAs?.role === 'sales' ? 'is-selected' : ''}
          aria-pressed={viewAs?.role === 'sales'}
          aria-expanded={salesPeople.length > 1 ? picker === 'sales' : undefined}
          aria-controls={salesPeople.length > 1 && picker === 'sales' ? pickerId : undefined}
          title={
            salesPeople.length === 0
              ? 'No active Sales accounts'
              : salesPeople.length === 1
                ? `Sales: ${salesPeople[0].name}`
                : 'Choose a Sales person'
          }
          data-view-as="sales"
          data-readonly-allow="1"
          disabled={switching || salesPeople.length === 0}
          onClick={() => chooseRole('sales')}
        >
          {roleLabels.sales}
        </button>
      </div>
    </div>
  );
}
