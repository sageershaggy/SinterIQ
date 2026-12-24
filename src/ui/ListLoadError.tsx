import { Alert } from './Alert';
import { ActionWithTip } from './InfoTip';

export function ListLoadError({
  what,
  error,
  onRetry,
}: {
  what?: string;
  error?: string;
  onRetry?: () => void;
}) {
  const heading = what ? `Could not load ${what}.` : 'Could not load.';
  const detail = error && error !== heading ? error : '';
  return (
    <div className="list-load-error">
      <Alert>
        <strong>{heading}</strong>
        {detail ? ' ' + detail : ''}
        {onRetry ? (
          <>
            {' '}
            <ActionWithTip id="list.retry">
              <button type="button" className="button secondary small" onClick={onRetry}>
                Try again
              </button>
            </ActionWithTip>
          </>
        ) : null}
      </Alert>
    </div>
  );
}
