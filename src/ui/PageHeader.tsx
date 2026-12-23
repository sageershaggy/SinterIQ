import type { ReactNode } from 'react';
import type { PageHelpId } from '../../shared/page-help';
import type { Role } from '../../shared/roles';
import { PageHelp } from './PageHelp';

export type HeaderProps = {
  icon?: ReactNode;
  object: string;
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  helpId?: PageHelpId;
  helpRole?: Role;
};
export function PageHeader({ object, title, meta, actions, helpId, helpRole }: HeaderProps) {
  return (
    <header className="ui-header">
      <div className="ui-title">
        <h1>{title}</h1>
        {meta && <div className="ui-meta">{meta}</div>}
      </div>
      {actions && (
        <div className="ui-actions" role="group" aria-label={object + ' actions'}>
          {actions}
        </div>
      )}
      {helpId && <PageHelp id={helpId} role={helpRole} />}
    </header>
  );
}
