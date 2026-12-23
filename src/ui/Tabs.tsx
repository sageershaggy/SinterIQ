import type { ReactNode } from 'react';
import { useId, useLayoutEffect, useRef } from 'react';
import { TipButton } from './InfoTip';
import { moveFocus } from './keyboard';
export function Tabs({
  label,
  tabs,
  value,
  onChange,
  renderHeader,
}: {
  label: string;
  tabs: { id: string; label: string; hint?: string; content: ReactNode }[];
  value: string;
  onChange: (id: string) => void;
  renderHeader?: (tabList: ReactNode) => ReactNode;
}) {
  const prefix = useId();
  const active = useRef<HTMLButtonElement>(null);
  const previous = useRef(value);
  useLayoutEffect(() => {
    // A link inside a panel can switch tabs and unmount the focused control.
    if (previous.current !== value && document.activeElement === document.body)
      active.current?.focus();
    previous.current = value;
  }, [value]);
  const tabList = (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return;
        const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
        if (moveFocus(e.key, buttons, document.activeElement)) {
          e.preventDefault();
          buttons.find((b) => b === document.activeElement)?.click();
        }
      }}
    >
      {tabs.map((t) => (
        <TipButton
          type="button"
          role="tab"
          tip={t.hint}
          ref={value === t.id ? active : undefined}
          key={t.id}
          aria-selected={value === t.id}
          id={prefix + t.id}
          aria-controls={prefix + '-panel-' + t.id}
          tabIndex={value === t.id ? 0 : -1}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </TipButton>
      ))}
    </div>
  );
  return (
    <div className="ui-tabs">
      {renderHeader ? renderHeader(tabList) : tabList}
      {tabs.map((t) => (
        <div
          role="tabpanel"
          tabIndex={0}
          key={t.id}
          id={prefix + '-panel-' + t.id}
          hidden={t.id !== value}
          aria-labelledby={prefix + t.id}
        >
          {value === t.id && t.content}
        </div>
      ))}
    </div>
  );
}
