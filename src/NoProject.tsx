import { TipButton, TipLink } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import { LogOut, Plus } from 'lucide-react';
import type { User } from '../shared/types';
import { api } from './api';
import { Alert, Brand } from './ui';
import './NoProject.css';

export function NoProject({
  user,
  onLogout,
  onCreateProject,
}: {
  user: User;
  onLogout: () => void | Promise<void>;
  onCreateProject?: () => void;
}) {
  const [admins, setAdmins] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<Array<{ name: string }>>('/account/admins')
      .then((items) => {
        if (!cancelled) setAdmins(items.map((item) => item.name).filter(Boolean));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  async function signOut() {
    setBusy(true);
    setError('');
    try {
      await onLogout();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const ask = admins.length ? admins.join(', ') : 'an administrator';

  return (
    <main className="no-project-page">
      <div className="no-project-card">
        <Brand />
        <p className="no-project-identity">You&apos;re signed in as {user.username}.</p>
        <p className="no-project-message">
          {user.role === 'admin'
            ? 'No projects exist in this workspace yet. Create your first project to get started.'
            : `No project has been assigned to you yet. Ask ${ask} to give you access.`}
        </p>
        {error && <Alert>{error}</Alert>}
        <div className="no-project-actions">
          <TipLink href="#settings?section=appearance" className="button" tip="Choose screen colours and spacing for this browser.">
            Appearance
          </TipLink>
          {user.role === 'admin' && onCreateProject && (
            <TipButton tip="Start a project for your companies." type="button" className="button primary" onClick={onCreateProject}>
              <Plus size={16} aria-hidden="true" />
              Create your first project
            </TipButton>
          )}
          <TipButton tip="End your current session on this device." type="button" className="button" disabled={busy} onClick={signOut}>
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </TipButton>
        </div>
      </div>
    </main>
  );
}
