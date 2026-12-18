import type { ReactNode } from 'react';
import { useId, useRef, useLayoutEffect } from 'react';
import { X } from 'lucide-react';
import { trapFocus } from './keyboard';

export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    dialog.showModal();
    // Preserve the form dialogs' first-field focus. Avoid hidden controls and
    // keep an explicit autofocus choice when the form supplies one.
    if (!dialog.querySelector('[autofocus]')) {
      Array.from(dialog.querySelectorAll<HTMLElement>('input,select,textarea'))
        .find((el) => !el.matches(':disabled') && el.getClientRects().length)
        ?.focus();
    }
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={'modal ui-modal' + (wide ? ' modal-wide' : '')}
      aria-labelledby={id}
      aria-modal="true"
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      onKeyDown={(e) => {
        if (
          e.key !== 'Tab' ||
          e.defaultPrevented ||
          (e.target as Element).closest('dialog') !== e.currentTarget
        )
          return;
        const controls = Array.from(
          e.currentTarget.querySelectorAll<HTMLElement>(
            'a[href],button,input,select,textarea,[tabindex],[contenteditable],summary',
          ),
        ).filter(
          (el) =>
            el.tabIndex >= 0 &&
            !el.matches(':disabled') &&
            !el.closest('[inert]') &&
            getComputedStyle(el).visibility === 'visible' &&
            el.getClientRects().length > 0,
        );
        if (trapFocus(controls, document.activeElement, e.shiftKey)) e.preventDefault();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
