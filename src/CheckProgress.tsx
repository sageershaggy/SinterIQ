import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Circle, CircleX } from 'lucide-react';
import {
  checkLabels,
  checkPercent,
  checkSteps,
  checkStepLabel,
  checkStepNumber,
  checkTiming,
  type CheckProgress,
} from '../shared/check-progress';
import { ApiError, api, cancelRequest, endRequest, startRequest, type ActiveRequest } from './api';

const POLL_MS = 3000;

interface ProgressSubscriber {
  active: boolean;
  followQualify: boolean;
  onQualifyFinished?: () => void;
  onChange: () => void;
}

interface SharedProgressPoller {
  readonly base: string;
  readonly subscribers: Set<ProgressSubscriber>;
  readonly activeReq: ActiveRequest;
  pollTimer: number | undefined;
  tickTimer: number | undefined;
  seen: { at: number; value: CheckProgress } | null;
  probedOnce: boolean;
  followingQualify: boolean;
  sync: () => void;
}

const pollers = new Map<string, SharedProgressPoller>();

function acquirePoller(base: string): SharedProgressPoller {
  const existing = pollers.get(base);
  if (existing) return existing;

  const poller: SharedProgressPoller = {
    base,
    subscribers: new Set(),
    activeReq: { current: null },
    pollTimer: undefined,
    tickTimer: undefined,
    seen: null,
    probedOnce: false,
    followingQualify: false,
    sync() {
      if (poller.subscribers.size === 0) {
        cancelRequest(poller.activeReq);
        window.clearInterval(poller.pollTimer);
        window.clearInterval(poller.tickTimer);
        poller.pollTimer = undefined;
        poller.tickTimer = undefined;
        pollers.delete(base);
        return;
      }
      let anyActive = false;
      let anyFollowQualify = false;
      for (const sub of poller.subscribers) {
        if (sub.active) anyActive = true;
        if (sub.followQualify) anyFollowQualify = true;
      }
      if (!anyFollowQualify) poller.followingQualify = false;
      const shouldPoll =
        anyActive || poller.followingQualify || (anyFollowQualify && !poller.probedOnce);
      const anyShowing = anyActive || (anyFollowQualify && poller.followingQualify);
      if (!anyShowing) poller.seen = null;

      if (shouldPoll) {
        if (poller.pollTimer === undefined) {
          void load();
          poller.pollTimer = window.setInterval(() => void load(), POLL_MS);
        }
      } else {
        if (poller.pollTimer !== undefined) {
          window.clearInterval(poller.pollTimer);
          poller.pollTimer = undefined;
        }
        cancelRequest(poller.activeReq);
      }

      if (anyShowing && poller.seen) {
        if (poller.tickTimer === undefined) {
          poller.tickTimer = window.setInterval(notify, 1000);
        }
      } else if (poller.tickTimer !== undefined) {
        window.clearInterval(poller.tickTimer);
        poller.tickTimer = undefined;
      }
    },
  };

  function notify() {
    for (const sub of [...poller.subscribers]) sub.onChange();
  }

  function load() {
    if (poller.activeReq.current || poller.subscribers.size === 0) return;
    const controller = startRequest(poller.activeReq);
    return api<{ progress: CheckProgress | null }>(base + '/dna/progress', {
      signal: controller.signal,
    })
      .then(({ progress: value }) => {
        if (poller.activeReq.current !== controller || poller.subscribers.size === 0) return;
        poller.probedOnce = true;
        let anyFollowQualify = false;
        let anyActive = false;
        for (const sub of poller.subscribers) {
          if (sub.followQualify) anyFollowQualify = true;
          if (sub.active) anyActive = true;
        }
        const wasFollowing = poller.followingQualify;
        const nowQualify = anyFollowQualify && Boolean(value?.qualify);
        poller.followingQualify = nowQualify;
        // Nothing is running once the last step is done; the bar stays until the result is in.
        if (value) {
          poller.seen = { at: Date.now(), value };
        } else if (!anyActive && !nowQualify) {
          poller.seen = null;
        }
        poller.sync();
        notify();
        if (wasFollowing && !nowQualify) {
          for (const sub of [...poller.subscribers]) {
            if (sub.followQualify && !sub.active) sub.onQualifyFinished?.();
          }
        }
      })
      .catch((err) => {
        if (
          poller.activeReq.current === controller &&
          err instanceof ApiError &&
          (err.status === 401 || err.status === 403 || err.status === 404)
        ) {
          // Refused or gone: there is nothing left to follow.
          const wasFollowing = poller.followingQualify;
          poller.probedOnce = true;
          poller.followingQualify = false;
          poller.sync();
          notify();
          if (wasFollowing)
            for (const sub of [...poller.subscribers])
              if (sub.followQualify && !sub.active) sub.onQualifyFinished?.();
        }
      })
      .finally(() => {
        endRequest(poller.activeReq, controller);
      });
  }

  pollers.set(base, poller);
  return poller;
}

/**
 * Follows the check that runs on this company while `active` (or while an already-started company
 * check is discovered when `followQualify` is set), sharing one `/dna/progress` poller per company.
 */
export function useCheckProgress(
  base: string,
  active: boolean,
  options?: {
    followQualify?: boolean;
    onQualifyFinished?: () => void;
  },
) {
  const followQualify = Boolean(options?.followQualify);
  const onQualifyFinishedRef = useRef(options?.onQualifyFinished);
  onQualifyFinishedRef.current = options?.onQualifyFinished;
  const [progress, setProgress] = useState<CheckProgress | null>(null);
  const [following, setFollowing] = useState(false);
  const last = useRef<CheckProgress | null>(null);
  const subRef = useRef<ProgressSubscriber | null>(null);

  useEffect(() => {
    const poller = acquirePoller(base);
    let wasShowing = false;
    const readState = () => {
      const nextFollowing = sub.followQualify && poller.followingQualify;
      const showing = sub.active || nextFollowing;
      if (showing && !wasShowing) last.current = null;
      wasShowing = showing;
      setFollowing(nextFollowing);
      if (showing && poller.seen) {
        last.current = poller.seen.value;
        setProgress({
          ...poller.seen.value,
          step_ms: poller.seen.value.step_ms + Date.now() - poller.seen.at,
        });
      } else if (!showing) {
        setProgress(null);
      }
    };
    const sub: ProgressSubscriber = {
      active,
      followQualify,
      onQualifyFinished: () => onQualifyFinishedRef.current?.(),
      onChange: readState,
    };
    subRef.current = sub;
    poller.subscribers.add(sub);
    poller.sync();
    readState();
    return () => {
      subRef.current = null;
      poller.subscribers.delete(sub);
      poller.sync();
      setFollowing(false);
      setProgress(null);
    };
  }, [base]);

  useEffect(() => {
    const sub = subRef.current;
    const poller = pollers.get(base);
    if (!sub || !poller) return;
    const prevShowing = sub.active || (sub.followQualify && poller.followingQualify);
    sub.active = active;
    sub.followQualify = followQualify;
    poller.sync();
    const nextFollowing = sub.followQualify && poller.followingQualify;
    const showing = sub.active || nextFollowing;
    if (showing && !prevShowing) last.current = null;
    setFollowing(nextFollowing);
    if (!showing) setProgress(null);
    else if (poller.seen) {
      last.current = poller.seen.value;
      setProgress({
        ...poller.seen.value,
        step_ms: poller.seen.value.step_ms + Date.now() - poller.seen.at,
      });
    }
  }, [base, active, followQualify]);

  return { progress, last, following };
}

/** "Stopped at …" in front of the reason, when the check had begun. */
export function stoppedAt(last: CheckProgress | null, message: string) {
  return last ? 'Stopped at "' + checkLabels[last.step] + '". ' + message : message;
}

/** A queue can have completed steps without another step running yet. */
export function ProgressSteps({
  labels,
  completed,
  current,
  stopped,
  detail,
}: {
  labels: readonly string[];
  completed: number;
  current?: number;
  stopped?: number;
  detail?: string;
}) {
  return (
    <ol className="progress-steps" aria-label="Steps">
      {labels.map((label, i) => {
        const done = i < completed;
        const Icon = done ? Check : i === stopped ? CircleX : i === current ? ArrowRight : Circle;
        return (
          <li key={label} aria-current={i === current ? 'step' : undefined}>
            <Icon size={15} aria-hidden="true" />
            <span>
              {done && <span className="visually-hidden">Done. </span>}
              {done && i === current && <strong>Retrying </strong>}
              {/* The page looks every few seconds, so it can miss the last step before a failure. */}
              {i === stopped && <strong>Stopped at or after </strong>}
              {label}
              {i === current && detail && <span className="check-progress-time"> · {detail}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function CheckProgressBar({ progress }: { progress: CheckProgress }) {
  const furthest = useRef({ id: progress.id, percent: 0, step: 0 });
  if (furthest.current.id !== progress.id)
    furthest.current = { id: progress.id, percent: 0, step: 0 };
  // A second engine starting over must not move the bar back or undo completed steps.
  const percent = Math.max(furthest.current.percent, checkPercent(progress));
  const step = Math.max(furthest.current.step, checkSteps.indexOf(progress.step));
  furthest.current = { id: progress.id, percent, step };
  const steps = progress.qualify ? checkSteps : checkSteps.slice(0, 3);
  const label = checkStepLabel(progress);
  const timing = checkTiming(progress);
  const reading = progress.step === 'reading';
  return (
    <div className="check-progress">
      <div className="check-progress-line">
        <span>
          <strong>{label}</strong> <small>{checkStepNumber(progress)}</small>
        </span>
        <span className="visually-hidden" role="status">
          {checkStepNumber(progress)}. {checkLabels[progress.step]}
        </span>
        {!reading && <span className="check-progress-time">{timing}</span>}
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
      <ProgressSteps
        labels={steps.map((s) => checkLabels[s])}
        completed={step}
        current={checkSteps.indexOf(progress.step)}
        detail={reading ? timing : undefined}
      />
      <p>You can leave this page. The result will be saved here.</p>
    </div>
  );
}
