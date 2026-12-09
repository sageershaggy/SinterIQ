import type { FormEvent } from 'react';
import type { CapturedPost } from '../shared/extension-capture';
import { label } from './api';
import { leadLink } from './navigation';
import { Alert } from './ui';

export type CaptureMode = 'signal' | 'lead' | 'contact';

export interface ContactCaptureFields {
  companyName: string;
  companyWebsite: string;
  name: string;
  role: string;
  email: string;
  phone: string;
  profileUrl: string;
}

export interface CaptureProject {
  id: number;
  name: string;
}

export interface DuplicateLeadInfo {
  id: number;
  name: string;
  status: string;
  score: number | null;
}

export interface CaptureResult {
  kind: CaptureMode;
  project: CaptureProject;
  duplicate: boolean;
  leadId?: number;
  qualifyStarted?: boolean;
  qualifyWarning?: string;
}

export function Capture({
  post,
  projects,
  projectId,
  onProjectChange,
  mode,
  onModeChange,
  companyName,
  onCompanyNameChange,
  companyWebsite,
  onCompanyWebsiteChange,
  duplicateLead,
  checkingDup,
  contact,
  onContactChange,
  result,
  busy,
  onSaveSignal,
  onSaveLead,
  onSaveContact,
}: {
  post: CapturedPost | null;
  projects: CaptureProject[];
  projectId: string;
  onProjectChange: (id: string) => void;
  mode: CaptureMode;
  onModeChange: (mode: CaptureMode) => void;
  companyName: string;
  onCompanyNameChange: (value: string) => void;
  companyWebsite: string;
  onCompanyWebsiteChange: (value: string) => void;
  duplicateLead: DuplicateLeadInfo | null;
  checkingDup: boolean;
  contact: ContactCaptureFields;
  onContactChange: (patch: Partial<ContactCaptureFields>) => void;
  result?: CaptureResult;
  busy: boolean;
  onSaveSignal: (data: { url: string; title: string; text: string }) => void;
  onSaveLead: (qualify: boolean) => void;
  onSaveContact: () => void;
}) {
  if (result) {
    if (result.kind === 'contact' && result.leadId) {
      return (
        <>
          <p role="status">
            {result.duplicate
              ? 'Contact updated on existing lead in'
              : 'Decision-maker contact saved to'}{' '}
            {result.project.name}.
          </p>
          <a className="button primary" href={leadLink(result.project.id, result.leadId)}>
            Open lead
          </a>
        </>
      );
    }
    if (result.kind === 'lead' && result.leadId) {
      return (
        <>
          <p role="status">
            Lead saved to {result.project.name}
            {result.qualifyStarted ? ' and qualification started.' : '.'}
          </p>
          {result.qualifyWarning && <Alert>{result.qualifyWarning}</Alert>}
          <a className="button primary" href={leadLink(result.project.id, result.leadId)}>
            Open lead
          </a>
        </>
      );
    }
    return (
      <>
        <p role="status">
          {result.duplicate ? 'This post is already in' : 'Post saved to'} {result.project.name}.
        </p>
        <a className="button primary" href={`#projects/${result.project.id}/signals`}>
          Open Signals
        </a>
      </>
    );
  }

  if (!post || !projects.length)
    return (
      <>
        <p>
          {post
            ? 'You have no projects available for this capture.'
            : 'This capture is missing or expired. Use Send to Innovista on the page again.'}
        </p>
        <a className="button" href="#projects">
          Open workspace
        </a>
      </>
    );

  function submitSignal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSaveSignal({
      url: String(form.get('url') || ''),
      title: String(form.get('title') || ''),
      text: String(form.get('text') || ''),
    });
  }

  function submitLead(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSaveLead(false);
  }

  return (
    <div className="extension-capture-form">
      <div className="form-actions" role="tablist" aria-label="Capture mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'signal'}
          className={'button' + (mode === 'signal' ? ' primary' : ' secondary')}
          onClick={() => onModeChange('signal')}
        >
          Save as Signal
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'lead'}
          className={'button' + (mode === 'lead' ? ' primary' : ' secondary')}
          onClick={() => onModeChange('lead')}
        >
          Save as Lead
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'contact'}
          className={'button' + (mode === 'contact' ? ' primary' : ' secondary')}
          onClick={() => onModeChange('contact')}
        >
          Save as Contact
        </button>
      </div>

      <label>
        Project
        <select
          name="project"
          required
          value={projectId}
          onChange={(e) => onProjectChange(e.target.value)}
        >
          <option value="" disabled>
            Choose a project
          </option>
          {projects.map(({ id, name }) => (
            <option value={String(id)} key={id}>
              {name}
            </option>
          ))}
        </select>
      </label>

      {mode === 'signal' ? (
        <form className="extension-capture-form" onSubmit={submitSignal}>
          <p className="muted">
            Review the URL and text before saving a public buying-intent post to Signals.
          </p>
          <label>
            Post URL
            <input name="url" type="url" required maxLength={2000} defaultValue={post.url} />
          </label>
          <label>
            Title
            <input name="title" required maxLength={500} defaultValue={post.title} />
          </label>
          <label>
            Post text
            <textarea name="text" rows={10} required maxLength={20000} defaultValue={post.text} />
          </label>
          <div className="form-actions">
            <button className="button primary" disabled={busy || !projectId}>
              {busy ? 'Saving…' : 'Save post'}
            </button>
            <a href="#projects" className="button">
              Cancel
            </a>
          </div>
        </form>
      ) : mode === 'contact' ? (
        <form
          className="extension-capture-form"
          onSubmit={(e) => {
            e.preventDefault();
            onSaveContact();
          }}
        >
          <p className="muted">
            Save a decision-maker from a LinkedIn profile, directory, or company page. Matches an
            existing company in this project automatically or creates one on save.
          </p>
          <label>
            Company name
            <input
              name="contact_company"
              required
              maxLength={160}
              value={contact.companyName}
              onChange={(e) => onContactChange({ companyName: e.target.value })}
              placeholder="e.g. Al Noor Trading LLC"
            />
          </label>
          <label>
            Company website (optional)
            <input
              name="contact_website"
              type="url"
              maxLength={500}
              value={contact.companyWebsite}
              onChange={(e) => onContactChange({ companyWebsite: e.target.value })}
              placeholder="https://example.com"
            />
          </label>
          {checkingDup && <p className="muted">Matching existing company…</p>}
          {duplicateLead && projectId && (
            <Alert>
              Will attach to existing lead: <strong>{duplicateLead.name}</strong> (
              {label(duplicateLead.status)}
              {duplicateLead.score !== null ? ` · score ${duplicateLead.score}` : ''}).
            </Alert>
          )}
          <label>
            Full name
            <input
              name="contact_name"
              required
              maxLength={120}
              value={contact.name}
              onChange={(e) => onContactChange({ name: e.target.value })}
              placeholder="e.g. Ahmed Al Maktoum"
            />
          </label>
          <label>
            Designation / Role
            <input
              name="contact_role"
              maxLength={120}
              value={contact.role}
              onChange={(e) => onContactChange({ role: e.target.value })}
              placeholder="e.g. Managing Director"
            />
          </label>
          <label>
            Email (optional)
            <input
              name="contact_email"
              type="email"
              maxLength={200}
              value={contact.email}
              onChange={(e) => onContactChange({ email: e.target.value })}
              placeholder="name@company.ae"
            />
          </label>
          <label>
            Direct / Mobile phone (optional)
            <input
              name="contact_phone"
              maxLength={60}
              value={contact.phone}
              onChange={(e) => onContactChange({ phone: e.target.value })}
              placeholder="+971 50 000 0000"
            />
          </label>
          <label>
            LinkedIn / Profile URL (optional)
            <input
              name="contact_profile_url"
              type="url"
              maxLength={500}
              value={contact.profileUrl}
              onChange={(e) => onContactChange({ profileUrl: e.target.value })}
              placeholder="https://www.linkedin.com/in/..."
            />
          </label>
          <div className="form-actions">
            <button
              type="submit"
              className="button primary"
              disabled={busy || !projectId || !contact.companyName.trim() || !contact.name.trim()}
            >
              {busy
                ? 'Saving…'
                : duplicateLead
                  ? 'Attach contact to lead'
                  : 'Create lead & save contact'}
            </button>
            <a href="#projects" className="button">
              Cancel
            </a>
          </div>
        </form>
      ) : (
        <form className="extension-capture-form" onSubmit={submitLead}>
          <p className="muted">
            Add this company directly to Lead Research with automatic duplicate checking.
          </p>
          <label>
            Company name
            <input
              name="company_name"
              required
              maxLength={160}
              value={companyName}
              onChange={(e) => onCompanyNameChange(e.target.value)}
            />
          </label>
          <label>
            Company website
            <input
              name="company_website"
              type="url"
              maxLength={500}
              value={companyWebsite}
              onChange={(e) => onCompanyWebsiteChange(e.target.value)}
              placeholder="https://example.com"
            />
          </label>
          {checkingDup && <p className="muted">Checking for duplicates…</p>}
          {duplicateLead && projectId && (
            <Alert>
              Already in this project: <strong>{duplicateLead.name}</strong> (
              {label(duplicateLead.status)}
              {duplicateLead.score !== null ? ` · score ${duplicateLead.score}` : ''}).{' '}
              <a href={leadLink(Number(projectId), duplicateLead.id)}>Open existing lead</a>
            </Alert>
          )}
          <div className="form-actions">
            <button
              type="submit"
              className="button secondary"
              disabled={busy || !projectId || !companyName.trim() || Boolean(duplicateLead)}
            >
              {busy ? 'Saving…' : 'Save lead'}
            </button>
            <button
              type="button"
              className="button primary"
              disabled={busy || !projectId || !companyName.trim() || Boolean(duplicateLead)}
              onClick={() => onSaveLead(true)}
            >
              Save &amp; qualify
            </button>
            <a href="#projects" className="button">
              Cancel
            </a>
          </div>
        </form>
      )}
    </div>
  );
}
