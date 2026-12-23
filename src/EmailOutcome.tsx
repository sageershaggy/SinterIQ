import {
  emailStatusLabels,
  type EmailEngagement,
  type EmailStatus,
} from '../shared/email-engagement';
import { date } from './api';
import { Badge } from './ui/Badge';

const tones: Record<EmailStatus, 'neutral' | 'positive' | 'negative'> = {
  UNSUBSCRIBED: 'negative',
  BOUNCED: 'negative',
  REPLIED: 'positive',
  CLICKED: 'positive',
  OPENED: 'neutral',
  SENT: 'neutral',
};

const times = (count: number) => (count === 1 ? 'once' : `${count} times`);
const span = (first: string | null, last: string | null) =>
  !first
    ? ''
    : !last || last === first
      ? `, ${date(first)}`
      : `, first ${date(first)}, last ${date(last)}`;

/** The one status of a sent email: the best thing that happened to it. */
export function EmailStatusBadge({ engagement }: { engagement: EmailEngagement }) {
  return <Badge tone={tones[engagement.status]}>{emailStatusLabels[engagement.status]}</Badge>;
}

/** When a sent email was opened and clicked, and which links were clicked. */
export function EmailOutcome({ engagement: e }: { engagement: EmailEngagement }) {
  if (!e.opens_counted && !e.clicks_counted)
    return <small className="muted">Opens and clicks were not counted for this email.</small>;
  return (
    <div className="email-outcome muted">
      {e.opens_counted && (
        <small>
          {e.open_count
            ? `Opened about ${times(e.open_count)}${span(e.first_opened_at, e.last_opened_at)}`
            : 'No open seen yet'}
        </small>
      )}
      {e.clicks_counted && (
        <small>
          {e.click_count
            ? `Clicked ${times(e.click_count)}${span(e.first_clicked_at, e.last_clicked_at)}`
            : 'No click yet'}
        </small>
      )}
      {e.links.map((link) => (
        <small key={link.url}>
          <a href={link.url} target="_blank" rel="noreferrer">
            {link.url}
          </a>{' '}
          clicked {times(link.click_count)}
        </small>
      ))}
      {e.automatic_clicks > 0 && (
        <small>
          {e.automatic_clicks === 1
            ? '1 possibly automatic click, not counted'
            : `${e.automatic_clicks} possibly automatic clicks, not counted`}
        </small>
      )}
    </div>
  );
}
