import { Check, Snowflake } from 'lucide-react';
import { Menu } from '../ui/Menu';
import { InfoTip } from '../ui/InfoTip';
import { themes, snowfall, type Choices } from './preferences';
import type { Winter } from './Festive';
import './Controls.css';

export default function Controls({
  choices,
  change,
  accountMenu,
}: Winter & { accountMenu: boolean }) {
  function options<K extends keyof Choices>(key: K, labels: Record<Choices[K], string>) {
    const buttons = (Object.keys(labels) as Choices[K][]).map((value) => {
      const selected = choices[key] === value;
      const label = labels[value];
      return (
        <button
          key={key + value}
          type="button"
          data-readonly-allow="1"
          role={accountMenu ? 'menuitemradio' : undefined}
          aria-checked={accountMenu ? selected : undefined}
          aria-label={key === 'snow' ? 'Snow: ' + label : label}
          aria-pressed={accountMenu ? undefined : selected}
          className={selected ? 'is-selected' : ''}
          onClick={() => change({ ...choices, [key]: value })}
        >
          {!accountMenu && (
            <Check
              size={14}
              aria-hidden="true"
              style={{ visibility: selected ? 'visible' : 'hidden' }}
            />
          )}
          {label}
        </button>
      );
    });
    const title = key === 'theme' ? 'Festive theme' : 'Snow';
    return (
      <>
        <div className="account-menu-heading" role="presentation">
          {title}
          {key === 'theme' && <InfoTip id="account.festive" />}
        </div>
        {accountMenu ? (
          <div className="theme-seg" role="group" aria-label={title}>
            {buttons}
          </div>
        ) : (
          buttons
        )}
      </>
    );
  }
  const fields = (
    <>
      {options('theme', themes)}
      {options('snow', snowfall)}
    </>
  );
  if (accountMenu) return <div className="festive-options">{fields}</div>;
  return (
    <span className="festive-menu" data-readonly-allow="1">
      <Menu icon label="Festive theme" trigger={<Snowflake size={18} aria-hidden="true" />}>
        {fields}
      </Menu>
    </span>
  );
}
