import { useEffect, useRef } from 'react';
import {
  BadgeCheck,
  BookOpen,
  Flag,
  Mail,
  MessageSquare,
  Phone,
  ScanLine,
  Search,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type { LeadCrm } from '../shared/crm';
import type { Lead } from '../shared/types';
import { callOutcomeLabels } from '../shared/calls';
import type { LeadSection, LeadTab } from './navigation';
import { date, label } from './api';
import { ListLoadError, Spinner } from './ui';
import { LeadComments, crmEvents } from './LeadComments';
import { ActivityLog, type LogEvent } from './LeadInsight';
import {
  hostOf,
  researchableLabels,
  useResearchProfile,
} from './CompanyOverview';
import { ResearchTrail } from './ResearchTrail';

const fieldLabels: Record<string, string> = {
  name: 'company name',
  website: 'website',
  city: 'city',
  country: 'country',
  industry: 'industry',
  employee_count: 'company size',
};

/**
 * Activity tab: comments & stage history at the top, followed by the unified chronological
 * timeline of comments, stage changes, qualification runs, human reviews, training feedback,
 * research passes, field history, sequences, emails, calls, and outreach responses (newest first).
 */
export function CompanyActivity({
  base,
  lead,
  isSales = false,
  refreshKey,
  section,
  onTab,
  onCrmSaved,
}: {
  base: string;
  lead: Lead;
  isSales?: boolean;
  refreshKey: number;
  section?: LeadSection;
  onTab: (tab: LeadTab, section?: LeadSection) => void;
  onCrmSaved: (crm: LeadCrm) => void;
}) {
  const commentsRef = useRef<HTMLElement | null>(null);
  const { profile, loading, error, reload } = useResearchProfile(base, lead, null, refreshKey);
  const history = profile?.history || [];
  const researchRuns = profile?.runs || [];

  useEffect(() => {
    if (section !== 'comments') return;
    const timer = setTimeout(() => {
      commentsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
    return () => clearTimeout(timer);
  }, [section]);

  const events: LogEvent[] = [
    ...(lead.runs || []).map((item) => ({
      key: 'run-' + item.id,
      when: item.created_at,
      title:
        'AI qualification · ' + label(item.result.decision) + ' · ' + item.result.score + '/100',
      detail: item.result.summary,
      who: item.created_by,
      icon: <ScanLine size={15} />,
      onOpen: () => onTab('qualification', 'reasoning'),
    })),
    ...(lead.reviews || []).map((item) => ({
      key: 'review-' + item.id,
      when: item.created_at,
      title: 'Human review · ' + label(item.decision),
      detail: item.notes,
      who: item.created_by,
      icon: <ShieldCheck size={15} />,
      onOpen: () => onTab('qualification', 'history'),
    })),
    ...(lead.feedback || []).map((item) => ({
      key: 'feedback-' + item.id,
      when: item.created_at,
      title: 'Training feedback · ' + (item.verdict === 'CORRECT' ? 'Confirmed' : 'Corrected'),
      detail: item.notes,
      who: item.created_by,
      icon: <BookOpen size={15} />,
      onOpen: !isSales ? () => onTab('qualification', 'feedback') : undefined,
    })),
    ...researchRuns.map((item) => ({
      key: 'research-' + item.id,
      when: item.created_at,
      title:
        (item.origin === 'qualification' ? 'Research before qualification · ' : 'Research · ') +
        (item.applied.length
          ? 'filled ' + item.applied.map((field) => researchableLabels[field].toLowerCase()).join(', ')
          : 'nothing new confirmed') +
        (item.contacts_added
          ? ' · ' + item.contacts_added + (item.contacts_added === 1 ? ' person' : ' people') + ' found'
          : ''),
      detail: item.pages.length
        ? 'Read ' +
          item.pages.length +
          (item.pages.length === 1 ? ' page' : ' pages') +
          ' of ' +
          hostOf(item.website) +
          '.'
        : item.notes[0] || '',
      who: item.created_by,
      icon: <Search size={15} />,
    })),
    ...history.map((item) => {
      const fieldName = fieldLabels[item.field] || item.field;
      const title =
        item.origin === 'research'
          ? (item.previous_value ? 'Research updated the ' : 'Research filled the ') + fieldName
          : item.origin === 'person'
            ? (item.previous_value ? 'Updated ' : 'Entered ') + fieldName
            : (item.previous_value ? 'Import updated ' : 'Imported ') + fieldName;
      const detail = item.previous_value
        ? '“' +
          item.previous_value +
          '” replaced by “' +
          item.new_value +
          '”' +
          (item.origin === 'research' ? ', as the company website states.' : '.')
        : 'Set to “' +
          item.new_value +
          '”' +
          (item.origin === 'research' ? ' from the company website.' : '.');
      return {
        key: 'field-' + item.id,
        when: item.changed_at,
        title,
        detail,
        who: item.changed_by,
        icon: <BadgeCheck size={15} />,
      };
    }),
    ...(lead.campaigns || []).map((item) => ({
      key: 'sequence-' + item.id,
      when: item.updated_at,
      title: 'Sequence · ' + item.funnel_name + ' · ' + label(item.status),
      detail:
        item.next_step +
        ' of ' +
        item.step_count +
        ' steps' +
        (item.reason ? ' · ' + item.reason : ''),
      who: item.created_by,
      icon: <Send size={15} />,
      onOpen: !isSales ? () => onTab('outreach', 'sequences') : undefined,
    })),
    ...(lead.calls || []).map((item) => ({
      key: 'call-' + item.id,
      when: item.created_at,
      title: 'Call · ' + (callOutcomeLabels[item.outcome] || label(item.outcome)),
      detail: item.notes,
      who: item.created_by,
      icon: <Phone size={15} />,
      onOpen: () => onTab('outreach', 'calls'),
    })),
    ...crmEvents(lead).map(({ tab: eventTab, section: eventSection, ...item }) => ({
      ...item,
      icon: item.key.startsWith('status-') ? <Flag size={15} /> : <MessageSquare size={15} />,
      onOpen: () => onTab(eventTab, eventSection),
    })),
    ...(lead.emails || []).map((item) => ({
      key: 'email-' + item.id,
      when: item.created_at,
      title: 'Email · ' + label(item.status),
      detail: item.subject,
      who: item.created_by,
      icon: <Mail size={15} />,
      onOpen: () => onTab('outreach', 'email'),
    })),
    // One line per email and signal, at its latest time. A single open is too weak to list.
    ...(lead.emails || []).flatMap(({ id, subject, engagement: e }) => {
      const signal = (key: string, when: string, title: string, detail: string) => ({
        key: key + id,
        when,
        title,
        detail,
        who: '',
        icon: <Mail size={15} />,
        onOpen: () => onTab('outreach', 'email'),
      });
      return [
        ...(e?.last_clicked_at
          ? [
              signal(
                'email-click-',
                e.last_clicked_at,
                'Link clicked in our email',
                [subject, ...e.links.map((link) => link.url)].join(' · '),
              ),
            ]
          : []),
        ...(e?.last_opened_at && e.open_count >= 2
          ? [
              signal(
                'email-open-',
                e.last_opened_at,
                `Email opened about ${e.open_count} times`,
                subject,
              ),
            ]
          : []),
      ];
    }),
    ...(lead.outreach_events || []).map((item) => ({
      key: 'response-' + item.id,
      when: item.created_at,
      title: label(item.outcome),
      detail: item.notes,
      who: item.created_by,
      icon: <MessageSquare size={15} />,
      onOpen: () => onTab('outreach', 'email'),
    })),
  ].sort((a, b) => b.when.localeCompare(a.when));

  const runsWithTrails = researchRuns.filter(
    (item) => (item.pages_read && item.pages_read.length > 0) || (item.searches && item.searches.length > 0),
  );

  return (
    <div className="company-activity">
      {error && <ListLoadError what="research activity" error={error} onRetry={reload} />}

      <section
        id="lead-section-comments"
        ref={commentsRef}
        className="company-activity-section"
        aria-label="Comments and stage history"
      >
        <LeadComments base={base} lead={lead} onSaved={onCrmSaved} />
      </section>

      <section className="company-card" aria-label="Full activity timeline">
        <div className="section-title">
          <h3>Activity timeline</h3>
          <span className="muted">Comments, stage changes, research, emails and calls</span>
        </div>
        {events.length ? (
          <ActivityLog events={events} />
        ) : error ? null : !profile && loading ? (
          <Spinner text="Loading activity…" />
        ) : (
          <p className="muted">
            New company added. Research, emails, calls and comments will appear here as you work.
          </p>
        )}
        {runsWithTrails.length > 0 && (
          <div className="company-activity-trails">
            <h4>Pages read during research</h4>
            {runsWithTrails.map((item) => (
              <div key={item.id}>
                <small className="muted">
                  {date(item.created_at)} · {item.created_by}
                </small>
                <ResearchTrail searches={item.searches} pages={item.pages_read} />
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
