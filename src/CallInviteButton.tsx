import type { User } from '../shared/types';
import { ActionWithTip } from './ui';

/**
 * Matches server/ics.ts: Manager, Sales, or the call/lead/hand-off owner may download
 * a booked call's calendar invite, never in View as and never on an archived project.
 */
export function canDownloadCallInvite(input: {
  callId: number | null | undefined;
  user: Pick<User, 'id' | 'role'>;
  callerId?: number | null;
  leadOwnerId?: number | null;
  salesOwnerId?: number | null;
  readOnly?: boolean;
  archived?: boolean;
}): boolean {
  if (!input.callId || input.readOnly || input.archived) return false;
  if (input.user.role === 'admin' || input.user.role === 'sales') return true;
  return (
    input.user.id === input.callerId ||
    input.user.id === input.leadOwnerId ||
    input.user.id === input.salesOwnerId
  );
}

export function CallInviteButton({
  projectId,
  callId,
  user,
  callerId,
  leadOwnerId,
  salesOwnerId,
  readOnly = false,
  archived = false,
}: {
  projectId: number;
  callId: number | null | undefined;
  user: Pick<User, 'id' | 'role'>;
  callerId?: number | null;
  leadOwnerId?: number | null;
  salesOwnerId?: number | null;
  readOnly?: boolean;
  archived?: boolean;
}) {
  if (
    !canDownloadCallInvite({
      callId,
      user,
      callerId,
      leadOwnerId,
      salesOwnerId,
      readOnly,
      archived,
    })
  ) {
    return null;
  }
  return (
    <ActionWithTip id="calls.invite">
      <a
        className="button secondary small"
        href={`/api/projects/${projectId}/sales/calls/${callId}/invite.ics`}
        download={`call-${callId}.ics`}
      >
        Add to calendar
      </a>
    </ActionWithTip>
  );
}
