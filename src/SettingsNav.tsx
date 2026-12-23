import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import {
  searchSettings,
  type SettingsGroup,
  type SettingsSection,
} from '../shared/settings-sections';
import './SettingsNav.css';

export function SettingsNav({
  groups,
  section,
  overviewSearch,
}: {
  groups: SettingsGroup[];
  section: SettingsSection;
  overviewSearch?: string;
}) {
  const [localSearch, setSearch] = useState('');
  const search = overviewSearch ?? localSearch;
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef(section);
  const matches = searchSettings(groups, search);
  const hasCurrent = matches.some(({ items }) => items.some(({ id }) => id === section));

  useEffect(() => {
    if (previous.current !== section) {
      previous.current = section;
      window.scrollTo(0, 0);
    }
    const menu = list.current;
    const current = menu?.querySelector<HTMLElement>('[aria-current]');
    if (!menu || !current || search) return;
    const top = current.offsetTop;
    if (top < menu.scrollTop || top + current.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = top - menu.clientHeight / 2;
    }
  }, [section, search]);

  return (
    <nav className="settings-nav" aria-label="Settings sections" data-readonly-allow="1">
      {overviewSearch === undefined && <label className="settings-search">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          aria-label="Find a setting"
          placeholder="Find a setting"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>}
      {matches.length === 0 ? (
        <p className="muted" role="status">
          No settings found.
        </p>
      ) : (
        <>
          <div className="settings-links" ref={list}>
            {matches.map(({ label, items }) => (
              <div key={label}>
                <h2>{label}</h2>
                {items.map((item) => (
                  <a
                    key={item.id}
                    href={'#settings?section=' + item.id}
                    aria-current={section === item.id ? 'page' : undefined}
                    onClick={() => setSearch('')}
                  >
                    {item.label}
                  </a>
                ))}
              </div>
            ))}
          </div>
          <select
            aria-label="Settings section"
            value={hasCurrent ? section : ''}
            onChange={(event) => {
              window.location.hash = 'settings?section=' + event.target.value;
              setSearch('');
            }}
          >
            {!hasCurrent && (
              <option value="" disabled>
                Choose a section
              </option>
            )}
            {matches.map(({ label, items }) => (
              <optgroup key={label} label={label}>
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </>
      )}
    </nav>
  );
}
