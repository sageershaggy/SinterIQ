import { AlertTriangle } from 'lucide-react';
import { quotaView } from '../shared/agy-quota-view';
import { useAgyQuota, localTime } from './AgyStatus';

export function AgyBanner({ projectId }: { projectId: number }) {
  const data = useAgyQuota();
  const project = data?.projects.find((p) => p.id === projectId);
  if (!data || !project) return null;
  const { state, resetsAt } = quotaView(data.quota, project.reserve);
  const until = resetsAt ? ' until ' + localTime(resetsAt) : '';
  const message =
    data.healthy === false
      ? 'The agy service is not reachable.'
      : data.auth === 'signed_out'
        ? 'agy is signed out. The owner needs to sign in again on the server.'
        : state === 'unknown' || (data.healthy === true && data.auth === 'unknown')
          ? 'agy usage could not be checked. IMT will check again shortly.'
          : state === 'reserved'
            ? 'agy is paused' + until + ' to keep quota for other tools.'
            : state === 'exhausted'
              ? 'The agy limit is reached' + until + '.'
              : state === 'low'
                ? 'agy quota is low. AI work will pause when this project reaches its reserve.'
                : null;
  if (!message) return null;
  return (
    <div className="alert agy-banner" role="status">
      <AlertTriangle size={16} aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}
