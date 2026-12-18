import { TipButton } from './ui/InfoTip';
import { useState, type FormEvent } from 'react';
import { api, json, type Session } from './api';
import { LoginShell } from './Login';
import { Alert } from './ui';

export function InitialManager({token,onReady}:{token:string; onReady:(session:Session)=>void}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields=new FormData(event.currentTarget);
    if (fields.get('password')!==fields.get('confirm')) {
      setError('The two passwords must match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result=await api<Session>('/auth/setup',{
        method:'POST',
        body:json({username:fields.get('username'),name:fields.get('name'),password:fields.get('password'),setup_token:token}),
      });
      onReady(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not finish setup.');
    } finally { setBusy(false); }
  }
  return <LoginShell>
    <h1>Set up your workspace</h1>
    <p>Create the first Manager account. This link works only until the first account is created.</p>
    <form onSubmit={submit}>
      <label>Your name<input name="name" required maxLength={120} autoComplete="name" /></label>
      <label>Username<input name="username" required minLength={3} maxLength={60} pattern="[a-zA-Z0-9._\-]+" autoComplete="username" /></label>
      <small>Use letters, numbers, periods, underscores or hyphens.</small>
      <label>Password<input name="password" type="password" autoComplete="new-password" minLength={15} maxLength={128} required /></label>
      <small>Use at least 15 characters.</small>
      <label>Confirm password<input name="confirm" type="password" autoComplete="new-password" minLength={15} maxLength={128} required /></label>
      {error && <Alert>{error}</Alert>}
      <TipButton tip="Create the first Manager account." className="button primary" disabled={busy}>{busy ? 'Creating account…' : 'Create Manager account'}</TipButton>
    </form>
  </LoginShell>;
}
