import { Check, TriangleAlert, X } from 'lucide-react';
import { defaultFirstEmailRules, type FirstEmailRules, type FirstEmailProblem } from '../shared/first-email-guards';
import './FirstEmailChecklist.css';

interface CheckRow {
  key: string;
  label: string;
  state: 'ok' | 'warning' | 'error';
  message?: string;
}

/**
 * Live pre-send checklist shown under the composer editor and under step 1 of the funnel
 * editor. First emails show all four checks; later emails show only "Nothing left to fill in".
 */
export function FirstEmailChecklist({
  firstEmail,
  rules = defaultFirstEmailRules,
  wordCount,
  problems,
  missingMergeFields = [],
}: {
  firstEmail: boolean;
  rules?: FirstEmailRules;
  wordCount: number;
  problems: FirstEmailProblem[];
  missingMergeFields?: string[];
}) {
  const plainProblem = problems.find((p) => p.code === 'PLAIN_TEXT');
  const attachProblem = problems.find((p) => p.code === 'ATTACHMENT');
  const linkProblem = problems.find((p) => p.code === 'LINKS');
  const lengthProblem = problems.find((p) => p.code === 'TOO_LONG');
  const domainProblem = problems.find((p) => p.code === 'MAIL_DOMAIN');
  const placeholderProblem = problems.find((p) => p.code === 'PLACEHOLDER');

  const plainMessages = [plainProblem?.message, attachProblem?.message].filter(Boolean).join(' ');
  const fillMessage =
    placeholderProblem?.message ||
    (missingMergeFields.length
      ? `Fill in {{${missingMergeFields[0]}}} before sending.`
      : undefined);

  const rows: CheckRow[] = [
    ...(domainProblem
      ? [
          {
            key: 'mail-domain',
            label: 'Recipient address',
            state: domainProblem.severity,
            message: domainProblem.message,
          },
        ]
      : []),
    ...(firstEmail
      ? [
          {
            key: 'plain-text',
            label: rules.first_email_plain_text ? 'Plain text' : 'No attachments',
            state: plainMessages ? ('error' as const) : ('ok' as const),
            message: plainMessages || undefined,
          },
          {
            key: 'no-links',
            label: rules.first_email_allow_links ? 'Links allowed' : 'No links',
            state: linkProblem ? linkProblem.severity : ('ok' as const),
            message: linkProblem?.message,
          },
          {
            key: 'word-count',
            label: `${wordCount} of ${rules.first_email_max_words} words`,
            state: lengthProblem ? ('error' as const) : ('ok' as const),
            message: lengthProblem?.message,
          },
        ]
      : []),
    {
      key: 'placeholders',
      label: 'Nothing left to fill in',
      state: fillMessage ? ('error' as const) : ('ok' as const),
      message: fillMessage,
    },
  ];

  return (
    <ul
      className="first-email-checklist"
      aria-label={firstEmail ? 'First-email checks' : 'Email checks'}
    >
      {rows.map((row) => (
        <li key={row.key} className={'guard-check is-' + row.state}>
          <span className="guard-check-icon" aria-hidden="true">
            {row.state === 'ok' ? (
              <Check size={13} />
            ) : row.state === 'warning' ? (
              <TriangleAlert size={13} />
            ) : (
              <X size={13} />
            )}
          </span>
          <span className="guard-check-body">
            <strong>{row.label}</strong>
            {row.message && <span className="guard-check-message">{row.message}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
