import type { ReactNode } from 'react';
import { useRef, useLayoutEffect } from 'react';
import { Check } from 'lucide-react';

export function Path({
  steps,
  guidance,
  action,
  label = 'Company stage',
}: {
  steps: readonly {
    stage: string;
    label: string;
    state: string;
    onSelect?: () => void;
    selected?: boolean;
  }[];
  guidance?: ReactNode;
  action?: ReactNode;
  label?: string;
}) {
  const ref = useRef<HTMLOListElement>(null);
  const active = steps.find((s) => s.state.startsWith('current'))?.stage;
  useLayoutEffect(() => {
    const list = ref.current!;
    const current = list.querySelector<HTMLElement>('[aria-current]');
    if (!current) return;
    const center = () => {
      list.scrollLeft = current.offsetLeft - (list.clientWidth - current.offsetWidth) / 2;
    };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(list);
    return () => observer.disconnect();
  }, [active]);
  return (
    <div className="ui-path">
      <ol ref={ref} aria-label={label} tabIndex={0}>
        {steps.map((s) => (
          <li
            key={s.stage}
            data-state={s.state}
            aria-current={s.stage === active ? 'step' : undefined}
          >
            {s.onSelect ? (
              <button type="button" aria-pressed={s.selected} onClick={s.onSelect}>
                {s.state === 'done' && <Check size={14} aria-hidden="true" />}
                {s.label}
              </button>
            ) : (
              <>
                {s.state === 'done' && <Check size={14} aria-label="Completed" />}
                {s.label}
              </>
            )}
          </li>
        ))}
      </ol>
      {guidance && (
        <details open>
          <summary aria-label="Guidance" title="Show or hide guidance">
            <span className="hide-guidance">Hide</span>
            <span className="show-guidance">Show guidance</span>
          </summary>
          {guidance}
        </details>
      )}
      {action}
    </div>
  );
}
