import { ChevronDown, HelpCircle, Info } from 'lucide-react';
import { TipButton } from '../ui';

export function AuditTip({ text }: { text: string }) {
  return (
    <TipButton type="button" className="ui-info-tip-btn" tip={text} aria-label={text}>
      <Info size={14} aria-hidden="true" />
    </TipButton>
  );
}

export function AuditHelp() {
  return (
    <details className="ui-page-help is-compact">
      <summary className="ui-page-help-toggle">
        <HelpCircle size={15} className="ui-page-help-icon" aria-hidden="true" />
        <span className="ui-page-help-label">How this page works</span>
        <span className="ui-page-help-preview">Manage project tools and review activity.</span>
        <ChevronDown size={15} className="ui-page-help-chevron" aria-hidden="true" />
      </summary>
      <div className="ui-page-help-body">
        <div className="ui-page-help-inner">
          <div className="ui-page-help-block">
            <strong>Assistant tools</strong>
            <p>
              Choose a project. Switches save immediately and apply to open proposals too. Turning
              off Assistant blocks that person’s use of tools here, even for Managers. Removing the
              block restores their usual permissions.
            </p>
            <p>
              Save a daily limit for each person. It starts at 300 tool runs and resets at midnight
              in the project’s time zone. Cached results count too.
            </p>
          </div>
          <div className="ui-page-help-block">
            <strong>Assistant activity</strong>
            <p>
              Filter the last 180 days by person or outcome. Load older entries to see more. Alerts
              cover the whole project when someone has at least 5 refusals or hits the daily limit
              at least 3 times in the past hour.
            </p>
          </div>
        </div>
      </div>
    </details>
  );
}
