import { TipButton } from './ui/InfoTip';
import { Lock } from 'lucide-react';
import { defaultStage, lockedStages } from '../shared/stages';
import type { Lead } from '../shared/types';
import './GateLock.css';

export const GATE_MESSAGE = 'Check and qualify this company first.';
export const NOT_A_FIT_GATE_MESSAGE = 'This company was marked not a fit.';
export const CONTACT_LOCKED_NOTE = 'Email and phone open when the company is qualified';

export function isGateMessage(message: string | null | undefined): boolean {
  return message === GATE_MESSAGE || message === NOT_A_FIT_GATE_MESSAGE;
}

export function isLeadLocked(
  lead: Pick<Lead, 'stage' | 'pipeline_status' | 'contact_locked'> | null | undefined,
): boolean {
  if (!lead) return false;
  // A Manager or BDA may see the contact details of a company nobody may contact yet, so the stage decides.
  const stage = lead.stage || lead.pipeline_status;
  if (!stage) return lead.contact_locked ?? true;
  return lockedStages.includes(stage);
}

export function lockMessageFor(
  lead: Pick<Lead, 'stage' | 'pipeline_status'> | null | undefined,
): string {
  const stage = lead?.stage || lead?.pipeline_status || defaultStage;
  return stage === 'NOT_A_FIT' ? NOT_A_FIT_GATE_MESSAGE : GATE_MESSAGE;
}

/**
 * Calm lock notice shown in place of send/call controls or on a 409 gate response (never a red
 * error alert). "Open the check" navigates to the company's qualification/reasoning tab.
 */
export function GateLock({
  message = GATE_MESSAGE,
  onOpenCheck,
  href,
  compact = false,
}: {
  message?: string;
  onOpenCheck?: () => void;
  href?: string;
  compact?: boolean;
}) {
  return (
    <div className={'gate-lock' + (compact ? ' is-compact' : '')} role="status">
      <Lock size={compact ? 13 : 16} aria-hidden="true" />
      <span className="gate-lock-text">{message || GATE_MESSAGE}</span>
      {onOpenCheck ? (
        <TipButton tip="Review the check before contacting this company." type="button" className="button secondary small" onClick={onOpenCheck}>
          Open the check
        </TipButton>
      ) : href ? (
        <a className="button secondary small" href={href}>
          Open the check
        </a>
      ) : null}
    </div>
  );
}

/**
 * A locked call can still have visible details. Show them without dial or mail links.
 * When the server withholds them, use presence chips only.
 */
export function ContactLockedInfo({
  email,
  phone,
  hasEmail,
  hasPhone,
  showNote = true,
}: {
  email?: string;
  phone?: string;
  hasEmail?: boolean;
  hasPhone?: boolean;
  showNote?: boolean;
}) {
  if (phone || email) {
    return (
      <div className="contact-locked-info">
        {phone && <span>{phone}</span>}
        {email && <span>{email}</span>}
      </div>
    );
  }
  return (
    <div className="contact-locked-info">
      {showNote && <span className="contact-locked-note">{CONTACT_LOCKED_NOTE}</span>}
      {(hasEmail || hasPhone) && (
        <span className="contact-locked-chips">
          {hasEmail && <span className="contact-on-file-chip">Email on file</span>}
          {hasPhone && <span className="contact-on-file-chip">Phone on file</span>}
        </span>
      )}
    </div>
  );
}
