import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ImtLists } from '../shared/campaigns';
import type { LibraryCatalog, LibraryJob } from '../shared/lead-library';
import { activeFacetCount, facetParams, parseFacetParams } from '../shared/lead-filters';
import {
  filterNavItems,
  isProjectViewVisible,
  pageTitleFor,
  switchProjectHash,
  visibleNavGroups,
} from '../shared/project-nav';
import type { Assignee, Project, User } from '../shared/types';
import { addRequest } from '../server/lead-library-add';
import { findRequest } from '../server/lead-library-find';
import { readRoute } from '../src/navigation';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const {
  LeadLibrary,
  watchLibraryJob,
  LIBRARY_POLL_MS,
  buildAddBody,
  buildFindBody,
  clampTarget,
  defaultLibraryForm,
  estimateCatalogMatches,
  formatCountryName,
  leadsJobHref,
} = await import('../src/LeadLibrary');
hooks.deregister();

const projectA = { id: 7, name: 'Alpha Growth', archived_at: null } as Project;
const projectB = { id: 9, name: 'Beta Outreach', archived_at: null } as Project;
const archivedProject = { id: 11, name: 'Old Project', archived_at: '2026-01-01T00:00:00Z' } as Project;

const manager: User = { id: 1, name: 'Alex', username: 'alex', role: 'admin' };
const bda: User = { id: 2, name: 'Sam', username: 'sam', role: 'researcher' };
const sales: User = { id: 3, name: 'Omar', username: 'omar', role: 'sales' };

const sampleImtLists: ImtLists = {
  lanes: ['Partner Tech', 'UAE SMEs'],
  channels: ['Database', 'Event', 'Referral'],
  consent_default: '',
};

const sampleAssignees: Assignee[] = [
  { id: 1, name: 'Alex', username: 'alex', role: 'admin', open_count: 1 },
  { id: 2, name: 'Sam', username: 'sam', role: 'researcher', open_count: 14 },
  { id: 4, name: 'Priya', username: 'priya', role: 'researcher', open_count: 6 },
];

const baseCatalog: LibraryCatalog = {
  services: [
    {
      service: 'Website Development',
      countries: [
        {
          country: 'uae',
          rows: 1500,
          with: 1200,
          website_only: 300,
          counts: { '1|A': 400, '2|B': 600, '3|C': 300, '5|C': 200 },
        },
        {
          country: 'uk',
          rows: 2400,
          with: 2400,
          website_only: 0,
          counts: { '1|A': 900, '2|A': 800, '4|B': 500, '5|C': 200 },
        },
      ],
    },
    {
      service: 'SEO & Digital Marketing',
      countries: [
        {
          country: 'india',
          rows: 800,
          with: 700,
          website_only: 100,
          counts: { '1|A': 300, '2|B': 500 },
        },
      ],
    },
  ],
  daily_cap: null,
  remaining: null,
};

function makeJob(overrides: Partial<LibraryJob> = {}): LibraryJob {
  return {
    id: 42,
    started_by: 2,
    status: 'READY',
    target: 1000,
    include_overlaps: false,
    files_read: 3,
    scanned: 14200,
    matched: 1350,
    already_in_project: 240,
    deleted_before: 12,
    in_other_projects: 85,
    blocked_contacts: 12,
    added: 0,
    skipped: 0,
    ambiguous: 3,
    failed: 0,
    fresh: 1000,
    overlaps: 60,
    last_error: null,
    started_at: '2026-12-19T10:00:00.000Z',
    updated_at: '2026-12-19T10:01:00.000Z',
    ready_at: '2026-12-19T10:01:00.000Z',
    finished_at: null,
    ...overrides,
  };
}

test('Lead Library is visible in nav to Managers and BDAs and hidden from Sales', () => {
  assert.equal(pageTitleFor('lead-library'), 'IMT — Lead Library');
  assert.deepEqual(readRoute('#projects/7/lead-library'), {
    view: 'lead-library',
    projectId: 7,
    leadId: null,
    tab: 'profile',
    query: '',
  });

  for (const role of ['admin', 'researcher'] as const) {
    assert.equal(isProjectViewVisible('lead-library', role), true);
    const items = visibleNavGroups(role).flatMap((g) => g.items);
    const entry = items.find((item) => item.id === 'lead-library');
    assert.ok(entry, `${role} nav should include lead-library`);
    assert.equal(entry.label, 'Lead Library');
    assert.ok(filterNavItems(role, 'library').some((item) => item.id === 'lead-library'));
    assert.equal(switchProjectHash(9, 'lead-library', role), 'projects/9/lead-library');
  }

  // Sales cannot see the page in nav, quick search, or project switching.
  assert.equal(isProjectViewVisible('lead-library', 'sales'), false);
  assert.ok(
    !visibleNavGroups('sales')
      .flatMap((g) => g.items)
      .some((item) => item.id === 'lead-library'),
  );
  assert.ok(!filterNavItems('sales', 'library').some((item) => item.id === 'lead-library'));
  assert.equal(switchProjectHash(9, 'lead-library', 'sales'), 'projects/9/sales');

  // Direct render for Sales refuses access and renders no import form.
  const salesHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: sales,
      initialCatalog: baseCatalog,
    }),
  );
  assert.match(salesHtml, /Sales accounts cannot import from the Lead Library/);
  assert.doesNotMatch(salesHtml, /Find companies/);
  assert.doesNotMatch(salesHtml, /library-contact/);
});

test('form defaults match section 5.1 and include collapsed page help and action tips', () => {
  const defaults = defaultLibraryForm(baseCatalog);
  assert.equal(defaults.service, 'Website Development');
  assert.deepEqual(defaults.countries, []);
  assert.equal(defaults.contact, 'with');
  assert.deepEqual(defaults.quality, [1, 2, 3, 4]);
  assert.deepEqual(defaults.priority, ['A', 'B', 'C']);
  assert.equal(defaults.city, '');
  assert.equal(defaults.industry, '');
  assert.equal(defaults.target, 1000);
  assert.equal(defaults.lane, '');
  assert.equal(defaults.channel, '');
  assert.equal(defaults.assign, null);
  assert.equal(defaults.include_overlaps, false);

  const html = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA, projectB, archivedProject],
      user: manager,
      initialCatalog: baseCatalog,
    }),
  );

  // Collapsed page help + action tips
  assert.match(html, /data-page-help="lead-library"/);
  assert.match(html, /How this page works/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /data-action-help="library\.find"/);
  assert.match(html, /data-action-help="library\.select_all_countries"/);

  // Active projects only (archived omitted)
  assert.match(html, /Alpha Growth/);
  assert.match(html, /Beta Outreach/);
  assert.doesNotMatch(html, /Old Project/);

  // Service dropdown + continuation line
  assert.match(html, /Website Development/);
  assert.match(html, /SEO &amp; Digital Marketing/);
  assert.match(html, /This import continues from where the last one for this service stopped\./);

  // Countries with counts from the catalog (for default "with" contact mode)
  assert.match(html, /UAE/);
  assert.match(html, /1,200/);
  assert.match(html, /UK/);
  assert.match(html, /2,400/);

  // Contact default is "with"
  assert.match(html, /name="library-contact"[^>]*checked=""[^>]*value="with"/);
  assert.match(html, /No contact, but has a website \(goes to Find contact\)/);

  // Quality 1–4 checked, 5 unchecked
  for (const level of [1, 2, 3, 4]) {
    assert.match(html, new RegExp(`name="library-quality"[^>]*checked=""[^>]*value="${level}"`));
  }
  assert.doesNotMatch(html, /name="library-quality"[^>]*checked=""[^>]*value="5"/);
  assert.match(html, /name="library-quality" value="5"/);

  // Priority A, B, C checked
  for (const p of ['A', 'B', 'C']) {
    assert.match(html, new RegExp(`name="library-priority"[^>]*checked=""[^>]*value="${p}"`));
  }

  // How many defaults to 1000, max 5000 for Managers
  assert.match(html, /type="number"[^>]*max="5000"[^>]*value="1000"/);

  // Companies already in another project defaults to Leave them out
  assert.match(html, /name="library-overlaps"[^>]*checked=""[^>]*value="exclude"/);
  assert.match(html, /Leave them out/);
  assert.match(html, /Include them/);

  // Helpers work cleanly
  assert.equal(formatCountryName('uae'), 'UAE');
  assert.equal(formatCountryName('other_countries'), 'Other Countries');
  assert.equal(
    estimateCatalogMatches(baseCatalog.services[0], ['uk'], 'with', [1, 2], ['A']),
    1700,
  );
});

test('BDA daily remaining cap is shown and how-many target is clamped', () => {
  assert.equal(clampTarget(3500, 2000), 2000);
  assert.equal(clampTarget(1000, 400), 400);
  assert.equal(clampTarget(0, 2000), 1);
  assert.equal(clampTarget(1000, 0), 0);
  assert.equal(clampTarget(9999, null), 5000);

  const bdaCatalog: LibraryCatalog = {
    ...baseCatalog,
    daily_cap: 5000,
    remaining: 2000,
  };
  const html = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: bda,
      initialCatalog: bdaCatalog,
    }),
  );
  assert.match(html, /2,000 of 5,000 left today/);
  assert.match(html, /type="number"[^>]*max="2000"[^>]*value="1000"/);

  // When remaining is below the 1,000 default, default target is clamped to remaining
  const lowCatalog: LibraryCatalog = {
    ...baseCatalog,
    daily_cap: 5000,
    remaining: 350,
  };
  const lowForm = defaultLibraryForm(lowCatalog);
  assert.equal(lowForm.target, 350);
  const lowHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: bda,
      initialCatalog: lowCatalog,
    }),
  );
  assert.match(lowHtml, /350 of 5,000 left today/);
  assert.match(lowHtml, /type="number"[^>]*max="350"[^>]*value="350"/);

  // Request builder also clamps target to remaining
  const body = buildFindBody({ ...lowForm, countries: ['uk'], target: 4000 }, 350);
  assert.equal(body.target, 350);
  assert.deepEqual(Object.keys(body).sort(), [
    'contact',
    'countries',
    'include_overlaps',
    'priority',
    'quality',
    'service',
    'target',
    'text',
  ]);

  // Zero remaining disables the input and shows 0 of 5,000 left today
  const zeroHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: bda,
      initialCatalog: { ...baseCatalog, daily_cap: 5000, remaining: 0 },
    }),
  );
  assert.match(zeroHtml, /0 of 5,000 left today/);
  assert.match(zeroHtml, /type="number"[^>]*max="0"[^>]*disabled=""/);
});

test('FINDING state renders live progress counters and Cancel action', () => {
  const html = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: bda,
      initialCatalog: baseCatalog,
      initialJob: makeJob({
        status: 'FINDING',
        files_read: 4,
        scanned: 25000,
        matched: 610,
      }),
    }),
  );
  assert.match(html, /Files read/);
  assert.match(html, /Rows scanned/);
  assert.match(html, /25,000/);
  assert.match(html, /Matches/);
  assert.match(html, /610/);
  assert.match(html, /data-action-help="library\.cancel"/);
});

test('READY result screen renders counts, hidden-project wording, quality breakdown, preview and cost', () => {
  const readyJob = makeJob({
    status: 'READY',
    fresh: 1000,
    already_in_project: 240,
    deleted_before: 15,
    ambiguous: 3,
    in_other_projects: 85,
    blocked_contacts: 12,
    overlaps: 60,
    quality: { '1': 120, '2': 340, '3': 540, '4': 0, '5': 0 },
    overlap: {
      projects: [{ id: 9, name: 'Beta Outreach', count: 60 }],
      hidden: 25,
      details: [
        {
          seq: 14,
          name: 'Apex Valves Ltd',
          restricted: true,
          projects: [
            {
              project: 'Beta Outreach',
              stages: ['WON'],
              won: true,
              active_sales: false,
              opted_out: false,
            },
          ],
        },
      ],
    },
    preview: [
      {
        name: 'Nordic Robotics AB',
        country: 'Sweden',
        city: 'Gothenburg',
        industry: 'Robotics',
        quality: 1,
        priority: 'A',
        contact_title: 'Managing Director',
      },
    ],
    qualification_estimate: {
      count: 1000,
      model: 'gpt-6-luna',
      cost_usd: 3.1,
    },
  });

  const html = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: bda,
      initialCatalog: baseCatalog,
      initialJob: readyJob,
    }),
  );

  // Summary counts & hidden project wording
  assert.match(html, /Found <strong>1,000<\/strong> new companies/);
  assert.match(html, /240 already in this project \(15 deleted before\)/);
  assert.match(html, /3 matched more than one company and were left out/);
  assert.match(html, /85 in other projects: Beta Outreach \(60\), 25 in projects you are not part of/);
  assert.match(html, /12 contacts are on the do-not-email list/);
  assert.match(html, /This result expires 24 hours after it was found\./);

  // Quality breakdown
  assert.match(html, /Quality 1<\/span><strong>120/);
  assert.match(html, /Quality 2<\/span><strong>340/);
  assert.match(html, /Quality 3<\/span><strong>540/);

  // Overlap details with Won marker
  assert.match(html, /Apex Valves Ltd/);
  assert.match(html, /Won/);

  // 20-row preview table
  assert.match(html, /Nordic Robotics AB/);
  assert.match(html, /Gothenburg/);
  assert.match(html, /Robotics/);
  assert.match(html, /Q1/);
  assert.match(html, /Managing Director/);

  // Cost estimate
  assert.match(html, /gpt-6-luna/);
  assert.match(html, /\$3\.10/);

  // Toggle + Add & Cancel actions
  assert.match(html, /Include companies already in another project/);
  assert.match(html, /data-action-help="library\.add"/);
  assert.match(html, /data-action-help="library\.cancel"/);
});

test('ADDING, DONE, FAILED, EXPIRED and CANCELLED render cleanly with filtered leads link', () => {
  const addingHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: bda,
      initialCatalog: baseCatalog,
      initialJob: makeJob({ status: 'ADDING', added: 500 }),
    }),
  );
  assert.match(addingHtml, /Added so far/);
  assert.match(addingHtml, /500/);

  const doneHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: bda,
      initialCatalog: baseCatalog,
      initialJob: makeJob({ id: 77, status: 'DONE', added: 1000 }),
    }),
  );
  assert.match(doneHtml, /Added 1,000 companies/);
  assert.ok(doneHtml.includes(`href="${leadsJobHref(7, 77)}"`));
  assert.equal(leadsJobHref(7, 77), '#projects/7/leads?library_job=77');
  assert.match(doneHtml, /data-action-help="library\.view_imported"/);
  assert.match(doneHtml, /data-action-help="library\.new_search"/);

  // library_job round-trips through shared lead filters
  const parsed = parseFacetParams('?library_job=77');
  assert.equal(parsed.library_job, '77');
  assert.equal(activeFacetCount(parsed), 1);
  assert.deepEqual(facetParams(parsed), [['library_job', '77']]);
  assert.equal(parseFacetParams('?library_job=abc').library_job, undefined);

  // FAILED, EXPIRED, CANCELLED show plain reason from server
  const failedHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: manager,
      initialCatalog: baseCatalog,
      initialJob: makeJob({
        status: 'FAILED',
        last_error: 'Google has limited downloads of this file for now. Try again later.',
      }),
    }),
  );
  assert.match(failedHtml, /Google has limited downloads of this file for now\. Try again later\./);

  const expiredHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: manager,
      initialCatalog: baseCatalog,
      initialJob: makeJob({ status: 'EXPIRED', last_error: null }),
    }),
  );
  assert.match(expiredHtml, /This result expired 24 hours after it was found\./);

  const cancelledHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: manager,
      initialCatalog: baseCatalog,
      initialJob: makeJob({ status: 'CANCELLED', last_error: null }),
    }),
  );
  assert.match(cancelledHtml, /This search was cancelled\./);
});

test('Manager sees Lane, Channel and Assign to; BDA sees none and omits them from findRequest', () => {
  const managerHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: manager,
      initialCatalog: baseCatalog,
      initialImtLists: sampleImtLists,
      initialAssignees: sampleAssignees,
    }),
  );

  // Manager sees Lane, Channel, and Assign to options from /settings/imt-lists and /assignees
  assert.match(managerHtml, /name="library-lane"/);
  assert.match(managerHtml, /No lane/);
  assert.match(managerHtml, /Partner Tech/);
  assert.match(managerHtml, /UAE SMEs/);
  assert.match(managerHtml, /name="library-channel"/);
  assert.match(managerHtml, /Database \(default\)/);
  assert.match(managerHtml, /Event/);
  assert.match(managerHtml, /Referral/);
  assert.match(managerHtml, /<legend>Assign to<\/legend>/);
  assert.match(managerHtml, /Share evenly/);
  assert.match(managerHtml, /<strong>Sam<\/strong><span>14 waiting for a check now<\/span>/);
  assert.match(managerHtml, /<strong>Priya<\/strong><span>6 waiting for a check now<\/span>/);
  assert.match(managerHtml, /Decide later/);
  // Admin account is not listed as an individual BDA card
  assert.doesNotMatch(managerHtml, /<strong>Alex<\/strong>/);

  // BDA sees none of Lane, Channel, or Assign to
  const bdaHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: bda,
      initialCatalog: baseCatalog,
      initialImtLists: sampleImtLists,
      initialAssignees: sampleAssignees,
    }),
  );
  assert.doesNotMatch(bdaHtml, /name="library-lane"/);
  assert.doesNotMatch(bdaHtml, /name="library-channel"/);
  assert.doesNotMatch(bdaHtml, /Assign to/);
  assert.doesNotMatch(bdaHtml, /Share evenly/);
  assert.doesNotMatch(bdaHtml, /Decide later/);

  // BDA payload omits lane, channel, assign_to and assign_mode even if form state had them
  const baseForm = {
    ...defaultLibraryForm(baseCatalog),
    countries: ['uk'],
    lane: 'Partner Tech',
    channel: 'Event',
    assign: 2 as const,
  };
  const bdaBody = buildFindBody(baseForm, 2000, false);
  assert.equal('lane' in bdaBody, false);
  assert.equal('channel' in bdaBody, false);
  assert.equal('assign_to' in bdaBody, false);
  assert.equal('assign_mode' in bdaBody, false);
  assert.doesNotThrow(() => findRequest.parse(bdaBody));

  // Manager payload sends lane, channel and assign_to for one person
  const onePersonBody = buildFindBody(baseForm, null, true);
  assert.equal(onePersonBody.lane, 'Partner Tech');
  assert.equal(onePersonBody.channel, 'Event');
  assert.equal(onePersonBody.assign_to, 2);
  assert.equal('assign_mode' in onePersonBody, false);
  assert.doesNotThrow(() => findRequest.parse(onePersonBody));

  // Manager payload sends assign_mode: 'even' without assign_to when Share evenly is selected
  const evenBody = buildFindBody({ ...baseForm, assign: 'even' }, null, true);
  assert.equal(evenBody.assign_mode, 'even');
  assert.equal('assign_to' in evenBody, false);
  assert.doesNotThrow(() => findRequest.parse(evenBody));

  // Manager payload omits optional fields when left on default / Decide later
  const defaultManagerBody = buildFindBody(
    { ...defaultLibraryForm(baseCatalog), countries: ['uk'] },
    null,
    true,
  );
  assert.equal('lane' in defaultManagerBody, false);
  assert.equal('channel' in defaultManagerBody, false);
  assert.equal('assign_to' in defaultManagerBody, false);
  assert.equal('assign_mode' in defaultManagerBody, false);
  assert.doesNotThrow(() => findRequest.parse(defaultManagerBody));
});

test('overlap exception checkboxes appear only for Managers when Include them is on and send company IDs', () => {
  const overlapDetails = [
    {
      seq: 14,
      company_id: 'C6',
      name: 'Apex Valves Ltd',
      restricted: true,
      projects: [
        {
          project: 'Beta Outreach',
          stages: ['WON'],
          won: true,
          active_sales: false,
          opted_out: false,
        },
      ],
    },
    {
      seq: 15,
      company_id: 'C7',
      name: 'Clean Motors GmbH',
      restricted: false,
      projects: [
        {
          project: 'Beta Outreach',
          stages: ['NEW'],
          won: false,
          active_sales: false,
          opted_out: false,
        },
      ],
    },
  ];
  const baseReady = makeJob({
    status: 'READY',
    overlap: {
      projects: [{ id: 9, name: 'Beta Outreach', count: 2 }],
      hidden: 0,
      details: overlapDetails,
    },
  });

  // Manager with "Include them" OFF sees no exception tick boxes
  const managerExcludedHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: manager,
      initialCatalog: baseCatalog,
      initialJob: { ...baseReady, include_overlaps: false },
    }),
  );
  assert.doesNotMatch(managerExcludedHtml, /name="library-overlap-exception"/);

  // Manager with "Include them" ON sees exception checkbox carrying company_id (not seq)
  const managerIncludedHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: manager,
      initialCatalog: baseCatalog,
      initialJob: { ...baseReady, include_overlaps: true },
    }),
  );
  assert.match(
    managerIncludedHtml,
    /name="library-overlap-exception"[^>]*value="C6"/,
  );
  assert.doesNotMatch(
    managerIncludedHtml,
    /name="library-overlap-exception"[^>]*value="14"/,
  );
  // Unrestricted row has no exception checkbox
  assert.doesNotMatch(
    managerIncludedHtml,
    /name="library-overlap-exception"[^>]*value="C7"/,
  );

  // BDA with "Include them" ON still sees no exception tick boxes
  const bdaIncludedHtml = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      projects: [projectA],
      user: bda,
      initialCatalog: baseCatalog,
      initialJob: {
        ...baseReady,
        include_overlaps: true,
        overlap: {
          projects: [{ id: 9, name: 'Beta Outreach', count: 2 }],
          hidden: 0,
          details: overlapDetails.map(({ company_id: _omitted, ...rest }) => rest),
        },
      },
    }),
  );
  assert.doesNotMatch(bdaIncludedHtml, /name="library-overlap-exception"/);

  // buildAddBody carries company_id exceptions only for Managers with include_overlaps on
  const managerAdd = buildAddBody(true, true, ['C6', 'C6', ' C9 ']);
  assert.deepEqual(managerAdd, { include_overlaps: true, overlap_exceptions: ['C6', 'C9'] });
  assert.doesNotThrow(() => addRequest.parse(managerAdd));

  const managerOffAdd = buildAddBody(false, true, ['C6']);
  assert.deepEqual(managerOffAdd, { include_overlaps: false });
  assert.doesNotThrow(() => addRequest.parse(managerOffAdd));

  const bdaAdd = buildAddBody(true, false, ['C6']);
  assert.deepEqual(bdaAdd, { include_overlaps: true });
  assert.doesNotThrow(() => addRequest.parse(bdaAdd));
});

test('restore selects the actual job project, backs off on transient polls and resumes READY', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests: string[] = [];
  const restored = { project_id: 9, job: makeJob({ status: 'FINDING' }) };
  const ready = makeJob({ include_overlaps: true, eligible: 1 });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url);
    if (requests.length === 1) return Response.json(restored);
    if (requests.length === 2) throw new TypeError('offline');
    if (requests.length === 3) return Response.json({}, { status: 503 });
    return Response.json(ready);
  });
  const results: unknown[] = [];
  const errors: string[] = [];
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const stop = watchLibraryJob(
    null,
    (current) => results.push(current),
    (message) => errors.push(message),
  );
  await flush();
  stop();
  assert.equal(results.length, 1);
  assert.deepEqual(results[0], restored);
  assert.deepEqual(requests, ['/api/lead-library/jobs/active']);
  const poll = watchLibraryJob(
    { project: restored.project_id, id: restored.job.id },
    (current) => results.push(current),
    (message) => errors.push(message),
  );
  t.after(poll);
  for (const wait of [2000, 4000, 8000]) {
    const before = requests.length;
    t.mock.timers.tick(wait - 1);
    assert.equal(requests.length, before);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(requests.length, before + 1);
    assert.equal(requests.at(-1), '/api/projects/9/lead-library/jobs/42');
  }
  assert.deepEqual(results.at(-1), { project_id: 9, job: ready });
  assert.match(errors[1], /Retrying/);
  assert.equal(errors.at(-1), '');
  t.mock.timers.tick(30000);
  assert.equal(requests.length, 4);
});

test('READY with only protected overlaps disables Add and shows zero eligible companies', () => {
  const html = renderToStaticMarkup(
    h(LeadLibrary, {
      project: projectA,
      user: manager,
      initialCatalog: baseCatalog,
      initialJob: makeJob({
        fresh: 0,
        overlaps: 1,
        include_overlaps: true,
        eligible: 0,
        preview: [],
        overlap: {
          projects: [],
          hidden: 0,
          details: [
            {
              seq: 1,
              company_id: 'C1',
              name: 'Other',
              restricted: true,
              projects: [
                {
                  project: 'Beta',
                  stages: ['WON'],
                  won: true,
                  active_sales: false,
                  opted_out: false,
                },
              ],
            },
          ],
        },
      }),
    }),
  );
  assert.match(html, /<button[^>]*disabled=""[^>]*>Add 0 companies<\/button>/);
  assert.match(html, /No matching companies to preview/);
});

test('polling interval is 2 seconds and LeadLibrary never logs row contents to console', () => {
  assert.equal(LIBRARY_POLL_MS, 2000);
  const src = fs.readFileSync(path.join(repoRoot, 'src/LeadLibrary.tsx'), 'utf8');
  assert.doesNotMatch(src, /\bconsole\.(log|info|debug|warn|error)\b/);
  assert.match(src, /clearTimeout\(timer\)/);
});
