import { useEffect, useRef, useState } from 'react';
import {
  checkPercent,
  checkStepLabel,
  checkStepNumber,
  checkTiming,
  type CheckProgress,
} from '../shared/check-progress';
import { api, cancelRequest, endRequest, startRequest, type ActiveRequest } from './api';

const POLL_MS = 3000;

/**
 * Follows the check that runs on this company while `active`. `last` keeps the step it was on, so
 * a failure can say where it stopped.
 */
export function useCheckProgress(base: string, active: boolean) {
  const [progress, setProgress] = useState<CheckProgress | null>(null);
  const last = useRef<CheckProgress | null>(null);
  useEffect(() => {
    if (!active) return;
    last.current = null;
    let cancelled = false;
    const activeReq: ActiveRequest = { current: null };
    let seen: { at: number; value: CheckProgress } | null = null;
    const show = () => {
      if (seen) setProgress({ ...seen.value, step_ms: seen.value.step_ms + Date.now() - seen.at });
    };
    const load = () => {
      if (activeReq.current || cancelled) return;
      const controller = startRequest(activeReq);
      return api<{ progress: CheckProgress | null }>(base + '/dna/progress', {
        signal: controller.signal,
      })
        .then(({ progress: value }) => {
          // Nothing is running once the last step is done; the bar stays until the result is in.
          if (cancelled || activeReq.current !== controller || !value) return;
          seen = { at: Date.now(), value };
          last.current = value;
          show();
        })
        .catch(() => undefined)
        .finally(() => {
          endRequest(activeReq, controller);
        });
    };
    void load();
    const poll = window.setInterval(() => void load(), POLL_MS);
    const tick = window.setInterval(show, 1000);
    return () => {
      cancelled = true;
      cancelRequest(activeReq);
      window.clearInterval(poll);
      window.clearInterval(tick);
      setProgress(null);
    };
  }, [base, active]);
  return { progress, last };
}

/** "Stopped at …" in front of the reason, when the check had begun. */
export function stoppedAt(last: CheckProgress | null, message: string) {
  return last ? 'Stopped at "' + checkStepLabel(last) + '". ' + message : message;
}

export function CheckProgressBar({ progress }: { progress: CheckProgress }) {
  const furthest = useRef({ id: progress.id, percent: 0 });
  if (furthest.current.id !== progress.id) furthest.current = { id: progress.id, percent: 0 };
  // A second engine starting over must not move the bar back.
  const percent = Math.max(furthest.current.percent, checkPercent(progress));
  furthest.current.percent = percent;
  const label = checkStepLabel(progress);
  return (
    <div className="check-progress">
      <div className="check-progress-line">
        <span role="status">
          <strong>{label}</strong> <small>{checkStepNumber(progress)}</small>
        </span>
        <span className="check-progress-time">{checkTiming(progress)}</span>
      </div>
      <div
        className="check-progress-bar"
        role="progressbar"
        aria-label="Company check"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={label}
      >
        <i style={{ width: percent + '%' }} />
      </div>
      <p>You can leave this page. The result will be saved here.</p>
    </div>
  );
}
