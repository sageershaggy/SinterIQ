import {
  Component,
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { inSeason, readChoices, resolveSeason, saveChoices, type Choices } from './preferences';

const Controls = lazy(() => import('./Controls'));
const Decorations = lazy(() => import('./Decorations'));

export type Winter = {
  account: number;
  date: Date;
  choices: Choices;
  change: (next: Choices) => void;
  rail: RefObject<HTMLCanvasElement | null>;
  snowman: RefObject<HTMLButtonElement | null>;
  narrow: boolean;
};
const Context = createContext<Winter | null>(null);

/** Decoration only: if it cannot load or draw, the workspace carries on without it. */
class Optional extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function FestiveProvider({ account, children }: { account: number; children: ReactNode }) {
  const [date, setDate] = useState(() => new Date());
  const [saved, setSaved] = useState<Choices | null>(() =>
    inSeason(date) ? readChoices(account) : null,
  );
  const rail = useRef<HTMLCanvasElement>(null);
  const snowman = useRef<HTMLButtonElement>(null);
  const [narrow, setNarrow] = useState(false);
  const off = saved?.theme === 'off';
  const snowing = saved && saved.snow !== 'off' && !!resolveSeason(date, saved.theme);
  useEffect(() => {
    if (!snowing) return;
    const drawer = window.matchMedia('(max-width: 900px)');
    const update = () => setNarrow(drawer.matches);
    update();
    drawer.addEventListener('change', update);
    return () => drawer.removeEventListener('change', update);
  }, [snowing]);

  useEffect(() => {
    // When explicitly Off, the shell's normal renders (including tab focus)
    // can check menu availability without a separate clock or listeners.
    if (off) return;
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      const now = new Date();
      setDate((previous) => (previous.toDateString() === now.toDateString() ? previous : now));
      if (inSeason(now)) setSaved((previous) => previous ?? readChoices(account));
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [account, off]);

  function change(next: Choices) {
    if (off) setDate(new Date());
    setSaved(next);
    saveChoices(account, next);
  }
  const value =
    saved && inSeason(off ? new Date() : date)
      ? { account, date, choices: saved, change, rail, snowman, narrow }
      : null;
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function FestiveSlot({
  place,
  name,
}: {
  place: 'menu' | 'account' | 'sky' | 'sidebar' | 'tree' | 'today';
  name?: string;
}) {
  const winter = useContext(Context);
  if (!winter) return null;
  const season = resolveSeason(winter.date, winter.choices.theme);
  return (
    <Optional>
      <Suspense fallback={null}>
        {place === 'menu' || place === 'account' ? (
          <Controls {...winter} accountMenu={place === 'account'} />
        ) : (
          season && <Decorations {...winter} place={place} season={season} name={name} />
        )}
      </Suspense>
    </Optional>
  );
}
