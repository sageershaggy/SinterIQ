import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import {
  Capture,
  type CaptureMode,
  type CaptureProject,
  type CaptureResult,
  type ContactCaptureFields,
  type DnaCompanyMatch,
  type DuplicateLeadInfo,
} from './extensionCaptureForm';
import type { CrossProjectMatch } from '../shared/duplicates';
import type { CapturedPost } from '../shared/extension-capture';
import { isPersonProfileUrl, profileSiteInfo } from '../shared/dna';
import { sourceFromUrl } from '../shared/signals';
import { api, json, type Session } from './api';
import type { User } from '../shared/types';
import { Alert, Brand, PageHelp, Spinner } from './ui';
import './ExtensionSettings.css';

const LAST_PROJECT_KEY = 'innovista_capture_project';
const SIGNAL_BOARD_SOURCES = new Set([
  'linkedin',
  'upwork',
  'indeed',
  'hn',
  'greenhouse',
  'lever',
  'ashby',
]);

function defaultModeForUrl(url: string): CaptureMode {
  if (/linkedin\.com\/in\//i.test(url)) return 'contact';
  if (profileSiteInfo(url) && !isPersonProfileUrl(url)) return 'dna';
  return SIGNAL_BOARD_SOURCES.has(sourceFromUrl(url)) ? 'signal' : 'lead';
}

function extractContactFromCapture(post: CapturedPost): ContactCaptureFields {
  const isLinkedinProfile = /linkedin\.com\/in\//i.test(post.url);
  let name = '';
  let role = '';
  let companyName = '';
  const cleanTitle = post.title.replace(/\s*\|\s*LinkedIn.*$/i, '').trim();
  if (isLinkedinProfile && cleanTitle) {
    const parts = cleanTitle.split(/\s+[-–—]\s+/);
    name = (parts[0] || '').trim().slice(0, 120);
    if (parts.length >= 3) {
      role = parts[1].trim().slice(0, 120);
      companyName = parts.slice(2).join(' - ').trim().slice(0, 160);
    } else if (parts.length === 2) {
      const atMatch = /^(.+?)\s+at\s+(.+)$/i.exec(parts[1]);
      if (atMatch) {
        role = atMatch[1].trim().slice(0, 120);
        companyName = atMatch[2].trim().slice(0, 160);
      } else {
        role = parts[1].trim().slice(0, 120);
      }
    }
  } else {
    companyName = defaultCompanyName(post.title, post.url);
  }
  const emailMatch = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/.exec(post.text);
  const phoneMatch = /(?:\+?\d[\d\s().-]{7,18}\d)/.exec(post.text);
  return {
    companyName,
    companyWebsite: isLinkedinProfile ? '' : defaultWebsiteForUrl(post.url),
    name,
    role,
    email: emailMatch ? emailMatch[0] : '',
    phone: phoneMatch ? phoneMatch[0].trim() : '',
    profileUrl: isLinkedinProfile ? post.url : '',
  };
}

function defaultWebsiteForUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
  } catch {
    // ignore
  }
  return '';
}

function defaultCompanyName(title: string, url: string): string {
  const cleaned = title
    .replace(/\s*[|–—•·]\s*.*$/, '')
    .replace(/\s+-\s+(?:Home|Official Site|About|Careers|Jobs|Welcome).*$/i, '')
    .trim();
  if (cleaned && cleaned.length <= 100) return cleaned;
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    const stem = host.split('.')[0] || '';
    if (stem) return stem.charAt(0).toUpperCase() + stem.slice(1);
  } catch {
    // ignore
  }
  return '';
}

function readStoredProjectId(): number | null {
  try {
    const raw = window.localStorage.getItem(LAST_PROJECT_KEY);
    const parsed = raw ? Number(raw) : Number.NaN;
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function storeProjectId(projectId: number) {
  try {
    window.localStorage.setItem(LAST_PROJECT_KEY, String(projectId));
  } catch {
    // ignore storage errors
  }
}

export function ExtensionCapture({
  claim,
  user,
  viewAs,
}: {
  claim: () => Promise<CapturedPost | null>;
  user: User;
  viewAs: Session['view_as'];
}) {
  // A capture is single use. Leave it unclaimed while the session is read-only.
  if (viewAs)
    return (
      <main className="boot">
        <Brand />
        <Alert>View as is read-only. Return to your own view before saving a capture.</Alert>
        <a href="#projects">Return to projects</a>
      </main>
    );
  return <CaptureReview claim={claim} sales={user.role === 'sales'} role={user.role} />;
}

function CaptureReview({
  claim,
  sales,
  role,
}: {
  claim: () => Promise<CapturedPost | null>;
  sales: boolean;
  role: User['role'];
}) {
  const [post, setPost] = useState<CapturedPost | null>(null);
  const [projects, setProjects] = useState<CaptureProject[]>([]);
  const [projectId, setProjectId] = useState<string>('');
  const [mode, setMode] = useState<CaptureMode>(sales ? 'lead' : 'signal');
  const [companyName, setCompanyName] = useState('');
  const [companyWebsite, setCompanyWebsite] = useState('');
  const [contact, setContact] = useState<ContactCaptureFields>({
    companyName: '',
    companyWebsite: '',
    name: '',
    role: '',
    email: '',
    phone: '',
    profileUrl: '',
  });
  const [matches, setMatches] = useState<{
    url: string;
    lead: DuplicateLeadInfo | null;
    otherProjects: CrossProjectMatch[];
  } | null>(null);
  const [dnaMatch, setDnaMatch] = useState<DnaCompanyMatch | null>(null);
  const [dnaMatching, setDnaMatching] = useState(false);
  const [dnaSelectedLead, setDnaSelectedLead] = useState<DnaCompanyMatch | null>(null);
  const [dnaSearchQuery, setDnaSearchQuery] = useState('');
  const [dnaSearchResults, setDnaSearchResults] = useState<DnaCompanyMatch[]>([]);
  const [dnaSearching, setDnaSearching] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CaptureResult>();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    Promise.all([claim(), api<CaptureProject[]>('/projects')])
      .then(([claimed, fetchedProjects]) => {
        if (!active) return;
        setPost(claimed);
        setProjects(fetchedProjects);
        const stored = readStoredProjectId();
        const validStored = stored && fetchedProjects.some((p) => p.id === stored);
        if (validStored) {
          setProjectId(String(stored));
        } else if (fetchedProjects.length === 1) {
          setProjectId(String(fetchedProjects[0].id));
        }
        if (claimed) {
          setMode(sales ? 'lead' : defaultModeForUrl(claimed.url));
          setCompanyName(defaultCompanyName(claimed.title, claimed.url));
          setCompanyWebsite(defaultWebsiteForUrl(claimed.url));
          setContact(extractContactFromCapture(claimed));
        }
      })
      .catch((err: Error) => {
        if (active) setLoadError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [claim, reload, sales]);

  // Invalidate both matches on the first render of an edit, before the debounce starts.
  const name = (mode === 'contact' ? contact.companyName : companyName).trim();
  const website = (mode === 'contact' ? contact.companyWebsite : companyWebsite).trim();
  const lookupUrl =
    (mode === 'lead' || mode === 'contact') && projectId && (name || website)
      ? `/projects/${projectId}/leads/check-duplicate?${new URLSearchParams({ name, website })}`
      : null;
  const currentMatches = matches?.url === lookupUrl ? matches : null;
  const duplicateLead = currentMatches?.lead ?? null;

  useEffect(() => {
    if (!lookupUrl) return;
    let active = true;
    const timer = setTimeout(() => {
      api<{
        duplicate: boolean;
        lead: DuplicateLeadInfo | null;
        other_projects?: CrossProjectMatch[];
      }>(lookupUrl)
        .then((res) => {
          if (active) {
            setMatches({
              url: lookupUrl,
              lead: res.duplicate ? res.lead : null,
              otherProjects: res.other_projects ?? [],
            });
          }
        })
        .catch(() => {
          if (active) setMatches({ url: lookupUrl, lead: null, otherProjects: [] });
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [lookupUrl]);

  // Auto-match existing company for "Save to company DNA" by website domain or stored LinkedIn URL.
  useEffect(() => {
    if (mode !== 'dna' || !projectId || !post) {
      setDnaMatch(null);
      setDnaMatching(false);
      return;
    }
    let active = true;
    setDnaMatching(true);
    setDnaSelectedLead(null);
    setDnaSearchQuery('');
    setDnaSearchResults([]);
    const qs = new URLSearchParams({ url: post.url });
    api<{ lead: DnaCompanyMatch | null }>(`/projects/${projectId}/dna/match?${qs}`)
      .then((res) => {
        if (!active) return;
        setDnaMatch(res.lead);
        setDnaSelectedLead(res.lead);
      })
      .catch(() => {
        if (!active) return;
        setDnaMatch(null);
        setDnaSelectedLead(null);
      })
      .finally(() => {
        if (active) setDnaMatching(false);
      });
    return () => {
      active = false;
    };
  }, [mode, projectId, post]);

  // Company search fallback when nothing auto-matched for DNA capture.
  useEffect(() => {
    if (mode !== 'dna' || !projectId || dnaSelectedLead || !dnaSearchQuery.trim()) {
      setDnaSearchResults([]);
      setDnaSearching(false);
      return;
    }
    let active = true;
    setDnaSearching(true);
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({ q: dnaSearchQuery.trim(), limit: '10' });
      api<{ leads: DnaCompanyMatch[] }>(`/projects/${projectId}/leads?${qs}`)
        .then((res) => {
          if (active) setDnaSearchResults(res.leads ?? []);
        })
        .catch(() => {
          if (active) setDnaSearchResults([]);
        })
        .finally(() => {
          if (active) setDnaSearching(false);
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [mode, projectId, dnaSelectedLead, dnaSearchQuery]);

  function handleProjectChange(nextId: string) {
    setProjectId(nextId);
    const num = Number(nextId);
    if (Number.isInteger(num) && num > 0) storeProjectId(num);
  }

  async function saveSignal(data: { url: string; title: string; text: string }) {
    if (busy) return;
    const project = projects.find(({ id }) => String(id) === projectId);
    if (!project) return;
    storeProjectId(project.id);
    setBusy(true);
    setError('');
    try {
      const saved = await api<{ duplicate?: boolean }>(`/projects/${project.id}/signals`, {
        method: 'POST',
        headers: { 'X-Innovista-Capture': 'chrome' },
        body: json(data),
      });
      setResult({ kind: 'signal', project, duplicate: saved.duplicate === true });
      setPost(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The post could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function saveDna(data: { url: string; title: string; text: string }) {
    if (busy || !dnaSelectedLead) return;
    const project = projects.find(({ id }) => String(id) === projectId);
    if (!project) return;
    storeProjectId(project.id);
    setBusy(true);
    setError('');
    try {
      const saved = await api<{ duplicate?: boolean }>(
        `/projects/${project.id}/leads/${dnaSelectedLead.id}/dna/capture`,
        {
          method: 'POST',
          headers: { 'X-Innovista-Capture': 'chrome' },
          body: json(data),
        },
      );
      setResult({
        kind: 'dna',
        project,
        duplicate: saved.duplicate === true,
        leadId: dnaSelectedLead.id,
      });
      setPost(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'The page could not be saved to company DNA.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function saveLead(qualify: boolean) {
    if (sales && qualify) return;
    if (busy) return;
    const project = projects.find(({ id }) => String(id) === projectId);
    if (!project) return;
    storeProjectId(project.id);
    setBusy(true);
    setError('');
    try {
      const created = await api<{ id: number; name: string }>(`/projects/${project.id}/leads`, {
        method: 'POST',
        headers: { 'X-Innovista-Capture': 'chrome' },
        body: json({
          name: companyName.trim(),
          website: companyWebsite.trim(),
        }),
      });
      let qualifyWarning = '';
      if (qualify) {
        try {
          await api(`/projects/${project.id}/qualification-jobs`, {
            method: 'POST',
            body: json({ scope: 'ids', lead_ids: [created.id] }),
          });
        } catch (qErr) {
          qualifyWarning =
            qErr instanceof Error
              ? qErr.message
              : 'Lead saved, but qualification could not be started automatically.';
        }
      }
      setResult({
        kind: 'lead',
        project,
        duplicate: false,
        leadId: created.id,
        qualifyStarted: qualify && !qualifyWarning,
        qualifyWarning,
      });
      setPost(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The lead could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function saveContact() {
    if (busy || !post) return;
    const project = projects.find(({ id }) => String(id) === projectId);
    if (!project) return;
    storeProjectId(project.id);
    setBusy(true);
    setError('');
    try {
      let targetLeadId = duplicateLead?.id;
      if (!targetLeadId) {
        const created = await api<{ id: number; name: string }>(`/projects/${project.id}/leads`, {
          method: 'POST',
          body: json({
            name: contact.companyName.trim(),
            website: contact.companyWebsite.trim(),
            contact_name: contact.name.trim(),
            contact_role: contact.role.trim(),
            contact_email: contact.email.trim(),
            contact_phone: contact.phone.trim(),
          }),
        });
        targetLeadId = created.id;
      }
      const saved = await api<{ duplicate: boolean }>(
        `/projects/${project.id}/leads/${targetLeadId}/contacts`,
        {
          method: 'POST',
          headers: { 'X-Innovista-Capture': 'chrome' },
          body: json({
            name: contact.name.trim(),
            role: contact.role.trim(),
            email: contact.email.trim(),
            phone: contact.phone.trim(),
            profile_url: contact.profileUrl.trim(),
            source_url: post.url,
            source_kind: 'extension',
          }),
        },
      );
      setResult({
        kind: 'contact',
        project,
        duplicate: saved.duplicate === true,
        leadId: targetLeadId,
      });
      setPost(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'The contact could not be saved. Try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="extension-capture">
      <Brand />
      <section className="panel">
        <h1>
          {mode === 'dna'
            ? 'Save to company DNA'
            : mode === 'lead'
              ? 'Save as company'
              : mode === 'contact'
                ? 'Save decision-maker contact'
                : 'Review captured post'}
        </h1>
        <PageHelp id="extension-capture" role={role} />
        {error && <Alert>{error}</Alert>}
        {loading ? (
          <Spinner text="Opening capture" />
        ) : loadError ? (
          <>
            <Alert>{loadError}</Alert>
            <TipButton
              tip="Try fetching your accessible projects again."
              type="button"
              className="button"
              onClick={() => setReload((count) => count + 1)}
            >
              Retry loading projects
            </TipButton>
          </>
        ) : (
          <Capture
            post={post}
            projects={projects}
            projectId={projectId}
            onProjectChange={handleProjectChange}
            sales={sales}
            mode={mode}
            onModeChange={setMode}
            companyName={companyName}
            onCompanyNameChange={setCompanyName}
            companyWebsite={companyWebsite}
            onCompanyWebsiteChange={setCompanyWebsite}
            duplicateLead={duplicateLead}
            otherProjects={currentMatches?.otherProjects}
            checkingDup={Boolean(lookupUrl && !currentMatches)}
            dnaMatch={dnaMatch}
            dnaMatching={dnaMatching}
            dnaSelectedLead={dnaSelectedLead}
            dnaSearchQuery={dnaSearchQuery}
            dnaSearchResults={dnaSearchResults}
            dnaSearching={dnaSearching}
            onDnaSearchChange={setDnaSearchQuery}
            onDnaSelectLead={setDnaSelectedLead}
            contact={contact}
            onContactChange={(patch) => setContact((prev) => ({ ...prev, ...patch }))}
            result={result}
            busy={busy}
            onSaveSignal={saveSignal}
            onSaveDna={saveDna}
            onSaveLead={saveLead}
            onSaveContact={saveContact}
          />
        )}
      </section>
    </main>
  );
}
