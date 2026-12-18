import {
  formatIntakeTime,
  formatWaiting,
  intakeHowLabels,
  shortenIntakeDetail,
  shouldShowCameToUsChip,
  type LeadIntakeSummary,
} from '../../shared/intake';
import type { WorkingHours } from '../../shared/sales';
import type { Stage } from '../../shared/stages';

export interface CameToUsLeadLike {
  came_to_us_at?: string | null;
  stage?: Stage;
  intake_detail?: string;
  latest_intake?: LeadIntakeSummary | null;
}

/** Warning chip shown on warm inbound companies while at New or Assigned (never once Contacted). */
export function CameToUsChip({ lead }: { lead: CameToUsLeadLike }) {
  if (!shouldShowCameToUsChip(lead)) return null;
  return <span className="came-to-us-chip">They came to us</span>;
}

/** Shown on companies that wrote in again via a campaign or website form after already existing. */
export function ContactedAgainBadge({
  lead,
}: {
  lead: { contacted_again?: boolean; contacted_again_at?: string | null };
}) {
  if (!lead.contacted_again) return null;
  const when = formatIntakeTime(lead.contacted_again_at);
  return (
    <span
      className="contacted-again-chip"
      title={when ? 'Contacted us again · ' + when : 'This company wrote in again via a form.'}
    >
      Contacted us again
    </span>
  );
}

/**
 * List-row block for came-to-us companies: warning chip, way in + local time, "Waiting X h"
 * (in warning colour after 4 working hours), and the company's own words shortened to 120 chars.
 * Renders nothing once the company is past Assigned (never shown when Contacted or later).
 */
export function CameToUsRowMeta({
  lead,
  nowMs,
  timeZone,
  workingHours,
}: {
  lead: CameToUsLeadLike;
  nowMs?: number;
  timeZone?: string;
  workingHours?: WorkingHours;
}) {
  if (!shouldShowCameToUsChip(lead)) return null;
  const intake = lead.latest_intake ?? null;
  const timeIso = intake?.created_at || lead.came_to_us_at || '';
  const timeText = formatIntakeTime(timeIso, { nowMs, timeZone });
  const howLabel = intake ? intakeHowLabels[intake.how] : (lead.intake_detail || '').trim();
  const wayLine = [howLabel, timeText].filter(Boolean).join(' · ');
  const waiting = formatWaiting(lead.came_to_us_at, { nowMs, timeZone, workingHours });
  const words = shortenIntakeDetail(intake?.detail, 120);

  return (
    <div className="came-to-us-meta">
      <div className="came-to-us-line">
        <CameToUsChip lead={lead} />
        {wayLine && <small className="came-to-us-way">{wayLine}</small>}
        {waiting && (
          <small
            className={'came-to-us-wait' + (waiting.overdue ? ' is-overdue' : '')}
            title={waiting.since ? 'Since ' + waiting.since : undefined}
          >
            {waiting.label}
          </small>
        )}
      </div>
      {words && <p className="came-to-us-words">{words}</p>}
    </div>
  );
}
