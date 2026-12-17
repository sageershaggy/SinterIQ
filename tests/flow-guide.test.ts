import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FLOW_READ_ONLY_TIP,
  flowActionHref,
  flowGuide,
  flowInputFromLead,
  isSalesFlowAction,
  type FlowAction,
  type FlowGuide,
  type FlowInput,
} from '../shared/flow';
import type { Brand } from '../shared/brands';
import type { Role } from '../shared/roles';
import type { Stage } from '../shared/stages';
import type { Lead } from '../shared/types';

const manager = { id: 1, role: 'admin' as Role };
const bdaOwner = { id: 2, role: 'researcher' as Role };
const bdaOther = { id: 3, role: 'researcher' as Role };
const salesOwner = { id: 4, role: 'sales' as Role };
const salesOther = { id: 5, role: 'sales' as Role };

interface ExpectedOutcome {
  action: { id: FlowAction; label: string } | null;
  chip: string | null;
}

interface Scenario {
  name: string;
  lead: FlowInput;
  step: FlowGuide['step'];
  title: string;
  text: string;
  manager: ExpectedOutcome;
  bdaOwner: ExpectedOutcome;
  bdaOther: ExpectedOutcome;
  salesOwner: ExpectedOutcome;
  salesOther: ExpectedOutcome;
}

const baseLead: FlowInput = {
  stage: 'NEW',
  assigned_to: null,
  assigned_to_name: null,
  has_check: false,
  score: null,
  brand_id: null,
  brand_name: null,
  suggested_brand_name: 'Innovista Digital',
  sales: null,
  not_a_fit_reason: null,
};

const scenarios: Scenario[] = [
  {
    name: 'NEW (unassigned)',
    lead: { ...baseLead, stage: 'NEW' },
    step: 2,
    title: 'Step 2 of 7: Assign',
    text: 'Give this company to one person in business development.',
    manager: { action: { id: 'assign', label: 'Assign' }, chip: null },
    bdaOwner: { action: { id: 'take', label: 'Take it' }, chip: null },
    bdaOther: { action: { id: 'take', label: 'Take it' }, chip: null },
    salesOwner: { action: null, chip: null },
    salesOther: { action: null, chip: null },
  },
  {
    name: 'ASSIGNED without a check',
    lead: {
      ...baseLead,
      stage: 'ASSIGNED',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      has_check: false,
    },
    step: 3,
    title: 'Step 3 of 7: Check',
    text: 'Run the DNA check. Emails and calls stay locked until it is qualified.',
    manager: { action: { id: 'check', label: 'Check the company' }, chip: null },
    bdaOwner: { action: { id: 'check', label: 'Check the company' }, chip: null },
    bdaOther: { action: null, chip: 'With Shahmin' },
    salesOwner: { action: null, chip: 'With business development' },
    salesOther: { action: null, chip: 'With business development' },
  },
  {
    name: 'ASSIGNED with a current check',
    lead: {
      ...baseLead,
      stage: 'ASSIGNED',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      has_check: true,
      score: 78,
    },
    step: 3,
    title: 'Step 3 of 7: Check',
    text: 'The score is 78. Qualify, mark as not a fit, or request research.',
    manager: { action: { id: 'qualify_or_not', label: 'Review qualification' }, chip: null },
    bdaOwner: { action: { id: 'qualify_or_not', label: 'Review qualification' }, chip: null },
    bdaOther: { action: null, chip: 'With Shahmin' },
    salesOwner: { action: null, chip: 'With business development' },
    salesOther: { action: null, chip: 'With business development' },
  },
  {
    name: 'QUALIFIED with no brand chosen',
    lead: {
      ...baseLead,
      stage: 'QUALIFIED',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      has_check: true,
      score: 78,
      brand_id: null,
      brand_name: null,
      suggested_brand_name: 'Innovista Digital',
    },
    step: 4,
    title: 'Step 4 of 7: Choose the brand',
    text: 'The CRM suggests Innovista Digital. Then send the first email.',
    manager: { action: { id: 'choose_brand', label: 'Choose the brand' }, chip: null },
    bdaOwner: { action: { id: 'choose_brand', label: 'Choose the brand' }, chip: null },
    bdaOther: { action: null, chip: 'With Shahmin' },
    salesOwner: { action: null, chip: 'With business development' },
    salesOther: { action: null, chip: 'With business development' },
  },
  {
    name: 'QUALIFIED with brand chosen',
    lead: {
      ...baseLead,
      stage: 'QUALIFIED',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      has_check: true,
      score: 78,
      brand_id: 1,
      brand_name: 'Innovista Digital',
      suggested_brand_name: 'Innovista Digital',
    },
    step: 4,
    title: 'Step 4 of 7: Choose the brand',
    text: 'Innovista Digital is chosen. Then send the first email.',
    manager: { action: { id: 'send_first_email', label: 'Send first email' }, chip: null },
    bdaOwner: { action: { id: 'send_first_email', label: 'Send first email' }, chip: null },
    bdaOther: { action: null, chip: 'With Shahmin' },
    salesOwner: { action: null, chip: 'With business development' },
    salesOther: { action: null, chip: 'With business development' },
  },
  {
    name: 'CONTACTED',
    lead: {
      ...baseLead,
      stage: 'CONTACTED',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      has_check: true,
      score: 78,
      brand_id: 1,
      brand_name: 'Innovista Digital',
    },
    step: 5,
    title: 'Step 5 of 7: Contact',
    text: 'Email, then phone, then the image, then the video. When they say yes, give them to Sales.',
    manager: { action: { id: 'contact_again', label: 'Contact again' }, chip: null },
    bdaOwner: { action: { id: 'contact_again', label: 'Contact again' }, chip: null },
    bdaOther: { action: null, chip: 'With Shahmin' },
    salesOwner: { action: null, chip: 'With business development' },
    salesOther: { action: null, chip: 'With business development' },
  },
  {
    name: 'REPLIED without hand-off',
    lead: {
      ...baseLead,
      stage: 'REPLIED',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      has_check: true,
      sales: null,
    },
    step: 6,
    title: 'Step 6 of 7: Give to Sales',
    text: 'They answered. If they are interested, give them to Sales.',
    manager: { action: { id: 'give_to_sales', label: 'Give to Sales' }, chip: null },
    bdaOwner: { action: { id: 'give_to_sales', label: 'Give to Sales' }, chip: null },
    bdaOther: { action: null, chip: 'With Shahmin' },
    salesOwner: { action: null, chip: 'With business development' },
    salesOther: { action: null, chip: 'With business development' },
  },
  {
    name: 'AUDIT_SENT without hand-off',
    lead: {
      ...baseLead,
      stage: 'AUDIT_SENT',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      has_check: true,
      sales: null,
    },
    step: 6,
    title: 'Step 6 of 7: Give to Sales',
    text: 'They answered. If they are interested, give them to Sales.',
    manager: { action: { id: 'give_to_sales', label: 'Give to Sales' }, chip: null },
    bdaOwner: { action: { id: 'give_to_sales', label: 'Give to Sales' }, chip: null },
    bdaOther: { action: null, chip: 'With Shahmin' },
    salesOwner: { action: null, chip: 'With business development' },
    salesOther: { action: null, chip: 'With business development' },
  },
  {
    name: 'REPLIED with hand-off, nobody in Sales owns it',
    lead: {
      ...baseLead,
      stage: 'REPLIED',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      sales: { owner_id: null, owner_name: null, step: null, later_on: null, next_call_at: null },
    },
    step: 7,
    title: 'Step 7 of 7: Call and offer',
    text: 'Waiting for someone in Sales to take it. Next: schedule a call.',
    manager: { action: { id: 'schedule_call', label: 'Schedule call' }, chip: null },
    bdaOwner: { action: null, chip: 'With Sales: waiting to be taken' },
    bdaOther: { action: null, chip: 'With Sales: waiting to be taken' },
    salesOwner: { action: { id: 'take_sales', label: 'Take' }, chip: null },
    salesOther: { action: { id: 'take_sales', label: 'Take' }, chip: null },
  },
  {
    name: 'AUDIT_SENT with hand-off, Omar owns it',
    lead: {
      ...baseLead,
      stage: 'AUDIT_SENT',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      sales: { owner_id: salesOwner.id, owner_name: 'Omar', step: null, later_on: null, next_call_at: null },
    },
    step: 7,
    title: 'Step 7 of 7: Call and offer',
    text: 'With Omar in Sales. Next: schedule a call.',
    manager: { action: { id: 'schedule_call', label: 'Schedule call' }, chip: null },
    bdaOwner: { action: null, chip: 'With Sales: Omar' },
    bdaOther: { action: null, chip: 'With Sales: Omar' },
    salesOwner: { action: { id: 'schedule_call', label: 'Schedule call' }, chip: null },
    salesOther: { action: null, chip: 'With Sales: Omar' },
  },
  {
    name: 'CALL_BOOKED with Omar',
    lead: {
      ...baseLead,
      stage: 'CALL_BOOKED',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      sales: {
        owner_id: salesOwner.id,
        owner_name: 'Omar',
        step: 'CALL_BOOKED',
        later_on: null,
        next_call_at: '2026-12-15T14:30:00Z',
      },
    },
    step: 7,
    title: 'Step 7 of 7: Call and offer',
    text: 'Omar has the call. Call Tue 15 Dec, 14:30.',
    manager: { action: { id: 'call_result', label: 'Call result' }, chip: null },
    bdaOwner: { action: null, chip: 'With Sales: Omar' },
    bdaOther: { action: null, chip: 'With Sales: Omar' },
    salesOwner: { action: { id: 'call_result', label: 'Call result' }, chip: null },
    salesOther: { action: null, chip: 'With Sales: Omar' },
  },
  {
    name: 'PROPOSAL with Omar',
    lead: {
      ...baseLead,
      stage: 'PROPOSAL',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      sales: { owner_id: salesOwner.id, owner_name: 'Omar', step: 'PROPOSAL', later_on: null, next_call_at: null },
    },
    step: 7,
    title: 'Step 7 of 7: Call and offer',
    text: 'The offer is with them. Mark it won, lost or later.',
    manager: { action: { id: 'won_lost_later', label: 'Won, lost or later' }, chip: null },
    bdaOwner: { action: null, chip: 'With Sales: Omar' },
    bdaOther: { action: null, chip: 'With Sales: Omar' },
    salesOwner: { action: { id: 'won_lost_later', label: 'Won, lost or later' }, chip: null },
    salesOther: { action: null, chip: 'With Sales: Omar' },
  },
  {
    name: 'LATER owned by Omar',
    lead: {
      ...baseLead,
      stage: 'LATER',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      sales: {
        owner_id: salesOwner.id,
        owner_name: 'Omar',
        step: 'LATER',
        later_on: '2026-12-20',
        next_call_at: null,
      },
    },
    step: 7,
    title: 'Step 7 of 7: Call and offer',
    text: 'Call again on 20 Dec 2026, Omar.',
    manager: { action: { id: 'schedule_call', label: 'Schedule call' }, chip: null },
    bdaOwner: { action: null, chip: 'With Sales: Omar' },
    bdaOther: { action: null, chip: 'With Sales: Omar' },
    salesOwner: { action: { id: 'schedule_call', label: 'Schedule call' }, chip: null },
    salesOther: { action: null, chip: 'With Sales: Omar' },
  },
  {
    name: 'LATER with nobody in Sales owning it',
    lead: {
      ...baseLead,
      stage: 'LATER',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      sales: {
        owner_id: null,
        owner_name: null,
        step: 'LATER',
        later_on: '2026-12-20',
        next_call_at: null,
      },
    },
    step: 7,
    title: 'Step 7 of 7: Call and offer',
    text: 'Call again on 20 Dec 2026. No one in Sales has it.',
    manager: { action: { id: 'schedule_call', label: 'Schedule call' }, chip: null },
    bdaOwner: { action: null, chip: 'With Sales: waiting to be taken' },
    bdaOther: { action: null, chip: 'With Sales: waiting to be taken' },
    salesOwner: { action: { id: 'schedule_call', label: 'Schedule call' }, chip: null },
    salesOther: { action: { id: 'schedule_call', label: 'Schedule call' }, chip: null },
  },
  {
    name: 'WON owned by Omar',
    lead: {
      ...baseLead,
      stage: 'WON',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      sales: { owner_id: salesOwner.id, owner_name: 'Omar', step: 'WON', later_on: null, next_call_at: null },
    },
    step: null,
    title: 'Finished',
    text: 'Won. The deal is saved on the Sales panel.',
    manager: { action: { id: 'open_deal', label: 'Open deal' }, chip: null },
    bdaOwner: { action: null, chip: null },
    bdaOther: { action: null, chip: null },
    salesOwner: { action: { id: 'open_deal', label: 'Open deal' }, chip: null },
    salesOther: { action: null, chip: null },
  },
  {
    name: 'LOST owned by Omar',
    lead: {
      ...baseLead,
      stage: 'LOST',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      sales: { owner_id: salesOwner.id, owner_name: 'Omar', step: 'LOST', later_on: null, next_call_at: null },
    },
    step: null,
    title: 'Finished',
    text: 'Lost. The reason is saved on the Sales panel.',
    manager: { action: { id: 'open_deal', label: 'Open deal' }, chip: null },
    bdaOwner: { action: null, chip: null },
    bdaOther: { action: null, chip: null },
    salesOwner: { action: { id: 'open_deal', label: 'Open deal' }, chip: null },
    salesOther: { action: null, chip: null },
  },
  {
    name: 'NOT_A_FIT with reason',
    lead: {
      ...baseLead,
      stage: 'NOT_A_FIT',
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      has_check: true,
      score: 28,
      not_a_fit_reason: 'Too small',
    },
    step: null,
    title: 'Finished',
    text: 'Marked not a fit: Too small',
    manager: { action: { id: 'reopen', label: 'Reopen' }, chip: null },
    bdaOwner: { action: null, chip: null },
    bdaOther: { action: null, chip: null },
    salesOwner: { action: null, chip: null },
    salesOther: { action: null, chip: null },
  },
];

test('flowGuide matches every stage and role row from the specification', () => {
  const viewers = [
    ['manager', manager] as const,
    ['bdaOwner', bdaOwner] as const,
    ['bdaOther', bdaOther] as const,
    ['salesOwner', salesOwner] as const,
    ['salesOther', salesOther] as const,
  ];
  for (const s of scenarios) {
    for (const [key, viewer] of viewers) {
      const actual = flowGuide(s.lead, viewer);
      const expected = s[key];
      assert.deepEqual(
        actual,
        {
          step: s.step,
          title: s.title,
          text: s.text,
          action: expected.action,
          chip: expected.chip,
        },
        `${s.name} as ${key}`,
      );
    }
  }
});

test('flowGuide wording and role-boundary invariants hold across every stage and role', () => {
  const forbiddenForSales = new Set<FlowAction>([
    'send_first_email',
    'contact_again',
    'assign',
    'check',
    'qualify_or_not',
    'choose_brand',
    'give_to_sales',
    'reopen',
  ]);
  const forbiddenForBda = new Set<FlowAction>([
    'take_sales',
    'schedule_call',
    'call_result',
    'won_lost_later',
    'open_deal',
    'reopen',
  ]);
  const allViewers = [manager, bdaOwner, bdaOther, salesOwner, salesOther];
  const allStages: Stage[] = [
    'NEW',
    'ASSIGNED',
    'QUALIFIED',
    'NOT_A_FIT',
    'CONTACTED',
    'REPLIED',
    'AUDIT_SENT',
    'CALL_BOOKED',
    'PROPOSAL',
    'WON',
    'LOST',
    'LATER',
  ];

  const states: FlowInput[] = [];
  for (const stage of allStages) {
    for (const has_check of [false, true]) {
      for (const brand_id of [null, 1]) {
        for (const sales of [
          null,
          { owner_id: null, owner_name: null },
          { owner_id: salesOwner.id, owner_name: 'Omar', later_on: '2026-12-20', next_call_at: '2026-12-15T14:30:00Z' },
        ]) {
          states.push({
            stage,
            assigned_to: stage === 'NEW' ? null : bdaOwner.id,
            assigned_to_name: stage === 'NEW' ? null : 'Shahmin',
            has_check,
            score: has_check ? 72 : null,
            brand_id,
            brand_name: brand_id ? 'Innovista Digital' : null,
            suggested_brand_name: 'Innovista Digital',
            sales,
            not_a_fit_reason: stage === 'NOT_A_FIT' ? 'Wrong country' : null,
          });
        }
      }
    }
  }

  for (const state of states) {
    for (const viewer of allViewers) {
      const guide = flowGuide(state, viewer);

      if (guide.step === null) {
        assert.equal(guide.title, 'Finished');
      } else {
        assert.ok(guide.step >= 2 && guide.step <= 7, `step out of range: ${guide.step}`);
        assert.match(guide.title, new RegExp(`^Step ${guide.step} of 7: .+$`));
      }

      assert.ok(guide.text.trim().length > 0, `empty text for ${state.stage}`);

      if (guide.action) {
        assert.ok(guide.action.label.trim().length > 0, `empty label for ${guide.action.id}`);
        assert.equal(guide.chip, null, 'action and chip must not both be set');
      }

      if (viewer.role === 'sales' && guide.action) {
        assert.ok(
          !forbiddenForSales.has(guide.action.id),
          `Sales must never receive ${guide.action.id} on ${state.stage}`,
        );
      }
      if (viewer.role === 'researcher' && guide.action) {
        assert.ok(
          !forbiddenForBda.has(guide.action.id),
          `BDA must never receive ${guide.action.id} on ${state.stage}`,
        );
      }
    }
  }
});

test('a Qualified company with an outdated check needs another check before first email', () => {
  for (const brand_id of [null, 1]) {
    const guide = flowGuide({ ...baseLead, stage: 'QUALIFIED', brand_id }, manager);
    assert.equal(guide.action?.id, 'check');
    assert.match(guide.text, /check.*again/i);
    assert.doesNotMatch(guide.text, /first email|brand/i);
  }
});

test('the company header uses delivery eligibility even when the message looks failed', () => {
  const lead = {
    stage: 'QUALIFIED', latest_run_id: 1, status: 'QUALIFIED', brand_id: 1,
    emails: [{ status: 'FAILED' }],
  } as Lead;
  for (const is_first_email of [true, false]) {
    const input = flowInputFromLead({ ...lead, is_first_email }, []);
    assert.equal(flowGuide(input, manager).action?.id, is_first_email ? 'send_first_email' : 'qualify_or_not');
  }
});

test('the company header avoids first email after a changed decision or a sent email', () => {
  const lead = { stage: 'QUALIFIED', latest_run_id: 1, status: 'QUALIFIED', brand_id: 1 };
  for (const record of [
    { ...lead, status: 'NEEDS_REVIEW' },
    { ...lead, emails: [{ status: 'SENT' }] },
  ]) {
    const guide = flowGuide(flowInputFromLead(record as Lead, []), manager);
    assert.doesNotMatch(guide.text, /first email|brand/i);
    assert.notEqual(guide.action?.id, 'send_first_email');
  }
});

test('QUALIFIED brand selection toggles text and action between choose_brand and send_first_email', () => {
  const withoutBrand = flowGuide(
    {
      ...baseLead,
      stage: 'QUALIFIED',
      has_check: true,
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      brand_id: null,
      brand_name: null,
      suggested_brand_name: 'Partner Engine',
    },
    bdaOwner,
  );
  assert.equal(withoutBrand.text, 'The CRM suggests Partner Engine. Then send the first email.');
  assert.deepEqual(withoutBrand.action, { id: 'choose_brand', label: 'Choose the brand' });

  const withBrand = flowGuide(
    {
      ...baseLead,
      stage: 'QUALIFIED',
      has_check: true,
      assigned_to: bdaOwner.id,
      assigned_to_name: 'Shahmin',
      brand_id: 2,
      brand_name: 'Partner Engine',
      suggested_brand_name: 'Innovista Digital',
    },
    bdaOwner,
  );
  assert.equal(withBrand.text, 'Partner Engine is chosen. Then send the first email.');
  assert.deepEqual(withBrand.action, { id: 'send_first_email', label: 'Send first email' });
});

test('NOT_A_FIT without reason falls back cleanly and only Manager gets Reopen', () => {
  const guideMgr = flowGuide({ ...baseLead, stage: 'NOT_A_FIT', not_a_fit_reason: '' }, manager);
  assert.equal(guideMgr.step, null);
  assert.equal(guideMgr.title, 'Finished');
  assert.equal(guideMgr.text, 'Marked not a fit.');
  assert.deepEqual(guideMgr.action, { id: 'reopen', label: 'Reopen' });

  const guideBda = flowGuide({ ...baseLead, stage: 'NOT_A_FIT', not_a_fit_reason: 'Other: Closed' }, bdaOwner);
  assert.equal(guideBda.text, 'Marked not a fit: Other: Closed');
  assert.equal(guideBda.action, null);
  assert.equal(guideBda.chip, null);
});

test('flowActionHref maps every Sales-owned action to #projects/<id>/sales and others to null', () => {
  const salesActions: FlowAction[] = [
    'take_sales',
    'schedule_call',
    'call_result',
    'won_lost_later',
    'open_deal',
  ];
  const nonSalesActions: FlowAction[] = [
    'assign',
    'take',
    'check',
    'qualify_or_not',
    'choose_brand',
    'send_first_email',
    'contact_again',
    'give_to_sales',
    'reopen',
  ];

  for (const action of salesActions) {
    assert.equal(isSalesFlowAction(action), true);
    assert.equal(flowActionHref(action, 42), '#projects/42/sales');
  }
  for (const action of nonSalesActions) {
    assert.equal(isSalesFlowAction(action), false);
    assert.equal(flowActionHref(action, 42), null);
  }
  assert.equal(FLOW_READ_ONLY_TIP, 'Read-only while viewing as someone else');
});

test('flowInputFromLead derives check state, brand names, handoff fallback and not-a-fit reason', () => {
  const brands: Brand[] = [
    { id: 1, name: 'Innovista Digital', services: ['AI Lead Desk'], colour: '#2f6f4e', sort_order: 1 },
    { id: 2, name: 'Partner Engine', services: ['Partner Desk'], colour: '#1d4ed8', sort_order: 2 },
  ];

  const lead = {
    stage: 'REPLIED',
    assigned_to: 2,
    assigned_to_name: 'Shahmin',
    latest_run_id: 9,
    stale: false,
    score: 84,
    brand_id: null,
    brand: { in_use: 2, suggested: 2, scores: [] },
    handoff: {
      id: 10,
      note: 'Interested in Partner Desk',
      source: 'REPLY',
      incoming_message_id: 5,
      call_log_id: null,
      requested: { id: 4, name: 'Omar' },
      owner: { id: 4, name: 'Omar' },
      given_by: 'Shahmin',
      given_at: '2026-12-13T06:00:00Z',
    },
    stage_changes: [
      {
        id: 2,
        from_status: 'ASSIGNED',
        to_status: 'NOT_A_FIT',
        created_by: 'Shahmin',
        created_at: '2026-12-12T10:00:00Z',
        cause: 'person',
        reason: 'Wrong country',
      },
    ],
  } as unknown as Lead;

  const input = flowInputFromLead(lead, brands);
  assert.equal(input.stage, 'REPLIED');
  assert.equal(input.has_check, true);
  assert.equal(input.score, 84);
  assert.equal(input.brand_id, null);
  assert.equal(input.brand_name, null);
  assert.equal(input.suggested_brand_name, 'Partner Engine');
  assert.deepEqual(input.sales, {
    owner_id: 4,
    owner_name: 'Omar',
    step: null,
    later_on: null,
    next_call_at: null,
  });
  assert.equal(input.not_a_fit_reason, 'Wrong country');

  // Stale run means has_check is false
  const staleInput = flowInputFromLead({ ...lead, stale: true }, brands);
  assert.equal(staleInput.has_check, false);

  // Explicit sales summary from 1.9 takes precedence over handoff fallback
  const withSalesSummary = flowInputFromLead(
    {
      ...lead,
      stage: 'LATER',
      sales: {
        owner_id: 4,
        owner_name: 'Omar',
        step: 'LATER',
        later_on: '2026-12-20',
        next_call_at: null,
      },
    },
    brands,
  );
  assert.equal(withSalesSummary.sales?.later_on, '2026-12-20');
});
