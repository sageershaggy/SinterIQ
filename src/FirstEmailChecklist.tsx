import { Check, TriangleAlert, X } from 'lucide-react';
import { firstEmailMaxWords, type FirstEmailProblem } from '../shared/first-email-guards';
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
  wordCount,
  problems,
  missingMergeFields = [],
}: {
  firstEmail: boolean;
  wordCount: number;
  problems: FirstEmailProblem[];
  missingMergeFields?: string[];
}) {
  const plainProblem = problems.find((p) => p.code === 'PLAIN_TEXT');
  const attachProblem = problems.find((p) => p.code === 'ATTACHMENT');
  const linkProblem = problems.find((p) => p.code === 'LINKS');
  const lengthProblem = problems.find((p) => p.code === 'TOO_LONG');
  const placeholderProblem = problems.find((p) => p.code === 'PLACEHOLDER');

  const plainMessages = [plainProblem?.message, attachProblem?.message].filter(Boolean).join(' ');
  const fillMessage =
    placeholderProblem?.message ||
    (missingMergeFields.length
      ? `Fill in {{${missingMergeFields[0]}}} before sending.`
      : undefined);

  const rows: CheckRow[] = [
    ...(firstEmail
      ? [
          {
            key: 'plain-text',
            label: 'Plain text',
            state: plainMessages ? ('error' as const) : ('ok' as const),
            message: plainMessages || undefined,
          },
          {
            key: 'no-links',
            label: 'No links',
            state: linkProblem ? linkProblem.severity : ('ok' as const),
            message: linkProblem?.message,
          },
          {
            key: 'word-count',
            label: `${wordCount} of ${firstEmailMaxWords} words`,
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
