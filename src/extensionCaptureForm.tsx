import type { FormEvent } from 'react';
import type { CrossProjectMatch } from '../shared/duplicates';
import type { CapturedPost } from '../shared/extension-capture';
import { facebookPageNamesCompany, isPersonProfileUrl } from '../shared/dna';
import { pageHelp } from '../shared/page-help';
import { label } from './api';
import { leadLink } from './navigation';
import { ActionWithTip, Alert, PageHelp, TipButton } from './ui';

export type CaptureMode = 'signal' | 'dna' | 'lead' | 'contact';

export interface DnaCompanyMatch {
  id: number;
  name: string;
  website: string;
  assigned_to?: number | null;
}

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
  sales = false,
  mode,
  onModeChange,
  companyName,
  onCompanyNameChange,
  companyWebsite,
  onCompanyWebsiteChange,
  duplicateLead,
  otherProjects = [],
  checkingDup,
  dnaMatch,
  dnaMatching,
  dnaSelectedLead,
  dnaSearchQuery,
  dnaSearchResults,
  dnaSearching,
  onDnaSearchChange,
  onDnaSelectLead,
  contact,
  onContactChange,
  result,
  busy,
  onSaveSignal,
  onSaveDna,
  onSaveLead,
  onSaveContact,
}: {
  post: CapturedPost | null;
  projects: CaptureProject[];
  projectId: string;
  onProjectChange: (id: string) => void;
  sales?: boolean;
  mode: CaptureMode;
  onModeChange: (mode: CaptureMode) => void;
  companyName: string;
  onCompanyNameChange: (value: string) => void;
  companyWebsite: string;
  onCompanyWebsiteChange: (value: string) => void;
  duplicateLead: DuplicateLeadInfo | null;
  otherProjects?: CrossProjectMatch[];
  checkingDup: boolean;
  dnaMatch: DnaCompanyMatch | null;
  dnaMatching: boolean;
  dnaSelectedLead: DnaCompanyMatch | null;
  dnaSearchQuery: string;
  dnaSearchResults: DnaCompanyMatch[];
  dnaSearching: boolean;
  onDnaSearchChange: (q: string) => void;
  onDnaSelectLead: (lead: DnaCompanyMatch | null) => void;
  contact: ContactCaptureFields;
  onContactChange: (patch: Partial<ContactCaptureFields>) => void;
  result?: CaptureResult;
  busy: boolean;
  onSaveSignal: (data: { url: string; title: string; text: string }) => void;
  onSaveDna: (data: { url: string; title: string; text: string }) => void;
  onSaveLead: (qualify: boolean) => void;
  onSaveContact: () => void;
}) {
  if (result) {
    if (result.kind === 'dna' && result.leadId) {
      return (
        <>
          <p role="status">
            {result.duplicate
              ? 'This page is already saved to company DNA in'
              : 'Page saved to company DNA in'}{' '}
            {result.project.name}.
          </p>
          <a className="button primary" href={leadLink(result.project.id, result.leadId)}>
            Open company
          </a>
        </>
      );
    }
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
            : 'This capture is missing or expired. Use Send to IMT on the page again.'}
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

  function submitDna(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSaveDna({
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
      {!sales && <div className="form-actions" role="tablist" aria-label="Capture mode">
        <TipButton
          type="button"
          role="tab"
          tip={pageHelp['extension-capture:signal'].short}
          aria-selected={mode === 'signal'}
          className={'button' + (mode === 'signal' ? ' primary' : ' secondary')}
          onClick={() => onModeChange('signal')}
        >
          Save as Signal
        </TipButton>
        <TipButton
          type="button"
          role="tab"
          tip={pageHelp['extension-capture:dna'].short}
          aria-selected={mode === 'dna'}
          className={'button' + (mode === 'dna' ? ' primary' : ' secondary')}
          onClick={() => onModeChange('dna')}
        >
          Save to company DNA
        </TipButton>
        <TipButton
          type="button"
          role="tab"
          tip={pageHelp['extension-capture:lead'].short}
          aria-selected={mode === 'lead'}
          className={'button' + (mode === 'lead' ? ' primary' : ' secondary')}
          onClick={() => onModeChange('lead')}
        >
          Save as Lead
        </TipButton>
        <TipButton
          type="button"
          role="tab"
          tip={pageHelp['extension-capture:contact'].short}
          aria-selected={mode === 'contact'}
          className={'button' + (mode === 'contact' ? ' primary' : ' secondary')}
          onClick={() => onModeChange('contact')}
        >
          Save as Contact
        </TipButton>
      </div>}
      <PageHelp id={`extension-capture:${mode}`} compact />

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

      {/* Each mode needs fresh inputs. Lead fields are controlled, post fields use defaultValue. */}
      {mode === 'signal' ? (
        <form key={mode} className="extension-capture-form" onSubmit={submitSignal}>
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
            <ActionWithTip id="extension.save_signal">
              <button className="button primary" disabled={busy || !projectId}>
                {busy ? 'Saving…' : 'Save post'}
              </button>
            </ActionWithTip>
            <a href="#projects" className="button">
              Cancel
            </a>
          </div>
        </form>
      ) : mode === 'dna' ? (
        <form key={mode} className="extension-capture-form" onSubmit={submitDna}>
          <p className="muted">
            Save a company page (LinkedIn, Facebook, website) into that company’s DNA sources.
          </p>
          {isPersonProfileUrl(post.url, dnaSelectedLead ? (u) => facebookPageNamesCompany(u, dnaSelectedLead.name) : undefined) && (
            <Alert>Save the company’s page, not a person’s profile.</Alert>
          )}
          {projectId && dnaMatching && <p className="muted">Matching company…</p>}
          {projectId && !dnaMatching && dnaSelectedLead && (
            <div className="dna-match-box">
              <p role="status">
                {dnaMatch && dnaMatch.id === dnaSelectedLead.id ? 'Matched company: ' : 'Company: '}
                <strong>{dnaSelectedLead.name}</strong>
                {dnaSelectedLead.website ? ` (${dnaSelectedLead.website})` : ''}
              </p>
              <TipButton
                tip="Return to the company picker."
                type="button"
                className="text-button"
                onClick={() => onDnaSelectLead(null)}
              >
                Choose another company
              </TipButton>
            </div>
          )}
          {projectId && !dnaMatching && !dnaSelectedLead && (
            <div className="dna-company-picker">
              <label>
                Find company
                <input
                  type="search"
                  value={dnaSearchQuery}
                  placeholder="Type a company name or website"
                  onChange={(e) => onDnaSearchChange(e.target.value)}
                />
              </label>
              {dnaSearching ? (
                <p className="muted">Searching companies…</p>
              ) : dnaSearchResults.length > 0 ? (
                <div className="dna-picker-list" role="listbox" aria-label="Matching companies">
                  {dnaSearchResults.map((item) => (
                    <TipButton
                      tip="Select this company for the capture."
                      type="button"
                      key={item.id}
                      className="button secondary small"
                      onClick={() => onDnaSelectLead(item)}
                    >
                      {item.name}
                      {item.website ? ` · ${item.website}` : ''}
                    </TipButton>
                  ))}
                </div>
              ) : dnaSearchQuery.trim() ? (
                <p className="muted">No matching company in this project.</p>
              ) : (
                <p className="muted">No automatic match found. Search and pick a company above.</p>
              )}
            </div>
          )}
          <label>
            Page URL
            <input name="url" type="url" required maxLength={2000} defaultValue={post.url} />
          </label>
          <label>
            Title
            <input name="title" required maxLength={500} defaultValue={post.title} />
          </label>
          <label>
            Page text
            <textarea name="text" rows={10} required maxLength={20000} defaultValue={post.text} />
          </label>
          <div className="form-actions">
            <ActionWithTip id="extension.save_dna">
              <button
                className="button primary"
                disabled={busy || !projectId || !dnaSelectedLead}
              >
                {busy ? 'Saving…' : 'Save to company DNA'}
              </button>
            </ActionWithTip>
            <a href="#projects" className="button">
              Cancel
            </a>
          </div>
        </form>
      ) : mode === 'contact' ? (
        <form
          key={mode}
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
          {!checkingDup && otherProjects.length > 0 && (
            <Alert>Also in {otherProjects.map((p) => p.name).join(', ')}.</Alert>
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
            <ActionWithTip id="extension.save_contact">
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
            </ActionWithTip>
            <a href="#projects" className="button">
              Cancel
            </a>
          </div>
        </form>
      ) : (
        <form key={mode} className="extension-capture-form" onSubmit={submitLead}>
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
          {!checkingDup && otherProjects.length > 0 && (
            <Alert>Also in {otherProjects.map((p) => p.name).join(', ')}.</Alert>
          )}
          <div className="form-actions">
            <ActionWithTip id="extension.save_company">
              <button
                type="submit"
                className="button secondary"
                disabled={busy || !projectId || !companyName.trim() || Boolean(duplicateLead)}
              >
                {busy ? 'Saving…' : sales ? 'Save as company' : 'Save lead'}
              </button>
            </ActionWithTip>
            {!sales && (
              <ActionWithTip id="extension.save_company">
                <button
                  type="button"
                  className="button primary"
                  disabled={busy || !projectId || !companyName.trim() || Boolean(duplicateLead)}
                  onClick={() => onSaveLead(true)}
                >
                  Save &amp; qualify
                </button>
              </ActionWithTip>
            )}
            <a href="#projects" className="button">
              Cancel
            </a>
          </div>
        </form>
      )}
    </div>
  );
}
