import type { ReactNode } from 'react';
import type { PageHelpId } from '../../shared/page-help';
import type { Role } from '../../shared/roles';
import { PageHelp } from './PageHelp';

export type HeaderProps = {
  icon: ReactNode;
  object: string;
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  helpId?: PageHelpId;
  helpRole?: Role;
};
export function PageHeader({ icon, object, title, meta, actions, helpId, helpRole }: HeaderProps) {
  return (
    <>
      <header className="ui-header">
        <span className="ui-object" aria-hidden="true">
          {icon}
        </span>
        <div className="ui-title">
          <span>{object}</span>
          <h1>{title}</h1>
          {meta && <div className="ui-meta">{meta}</div>}
        </div>
        {actions && (
          <div className="ui-actions" role="group" aria-label={object + ' actions'}>
            {actions}
          </div>
        )}
      </header>
      {helpId && <PageHelp id={helpId} role={helpRole} />}
    </>
  );
}
