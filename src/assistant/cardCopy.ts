import { useEffect, useState } from 'react';
import { formatUsd } from '../../shared/ai-cost';
import type { Action } from './ActionCard';

/** "Move stage" becomes "move stage"; a leading acronym such as "BDA" stays as it is. */
function lowerFirst(text: string) {
  return /^[A-Z][^A-Z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
}

/** The card title: what IMT proposes, in the person's words. */
export function wantsTo(what: string) {
  return 'IMT wants to: ' + lowerFirst(what.trim());
}

/** Whole minutes left, rounded up, never below zero. */
export function minutesLeft(until: number, now: number) {
  return Math.max(0, Math.ceil((until - now) / 60_000));
}

/** "Expires in 14 min", relative to now. */
export function expiryLine(expiresAt: number | undefined, now: number) {
  if (!expiresAt) return 'Open';
  if (now >= expiresAt) return 'Expired';
  const left = expiresAt - now;
  return left < 60_000
    ? 'Expires in under a minute'
    : `Expires in ${minutesLeft(expiresAt, now)} min`;
}

/** The Undo button with the minutes left of its ten-minute window. */
export function undoLabel(until: number, now: number) {
  return `Undo · ${minutesLeft(until, now)} min`;
}

/** Wake only when a displayed minute changes, including the exact deadline. */
export function useCountdown(until?: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!until) return;
    let timer: number;
    function tick(deadline: number) {
      const time = Date.now();
      setNow(time);
      const left = deadline - time;
      if (left > 0) timer = window.setTimeout(() => tick(deadline), left % 60_000 || 60_000);
    }
    tick(until);
    return () => window.clearTimeout(timer);
  }, [until]);
  return now;
}

/** One plain sentence for each saved failure code. Never a raw code and never "Failed". */
export function failureSentence(code?: string) {
  switch (code) {
    case 'provider_error':
      return 'The provider didn’t return a usable answer.';
    case 'limit':
      return 'The usage limit was reached.';
    case 'permission':
      return 'You don’t have permission to make this change.';
    case 'stale':
      return 'The record changed after IMT prepared this.';
    case 'not_found':
      return 'One of the records is no longer available.';
    case 'invalid_input':
      return 'Some of the details were not valid.';
    case 'expired':
      return 'Proposals stay open for 15 minutes.';
    default:
      return 'Something stopped it before it finished.';
  }
}

export interface Recovery {
  title: string;
  reason: string;
  /** Whether anything was saved or charged, when IMT knows. */
  outcome: string;
  expired: boolean;
}

/** What an expired or failed card says, in plain words. */
export function recoveryCopy(action: Action, status: 'expired' | 'failed'): Recovery {
  const expired = status === 'expired' || action.failure_code === 'expired';
  const company = action.company;
  const what = company
    ? company.kind === 'fill_details'
      ? 'Research'
      : 'Company search'
    : action.change
      ? 'This change'
      : 'This assignment';
  const spent = company && 'actual_micros' in company ? company.actual_micros : undefined;
  if (expired && action.failure_code === 'unverified')
    return {
      title: 'This proposal expired',
      reason: failureSentence('expired'),
      outcome: 'IMT couldn’t check whether it was confirmed elsewhere. Reload the page to see.',
      expired,
    };
  let outcome = company ? 'No company changes were saved.' : 'Nothing was changed.';
  if (typeof spent === 'number') {
    outcome +=
      spent > 0
        ? ' Recorded AI cost was ' + formatUsd(spent / 1e6) + '.'
        : 'No AI cost was recorded.';
  }
  return {
    title: expired ? 'This proposal expired' : `${what} didn’t finish`,
    reason: failureSentence(expired ? 'expired' : action.failure_code),
    outcome,
    expired,
  };
}
