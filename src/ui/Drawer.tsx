import type { ReactNode } from 'react';
import { useLayoutEffect, useRef } from 'react';
import { trapFocus } from './keyboard';

const FOCUSABLE_SELECTOR =
  'a[href],button,input,select,textarea,[tabindex],[contenteditable],summary';

export function visibleFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(':disabled') &&
      !el.closest('[inert]') &&
      getComputedStyle(el).visibility === 'visible' &&
      el.getClientRects().length > 0,
  );
}

/**
 * Accessible modal drawer backed by native `<dialog>` (`showModal()`).
 * Moves focus into the drawer on open, traps Tab/Shift+Tab, dismisses on Escape
 * or backdrop click, and restores focus to the trigger element on close.
 */
export function Drawer({
  className = '',
  ariaLabel,
  ariaLabelledBy,
  onClose,
  children,
}: {
  className?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  onClose?: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const previous = document.activeElement;
    if (typeof dialog.showModal === 'function' && !dialog.open) {
      dialog.showModal();
    }
    const first = visibleFocusable(dialog)[0];
    if (first) first.focus();
    else dialog.focus();
    return () => {
      if (dialog.open) dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={'ui-drawer' + (className ? ' ' + className : '')}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-modal="true"
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      onKeyDown={(e) => {
        if (
          e.key !== 'Tab' ||
          e.defaultPrevented ||
          (e.target as Element).closest('dialog') !== e.currentTarget
        ) {
          return;
        }
        const controls = visibleFocusable(e.currentTarget);
        if (trapFocus(controls, document.activeElement, e.shiftKey)) e.preventDefault();
      }}
    >
      {children}
    </dialog>
  );
}
