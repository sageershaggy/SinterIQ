import { TipButton } from './ui/InfoTip';
import { useState } from 'react';
import { Pencil, UserPlus } from 'lucide-react';
import type { Lead, User } from '../shared/types';
import { api, json } from './api';
import { AssignDialog } from './AssignDialog';
import { ActionWithTip } from './ui';
import { useViewAs } from './ViewAs';
import './LeadFilters.css';
import './AssignDialog.css';

/**
 * Assignment controls: a row action in the list (Manager only) and the lead-page chip showing
 * who owns the company (Manager opens AssignDialog; BDA takes an unowned company or gives back
 * their own; Sales sees nothing).
 */

/** The list's row action for Managers. Shows the assignee's initial once someone holds the company. */
export function AssignRowButton({
  lead,
  disabled,
  onClick,
}: {
  lead: Lead;
  disabled: boolean;
  onClick: () => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const who = lead.assigned_to_name;
  const title = readOnly
    ? readOnlyTip
    : who
      ? 'Assigned to ' + who + '. Change the person'
      : 'Assign';
  return (
    <TipButton
      tip="Open assignment options for this company."
      type="button"
      className={'icon-button row-assign' + (who ? ' is-assigned' : '')}
      disabled={disabled || readOnly}
      onClick={onClick}
      aria-label={who ? title : 'Assign ' + lead.name}
      title={title}
    >
      {who ? <span className="assignee-avatar">{who[0]}</span> : <UserPlus size={17} />}
    </TipButton>
  );
}

/** The lead page's ownership chip: Manager assigns, BDA takes/releases, Sales sees nothing. */
export function AssignForCalling({
  projectId,
  lead,
  user,
  onSaved,
  notify,
}: {
  projectId: number;
  projectName?: string;
  lead: Lead;
  user: User;
  onSaved: () => void;
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  if (user.role === 'sales') return null;

  const who = lead.assigned_to_name;

  if (user.role === 'admin') {
    return (
      <>
        <ActionWithTip id="company.assign">
          <button
            type="button"
            className={'assign-chip' + (who ? ' is-assigned' : '')}
            disabled={readOnly}
            onClick={() => setOpen(true)}
            title={
              readOnly
                ? readOnlyTip
                : who
                  ? 'Assigned to ' + who + '. Change the person'
                  : 'Assign'
            }
          >
            {who ? (
              <>
                <span className="assignee-avatar">{who[0]}</span>
                {who}
                <Pencil size={12} aria-hidden="true" />
              </>
            ) : (
              <>
                <UserPlus size={13} aria-hidden="true" />
                Assign
              </>
            )}
          </button>
        </ActionWithTip>
        {open && (
          <AssignDialog
            projectId={projectId}
            leadIds={[lead.id]}
            leadName={lead.name}
            currentAssigneeId={lead.assigned_to}
            onClose={() => setOpen(false)}
            onAssigned={(toast) => {
              setOpen(false);
              onSaved();
              notify(toast);
            }}
          />
        )}
      </>
    );
  }

  // BDA (researcher): never sees AssignDialog. May take an unowned company or release their own.
  async function updateOwn(accountId: number | null) {
    setBusy(true);
    try {
      await api('/projects/' + projectId + '/leads/' + lead.id + '/assignment', {
        method: 'PUT',
        body: json({ account_id: accountId }),
      });
      onSaved();
      notify(
        accountId !== null
          ? 'You have ' + lead.name + ' now. Next: check it.'
          : 'Left without a person',
      );
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (lead.assigned_to === null) {
    return (
      <ActionWithTip id="companies.take_ownership">
        <button
          type="button"
          className="assign-chip"
          disabled={readOnly || busy}
          title={readOnly ? readOnlyTip : undefined}
          onClick={() => void updateOwn(user.id)}
        >
          <UserPlus size={13} aria-hidden="true" />
          Take it
        </button>
      </ActionWithTip>
    );
  }

  if (lead.assigned_to === user.id) {
    return (
      <span className="assign-chip-group">
        <span className="assign-chip is-assigned is-static">
          <span className="assignee-avatar">{(who || user.name)[0]}</span>
          {who || user.name}
        </span>
        <ActionWithTip id="company.assign">
          <button
            type="button"
            className="text-button"
            disabled={readOnly || busy}
            title={readOnly ? readOnlyTip : undefined}
            onClick={() => void updateOwn(null)}
          >
            Give back
          </button>
        </ActionWithTip>
      </span>
    );
  }

  return (
    <span className="assign-chip is-assigned is-static">
      <span className="assignee-avatar">{(who || '?')[0]}</span>
      {who}
    </span>
  );
}
