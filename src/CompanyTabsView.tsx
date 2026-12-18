import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Dna,
  Lock,
  Mail,
  ScanLine,
} from 'lucide-react';
import type { CompanyDnaSections, CompanyDnaSummary, DnaFact } from '../shared/dna';
import {
  leadTabs,
  nextTabIndex,
  type LeadSection,
  type LeadTab,
} from '../shared/lead-tabs';
import { pageHelp } from '../shared/page-help';
import { safeHref } from './api';
import { formatDnaDate } from './CompanyDna';
import { TipButton } from './ui';

export const COMPANY_TABS: ReadonlyArray<{
  id: LeadTab;
  title: string;
  icon: typeof Dna;
}> = [
  { id: 'profile', title: 'Profile', icon: Dna },
  { id: 'outreach', title: 'Outreach', icon: Mail },
  { id: 'qualification', title: 'Qualification', icon: ScanLine },
  { id: 'activity', title: 'Activity', icon: Activity },
];

/**
 * The four-tab bar for the company page: Profile, Outreach, Qualification, Activity.
 * Supports Left/Right/Home/End keyboard navigation and keeps tab semantics accessible.
 */
export function CompanyTabBar({
  activeTab,
  onSelect,
}: {
  activeTab: LeadTab;
  onSelect: (tab: LeadTab) => void;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  function onKeyDown(index: number, event: KeyboardEvent<HTMLButtonElement>) {
    const next = nextTabIndex(index, leadTabs.length, event.key);
    if (next === null) return;
    event.preventDefault();
    const nextTab = leadTabs[next];
    onSelect(nextTab);
    refs.current[next]?.focus();
  }

  return (
    <div className="result-tabs company-tab-bar" role="tablist" aria-label="Lead details">
      {COMPANY_TABS.map((item, index) => {
        const Icon = item.icon;
        const selected = activeTab === item.id;
        return (
          <TipButton
            key={item.id}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="button"
            role="tab"
            tip={pageHelp[`company:${item.id}`].short}
            id={'company-tab-' + item.id}
            aria-selected={selected}
            aria-controls={'company-tabpanel-' + item.id}
            tabIndex={selected ? 0 : -1}
            data-readonly-allow="1"
            className={selected ? 'active' : ''}
            onClick={() => onSelect(item.id)}
            onKeyDown={(event) => onKeyDown(index, event)}
          >
            <Icon size={16} aria-hidden="true" />
            {item.title}
          </TipButton>
        );
      })}
    </div>
  );
}

const DNA_SECTIONS: ReadonlyArray<{
  key: keyof CompanyDnaSections;
  title: string;
  empty: string;
}> = [
  { key: 'who_they_are', title: 'Who they are', empty: 'No recorded company details yet.' },
  { key: 'how_they_sell', title: 'How they sell', empty: 'Run a check to see matching criteria and signals.' },
  { key: 'what_is_weak', title: "What's weak", empty: 'No gaps, blockers or site-health notes recorded.' },
  { key: 'what_changed', title: 'What changed', empty: 'No recent changes recorded.' },
  { key: 'what_to_offer', title: 'What to offer', empty: 'Run a check to see opportunities and service fit.' },
];

function validFact(fact: DnaFact): boolean {
  return Boolean(
    fact.text?.trim() &&
      fact.source_label?.trim() &&
      fact.date?.trim() &&
      !Number.isNaN(Date.parse(fact.date)),
  );
}

function formatLinkLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    const combined = host + path;
    return combined.length > 60 ? combined.slice(0, 57) + '…' : combined;
  } catch {
    return url;
  }
}

/**
 * Five structured DNA fact cards built from stored data (server/company-dna.ts):
 * Who they are, How they sell, What's weak, What changed, What to offer.
 * Every fact requires a non-empty source_label and valid date; facts lacking either are omitted.
 */
export function CompanyProfileFacts({
  dna,
  lockedMessage,
  onOpenCheck,
  whatChangedCard,
}: {
  dna: CompanyDnaSummary;
  lockedMessage?: string;
  onOpenCheck?: () => void;
  whatChangedCard?: ReactNode;
}) {
  return (
    <div className="company-profile-facts" aria-label="Company DNA facts">
      {dna.stale && (
        <p className="company-profile-stale" role="status">
          These facts are from an earlier analysis.
        </p>
      )}
      <div className="company-profile-cards">
        {DNA_SECTIONS.map((section) => {
          if (section.key === 'what_changed' && whatChangedCard) {
            return <div key={section.key}>{whatChangedCard}</div>;
          }
          const items = (dna.facts[section.key] ?? []).filter(validFact);
          return (
            <article
              key={section.key}
              className="company-profile-dna-card"
              data-dna-section={section.key}
            >
              <header className="company-profile-dna-head">
                <h3>{section.title}</h3>
              </header>
              {items.length > 0 ? (
                <ul className="company-profile-fact-list">
                  {items.map((fact, idx) => {
                    const when = formatDnaDate(fact.date);
                    const chipLabel = when ? `${fact.source_label} · ${when}` : fact.source_label;
                    const href = fact.source_url ? safeHref(fact.source_url) : '';
                    return (
                      <li key={idx} className="company-profile-fact">
                        <p className="company-profile-fact-text">{fact.text}</p>
                        <details className="company-profile-evidence">
                          <summary className="evidence-btn" data-readonly-allow="1">
                            <span>{chipLabel}</span>
                          </summary>
                          <div className="company-profile-evidence-body">
                            {fact.quote && (
                              <blockquote className="company-profile-evidence-quote">
                                {fact.quote}
                              </blockquote>
                            )}
                            <span className="company-profile-evidence-meta">
                              {fact.source_label}
                              {when ? ' · ' + when : ''}
                            </span>
                            {href && (
                              <a
                                className="company-profile-evidence-link"
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                {formatLinkLabel(href)}
                                <ArrowUpRight size={12} aria-hidden="true" />
                              </a>
                            )}
                          </div>
                        </details>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted company-profile-empty">{section.empty}</p>
              )}
              {section.key === 'what_to_offer' && !dna.ready && (
                <div className="company-profile-locked-offer" role="status">
                  <Lock size={15} aria-hidden="true" />
                  <div className="company-profile-locked-copy">
                    <strong>Contact details locked</strong>
                    <span>{lockedMessage || 'Check and qualify this company first.'}</span>
                  </div>
                  {onOpenCheck && (
                    <TipButton
                      tip="See the company check and its evidence."
                      type="button"
                      className="button secondary small"
                      data-readonly-allow="1"
                      onClick={onOpenCheck}
                    >
                      Open the check
                    </TipButton>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

export type OutreachSectionId = 'email' | 'sequences' | 'calls';

/**
 * Pure structural layout for the Outreach tab: section jump menu ("Email", "Sequences", "Calls")
 * and stacked sections. Sales sees Replies and Calls with no composer, no outcome form and no
 * Sequences section.
 */
export function CompanyOutreachView({
  isSales,
  locked,
  activeSection,
  onJump,
  emailHeader,
  composer,
  outcomeForm,
  replies,
  whatsapp,
  emailHistory,
  sequences,
  calls,
  emailRef,
  sequencesRef,
  callsRef,
}: {
  isSales: boolean;
  locked: boolean;
  activeSection: OutreachSectionId;
  onJump: (section: OutreachSectionId) => void;
  emailHeader?: ReactNode;
  composer?: ReactNode;
  outcomeForm?: ReactNode;
  replies?: ReactNode;
  whatsapp?: ReactNode;
  emailHistory?: ReactNode;
  sequences?: ReactNode;
  calls?: ReactNode;
  emailRef?: React.Ref<HTMLElement>;
  sequencesRef?: React.Ref<HTMLElement>;
  callsRef?: React.Ref<HTMLElement>;
}) {
  const menuItems: Array<{ id: OutreachSectionId; label: string }> = [
    { id: 'email', label: isSales ? 'Replies' : 'Email' },
    ...(!isSales ? [{ id: 'sequences' as const, label: 'Sequences' }] : []),
    { id: 'calls', label: 'Calls' },
  ];

  return (
    <div className="company-outreach">
      <nav className="company-section-menu" aria-label="Outreach sections">
        {menuItems.map((item) => (
          <TipButton
            key={item.id}
            type="button"
            tip={pageHelp[`company:outreach:${item.id}`].short}
            data-readonly-allow="1"
            className={'company-section-pill' + (activeSection === item.id ? ' is-active' : '')}
            aria-current={activeSection === item.id ? 'true' : undefined}
            onClick={() => onJump(item.id)}
          >
            {item.label}
          </TipButton>
        ))}
      </nav>

      <section
        id="lead-section-email"
        ref={emailRef}
        className="company-outreach-section"
        aria-label={isSales ? 'Replies' : 'Email'}
      >
        {emailHeader}
        {!isSales && composer}
        {!isSales && outcomeForm}
        {replies}
        {whatsapp}
        {emailHistory}
      </section>

      {!isSales && (
        <section
          id="lead-section-sequences"
          ref={sequencesRef}
          className={'company-outreach-section company-sequences-section' + (locked ? ' is-locked' : '')}
          aria-label="Sequences"
        >
          {sequences}
        </section>
      )}

      <section
        id="lead-section-calls"
        ref={callsRef}
        className="company-outreach-section"
        aria-label="Calls"
      >
        {calls}
      </section>
    </div>
  );
}

export type QualificationSectionId = Extract<
  LeadSection,
  'reasoning' | 'evidence' | 'history' | 'feedback'
>;

/**
 * Pure collapsible-section layout for the Qualification tab:
 * Quick decision card on top, then Reasoning, Evidence, History, and (for non-Sales) Training feedback.
 */
export function CompanyQualificationView({
  isSales,
  top,
  openSections,
  onToggleSection,
  reasoning,
  evidence,
  history,
  feedback,
  sectionRefs,
}: {
  isSales: boolean;
  top?: ReactNode;
  openSections: Record<QualificationSectionId, boolean>;
  onToggleSection: (section: QualificationSectionId) => void;
  reasoning: ReactNode;
  evidence: ReactNode;
  history: ReactNode;
  feedback?: ReactNode;
  sectionRefs?: Partial<Record<QualificationSectionId, React.Ref<HTMLElement>>>;
}) {
  const sections: Array<{ id: QualificationSectionId; title: string; body: ReactNode }> = [
    { id: 'reasoning', title: 'Reasoning', body: reasoning },
    { id: 'evidence', title: 'Evidence', body: evidence },
    { id: 'history', title: 'History', body: history },
    ...(!isSales
      ? [{ id: 'feedback' as const, title: 'Training feedback', body: feedback }]
      : []),
  ];

  return (
    <div className="company-qualification">
      {top}
      {sections.map((sec) => {
        const isOpen = openSections[sec.id];
        return (
          <section
            key={sec.id}
            id={'lead-section-' + sec.id}
            ref={sectionRefs?.[sec.id]}
            className={'company-qual-section' + (isOpen ? ' is-open' : '')}
            aria-labelledby={'lead-section-heading-' + sec.id}
          >
            <TipButton
              tip="Show or hide the details for this section."
              type="button"
              id={'lead-section-heading-' + sec.id}
              className="company-qual-toggle"
              aria-expanded={isOpen}
              data-readonly-allow="1"
              onClick={() => onToggleSection(sec.id)}
            >
              {isOpen ? (
                <ChevronDown size={16} aria-hidden="true" />
              ) : (
                <ChevronRight size={16} aria-hidden="true" />
              )}
              <span>{sec.title}</span>
            </TipButton>
            {isOpen && <div className="company-qual-body">{sec.body}</div>}
          </section>
        );
      })}
    </div>
  );
}
