import { focusWithoutTip, TipButton } from './ui/InfoTip';
import { useEffect, useId, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  LogOut,
  Settings as SettingsIcon,
  ShieldCheck,
} from 'lucide-react';
import { useGuides } from './GuideContext';
import { roleLabels } from '../shared/roles';
import type { User } from '../shared/types';
import { useViewAs } from './ViewAs';
import { useThemePreference, type ThemePreference } from './theme';
import './AccountMenu.css';
import { FestiveSlot } from './festive/Festive';

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase() || '?';

/**
 * The signed-in account: workspace settings, the profile and signing out. It sits top right,
 * and the same menu is pinned to the foot of the sidebar ("sidebar" variant), where it opens
 * upwards and names the person and their role.
 */
export function AccountMenu({
  user,
  active,
  onSettings,
  onLogout,
  variant = 'header',
}: {
  user: User;
  /** The settings page is open, so the trigger shows where you are. */
  active: boolean;
  onSettings: () => void;
  onLogout: () => void;
  variant?: 'header' | 'sidebar';
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const { mode } = useGuides();
  const { realUser, viewAs, people, switching, startViewAs, endViewAs } = useViewAs();
  const [themePref, setThemePref] = useThemePreference();
  const role = roleLabels[user.role];
  const canViewAs = realUser.role === 'admin';
  const bdaPeople = canViewAs
    ? people
        .filter((p) => p.role === 'researcher' && p.status === 'active')
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  const salesPeople = canViewAs
    ? people
        .filter((p) => p.role === 'sales' && p.status === 'active')
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  useEffect(() => {
    if (!open) return;
    const items = () => [
      ...(root.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)',
      ) ?? []),
    ];
    focusWithoutTip(items()[0]);
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        focusWithoutTip(trigger.current);
      } else if (event.key === 'Tab') setOpen(false);
      else if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        const list = items();
        const activeEl = document.activeElement as HTMLElement;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          if (activeEl?.getAttribute('role') !== 'menuitemradio') return;
          const radios = [
            ...((activeEl.closest('[role="group"]') ?? root.current)?.querySelectorAll<HTMLElement>('[role="menuitemradio"]:not(:disabled)') ??
              []),
          ];
          const rIdx = radios.indexOf(activeEl);
          if (rIdx < 0) return;
          event.preventDefault();
          const next = (rIdx + (event.key === 'ArrowRight' ? 1 : -1) + radios.length) % radios.length;
          radios[next]?.focus();
          return;
        }
        event.preventDefault();
        const index = list.indexOf(activeEl);
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? list.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
        list[next]?.focus();
      }
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  const sidebar = variant === 'sidebar';
  return (
    <div className={'account-menu' + (sidebar ? ' is-sidebar' : '')} ref={root}>
      <TipButton
        tip="Open account and workspace options."
        ref={trigger}
        className={
          'account-trigger' +
          (sidebar ? ' account-trigger-sidebar' : '') +
          (active ? ' is-active' : '')
        }
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Account and workspace settings for ${user.name}`}
        onClick={() => setOpen((value) => !value)}
      >
        {sidebar ? (
          <>
            <span className="account-avatar" aria-hidden="true">
              {initials(user.name)}
            </span>
            <span className="account-identity" aria-hidden="true">
              <strong>{user.name}</strong>
              <small>{role}</small>
            </span>
            <ChevronUp size={15} className={open ? 'is-open' : ''} aria-hidden="true" />
          </>
        ) : (
          <>
            <span className="account-trigger-label">
              <ShieldCheck size={14} aria-hidden="true" />
              Team workspace
            </span>
            <span className="account-avatar" aria-hidden="true">
              {initials(user.name)}
            </span>
            <ChevronDown size={14} className={open ? 'is-open' : ''} aria-hidden="true" />
          </>
        )}
      </TipButton>
      {open && (
        <div
          className={'account-dropdown' + (sidebar ? ' opens-up' : '')}
          id={menuId}
          role="menu"
          aria-label="Account"
        >
          <div className="account-profile" role="none">
            <span className="account-avatar large" aria-hidden="true">
              {initials(user.name)}
            </span>
            <div>
              <strong>{user.name}</strong>
              <small>
                {user.username ? `@${user.username} · ` : ''}
                {role}
              </small>
            </div>
          </div>
          <p className="account-workspace" role="none">
            Research workspace · Team workspace
          </p>
          {canViewAs && (
            <div className="account-viewas-section" role="none">
              <div className="account-menu-heading" role="none">
                View as
              </div>
              <TipButton
                tip="Return to your own workspace view."
                type="button"
                role="menuitem"
                className={!viewAs ? 'is-current' : ''}
                data-readonly-allow="1"
                disabled={switching}
                onClick={choose(() => {
                  if (viewAs) void endViewAs();
                })}
              >
                <span className="account-avatar small" aria-hidden="true">
                  {initials(realUser.name)}
                </span>
                <span className="account-viewas-name">Me ({roleLabels[realUser.role]})</span>
                {!viewAs && <Check size={14} className="account-viewas-check" aria-hidden="true" />}
              </TipButton>
              {bdaPeople.length > 0 && (
                <>
                  <div className="account-menu-group" role="none">
                    Business development
                  </div>
                  {bdaPeople.map((person) => {
                    const current = viewAs?.id === person.id;
                    return (
                      <TipButton
                        tip="Preview this person’s workspace in read-only mode."
                        key={person.id}
                        type="button"
                        role="menuitem"
                        className={current ? 'is-current' : ''}
                        data-readonly-allow="1"
                        disabled={switching}
                        onClick={choose(() => {
                          if (!current) void startViewAs(person.id);
                        })}
                      >
                        <span className="account-avatar small" aria-hidden="true">
                          {initials(person.name)}
                        </span>
                        <span className="account-viewas-name">{person.name}</span>
                        {current && (
                          <Check size={14} className="account-viewas-check" aria-hidden="true" />
                        )}
                      </TipButton>
                    );
                  })}
                </>
              )}
              {salesPeople.length > 0 && (
                <>
                  <div className="account-menu-group" role="none">
                    Sales
                  </div>
                  {salesPeople.map((person) => {
                    const current = viewAs?.id === person.id;
                    return (
                      <TipButton
                        tip="Preview this person’s workspace in read-only mode."
                        key={person.id}
                        type="button"
                        role="menuitem"
                        className={current ? 'is-current' : ''}
                        data-readonly-allow="1"
                        disabled={switching}
                        onClick={choose(() => {
                          if (!current) void startViewAs(person.id);
                        })}
                      >
                        <span className="account-avatar small" aria-hidden="true">
                          {initials(person.name)}
                        </span>
                        <span className="account-viewas-name">{person.name}</span>
                        {current && (
                          <Check size={14} className="account-viewas-check" aria-hidden="true" />
                        )}
                      </TipButton>
                    );
                  })}
                </>
              )}
              <div className="account-menu-sep" role="separator" />
            </div>
          )}
          <div className="account-theme-section" role="none">
            <div className="account-menu-heading" role="none">
              Theme
            </div>
            <div className="theme-seg" role="group" aria-label="Theme">
              {THEME_OPTIONS.map((option) => (
                <TipButton
                  tip="Choose how the workspace looks on this device."
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  className={themePref === option.value ? 'is-selected' : ''}
                  aria-checked={themePref === option.value}
                  data-readonly-allow="1"
                  onClick={() => setThemePref(option.value)}
                >
                  {option.label}
                </TipButton>
              ))}
            </div>
            <FestiveSlot place="account" />
            <div className="account-menu-sep" role="separator" />
          </div>
          {mode !== 'off' && (
            <a
              role="menuitem"
              href="/api/guides"
              target="_blank"
              rel="noopener noreferrer"
              data-readonly-allow="1"
              onClick={() => setOpen(false)}
            >
              <BookOpen size={16} aria-hidden="true" />
              {mode === 'sandbox' ? 'Testing guides' : 'Guide book'}
            </a>
          )}
          <TipButton
            tip="Open your account settings and any workspace controls available to you."
            role="menuitem"
            className={active ? 'is-current' : ''}
            aria-current={active ? 'page' : undefined}
            data-readonly-allow="1"
            onClick={choose(onSettings)}
          >
            <SettingsIcon size={16} aria-hidden="true" />
            Workspace settings
          </TipButton>
          <TipButton
            tip="End your current session on this device."
            role="menuitem"
            className="account-signout"
            data-readonly-allow="1"
            onClick={choose(onLogout)}
          >
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </TipButton>
        </div>
      )}
    </div>
  );
}
