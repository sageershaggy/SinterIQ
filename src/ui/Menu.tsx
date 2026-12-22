import type { ReactNode } from 'react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import type { ActionHelpId } from '../../shared/action-help';
import { ActionWithTip, InfoTip } from './InfoTip';
import { moveFocus } from './keyboard';

/** Wraps a menu button or link with a sibling InfoTip so the info icon stays outside the button. */
export function MenuItem({ tip, children }: { tip: ActionHelpId; children: ReactNode }) {
  return (
    <div className="ui-menu-item">
      {children}
      <InfoTip id={tip} />
    </div>
  );
}

/** Supply buttons or links. Keep them mounted after selection so a child can own a dialog. */
export function Menu({
  label,
  trigger,
  tip,
  children,
  disabled,
  title,
  primary = false,
  icon = false,
}: {
  label: string;
  tip?: ActionHelpId;
  trigger?: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  title?: string;
  primary?: boolean;
  /** The trigger is a bare icon, and the menu lines up with its left edge. */
  icon?: boolean;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const last = useRef(false);
  function show(fromEnd = false) {
    last.current = fromEnd;
    setContainer(button.current?.closest('dialog') ?? document.body);
    setOpen(true);
  }
  function close() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }
  function items() {
    return Array.from(
      list.current!.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>(
        ':scope > button, :scope > a[href], :scope > .ui-menu-item > button:not(.ui-info-tip-btn), :scope > .ui-menu-item > a[href]',
      ),
    );
  }
  useLayoutEffect(() => {
    const menu = list.current,
      anchor = button.current;
    if (!open || !menu || !anchor) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = window.innerHeight;
      menu.style.left =
        Math.max(
          8,
          Math.min(width - menu.offsetWidth - 8, icon ? rect.left : rect.right - menu.offsetWidth),
        ) + 'px';
      const below = rect.bottom + 4;
      menu.style.top =
        Math.max(
          8,
          below + menu.offsetHeight <= height - 8 ? below : rect.top - menu.offsetHeight - 4,
        ) + 'px';
    };
    place();
    const options = items();
    for (const item of options) {
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
    }
    const first = options.filter((i) => !i.matches(':disabled')).at(last.current ? -1 : 0);
    (first ?? menu).focus({ preventScroll: true });
    menu.scrollTop = last.current ? menu.scrollHeight : 0;
    const away = (e: Event) => {
      if (menu.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
      // A pointer click on blank space has no other focus destination.
      if (e.type === 'pointerdown') close();
      else setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);
  const control = (
    <button
      type="button"
      className={
        icon ? 'ui-icon-trigger' : 'button ui-trigger ' + (primary ? 'primary' : 'secondary')
      }
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      aria-haspopup="menu"
      aria-controls={open ? id : undefined}
      aria-expanded={open}
      ref={button}
      onClick={() => {
        if (open) close();
        else show();
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          show(e.key === 'ArrowUp');
        }
        if (open && e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      {trigger}
      {!icon && <ChevronDown size={15} aria-hidden="true" />}
    </button>
  );
  return (
    <>
      {tip ? (
        <ActionWithTip id={tip} label={'About ' + label}>
          {control}
        </ActionWithTip>
      ) : (
        control
      )}
      {container &&
        createPortal(
          <div
            className="ui-menu"
            id={id}
            tabIndex={-1}
            ref={list}
            role={open ? 'menu' : undefined}
            aria-label={open ? label : undefined}
            onClickCapture={(e) => {
              if (open && (e.target as Element).closest('[role=menuitem]:not(:disabled)')) close();
            }}
            onKeyDown={(e) => {
              if (!open) return;
              if (e.key === ' ' && e.target instanceof HTMLAnchorElement) {
                e.preventDefault();
                e.target.click();
                return;
              }
              if (e.key === 'Tab') {
                close();
                return;
              }
              if (moveFocus(e.key, items(), document.activeElement, close)) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
          >
            {children}
          </div>,
          container,
        )}
    </>
  );
}
