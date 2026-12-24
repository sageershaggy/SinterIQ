import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import { actionHelp, type ActionHelpId } from '../../shared/action-help';

export type TipPlacement = 'auto' | 'right';

// Scripted focus can inherit :focus-visible from the previous keyboard action.
export function focusWithoutTip(element?: HTMLElement | null) {
  if (!element) return;
  element.dataset.skipFocusTip = '1';
  try {
    element.focus();
  } finally {
    delete element.dataset.skipFocusTip;
  }
}

function showFocusTip(element: HTMLElement) {
  return !element.dataset.skipFocusTip && element.matches(':focus-visible');
}

function placeTooltip(
  anchor: HTMLElement,
  tip: HTMLElement,
  placement: TipPlacement,
) {
  const rect = anchor.getBoundingClientRect();
  const width = document.documentElement.clientWidth;
  const height = window.innerHeight;
  const tipW = tip.offsetWidth;
  const tipH = tip.offsetHeight;
  const pad = 8;

  const utilities = document.querySelector<HTMLElement>('.ui-utilities');
  const utilRect = utilities ? utilities.getBoundingClientRect() : null;

  const overlapsUtilities = (left: number, top: number) => {
    if (!utilRect || utilRect.width === 0 || utilRect.height === 0) return false;
    return (
      left < utilRect.right + 4 &&
      left + tipW > utilRect.left - 4 &&
      top < utilRect.bottom + 4 &&
      top + tipH > utilRect.top - 4
    );
  };

  if (placement === 'right') {
    const rightSpace = width - rect.right - pad * 2;
    if (rightSpace >= Math.min(tipW, 180)) {
      const left = Math.min(width - tipW - pad, rect.right + 8);
      let top = Math.max(pad, Math.min(height - tipH - pad, rect.top + (rect.height - tipH) / 2));
      if (overlapsUtilities(left, top) && utilRect) {
        top = Math.max(pad, utilRect.top - tipH - 8);
      }
      tip.style.left = left + 'px';
      tip.style.top = top + 'px';
      return;
    }
  }

  let left = rect.left + rect.width / 2 - tipW / 2;
  left = Math.max(pad, Math.min(width - tipW - pad, left));

  const above = rect.top - tipH - 8;
  const below = rect.bottom + 8;
  const fitsBelow = below + tipH <= height - pad && !overlapsUtilities(left, below);
  const fitsAbove = above >= pad && !overlapsUtilities(left, above);

  let top: number;
  if (fitsAbove && !fitsBelow) {
    top = above;
  } else if (fitsBelow) {
    top = below;
  } else if (above >= pad) {
    top = above;
  } else if (utilRect && overlapsUtilities(left, below)) {
    top = Math.max(pad, utilRect.top - tipH - 8);
  } else {
    top = Math.max(pad, Math.min(height - tipH - pad, below));
  }

  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

export function FloatingTip({
  id,
  text,
  open,
  anchorRef,
  placement = 'auto',
}: {
  id: string;
  text: string;
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  placement?: TipPlacement;
}) {
  const tipRef = useRef<HTMLSpanElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!open || typeof document === 'undefined') {
      setContainer(null);
      return;
    }
    const anchor = anchorRef.current;
    setContainer(anchor?.closest('dialog') ?? document.body);
  }, [open, anchorRef]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const tip = tipRef.current;
    if (!open || !anchor || !tip) return;
    const reposition = () => placeTooltip(anchor, tip, placement);
    reposition();
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    };
  }, [open, container, anchorRef, placement, text]);

  if (!open || !text) return null;

  const bubble = (
    <span ref={tipRef} id={id} role="tooltip" className="ui-floating-tip">
      {text}
    </span>
  );

  if (!container) return bubble;
  return createPortal(bubble, container);
}

/**
 * Shared hover + keyboard focus tooltip controller for nav items, sub-nav items, and tabs.
 * Closes on pointer leave, blur, or Escape.
 */
export function useHoverTip(text: string | undefined, placement: TipPlacement = 'auto') {
  const id = useId();
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const show = useCallback(() => {
    if (text) setOpen(true);
  }, [text]);

  const hide = useCallback(() => {
    setOpen(false);
  }, []);

  const triggerProps = text
    ? {
        'aria-describedby': open ? id : undefined,
        onPointerEnter: (event: PointerEvent<HTMLElement>) => {
          if (event.pointerType !== 'touch') show();
        },
        onPointerLeave: (event: PointerEvent<HTMLElement>) => {
          if (event.pointerType !== 'touch') hide();
        },
        onFocus: (event: FocusEvent<HTMLElement>) => {
          if (showFocusTip(event.currentTarget)) show();
        },
        onBlur: () => hide(),
        onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            hide();
          }
        },
      }
    : {};

  const tip = text ? (
    <FloatingTip id={id} text={text} open={open} anchorRef={anchorRef} placement={placement} />
  ) : null;

  return { anchorRef, triggerProps, tip, open, close: hide };
}

export interface InfoTipProps {
  /** Action key from shared/action-help.ts. */
  id: ActionHelpId;
  /** Optional accessible label override. */
  label?: string;
  /** Optional placement preference. */
  placement?: TipPlacement;
  /** Only for unit tests verifying open tooltip markup; always false in app pages. */
  defaultOpen?: boolean;
  className?: string;
  /** Optional lock reason shown while the paired action button is disabled. */
  reason?: string;
}

/**
 * Small (i) info button placed next to a user action (never inside another button).
 * Shows the action explanation on hover, keyboard focus, and tap; closes on Escape or outside tap.
 */
export function InfoTip({
  id,
  label,
  placement = 'auto',
  defaultOpen = false,
  className,
  reason,
}: InfoTipProps) {
  const text = reason || actionHelp[id];
  const tipId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(defaultOpen);
  const [pinned, setPinned] = useState(defaultOpen);

  useEffect(() => {
    if (!open) return;
    const onOutside = (event: Event) => {
      const target = event.target as Node | null;
      if (target && buttonRef.current?.contains(target)) return;
      setPinned(false);
      setOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinned(false);
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function onPointerEnter(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType !== 'touch') setOpen(true);
  }

  function onPointerLeave(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType !== 'touch') {
      setPinned(false);
      setOpen(false);
    }
  }

  function onFocus(event: FocusEvent<HTMLButtonElement>) {
    if (showFocusTip(event.currentTarget)) setOpen(true);
  }

  function onBlur(_event: FocusEvent<HTMLButtonElement>) {
    setPinned(false);
    setOpen(false);
  }

  function onClick(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (pinned) {
      setPinned(false);
      setOpen(false);
    } else {
      setPinned(true);
      setOpen(true);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setPinned(false);
      setOpen(false);
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={className ? `ui-info-tip-btn ${className}` : 'ui-info-tip-btn'}
        aria-label={label ?? 'More info about this action'}
        aria-describedby={open ? tipId : undefined}
        aria-expanded={open}
        data-readonly-allow="1"
        data-action-help={id}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onFocus={onFocus}
        onBlur={onBlur}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <Info size={14} aria-hidden="true" />
      </button>
      <FloatingTip
        id={tipId}
        text={text}
        open={open}
        anchorRef={buttonRef}
        placement={placement}
      />
    </>
  );
}

/** Keeps an action button and its sibling InfoTip together when flex bars wrap. */
export function ActionWithTip({
  id,
  label,
  reason,
  className,
  children,
}: {
  id: ActionHelpId;
  label?: string;
  reason?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={className ? `ui-action-tip ${className}` : 'ui-action-tip'}>
      {children}
      <InfoTip id={id} label={label} reason={reason} />
    </span>
  );
}

function mergeRef<T>(external: Ref<T> | undefined, internal: RefObject<T | null>) {
  return (node: T | null) => {
    (internal as { current: T | null }).current = node;
    if (typeof external === 'function') external(node);
    else if (external && typeof external === 'object') {
      (external as { current: T | null }).current = node;
    }
  };
}

/**
 * Button that displays a short floating description on hover and keyboard focus.
 * Used for navigation items, sub-navigation buttons, and tabs.
 */
export function TipButton({
  tip,
  tipPlacement = 'auto',
  ref,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  onKeyDown,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  tip?: string;
  tipPlacement?: TipPlacement;
  ref?: Ref<HTMLButtonElement>;
}) {
  const tipId = useId();
  const innerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const describedBy =
    [rest['aria-describedby'], open && tip ? tipId : undefined].filter(Boolean).join(' ') ||
    undefined;

  return (
    <>
      <button
        {...rest}
        data-hover-tip={tip ? '1' : undefined}
        ref={mergeRef(ref, innerRef)}
        aria-describedby={describedBy}
        onPointerEnter={(event) => {
          if (tip && event.pointerType !== 'touch') setOpen(true);
          onPointerEnter?.(event);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') setOpen(false);
          onPointerLeave?.(event);
        }}
        onFocus={(event) => {
          if (tip && showFocusTip(event.currentTarget)) setOpen(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setOpen(false);
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            if (!event.currentTarget.closest('[role="menu"]')) event.stopPropagation();
            setOpen(false);
          }
          onKeyDown?.(event);
        }}
      />
      {tip && (
        <FloatingTip
          id={tipId}
          text={tip}
          open={open}
          anchorRef={innerRef}
          placement={tipPlacement}
        />
      )}
    </>
  );
}

/** Link that displays a short floating description on hover and keyboard focus. */
export function TipLink({
  tip,
  tipPlacement = 'auto',
  ref,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  onKeyDown,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  tip?: string;
  tipPlacement?: TipPlacement;
  ref?: Ref<HTMLAnchorElement>;
}) {
  const tipId = useId();
  const innerRef = useRef<HTMLAnchorElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const describedBy =
    [rest['aria-describedby'], open && tip ? tipId : undefined].filter(Boolean).join(' ') ||
    undefined;

  return (
    <>
      <a
        {...rest}
        ref={mergeRef(ref, innerRef)}
        aria-describedby={describedBy}
        onPointerEnter={(event) => {
          if (tip && event.pointerType !== 'touch') setOpen(true);
          onPointerEnter?.(event);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') setOpen(false);
          onPointerLeave?.(event);
        }}
        onFocus={(event) => {
          if (tip && showFocusTip(event.currentTarget)) setOpen(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setOpen(false);
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
          onKeyDown?.(event);
        }}
      />
      {tip && (
        <FloatingTip
          id={tipId}
          text={tip}
          open={open}
          anchorRef={innerRef}
          placement={tipPlacement}
        />
      )}
    </>
  );
}
