import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import {
  filterNavItems,
  isProjectViewVisible,
  pageTitleFor,
  pageTitles,
  switchProjectHash,
  visibleNavGroups,
  type View,
} from '../shared/project-nav';
import type { LeadIntakeRow } from '../shared/intake';
import type { LeadSales as LeadSalesData } from '../shared/sales';
import type { Lead, Project, User } from '../shared/types';
import { readRoute } from '../src/navigation';
import { Capture } from '../src/extensionCaptureForm';
import { BriefButton, BriefLauncher } from '../src/assistant/CompanyBrief';
import { CallInviteButton } from '../src/CallInviteButton';
import { ContactedAgainBadge } from '../src/ui/CameToUsChip';

const hooks = registerHooks({
  load(url, ctx, next) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, ctx);
  },
});
const { LeadHeader } = await import('../src/LeadInsight');
const { IntakePanel } = await import('../src/IntakePanel');
const { LeadSales } = await import('../src/LeadSales');
hooks.deregister();

const source = (rel: string) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

test('A: W2-B screens are wired into navigation with exact plain labels and server-matching role guards', () => {
  const expected: Array<[View, string, ReadonlyArray<'admin' | 'researcher' | 'sales'>]> = [
    ['inquiries', 'Inquiries', ['admin', 'researcher']],
    ['duplicates', 'Duplicates', ['admin', 'researcher']],
    ['assign-rules', 'Assignment rules', ['admin']],
    ['website-forms', 'Website forms', ['admin']],
    ['check-outcomes', 'Do our checks find good customers?', ['admin']],
    ['daily-list', 'Daily list', ['admin', 'researcher', 'sales']],
  ];

  for (const [view, label, allowedRoles] of expected) {
    assert.equal(pageTitles[view], label);
    assert.equal(pageTitleFor(view), `IMT — ${label}`);
    assert.deepEqual(readRoute(`#projects/9/${view}`), {
      view,
      projectId: 9,
      leadId: null,
      tab: 'profile',
      query: '',
    });

    for (const role of ['admin', 'researcher', 'sales'] as const) {
      const allowed = allowedRoles.includes(role);
      assert.equal(isProjectViewVisible(view, role), allowed, `${role} visibility for ${view}`);
      const items = visibleNavGroups(role).flatMap((g) => g.items);
      const found = items.find((item) => item.id === view);
      if (allowed) {
        assert.ok(found, `${role} nav should contain ${view}`);
        assert.equal(found.label, label);
        assert.ok(filterNavItems(role, label.slice(0, 6)).some((i) => i.id === view));
        assert.equal(switchProjectHash(12, view, role), `projects/12/${view}`);
      } else {
        assert.equal(found, undefined, `${role} nav must not contain ${view}`);
        assert.ok(!filterNavItems(role, view).some((i) => i.id === view));
        assert.equal(
          switchProjectHash(12, view, role),
          `projects/12/${role === 'sales' ? 'sales' : 'leads'}`,
        );
      }
    }
  }

  const app = source('src/App.tsx');
  for (const component of [
    'InquiriesInbox',
    'Duplicates',
    'AssignRules',
    'WebsiteForms',
    'CheckOutcomes',
    'DailyList',
  ]) {
    assert.ok(app.includes(component), `App.tsx must wire ${component}`);
  }
});

test('B: Contacted us again badge renders on record header and is wired on company list row', () => {
  assert.equal(render(h(ContactedAgainBadge, { lead: { contacted_again: false } })), '');
  assert.match(
    render(
      h(ContactedAgainBadge, {
        lead: { contacted_again: true, contacted_again_at: '2026-12-17T10:00:00Z' },
      }),
    ),
    /Contacted us again/,
  );

  const project = { id: 1, name: 'Demo' } as Project;
  const baseLead = {
    id: 4,
    project_id: 1,
    name: 'Repeat Co',
    stage: 'CONTACTED',
    status: 'QUALIFIED',
    score: 80,
  } as Lead;
  const baseProps = {
    project,
    status: { base: '/projects/1/leads/4', userRole: 'admin' as const, onSaved: () => {} },
    owner: 'Sam',
    brand: 'Brand A',
    lane: 'Inbound',
    busy: false,
    researching: false,
    ready: true,
    missing: 0,
  };

  const withRepeat = render(
    h(LeadHeader, { ...baseProps, lead: { ...baseLead, contacted_again: true } }),
  );
  assert.match(withRepeat, /Contacted us again/);

  const withoutRepeat = render(
    h(LeadHeader, { ...baseProps, lead: { ...baseLead, contacted_again: false } }),
  );
  assert.doesNotMatch(withoutRepeat, /Contacted us again/);

  const leadsSrc = source('src/Leads.tsx');
  assert.ok(leadsSrc.includes('<ContactedAgainBadge lead={lead} />'));
});

function captureProps() {
  const noop = () => {};
  return {
    post: { url: 'https://acme.example', title: 'Acme', text: 'Acme Corp' },
    projects: [{ id: 1, name: 'Alpha' }],
    projectId: '1',
    companyName: 'Acme Corp',
    companyWebsite: 'https://acme.example',
    duplicateLead: null,
    otherProjects: [
      { id: 2, name: 'Beta Project' },
      { id: 3, name: 'Gamma Project' },
    ],
    checkingDup: false,
    dnaMatch: null,
    dnaMatching: false,
    dnaSelectedLead: null,
    dnaSearchQuery: '',
    dnaSearchResults: [],
    dnaSearching: false,
    contact: {
      companyName: 'Acme Corp',
      companyWebsite: 'https://acme.example',
      name: 'Ada',
      role: 'VP',
      email: '',
      phone: '',
      profileUrl: '',
    },
    busy: false,
    onProjectChange: noop,
    onModeChange: noop,
    onCompanyNameChange: noop,
    onCompanyWebsiteChange: noop,
    onDnaSearchChange: noop,
    onDnaSelectLead: noop,
    onContactChange: noop,
    onSaveSignal: noop,
    onSaveDna: noop,
    onSaveLead: noop,
    onSaveContact: noop,
  };
}

test('B: Extension capture hides previous project warnings while checking a new company', () => {
  const props = captureProps();
  for (const mode of ['lead', 'contact'] as const) {
    const companyWebsite = 'https://next.example';
    const html = render(
      h(Capture, {
        ...props,
        mode,
        companyWebsite,
        contact: { ...props.contact, companyWebsite },
        checkingDup: true,
      }),
    );
    assert.doesNotMatch(html, /Also in|Beta Project|Gamma Project/);
  }
});

test('B: Extension capture form and LeadImport show cross-project "Also in <Project>" warning', () => {
  const baseCaptureProps = captureProps();
  const leadHtml = render(h(Capture, { ...baseCaptureProps, mode: 'lead' }));
  assert.match(leadHtml, /Also in Beta Project, Gamma Project/);
  // Cross-project match is informational and must not disable Save lead on its own.
  assert.doesNotMatch(leadHtml, /<button type="submit"[^>]*disabled/);

  const contactHtml = render(h(Capture, { ...baseCaptureProps, mode: 'contact' }));
  assert.match(contactHtml, /Also in Beta Project, Gamma Project/);

  const noCrossHtml = render(h(Capture, { ...baseCaptureProps, mode: 'lead', otherProjects: [] }));
  assert.doesNotMatch(noCrossHtml, /Also in/);

  const importSrc = source('src/LeadImport.tsx');
  assert.match(importSrc, /Also in \{row\.other_projects\.join\(', '\)\}/);
});

test('B: IntakePanel displays non-empty UTM tags on the company page', () => {
  const lead = { id: 5, project_id: 1, name: 'Inbound Co', stage: 'NEW' } as Lead;
  const rows: LeadIntakeRow[] = [
    {
      id: 11,
      project_id: 1,
      lead_id: 5,
      how: 'CAMPAIGN_FORM',
      campaign_id: 2,
      campaign_name: 'Q4 Search',
      submission_id: 3,
      detail: 'Looking for a quote.',
      utm_source: 'google',
      utm_medium: 'cpc',
      utm_campaign: 'q4_valves',
      utm_content: 'hero_ad',
      utm_term: 'industrial_valves',
      created_by_id: null,
      created_by_name: '',
      created_at: '2026-12-17T08:00:00.000Z',
    },
    {
      id: 10,
      project_id: 1,
      lead_id: 5,
      how: 'TYPED',
      campaign_id: null,
      campaign_name: '',
      submission_id: null,
      detail: 'Phone referral',
      utm_source: '',
      utm_medium: '',
      utm_campaign: '',
      utm_content: '',
      utm_term: '',
      created_by_id: 1,
      created_by_name: 'Sam',
      created_at: '2026-12-16T08:00:00.000Z',
    },
  ];

  const html = render(h(IntakePanel, { base: '/projects/1/leads/5', lead, initialRows: rows }));
  assert.match(html, /UTM tags/);
  assert.match(html, /Source:<\/span> google/);
  assert.match(html, /Medium:<\/span> cpc/);
  assert.match(html, /Campaign:<\/span> q4_valves/);
  assert.match(html, /Content:<\/span> hero_ad/);
  assert.match(html, /Term:<\/span> industrial_valves/);
  assert.equal(html.match(/aria-label="UTM tags"/g)?.length, 1);
});

test('C: Prepare for this call button is visible to Sales on the company header outside More company actions', () => {
  const project = { id: 2, name: 'Sales Proj' } as Project;
  const lead = {
    id: 7,
    project_id: 2,
    name: 'Booked Co',
    stage: 'PROPOSAL',
    status: 'QUALIFIED',
    score: 88,
    scheduled_call: { scheduled_at: '2026-12-20T10:00:00Z', caller_name: 'Omar' },
  } as Lead;

  const salesBookedHtml = render(
    h(
      BriefLauncher.Provider,
      { value: { canAskWhy: false, launch: () => {} } },
      h(LeadHeader, {
        project,
        lead,
        status: { base: '/projects/2/leads/7', userRole: 'sales', onSaved: () => {} },
        owner: null,
        brand: 'Brand A',
        lane: 'Direct',
        busy: false,
        researching: false,
        ready: true,
        missing: 0,
        canExport: false,
        brief: h(BriefButton, {
          id: lead.id,
          stage: lead.stage,
          booked: Boolean(lead.scheduled_call?.scheduled_at),
        }),
      }),
    ),
  );
  assert.match(salesBookedHtml, /Prepare for this call/);
  assert.doesNotMatch(salesBookedHtml, /More company actions/);

  const salesNotBookedHtml = render(
    h(
      BriefLauncher.Provider,
      { value: { canAskWhy: false, launch: () => {} } },
      h(LeadHeader, {
        project,
        lead: { ...lead, scheduled_call: undefined },
        status: { base: '/projects/2/leads/7', userRole: 'sales', onSaved: () => {} },
        owner: null,
        brand: 'Brand A',
        lane: 'Direct',
        busy: false,
        researching: false,
        ready: true,
        missing: 0,
        canExport: false,
        brief: h(BriefButton, { id: lead.id, stage: lead.stage, booked: false }),
      }),
    ),
  );
  assert.doesNotMatch(salesNotBookedHtml, /Prepare for this call|Why contact this company now/);

  const leadsSrc = source('src/Leads.tsx');
  assert.ok(leadsSrc.includes('booked={Boolean(lead.scheduled_call?.scheduled_at)}'));
  assert.ok(!leadsSrc.includes('lead.sales?.next_call_at'));
});

test('E: Add to calendar button renders on LeadSales and CallInviteButton only when permitted', () => {
  const manager: User = { id: 1, name: 'Mgr', username: 'mgr', role: 'admin' };
  const salesUser: User = { id: 2, name: 'Sales', username: 'sales', role: 'sales' };
  const ownerBda: User = { id: 3, name: 'Owner BDA', username: 'bda1', role: 'researcher' };
  const otherBda: User = { id: 4, name: 'Other BDA', username: 'bda2', role: 'researcher' };

  const lead = {
    id: 9,
    project_id: 5,
    name: 'Helios',
    assigned_to: ownerBda.id,
    contact_name: 'Pat',
    contact_role: 'CTO',
    contact_phone: '',
  } as Lead;

  const salesData: LeadSalesData = {
    handoff_id: 1,
    lead_id: 9,
    lead_name: 'Helios',
    stage: 'CALL_BOOKED',
    step: 'call',
    note: 'Ready to book',
    source: 'NOTE',
    incoming_message_id: null,
    call_log_id: null,
    requested: null,
    given_by: 'Owner BDA',
    given_at: '2026-12-16T08:00:00Z',
    owner: { id: salesUser.id, name: salesUser.name },
    taken_at: '2026-12-16T09:00:00Z',
    later_on: null,
    lost_reason: '',
    updated_at: '2026-12-16T09:00:00Z',
    waiting_minutes: 0,
    wait_state: 'ok',
    open_call: {
      id: 42,
      scheduled_at: '2026-12-18T10:00:00Z',
      channel: 'VIDEO',
      caller_id: salesUser.id,
      caller_name: salesUser.name,
      status: 'SCHEDULED',
      result: null,
      call_log_id: null,
      created_by: salesUser.name,
      created_at: '2026-12-16T09:00:00Z',
      closed_at: null,
    },
    calls: [],
    deal: null,
    working_hours: {
      time_zone: 'Asia/Dubai',
      days: [1, 2, 3, 4, 5],
      start: '09:00',
      end: '18:00',
      answer_within_minutes: 240,
    },
    today: '2026-12-17',
    currencies: ['USD'],
  };

  for (const user of [manager, salesUser, ownerBda]) {
    const html = render(
      h(LeadSales, {
        projectId: 5,
        lead,
        user,
        brands: [],
        onChanged: () => {},
        notify: () => {},
        refreshKey: 1,
        initialSales: salesData,
      }),
    );
    assert.match(html, /Add to calendar/, `${user.role} (${user.name}) should see invite button`);
    assert.match(html, /href="\/api\/projects\/5\/sales\/calls\/42\/invite\.ics"/);
  }

  // Non-owning BDA must not see the button on LeadSales.
  const otherBdaHtml = render(
    h(LeadSales, {
      projectId: 5,
      lead,
      user: otherBda,
      brands: [],
      onChanged: () => {},
      notify: () => {},
      refreshKey: 1,
      initialSales: salesData,
    }),
  );
  assert.doesNotMatch(otherBdaHtml, /Add to calendar/);

  // Archived project and View as must both hide the button.
  const archivedHtml = render(
    h(LeadSales, {
      projectId: 5,
      lead,
      user: salesUser,
      brands: [],
      onChanged: () => {},
      notify: () => {},
      refreshKey: 1,
      archived: true,
      initialSales: salesData,
    }),
  );
  assert.doesNotMatch(archivedHtml, /Add to calendar/);

  assert.equal(
    render(
      h(CallInviteButton, {
        projectId: 5,
        callId: 42,
        user: manager,
        callerId: salesUser.id,
        leadOwnerId: ownerBda.id,
        readOnly: true,
      }),
    ),
    '',
  );

  // Calls page wires CallInviteButton.
  const callsSrc = source('src/Calls.tsx');
  assert.ok(callsSrc.includes('<CallInviteButton'));
});
