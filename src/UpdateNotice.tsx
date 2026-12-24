import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { BuildInfo } from '../shared/build';
import { TipButton } from './ui/InfoTip';

const CHECK_MS = 5 * 60_000;

export function isOtherBuild(loaded?: BuildInfo, current?: BuildInfo) {
  return Boolean(loaded?.sha && current?.sha && loaded.sha !== current.sha);
}

/**
 * A tab left open keeps running the release it was opened with. This says when the server has moved
 * on. It never reloads by itself, because someone may be writing.
 */
export function UpdateNotice({ loaded }: { loaded?: BuildInfo }) {
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    if (!loaded || outdated) return;
    let cancelled = false;
    let inFlight = false;
    let controller: AbortController | null = null;
    let last = Date.now();
    const check = () => {
      if (document.hidden || inFlight || cancelled) return;
      inFlight = true;
      last = Date.now();
      controller = new AbortController();
      fetch('/api/health', { signal: controller.signal })
        .then((response) => response.json())
        .then((health: { build?: BuildInfo }) => {
          if (!cancelled && isOtherBuild(loaded, health.build)) setOutdated(true);
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    };
    const shown = () => {
      if (Date.now() - last >= CHECK_MS) check();
    };
    const timer = window.setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', shown);
    return () => {
      cancelled = true;
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [loaded, outdated]);
  if (!outdated) return null;
  return (
    <div className="alert agy-banner" role="status">
      <RefreshCw size={16} aria-hidden="true" />
      <span>IMT has been updated. Save what you are writing, then reload this page.</span>
      <TipButton
        tip="Loads the new release of IMT. Text you have not saved is lost."
        type="button"
        className="button secondary small"
        onClick={() => window.location.reload()}
      >
        Reload
      </TipButton>
    </div>
  );
}
