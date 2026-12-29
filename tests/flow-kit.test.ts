import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable, Writable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../server/app';
import { generateData } from '../server/ai';
import { projectConfig } from '../server/ai-task-config';
import { saveProjectAi } from '../server/project-ai';
import { KitWaiting } from '../server/kit-routing';
import { checkFlowScript, checkInput, checkPrompt, sitePrompt } from '../server/flow-check';
import { maskDetails, screenDetails, siteBatches, strings } from '../server/flow-citations';
import { companyMovies, fileDirectory } from '../server/intro-video-render';
import { canDo } from '../server/worker-pool';
import { setFallbacks, setWorkerControl } from '../server/worker-controls';
import { tracer } from '../server/request-telemetry';
import { captionTiming } from '../shared/flow-timing';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FlowDraftNotice, FlowEngines, FlowKitBalance, FlowServicePicker } from '../src/FlowKit';
import { FlowUsageDetails } from '../src/FlowUsage';
import { flowPeriods, flowReport, saveFlowPlan } from '../server/flow-usage';
import { installFlowUsageSchema } from '../server/flow-usage-schema';
import type { FlowUsageReport } from '../shared/flow-usage';
import type { ServiceRow } from '../shared/ai-service-log';
import { flowServices, storyType, type FlowScript, type StoryType } from '../shared/flow-kit';
import { openDatabase } from '../server/database';
import { seedFlowCompany, seedFlowAnswers } from './flow-fixture';
import { activeAutoAnswer, exampleAnswers } from './flow-examples';
import { insurerInstruction } from '../server/flow-approved';
import { providerPrivacy, providerScreen } from '../server/email-projection';
import { evidenceText } from '../server/visible-text';
import companies from './fixtures/flow-eight-companies.json';
import { internalStory, openingBand } from '../shared/flow-kit';
import {
  flowAnswerSchema,
  buildFlowScript,
  flowContext,
  flowPrompt,
  writeFlow,
} from '../server/flow-script';
import { schemaGuard } from '../services/agy-bridge/input';
import { FlowValidationError, shotIds, uploadLimit, type FlowAssembly } from '../shared/flow-kit';

const service = flowServices[1];
const plan = {
  monthly_credits: 20,
  s1_credits: 6,
  s4_credits: 10,
  renewal_day: 31,
  daily_requests: 2,
  reset_time: '00:00',
};

test('Flow periods clamp Dubai renewal dates and reset voice once on Pacific calendar days', () => {
  const periods = (instant: string, reset_time = '00:00') =>
    flowPeriods({ ...plan, reset_time }, Date.parse(instant));
  const before = periods('2026-02-27T19:59:59.999Z');
  assert.equal(before.period_start, '2026-01-31');
  assert.equal(before.renewal, '2026-02-28');
  assert.equal(before.days_left, 1);
  const after = periods('2026-02-27T20:00Z');
  assert.equal(after.monthStart, '2026-02-27T20:00:00.000Z');
  assert.equal(after.renewal, '2026-03-31');
  assert.equal(after.days_left, 31);
  assert.equal(periods('2028-02-28T12:00Z').renewal, '2028-02-29');
  assert.equal(periods('2027-01-01T10:00Z').monthStart, '2026-12-30T20:00:00.000Z');
  assert.equal(periods('2026-03-09T06:59Z').voiceStart, '2026-03-08T08:00:00.000Z');
  assert.equal(periods('2026-03-09T07:00Z').voiceStart, '2026-03-09T07:00:00.000Z');
  assert.equal(periods('2026-11-02T07:59Z').voiceStart, '2026-11-01T07:00:00.000Z');
  assert.equal(periods('2026-11-02T08:00Z').voiceStart, '2026-11-02T08:00:00.000Z');
  assert.equal(periods('2026-11-01T09:05Z', '01:30').voiceStart, '2026-11-01T08:30:00.000Z');
  assert.equal(periods('2026-03-08T10:30Z', '02:30').voiceStart, '2026-03-08T10:30:00.000Z');
});

test('usage migration counts dated uploads once and keeps daily voice separate across renewal', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-usage-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`DROP TABLE flow_usage_events;
    DELETE FROM meta WHERE key='flow_usage_v1';
    INSERT INTO accounts(username,name,password_hash,role,created_at)
    VALUES('one','One','','admin','then'),('two','Two','','sales','then');`);
  const a = seedFlowCompany(db, companies[0]);
  const b = seedFlowCompany(db, companies[1]);
  const add = db.prepare(
    "INSERT INTO flow_kits(project_id,lead_id,script_json,uploads_json) VALUES(?,?,'{}',?)",
  );
  add.run(
    a.project_id,
    a.id,
    JSON.stringify({
      s1: { uploaded_at: '2026-03-31T07:30Z', uploaded_by: 1 },
      s3: { uploaded_at: '2026-03-30T19:59Z', uploaded_by: 2 },
      s4: { file: 'undated' },
      s5: { uploaded_at: 'invalid' },
    }),
  );
  add.run(b.project_id, b.id, '{}');
  const upload =
    db.prepare(`INSERT INTO audit_events(project_id,detail,action,actor,account_id,created_at)
    VALUES(?,?,'flow_kit.uploaded_s1','Tester',?,?)`);
  upload.run(a.project_id, 'Company #' + a.id, 1, '2026-03-31T07:00Z');
  upload.run(a.project_id, 'Company #' + a.id, 1, '2026-03-31T07:30Z');
  upload.run(b.project_id, 'Company #' + b.id, 2, '2026-03-31T07:30Z');
  upload.run(b.project_id, 'Company #' + a.id, 2, '2026-03-31T07:30Z');
  installFlowUsageSchema(db);
  installFlowUsageSchema(db);
  assert.equal(db.prepare('SELECT count(*) FROM flow_usage_events').pluck().get(), 4);
  saveFlowPlan(db, plan, 'Tester');
  const pageAt = (instant: string) => renderToStaticMarkup(createElement(FlowUsageDetails, {
    report: flowReport(db, Date.parse(instant)), busy: false, save: () => {},
  }));
  assert.match(pageAt('2026-02-27T20:00Z'), /Renews 2026-03-31 at 00:00 Dubai time/);
  assert.match(pageAt('2026-02-27T20:00Z'), /Next reset at 12:00 Dubai time/);
  assert.match(pageAt('2026-03-08T08:00Z'), /Next reset at 11:00 Dubai time/);
  saveFlowPlan(db, { ...plan, reset_time: '04:00' }, 'Tester');
  const report = flowReport(db, Date.parse('2026-03-31T08:00Z'));
  assert.deepEqual(report.totals, { clips: 3, credits: 18, voice_period: 0, voice_today: 1 });
  assert.deepEqual(report.remaining.voice, { left: 1, warning: false });
  assert.deepEqual(
    report.people.map((row) => [row.label, row.clips, row.voice_today]),
    [
      ['One', 2, 0],
      ['Two', 1, 1],
    ],
  );
  assert.deepEqual(
    report.kits.map((row) => row.clips),
    [2, 1],
  );
  assert.equal(flowReport(db, Date.parse('2026-03-31T11:00Z')).totals.voice_today, 0);
  db.prepare("UPDATE flow_kits SET uploads_json='{}' WHERE project_id=? AND lead_id=?").run(
    a.project_id,
    a.id,
  );
  saveFlowPlan(db, { ...plan, s1_credits: 9, daily_requests: null }, 'Tester');
  const changed = flowReport(db, Date.parse('2026-03-31T11:00Z'));
  assert.equal(changed.totals.credits, 18);
  assert.deepEqual(changed.remaining.voice, { left: null, warning: false });
});
const button = 'Book Appointment Chat on WhatsApp';
const dentalInvitation = 'Book dental appointments on WhatsApp.';
// The export does not say which excerpts were neighbours. Keep independent
// quotes on separate pages for positive controls, and test the joined export too.
function reviewFixture(fixture: (typeof companies)[number]) {
  const mixed =
    /Branch 1 - First Floor|\d,\d{3}\+|give us a call|parents were referred|Taahirah Kariithi|appropriate team will contact|scheduling specialist|WhatsApp Call Name|agent who holds|responding to my enquiry|general enquiries/i;
  return {
    ...fixture,
    separateQuotes: true,
    dna: fixture.dna.map((a) => ({
      ...a,
      quotes: a.quotes
        .filter((q) => !mixed.test(q.quote))
        .map((q) => (q.quote === button ? { ...q, quote: dentalInvitation } : q)),
    })),
  };
}
const context = (story_type: StoryType, facts: string[]) => ({
  company: 'Island Tours',
  facts,
  story_type,
  service: { name: flowServices[story_type], description: '' },
});
const story = {
  basis: 'tour',
  story: 'A visitor asks about a guided tour and a coordinator reviews the request.',
  customerScene: 'Visitor in a blue shirt looking at a brochure.',
  advisorScene: 'Coordinator in a grey shirt glancing at a tablet.',
  customer: ['I would like a tour.', 'What details should I send?'],
  narration: [
    'This demo assistant asks how many visitors are coming',
    'so staff can check this week’s tour schedule.',
  ],
  advisor: ['Three visitors this week.', 'I’ll check the tour schedule.'],
  day: 'Sunday',
  time: '10:40',
  nextDay: 'Monday',
  nextTime: '8:00 AM',
  plainFact: 'Office closed',
  channel: 'WhatsApp',
  staffRole: 'Tour coordinator',
  siteLine: 'Group sizes can affect the route.',
  siteRule: 'Bring walking shoes.',
  attachments: [],
  title: 'Tour enquiry',
  rows: [
    { icon: 'detail', label: 'Group', value: 'Three visitors', note: '' },
    { icon: 'detail', label: 'When', value: 'This week', note: '' },
  ],
  ask: 'Which week and how many visitors?',
  sample: 'This week for three visitors.',
  next: 'Check the tour schedule.',
};
test('the intake, optional website text, next opening and staff scene follow the supplied evidence', () => {
  const facts = [
    'Office hours. Sunday: Closed',
    'Mon – Thu 8AM–7PM',
    'Ask about a tour on WhatsApp.',
    story.siteLine,
    story.siteRule,
  ];
  const build = (data: unknown, evidence = facts) =>
    buildFlowScript(data, context(1, evidence), (s) => s);
  const kit = build(story);
  assert.equal(kit.demo.plainFact, 'Office closed');
  assert.equal(kit.demo.siteLine, story.siteLine);
  assert.equal(kit.demo.nextTime, '8:00 AM');
  assert.deepEqual(
    kit.demo.chat.map((m) => m.text),
    [story.customer.join(' '), story.ask, story.sample, story.siteRule],
  );
  assert.deepEqual(
    kit.demo.chat.map((m) => m.sender),
    ['customer', 'assistant', 'customer', 'assistant'],
  );
  assert.match(kit.shots.s1.prompt!, /Sunday at 10:40.*whatsapp.*brochure/i);
  assert.match(kit.shots.s4.prompt!, /Monday at 8:00 AM.*Tour coordinator.*tablet/);
  const withoutChannel = build(story, ['Book a tour.']);
  assert.equal(withoutChannel.review?.draftOnly, true);
  assert.equal(withoutChannel.demo.channel, 'Message');
  const fallback = build({ ...story, time: '22:59' }, [
    'Monday: Closed',
    'Book a tour on WhatsApp.',
    'Sunday 8 AM',
    'Never bring walking shoes.',
  ]).demo;
  assert.equal(fallback.nextDay, 'Next morning');
  assert.equal(fallback.nextTime, undefined);
  assert.equal(fallback.plainFact, undefined);
  assert.equal(fallback.siteLine, undefined);
  assert.equal(fallback.channel, 'WhatsApp');
  assert.equal(fallback.chat[2].time, '23:00');
  assert.equal(fallback.chat[3].text, 'Thank you. Your request is ready for review.');
  const attachment = { kind: 'pdf', label: 'Trail map' };
  const withMap = {
    ...story,
    ask: 'Which week, how many visitors and a trail map?',
    attachments: [attachment],
  };
  assert.equal(build(withMap).review?.draftOnly, true);
  assert.deepEqual(
    build(withMap, [...facts, 'Please send a trail map.']).demo.chat[2].attachments,
    [attachment],
  );
  for (const patch of [
    { story: 'The customer goes to another garage.' },
    { ask: 'The message went unanswered.' },
    { rows: [{ ...story.rows[0], note: 'private@island.test' }] },
    { attachments: [{ ...attachment, label: 'Passport' }] },
    { next: 'Risk of delays.' },
    { closing: 'Innovista made this.' },
    { time: '25:78' },
  ])
    assert.throws(() => build({ ...story, ...patch }), /kit checks/);
});
test('all eight real DNA exports rank relevant work and keep style and page references separate', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-dna-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const expected = [
    /WhatsApp/,
    /air, sea/,
    /Parent Workshops/,
    /Book a Tour/,
    /network roll-out/,
    /New to market\./,
    /Timesheet management/,
    /milestones/,
  ];
  assert.equal(companies.length, 8);
  for (const fixture of companies) {
    const type = storyType(fixture.service)!;
    const lead = seedFlowCompany(db, fixture);
    const chosen = { name: fixture.service, description: '' };
    const original = flowContext(db, lead, chosen, type);
    if (type === 1) {
      const draft = buildFlowScript(
        exampleAnswers[0].raw,
        original,
        providerScreen(providerPrivacy(db, lead)),
      );
      assert.equal(draft.review?.draftOnly, true);
      assert.equal(draft.demo.channel, 'Message');
      assert.equal(draft.demo.rows[0].note, 'Mornings suit me.');
      assert.match(draft.shots.s1.prompt!, /evening/);
      assert.match(draft.review.illustrative, /No verified invitation/);
      assert.ok(!draft.review.evidence.some((e) => e.uses.includes('Channel')));
    }
    assert.equal(original.hiddenTime, false, fixture.company.name);
    if (type !== 1) {
      const answer = exampleAnswers.find((a) => a.type === type)!.raw;
      const kit = buildFlowScript(answer, original, providerScreen(providerPrivacy(db, lead)));
      assert.equal(kit.review?.draftOnly, false, fixture.company.name);
      assert.ok(kit.review.evidence.some((e) => e.uses.includes('Story')));
    }
    assert.doesNotMatch(
      JSON.stringify([flowPrompt(original).input, original.checkerPages]),
      /Juliet|Anderson|Taahirah|Kariithi|Green Tower|Festival Plaza|First Floor/,
    );
    db.prepare("UPDATE dna_sources SET superseded_at='now' WHERE project_id=? AND lead_id=?").run(
      lead.project_id,
      lead.id,
    );
    seedFlowAnswers(db, lead.project_id, lead.id, lead.website, reviewFixture(fixture).dna, true);
    const input = flowContext(db, lead, chosen, type);
    const prompt = flowPrompt(input);
    assert.ok(schemaGuard(prompt.schema));
    assert.match(prompt.system, /Show the selected service at work/);
    assert.match(prompt.system, /Omit promises even inside quotes/);
    assert.match(prompt.system, /Respect exclusions. Keep unanswered questions pending./);
    assert.match(prompt.system, /Read each complete reply\. Keep its exclusions and conditions\./);
    assert.match(prompt.system, /Name the detail that changes the next decision\./);
    assert.ok(
      prompt.system.includes(
        'Use illustrative HH:MM. For a routine enquiry on a quoted closed day, choose mid-morning. Check the submission window covers the final reply too. Leave basis empty if uncertain.',
      ),
    );
    assert.ok(
      prompt.system.includes(
        'Use a quoted day of the week, including weekends, otherwise leave empty. Prefer a stated closed day for routine enquiries. For round-the-clock service, focus on the decision the details support.',
      ),
    );
    assert.match(
      prompt.system,
      /Aim for 12 words for the opening, 14 for staff and 15 for narration\./,
    );
    if (type === 5)
      assert.match(prompt.system, /Carry the buyer’s constraint into NEXT and the spoken check\./);
    if (type === 6) {
      assert.match(prompt.system, /Reject joined labels and repeated claims\./);
      assert.match(prompt.system, /Name the lookup precisely\./);
    }
    if (type === 7) {
      assert.match(prompt.system, /Show four or five tasks already handled for that same case\./);
      assert.doesNotMatch(prompt.system, /Supply four or five different handled tasks/);
    }
    if (type === 8) assert.match(prompt.system, /Name the quoted project work in one board task/);
    assert.ok(
      prompt.system.includes(
        'Start only Humaira’s narration with “This demo”. For Active Auto’s insurance intake use “This demo collects the repair details and puts them in one summary for your team.”',
      ),
    );
    assert.doesNotMatch(prompt.system, /Save the next check for the staff member/);
    assert.doesNotMatch(
      prompt.system,
      /repeat the first two values|plus next verbatim|\[row value\]/i,
    );
    assert.match(prompt.system, /Let Humaira explain how one supplied detail changes the decision/);
    assert.match(checkPrompt, /Identify the outstanding decision and the detail that informs it\./);
    const { raw } = exampleAnswers.find((a) => a.type === type)!;
    if (type === 5 || type === 6 || type === 8)
      assert.ok(prompt.system.includes(raw.advisor.join(' ')));
    const privacy = providerScreen(providerPrivacy(db, lead));
    const result = buildFlowScript(raw, input, privacy);
    assert.equal(result.review?.draftOnly, false, String(type));
    assert.ok(result.review?.evidence.some((e) => e.uses.includes('Story')));
    assert.equal(result.demo.nextDay, 'Next morning');
    assert.equal(openingBand(type, result.demo), internalStory(type) ? 'Owner review' : 'Enquiry');
    assert.doesNotMatch(result.shots.s1.prompt!, /next morning/i);
    const variation = (patch: object, facts = input.facts) =>
      buildFlowScript({ ...raw, ...patch }, { ...input, facts }, privacy);
    const blocked = (patch: object, facts = input.facts) => {
      try {
        assert.equal(
          variation(patch, facts).review?.draftOnly,
          true,
          JSON.stringify({ patch, facts }),
        );
      } catch (error) {
        if (!(error instanceof Error && error.message.includes('did not pass the kit checks')))
          throw error;
      }
    };
    if (type === 1) {
      assert.match(prompt.system, /Quote the specific service in basis\./);
      assert.ok(
        prompt.system.includes(
          'Keep the approved Active Auto narration. Otherwise explain which check the two documents make possible.',
        ),
      );
      assert.ok(
        prompt.system.includes(
          'When only plans and photos are requested, set sample to “Attached.” Use Plans and Photos as separate row values matching the attachment labels. For text questions, answer each part.',
        ),
      );
      assert.ok(
        prompt.system.includes(
          'Say “This demo assistant” and explain which decision the reply changes. When the site requests plans and photos and both are missing, ask “Could you send the plans and photos?” Show the two sample attachments. Have staff explain what they’ll compare across them.',
        ),
      );
      assert.ok(
        prompt.system.includes(
          'Name the quoted service and what the buyer already has. Ask one supported question that yields two useful card values from replies or attachments. A group count such as “three visitors” in the opening can supply one. If two values are unavailable, leave basis empty. Start with the specific reason for the enquiry. Ask for a time only if it changes which option staff will check. Leave basis empty if none of the supported questions fits the site’s instructions. Prefer the site’s intake list, then its form fields. Ask about timing or group size only when it changes the check.',
        ),
      );
      assert.doesNotMatch(prompt.system, /For timing ask/);
      assert.match(prompt.system, /What time works best for you\?/);
      assert.match(prompt.system, /Having a file does not mean it was sent\./);
      assert.equal(variation({ ask: 'What time works best for you?' }).review?.draftOnly, false);
      assert.ok(result.review?.evidence.some((e) => e.uses.includes('Channel')));
      blocked({ customer: [raw.customer[0], 'Why does nobody pick up?'] });
      blocked({ narration: ['This demo assistant books both adults', 'into a morning slot.'] });
      blocked({ narration: ['This demo assistant collects the details', 'for your team'] });
      blocked({
        narration: ['This demo assistant asks two adults', 'about afternoon availability.'],
      });
      blocked({ advisor: ['Two adults secured a morning appointment.', raw.advisor[1]] });
      const date = {
        ask: 'Which date would you prefer?',
        sample: 'Tomorrow.',
        rows: [raw.rows[0], { ...raw.rows[1], label: 'Preferred date', value: 'Tomorrow' }],
        narration: [
          'This demo assistant asks for a date',
          'so reception can check availability for tomorrow.',
        ],
        advisor: ['Two adults prefer tomorrow.', raw.advisor[1]],
      };
      assert.equal(variation(date).review?.draftOnly, false);
      for (const sample of [
        'Any day apart from tomorrow.',
        'Tomorrow if my shift changes.',
        'Tomorrow or today?',
        'Tomorrow. Today.',
      ]) {
        blocked({ ...date, sample });
      }
      for (const quote of [
        'Book an appointment for a property viewing.',
        'Book your dental appointment by phone only. WhatsApp is for billing enquiries.',
        'You can’t book an appointment on WhatsApp.',
        'Book an appointment.',
        'WhatsApp is for billing enquiries.',
      ]) {
        blocked({}, [quote]);
        blocked({}, [quote, 'We provide dental care for adults.']);
        blocked({ basis: 'appointment' }, [quote]);
      }
      blocked({}, [...input.facts, 'You can’t book an appointment on WhatsApp.']);
      blocked({}, [
        ...input.facts,
        'Book your dental appointment by phone only. WhatsApp is for billing enquiries.',
      ]);
      blocked({ channel: 'Email' });
      blocked({ channel: 'Message' });
      blocked({ rows: [{ ...raw.rows[0], value: 'Adults' }, raw.rows[1]] });
      assert.equal(result.demo.nextTime, '11:00 AM');
      assert.equal(result.demo.chat[0].time, '22:20');
      for (const patch of [
        { sample: 'Not in the morning, please.' },
        { sample: 'Anything but morning.' },
        { sample: 'Morning is unavailable.' },
        { sample: 'Morning is the time to rule out.' },
        { ask: 'What is your membership number and date?' },
        { ask: 'Please send your membership number and date.' },
        { ask: 'Which date and what time of day would suit you?' },
        { ask: 'What time of day would suit you and which membership number?' },
        { ask: 'What time of day would suit you?', sample: 'I am unsure.' },
      ]) {
        const draft = variation(patch);
        assert.equal(draft.review?.draftOnly, true);
        assert.doesNotMatch(draft.shots.s4.captions.join(' '), /prefer a morning/i);
      }
      const commitment = 'Expect a call in ten minutes.';
      const quoted = [...input.facts, commitment];
      assert.throws(
        () => variation({ ask: result.demo.chat[1].text + ' ' + commitment }, quoted),
        /kit checks/,
      );
      assert.throws(() => variation({ siteRule: commitment }, quoted), /kit checks/);
      assert.throws(
        () =>
          variation({ basis: 'visit', story: 'Two adults ask for a visit.' }, [
            'Visit our website.',
          ]),
        /kit checks/,
      );
      assert.throws(
        () => variation({ basis: 'tour', story: 'A parent asks for a tour.' }, ['Book a tour.']),
        /kit checks/,
      );
      assert.throws(
        () => variation({ rows: raw.rows.map((r, i) => ({ ...r, value: raw.rows[1 - i].value })) }),
        /kit checks/,
      );
      assert.throws(
        () =>
          variation({
            advisor: ['Two adults prefer a morning appointment.', 'I’ll verify the price.'],
          }),
        /kit checks/,
      );
      assert.equal(
        variation({
          advisor: ['A morning appointment for two adults.', 'I’ll verify availability.'],
        }).review?.draftOnly,
        false,
      );
      const instruction = 'Stay by your phone.';
      assert.equal(
        variation({ siteRule: instruction }, [...input.facts, instruction]).demo.chat[3].text,
        'Thank you. Your request is ready for review.',
      );
    }
    if (type === 2) {
      const broken = ['Two pallets, flexible delivery.', "I'll check two pallets."];
      blocked({
        narration: [
          'This demo pairs two pallets with flexible delivery',
          'so your team can check two pallets.',
        ],
        advisor: broken,
        next: 'Check two pallets',
      });
      blocked({ advisor: broken, next: 'Check two pallets' });
      blocked({
        narration: [
          'This demo pairs two pallets with flexible delivery',
          'so your team can compare air and sea freight.',
        ],
      });
      assert.equal(
        variation({
          narration: [
            'This demo shows why flexible delivery',
            'makes air and sea freight worth comparing.',
          ],
          advisor: [
            'We have flexible delivery for two pallets.',
            'I’ll compare air and sea freight.',
          ],
        }).review?.draftOnly,
        false,
      );
      const screen = raw.screen!;
      assert.ok('items' in screen);
      assert.ok(screen.items.every((i) => i.detail.startsWith('Shipment F24 · ')));
      blocked({
        screen: {
          items: screen.items.map((item, i) =>
            i === 1 ? { ...item, detail: 'Shipment F25 · Two pallets' } : item,
          ),
        },
      });
    }
    if (type === 3) {
      blocked({ narration: [raw.narration[0], 'to check first. The parent prefers evenings.'] });
      const enquiry = 'I’d like to attend a parent workshop.';
      assert.equal(
        variation({
          customer: [enquiry, 'Which sessions can I choose?'],
          screen: { ...raw.screen, enquiry },
        }).review?.draftOnly,
        false,
      );
      for (const enquiry of [
        'Please skip the parent workshop. I want speech therapy.',
        'Is there an alternative to the parent workshop?',
        'I’d like to join a parent workshop. I want speech therapy.',
      ]) {
        blocked({ screen: { ...raw.screen, enquiry } });
      }
      blocked({ customer: ['I’d like speech therapy.', raw.customer[1]] });
      for (const patch of [
        { headline: '' },
        { services: [] },
        { headline: '', services: [] },
        { preference: 'Not in the morning, please.' },
        { enquiry: 'I want to join an unrelated course.' },
      ])
        assert.throws(() => variation({ screen: { ...raw.screen, ...patch } }), /kit checks/);
    }
    if (type === 4) {
      const decision = {
        next: 'Check faculty availability',
        narration: ['This demo uses the request to meet faculty', 'to check faculty availability.'],
        advisor: ['An Elementary tour to meet faculty.', 'I’ll check faculty availability.'],
      };
      assert.equal(variation(decision).review?.draftOnly, false);
      blocked({ ...decision, next: 'Compare faculty availability' });
      blocked({
        ...decision,
        next: 'Check driver availability',
        advisor: ['An Elementary tour to meet faculty.', 'I’ll check driver availability.'],
        narration: ['This demo uses the request to meet faculty', 'to check driver availability.'],
      });
      blocked({
        ...decision,
        advisor: [
          'Visit: Elementary tour. Request: Meet faculty.',
          'I’ll check faculty availability.',
        ],
      });
      blocked({
        ...decision,
        next: 'Check Elementary tour',
        advisor: ['An Elementary tour to meet faculty.', 'I’ll check the Elementary tour.'],
      });
    }
    if (type === 5) {
      assert.match(
        prompt.system,
        /Explain how the buyer’s submitted scope changes what the team needs to know/,
      );
      assert.match(result.shots.s3.captions.join(' '), /two sites.*each needs separate plans/);
      assert.doesNotMatch(result.shots.s3.captions.join(' '), /search|\?/);
      blocked({
        narration: ['This demo shows a network roll-out.', 'Your team can check the plans.'],
      });
      blocked({ narration: ['This demo covers two sites.', 'Which plans do you need?'] });
      blocked({ narration: [raw.narration[0], 'Your team can decide if each needs a survey.'] });
      assert.equal(
        variation({
          narration: [
            'This demo turns a network roll-out search',
            'into a decision about separate plans for two sites.',
          ],
        }).review?.draftOnly,
        false,
      );
      assert.throws(() => variation({ screen: { ...raw.screen, offer: '' } }), /kit checks/);
      assert.doesNotMatch(JSON.stringify(result.demo.rows), /Dubai/);
    }
    if (type === 6) {
      assert.ok(result.demo.screen && 'headline' in result.demo.screen);
      assert.equal(result.demo.screen.headline, 'New to market.');
      assert.doesNotMatch(result.shots.s1.captions.join(' '), /agent|\?/i);
      assert.ok('message' in result.demo.screen);
      assert.match(result.demo.screen.message, /Which agent handles it\?$/);
      blocked({ customer: ['I’d like to see this rental.', 'What should I send?'] });
      blocked({ screen: { ...raw.screen, headline: 'Just Listed New to market.' } });
      blocked({
        screen: { ...raw.screen, headline: 'The agent who holds a listing is the one to call' },
      });
      blocked({ narration: [raw.narration[0].replace('L24', 'L25'), raw.narration[1]] });
      const statement = 'I’d like a viewing for listing L24.';
      for (const question of [
        'Which agent handles it?',
        'Who handles this listing?',
        'Which agent holds this listing?',
      ]) {
        const screen = { ...raw.screen, message: statement + ' ' + question };
        assert.equal(variation({ screen }).review?.draftOnly, false);
        assert.equal(
          variation({ screen, customer: [statement, question] }).review?.draftOnly,
          false,
        );
      }
      for (const question of [
        'What should I send?',
        'Who handles listing L25?',
        'Who handles this mortgage?',
        'Which agent handles it? Can I skip it?',
        'Can I skip it?',
      ])
        blocked({ screen: { ...raw.screen, message: statement + ' ' + question } });
      blocked({
        narration: [
          'This demo links the viewing to listing L25',
          'so your team can check the agent.',
        ],
      });
      blocked({ customer: ['I’d like to rent without viewing.', raw.customer[1]] });
      blocked({ customer: ['I’d like to buy this property.', raw.customer[1]] });
      for (const message of [
        'Can I skip the viewing for listing L24?',
        'Can I get photos instead of a viewing for listing L24?',
        'Is a viewing required for listing L24?',
      ])
        blocked({ screen: { ...raw.screen, message } });
      assert.throws(
        () => variation({ screen: { ...raw.screen, reference: 'Listing L25' } }),
        /kit checks/,
      );
      assert.ok(result.review?.evidence.some((e) => e.uses.includes('Headline')));
    }
    if (type === 7) {
      const broken = ['Timesheets collected, contracts filed.', "I'll check timesheets collected."];
      blocked({
        narration: [
          'This demo pairs timesheets collected with contracts filed',
          'so your team can check timesheets collected.',
        ],
        advisor: broken,
        next: 'Check timesheets collected',
      });
      blocked({ advisor: broken, next: 'Check timesheets collected' });
      assert.equal(
        variation({
          narration: [
            'This demo brings contracts and timesheets together',
            'to compare recorded hours with agreed hours.',
          ],
          advisor: [
            'We’ve filed contracts and gathered timesheets.',
            'I’ll check the hours against the contracts.',
          ],
        }).review?.draftOnly,
        false,
      );
      blocked({
        narration: ['This demo shows which hours need checking', 'against the contracts.'],
      });
    }
    if (type === 8) {
      assert.equal(result.demo.rows[2].value, 'Milestone dates collected');
      assert.equal(result.demo.rows[0].value, 'Waterproofing milestones');
      assert.match(result.shots.s4.captions.join(' '), /waterproofing/);
      assert.match(prompt.system, /Keep all three updates on one project/);
      assert.deepEqual(
        result.demo.rows.map((r) => r.label),
        ['To do', 'In progress', 'Done'],
      );
      blocked({ rows: raw.rows.map((r, i) => ({ ...r, label: raw.rows[2 - i].label })) });
      blocked({ rows: raw.rows.map((r, i) => ({ ...r, note: raw.rows[2 - i].note })) });
      blocked({ rows: [...raw.rows].reverse() });
      assert.throws(
        () => variation({ next: 'Check the milestone dates against the invoice' }),
        /kit checks/,
      );
      assert.throws(() => variation({ staffRole: 'Team lead' }), /kit checks/);
    }
    assert.match(input.facts.slice(0, 4).join(' '), expected[type - 1]);
    assert.ok(
      input.evidence.every((e) => e.url.startsWith(fixture.company.website) && e.source_id > 0),
    );
    assert.doesNotMatch(
      JSON.stringify(prompt.input),
      /https?:|source_id|\bTower\b|Juliet|Taahirah|will confirm/i,
    );
    assert.doesNotMatch(
      JSON.stringify(siteBatches(result, input.checkerPages).batches),
      /https?:|source_id|\bTower\b|Juliet|Taahirah|@/i,
    );
    if (type === 1) assert.ok(input.facts.includes('Daily 11 AM–9 PM'));
    if (type === 3) {
      const headline = 'Every child is special, and we’re here to help';
      assert.ok(input.tone.includes(headline));
      assert.ok(!input.facts.includes(headline));
      const raw = exampleAnswers.find((a) => a.type === 3)!.raw;
      const build = (fields: object) => buildFlowScript({ ...raw, ...fields }, input, (s) => s);
      assert.equal(build({ siteLine: headline }).demo.siteLine, undefined);
      assert.throws(
        () => build({ screen: { ...raw.screen, services: ['Every child', 'Parent Workshops'] } }),
        /kit checks/,
      );
      assert.throws(() => build({ basis: 'Every child', story: headline }), /kit checks/);
    } else if (type !== 6) assert.deepEqual(input.tone, []);
    db.prepare("UPDATE dna_sources SET superseded_at='now' WHERE project_id=? AND lead_id=?").run(
      lead.project_id,
      lead.id,
    );
    assert.deepEqual(flowContext(db, lead, chosen, type).evidence, []);
  }
  const late = seedFlowCompany(db, {
    ...companies[0],
    separateQuotes: true,
    dna: [
      {
        key: 'who',
        answer: 'Company history',
        quotes: Array.from({ length: 12 }, (_, i) => ({ quote: 'Company history volume ' + i })),
      },
      {
        key: 'offer',
        answer: 'Process',
        quotes: [
          { quote: 'Verify timesheets and contracts.' },
          { quote: 'Assign milestones and timelines.' },
          { quote: 'Form fields include quantity and size.' },
          { quote: 'Send photos and an accident report.' },
        ],
      },
    ],
  });
  const intake = flowContext(db, late, { name: service, description: '' }, 1);
  assert.deepEqual(intake.facts.slice(0, 2), [
    'Send photos and an accident report.',
    'Form fields include quantity and size.',
  ]);
  const restriction = 'You can’t book an appointment on WhatsApp.';
  const restricted = seedFlowCompany(db, {
    ...companies[0],
    dna: [
      {
        key: 'how_sell',
        answer: 'Booking',
        quotes: [
          ...Array.from({ length: 12 }, (_, i) => ({
            quote: 'Book a tour on WhatsApp. Tour ' + i,
          })),
          { quote: restriction },
        ],
      },
    ],
  });
  assert.ok(
    flowContext(
      db,
      restricted,
      { name: service, description: '' },
      1,
    ).hiddenLimits.policies.includes('whatsapp'),
  );
  for (const type of [7, 8] as const) {
    const input = flowContext(db, late, { name: flowServices[type], description: '' }, type);
    assert.match(input.facts[0], type === 7 ? /timesheets/ : /milestones/);
    assert.ok(input.facts.length <= 8);
  }
});

test('intake restrictions survive evidence selection alongside an explicit WhatsApp invitation', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-restrictions-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const clinic = reviewFixture(companies.find((c) => c.service === service)!);
  const { raw } = exampleAnswers.find((a) => a.type === 1)!;
  const build = (...extra: string[]) => {
    const lead = seedFlowCompany(db, {
      ...clinic,
      dna: clinic.dna.map((a) =>
        a.key === 'how_sell'
          ? { ...a, quotes: [...a.quotes, ...extra.map((quote) => ({ quote }))] }
          : a,
      ),
    });
    const input = flowContext(db, lead, { name: service, description: '' }, 1);
    const writer = flowPrompt(input).input;
    const script = buildFlowScript(raw, input, providerScreen(providerPrivacy(db, lead)));
    const checker = checkInput(script, input);
    assert.doesNotMatch(JSON.stringify(writer), /will confirm/i);
    assert.doesNotMatch(JSON.stringify([writer, checker]), /private@|source_id|https?:/i);
    return { writer, checker, script };
  };
  assert.equal(build().script.review?.draftOnly, false);
  for (const [quote, ...expected] of [
    [
      'Dental appointments by phone only. WhatsApp is for billing enquiries. Our reception team will confirm availability.',
    ],
    ['We will only accept dental appointment requests by phone. WhatsApp is for billing only.'],
    ['WhatsApp is for billing. · Daily 11 AM–9 PM'],
    ['Appointments on Mondays only.', 'Appointments on Mondays only.'],
    ['WhatsApp is for veterinary appointments.'],
    ['Dental care is unavailable.', 'Dental care is unavailable.'],
    ['Appointments by phone only at private@example.test.'],
    ['Dental appointments by phone only ' + 'during office hours '.repeat(15)],
    ['We will only accept dental appointment requests by phone.'],
  ]) {
    const { writer, checker, script } = build(quote);
    assert.ok(writer.facts.includes(dentalInvitation));
    assert.ok(checker.quotes?.some((e) => e.quote === dentalInvitation));
    assert.deepEqual(checker.restrictions, writer.restrictions);
    for (const text of expected) {
      assert.ok(writer.restrictions.includes(text), text);
      assert.ok(!writer.facts.includes(text));
      assert.ok(!checker.quotes?.some((e) => e.quote === text));
    }
    assert.equal(script.review?.draftOnly, true, quote);
    assert.equal(script.demo.channel, 'Message');
  }
  assert.equal(build('Email is for billing enquiries.').script.review?.draftOnly, false);
  const unrelated = 'Billing is limited to our office.';
  const allowed = build(unrelated);
  assert.equal(allowed.script.review?.draftOnly, false);
  assert.deepEqual(allowed.writer.restrictions, [unrelated]);
  assert.deepEqual(allowed.checker.restrictions, [unrelated]);
  // Distinct policy IDs must survive the short directory number screen.
  const policies = Array.from({ length: 14 }, (_, i) => 'Billing is limited to branch B' + i + '.');
  const many = build(...policies);
  assert.equal(many.script.review?.draftOnly, false);
  assert.deepEqual(many.writer.restrictions, policies);
  assert.deepEqual(many.checker.restrictions, policies);
  const long = build('Billing is limited to ' + 'regional offices '.repeat(260));
  assert.equal(long.script.review?.draftOnly, false);
  const relevant = build('Dental appointments are limited to ' + 'regional offices '.repeat(260));
  assert.equal(relevant.script.review?.draftOnly, true);
  assert.deepEqual(long.writer.restrictions, []);
  const policy = 'We will only accept dental appointment requests by phone.';
  assert.deepEqual(build(policy).writer.restrictions, []);
});

test('each service preserves restrictions alongside the original invitation before ranking', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-policy-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const cases: [StoryType, string, string, string][] = [
    [
      1,
      dentalInvitation,
      'We have stopped taking appointment requests on WhatsApp.',
      'Our reception team will help you by phone.',
    ],
    [
      2,
      'road freight',
      'Sea freight is on hold pending port clearance.',
      'We will publish an update.',
    ],
    [
      3,
      'Parent Workshops',
      'Parent workshops are reserved for members; except on open days.',
      'We will post updates.',
    ],
    [
      4,
      'Book a Tour',
      'School tours are suspended until further notice.',
      'We will announce new dates here.',
    ],
    [
      5,
      'network roll-out',
      'Network roll-out is subject to regional approval. This applies even to existing customers.',
      'Our team will respond.',
    ],
    [
      6,
      'Lettings',
      'Viewing requests have moved to the branch portal.',
      'We will send instructions.',
    ],
    [
      7,
      'Contract Staffing',
      'We no longer handle timesheets outside the UK.',
      'We will contact clients.',
    ],
    [
      8,
      'Waterproofing',
      'Waterproofing has been withdrawn from the winter programme.',
      'We will share news soon.',
    ],
  ];
  for (const [type, invitation, policy, adjacent] of cases) {
    const fixture = reviewFixture(companies.find((c) => c.service === flowServices[type])!);
    const lead = seedFlowCompany(db, {
      ...fixture,
      dna: fixture.dna.map((a) =>
        a.key === 'how_sell'
          ? { ...a, quotes: [...a.quotes, { quote: policy + ' ' + adjacent }] }
          : a,
      ),
    });
    const input = flowContext(db, lead, { name: fixture.service, description: '' }, type);
    const writer = flowPrompt(input).input;
    const raw = exampleAnswers.find((a) => a.type === type)!.raw;
    const script = buildFlowScript(raw, input, providerScreen(providerPrivacy(db, lead)));
    const checker = checkInput(script, input);
    assert.ok(
      writer.facts.some((f) => f.includes(invitation)),
      invitation,
    );
    assert.ok(
      checker.quotes?.some((e) => e.quote.includes(invitation)),
      invitation,
    );
    // The first and seventh policies share a block with contact instructions.
    assert.equal(writer.restrictions.includes(policy), type !== 1 && type !== 7, policy);
    assert.deepEqual(checker.restrictions, writer.restrictions);
    assert.ok(!writer.facts.some((f) => f.includes(policy) || f.includes(adjacent)));
    assert.ok(!checker.quotes?.some((e) => e.quote.includes(policy)));
    assert.equal(script.review?.draftOnly, true, policy);
  }
});

function reviewHarness(t: TestContext) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-check-'));
  const { db, secrets } = createApp({ dataDir, runJobs: false });
  const env = [
    'AGY_BRIDGE_URL',
    'AGY_BRIDGE_TOKEN',
    'IMT_AGY_PROJECTS',
    'CODEX_BRIDGE_URL',
    'CODEX_BRIDGE_TOKEN',
  ];
  const previous = env.map((k) => process.env[k]);
  t.after(() => {
    env.forEach((k, i) => {
      if (previous[i] === undefined) delete process.env[k];
      else process.env[k] = previous[i];
    });
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  process.env.AGY_BRIDGE_URL = 'http://imt-agy:8790';
  process.env.AGY_BRIDGE_TOKEN = 'fixture-token-only';
  function allow(project: number) {
    process.env.IMT_AGY_PROJECTS = String(
      db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(project),
    );
    db.prepare("INSERT INTO project_ai_settings(project_id,source) VALUES(?,'agy')").run(project);
  }
  return { db, secrets, allow };
}
type SitePayload = {
  invitation: ReturnType<typeof siteBatches>['invitation'];
  passages: ReturnType<typeof siteBatches>['batches'][number];
};
const clearSite = ({ passages }: SitePayload) => ({
  ok: true,
  quote: passages[0].text.slice(0, 40),
  why: 'No limit on this request.',
});

function noticeReview(t: TestContext) {
  const { db, secrets, allow } = reviewHarness(t);
  return async (
    notice: string,
    judge: (batch: SitePayload) => ReturnType<typeof clearSite> = clearSite,
    type: StoryType = 4,
    phoneQuote = '',
    prepare?: (database: typeof db, lead: ReturnType<typeof seedFlowCompany>) => void,
    description = phoneQuote,
    archivedHtml?: string,
  ) => {
    const fixture = reviewFixture(companies.find((c) => c.service === flowServices[type])!);
    const lead = seedFlowCompany(db, {
      ...fixture,
      dna: fixture.dna.map((a) =>
        phoneQuote && a.key === 'how_sell'
          ? // A mask in the answer would exclude the entire answer before
            // the quote check. Keep the original answer for that fixture.
            {
              ...a,
              answer: phoneQuote.includes('[redacted]') ? a.answer : phoneQuote,
              quotes: [{ quote: phoneQuote }, ...a.quotes],
            }
          : a,
      ),
    });
    prepare?.(db, lead);
    allow(lead.project_id);
    db.prepare(
      `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,content_type,proof_text,html_gz)
       VALUES(?,?,'website',?,?,'notice',?,'text/html',?,?)`,
    ).run(
      lead.project_id,
      lead.id,
      lead.website + '/notices',
      notice,
      new Date().toISOString(),
      notice,
      archivedHtml ? gzipSync(archivedHtml) : null,
    );
    const input = flowContext(db, lead, { name: fixture.service, description }, type);
    const raw = exampleAnswers.find((a) => a.type === type)!.raw;
    const payloads: unknown[] = [];
    const calls: string[] = [];
    const site: SitePayload[] = [];
    const script = await writeFlow(
      {
        db,
        secrets,
        generate: async (_config, system, payload, options) => {
          payloads.push(payload);
          calls.push(
            options.op === 'video_kit' ? 'writer' : system === checkPrompt ? 'script' : 'site',
          );
          // Force the time fallback for both staff and customer stories.
          if (options.op === 'video_kit') return { ...raw, time: '14:25' };
          if (system === checkPrompt) return { verdict: 'pass', problems: [] };
          assert.equal(system, sitePrompt);
          const batch = payload as SitePayload;
          site.push(batch);
          return judge(batch);
        },
      },
      lead,
      'Reviewer',
      input,
      () => {},
    );
    return { review: script.review!, payloads, calls, site, raw, input, script };
  };
}

test('Flow chooses once per kit from the Claude week and protects Codex reserves and website details', async (t) => {
  const { db, secrets, allow } = reviewHarness(t);
  const fixture = reviewFixture(companies.find((c) => c.service === flowServices[4])!);
  const lead = seedFlowCompany(db, fixture);
  allow(lead.project_id);
  const page =
    'Visitors are welcome. Call +1 212 555 0198 or email visits@school.test. Address: 456 Maple Street.';
  db.prepare(
    "INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at) VALUES(?,?,'website',?,?,'contact',?)",
  ).run(lead.project_id, lead.id, lead.website + '/visit', page, new Date().toISOString());
  const input = flowContext(db, lead, { name: fixture.service, description: '' }, 4);
  const writer = flowPrompt(input);
  const raw = exampleAnswers.find((a) => a.type === 4)!.raw;
  const resetsAt = new Date(Date.now() + 4 * 86400000).toISOString();
  const window = (used: number) => ({ used, resetsAt, observedAt: new Date().toISOString() });
  let claude: number | null = 35;
  let codex: number | null = 40;
  let renewDuringWrite = false;
  let consumeReserve = false;
  let refusal: 'week' | 'fiveHour' | 'review' | 'run' | 'lost' | undefined;
  let reading: 'old' | 'writer' | 'checker' | 'missing' | 'reserve' | undefined;
  let cached = '';
  let signedOut = false;
  const calls: { engine: string; op: string; id: string; payload: string }[] = [];
  let leases = 0;
  async function mock(engine: 'agy' | 'codex') {
    const bridge = http.createServer(async (req, res) => {
      const send = (value: unknown) => res.end(JSON.stringify(value));
      if (req.url === '/health') {
        const usage = { weekly: claude === null ? null : window(claude) };
        return send({
          auth: 'signed_in',
          healthy: true,
          slots: 2,
          ...(engine === 'agy'
            ? {
                usageByOp: {
                  video_kit: usage,
                  video_kit_check: usage,
                  dna: { weekly: window(100) },
                },
              }
            : { usage: { weekly: codex === null ? null : window(codex) } }),
        });
      }
      let payload = '';
      for await (const chunk of req) payload += chunk;
      const body = JSON.parse(payload);
      if (engine === 'agy' && signedOut) return res.writeHead(409).end('{"error":"signed_out"}');
      const quota = {
        observedAt: new Date().toISOString(),
        weekly: { remaining: refusal === 'fiveHour' ? 0.6 : 0, resetsAt },
        fiveHour: { remaining: 0, resetsAt },
      };
      if (req.url === '/imt/lease') {
        if (engine === 'agy' && refusal &&
            (refusal === 'review' ? body.op === 'video_kit_check' : ['week', 'fiveHour'].includes(refusal))) {
          res.writeHead(429);
          return send({ error: 'quota_exhausted', quota });
        }
        if (engine === 'codex') {
          if (codex === null) {
            res.writeHead(503);
            return send({ error: 'quota_unknown' });
          }
          const weekly = window(reading === 'reserve' ? 80 : codex);
          if (reading === 'old') weekly.observedAt = new Date(Date.now() - 121_000).toISOString();
          if (reading === 'writer' || reading === 'checker') {
            if (body.op === 'video_kit')
              cached = weekly.observedAt;
            else if (reading === 'checker' && calls.at(-1)?.op === 'video_kit')
              cached = weekly.observedAt;
            else weekly.observedAt = cached;
          }
          return send({
            lease: (++leases).toString(16).padStart(64, '0'),
            usage: reading === 'missing' ? undefined : { weekly },
          });
        }
        return send({ lease: (++leases).toString(16).padStart(64, '0') });
      }
      assert.equal(req.url, '/imt/run');
      const { op, system, schema } = body;
      calls.push({ engine, op, id: String(req.headers['x-imt-call-id']), payload });
      if (engine === 'agy' && refusal === 'lost') return res.destroy();
      if (engine === 'agy' && refusal === 'run') {
        res.writeHead(429);
        return send({ error: 'quota_exhausted', quota });
      }
      assert.ok(schemaGuard(schema));
      if (op === 'video_kit') {
        assert.equal(system, writer.system);
        assert.deepEqual(schema, writer.schema);
        if (renewDuringWrite) claude = 0;
        if (consumeReserve) codex = 80;
      } else {
        assert.equal(op, 'video_kit_check');
        assert.ok(system === checkPrompt || system === sitePrompt);
      }
      const data =
        op === 'video_kit'
          ? raw
          : system === checkPrompt
            ? { verdict: 'pass', problems: [] }
            : clearSite(JSON.parse(body.input.parts[0].text));
      send({
        data,
        model: engine === 'agy' ? 'claude-opus-5-5-high' : 'gpt-test',
        usage: { input: 100, output: 50, thinking: 0, cache_read: 0 },
      });
    });
    await new Promise<void>((done) => bridge.listen(0, '127.0.0.1', done));
    t.after(() => {
      bridge.close();
      bridge.closeAllConnections();
    });
    const address = bridge.address();
    assert.ok(address && typeof address !== 'string');
    process.env[engine.toUpperCase() + '_BRIDGE_URL'] = 'http://127.0.0.1:' + address.port;
    process.env[engine.toUpperCase() + '_BRIDGE_TOKEN'] = 'fixture-token-only';
  }
  await mock('agy');
  await mock('codex');
  const make = () =>
    tracer.startActiveSpan('kit', async (span) => {
      try {
        return await writeFlow(
          { db, secrets, generate: generateData },
          lead,
          'Reviewer',
          input,
          () => {},
        );
      } finally {
        span.end();
      }
    });
  async function expectKit(engine: 'agy' | 'codex') {
    const before = calls.length;
    const { review } = await make();
    const runs = calls.slice(before);
    assert.deepEqual(
      runs.map((r) => r.op),
      ['video_kit', 'video_kit_check', 'video_kit_check'],
    );
    assert.ok(runs.every((r) => r.engine === engine));
    assert.equal(new Set(runs.map((r) => r.id)).size, 3);
    assert.equal(review?.writerEngine, engine);
    assert.equal(review.check?.engine, engine);
    assert.equal(review.check.verdict, 'pass');
    const label = engine === 'agy' ? 'Claude via agy' : 'Codex';
    const html = renderToStaticMarkup(createElement(FlowEngines, { review }));
    assert.ok(html.includes('Written by ' + label) && html.includes('Checked by ' + label));
    return runs;
  }
  const waiting = async () => {
    const before = leases;
    await assert.rejects(
      make(),
      (e: Error) =>
        e.message.includes('Waiting for agy Claude') &&
        e.message.includes(new Date(resetsAt).toUTCString()),
    );
    assert.equal(leases, before);
  };
  await expectKit('agy');
  claude = null;
  await expectKit('agy');
  claude = 100;
  renewDuringWrite = true;
  const runs = await expectKit('codex');
  for (const { payload } of runs)
    assert.doesNotMatch(payload, /555|0198|visits@|school\.test|Maple Street|456 Maple/i);
  assert.match(runs[2].payload, /Call \[phone\] or email \[redacted\]\. \[redacted\]/);
  assert.deepEqual(
    db
      .prepare(
        'SELECT model FROM ai_usage_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 3',
      )
      .pluck()
      .all(lead.project_id, lead.id),
    Array(3).fill('agy/codex-gpt-test'),
  );
  assert.deepEqual(
    db
      .prepare(
        "SELECT json_extract(kit_check,'$.verdict') FROM ai_service_attempts WHERE project_id=? AND engine='codex' AND op='video_kit_check'",
      )
      .pluck()
      .all(lead.project_id),
    ['pass', 'pass'],
  );
  await expectKit('agy');
  renewDuringWrite = false;
  await t.test('only a confirmed exhausted Claude week at writer admission can change engines', async () => {
    claude = null;
    refusal = 'week';
    await expectKit('codex');
    claude = 20;
    await expectKit('codex');
    const before = calls.length;
    codex = 80;
    await assert.rejects(make(), KitWaiting);
    codex = 40;
    refusal = 'fiveHour';
    await assert.rejects(make(), { code: 'quota_exhausted' });
    assert.equal(calls.length, before);
    refusal = 'review';
    assert.equal((await make()).review?.draftOnly, true);
    refusal = 'run';
    await assert.rejects(make(), { code: 'quota_exhausted' });
    refusal = 'lost';
    await assert.rejects(make(), { code: 'unreachable' });
    assert.deepEqual(calls.slice(before).map((c) => c.engine), ['agy', 'agy', 'agy']);
    refusal = undefined;
  });
  claude = 100;
  await t.test('a cached health reading cannot admit the writer or either check', async () => {
    codex = 79;
    const before = calls.length;
    for (reading of ['old', 'missing', 'reserve'] as const) await assert.rejects(make(), KitWaiting);
    assert.equal(calls.length, before);
    for (reading of ['writer', 'checker'] as const) {
      const count = calls.length;
      const draft = await make();
      assert.equal(calls.length - count, reading === 'writer' ? 1 : 2);
      assert.equal(draft.review?.draftOnly, true);
      assert.match(draft.review.check!.problems[0].why, /Waiting for agy Claude/);
    }
    reading = undefined;
  });
  await t.test('only Managers can disable the project exception, even with Codex listed', async () => {
    const save = (revision: number, enabled?: boolean, role: 'admin' | 'researcher' = 'admin') =>
      saveProjectAi(db, secrets, lead.project_id,
        { source: 'agy', revision, flow_kit_codex: enabled }, { id: 1, name: 'Tester', role });
    setFallbacks(db, ['codex']);
    assert.throws(() => save(1, false, 'researcher'), { status: 403 });
    assert.equal(save(1, false).flow_kit_codex, false);
    assert.equal(save(2).flow_kit_codex, false);
    await waiting();
    claude = 20;
    refusal = 'week';
    await assert.rejects(make(), /Codex is off/);
    refusal = undefined;
    await expectKit('agy');
    assert.equal(save(3, true).flow_kit_codex, true);
    setFallbacks(db, []);
    claude = 100;
  });
  consumeReserve = true;
  const before = calls.length;
  const draft = await make();
  assert.equal(calls.length, before + 1);
  assert.equal(draft.review?.draftOnly, true);
  assert.match(draft.review.check!.problems[0].why, /Waiting for agy Claude/);
  consumeReserve = false;
  await waiting();
  db.prepare('UPDATE audit_control SET config=? WHERE id=1').run(
    JSON.stringify({ keep_weekly: { workers: { codex: 35 } } }),
  );
  codex = 65;
  await waiting();
  codex = null;
  await waiting();
  codex = 64;
  setWorkerControl(db, 'codex', { paused: true });
  await waiting();
  setWorkerControl(db, 'codex', { paused: false });
  await expectKit('codex');
  setFallbacks(db, ['codex']);
  claude = 20;
  signedOut = true;
  await assert.rejects(make(), /signed out/);
  signedOut = false;
  setFallbacks(db, []);
  claude = 100;
  delete process.env.CODEX_BRIDGE_TOKEN;
  await waiting();
  claude = 0;
  await expectKit('agy');
});

test('original exports give seven tailored kits and one draft through the mocked workflow', async (t) => {
  const { db, secrets, allow } = reviewHarness(t);
  for (const fixture of companies) {
    const type = storyType(fixture.service)!;
    const lead = seedFlowCompany(db, fixture);
    allow(lead.project_id);
    const input = flowContext(db, lead, { name: fixture.service, description: '' }, type);
    const raw = exampleAnswers.find((a) => a.type === type)!.raw;
    const script = await writeFlow(
      {
        db,
        secrets,
        generate: async (_, system, payload, options) => {
          assert.doesNotMatch(
            JSON.stringify(payload),
            /Juliet|Anderson|Taahirah|Kariithi|Green Tower|Festival Plaza|First Floor|@|\+971/,
          );
          if (options.op === 'video_kit') return raw;
          if (system === checkPrompt) return { verdict: 'pass', problems: [] };
          assert.equal(system, sitePrompt);
          return clearSite(payload as SitePayload);
        },
      },
      lead,
      'Reviewer',
      input,
      () => {},
    );
    assert.equal(script.review?.draftOnly, type === 1, lead.name);
    if (type !== 1) assert.equal(script.review?.check?.verdict, 'pass', lead.name);
  }
});

test('a hidden name drops just that citation and cannot veto another page’s evidence', async (t) => {
  const run = noticeReview(t);
  const name = 'Maya Elementary';
  const html = '<h3>' + name + '</h3><p>Sales Manager</p><p>Direct: 04 123 4567</p>';
  const { input, calls, review, payloads } = await run(
    evidenceText(html),
    clearSite,
    4,
    name,
    (db, lead) => {
      // Force the name citation to resolve to the actual staff card. Another
      // page has the school level, and the same answer cites the tour.
      db.prepare("UPDATE dna_sources SET text='' WHERE project_id=? AND lead_id=? AND text=?").run(
        lead.project_id,
        lead.id,
        name,
      );
    },
    '',
    html,
  );
  assert.deepEqual(calls, ['writer', 'script', 'site']);
  assert.equal(review.draftOnly, false);
  assert.ok(input.facts.includes('Elementary'));
  assert.ok(input.facts.some((f) => f.includes('Book a Tour')));
  for (const payload of payloads) assert.doesNotMatch(JSON.stringify(payload), /Maya|4567/);
});

test('a masked cutoff only holds the request it governs', async (t) => {
  const run = noticeReview(t);
  for (const task of ['Payroll', 'Tour']) {
    const notice = task + ' requests close at 1700. Call 600 54 2222.';
    const { calls, payloads, review } = await run(notice);
    assert.equal(review.draftOnly, task === 'Tour', task);
    assert.deepEqual(calls, task === 'Tour' ? ['writer'] : ['writer', 'script', 'site']);
    for (const payload of payloads) assert.doesNotMatch(JSON.stringify(payload), /1700|2222/);
  }
});

test('Fable keeps a tailored tour with navigation, widgets, hours and contact footers', async (t) => {
  const run = noticeReview(t);
  const fixture = reviewFixture(companies.find((c) => c.service === flowServices[4])!);
  const copy = fixture.dna.flatMap((a) => a.quotes.map((q) => '<p>' + q.quote + '</p>')).join('');
  const hours =
    '<p>Tel: +971 4 123 4567</p><h3>Opening Hours</h3><p>Sunday - Thursday: 9:00 AM - 6:00 PM</p>';
  const email = 'info@example.test';
  const furniture = [
    hours,
    '<p>Call 600 54 2222 for bookings.</p>',
    '<p>Unified number: 9200 12345</p>',
    '<ul><li>North branch: +971 4 123 4567</li><li>South branch: 04 555 8899</li></ul>',
    '<p>For enquiries: ' + email + ' | 971 4 123 4567</p>',
    '<button>Contact us</button>',
    '<button>Send us a message</button>',
    '<a href="https://wa.me/97141234567">Chat on WhatsApp</a>',
    '<footer>Tel: +971 4 123 4567<br>Email: ' + email + '<br>© 2026 Dar Jana</footer>',
    '<button>Contact us</button><footer><p>Opp. Lamcy Plaza, Oud Metha, Dubai</p>' +
      hours +
      '<p>' +
      email +
      '</p></footer>',
  ];
  for (const footer of furniture) {
    for (const samePage of [true, false]) {
      const html = (samePage ? '<nav>Home Contact</nav>' + copy : '') + footer;
      const { calls, input, script, payloads } = await run(
        evidenceText(html),
        clearSite,
        4,
        '',
        (db, lead) => {
          if (samePage)
            db.prepare("UPDATE dna_sources SET text='' WHERE project_id=? AND lead_id=?").run(
              lead.project_id,
              lead.id,
            );
        },
        '',
        html,
      );
      assert.deepEqual(calls, ['writer', 'script', 'site'], footer);
      assert.equal(script.review?.draftOnly, false, footer);
      assert.equal(script.demo.title, 'Tour request');
      assert.ok(input.facts.some((f) => f.includes('Book a Tour')));
      for (const payload of payloads)
        assert.doesNotMatch(
          JSON.stringify(payload),
          /4567|8899|2222|9200|12345|@|wa\.me|Lamcy|Metha/i,
        );
      if (footer.includes(hours)) assert.match(JSON.stringify(payloads[2]), /9:00 AM.*6:00 PM/);
    }
  }
});

test('Fable reconstructed layouts stay private with and without archived HTML', async (t) => {
  const run = noticeReview(t);
  const phone = '+971 4 123 4567';
  const mail = 'help@example.test';
  const layouts = [
    ...[
      'Tel: ',
      'Mobile ',
      'Phone ',
      'WhatsApp ',
      'Call us on ',
      'Fax: ',
      'Direct line: ',
      'T: ',
      'Hotline: ',
      'Bookings: ',
      'Reception ',
      '',
    ].map((s) => '<p>' + s + phone + '</p>'),
    ...[
      '04 123 4567',
      '971 4 123 4567',
      '0501234567',
      '٠٥٠١٢٣٤٥٦٧',
      '+٩٧١ ٤ ١٢٣ ٤٥٦٧',
      '800 4567',
      '800-123-4567',
      '600 54 2222',
      '9200 12345',
      '+44 20 7123 4567',
      '020 7123 4567',
      '+1 (212) 555-8899',
      '(212) 555-8899',
      '212.555.8899',
      '+971-4-123-4567',
      '00971 4 123 4567',
    ].map((s) => '<footer>' + s + '</footer>'),
    '<table><tr><td>Phone</td><td>' + phone + '</td></tr></table>',
    '<table><tr><td>' + mail + '</td><td>' + phone + '</td></tr></table>',
    '<footer>' + phone + '<br>' + mail + '</footer>',
    '<div>' + mail + ' | ' + phone + '</div>',
    '<p>For enquiries: ' + mail + ' | 971 4 123 4567</p>',
    '<a href="tel:+97141234567">' + phone + '</a>',
    '<a href="tel:+97141234567">Call now</a>',
    '<a href="mailto:' + mail + '">' + mail + '</a>',
    '<a href="mailto:' + mail + '"><svg></svg></a>',
    '<a href="https://wa.me/97141234567">WhatsApp us</a>',
    '<a href="https://wa.me/97141234567"><i></i></a>',
    '<a href="tel:+97141234567"><img alt="Call"></a>',
    '<p>Call ' + phone + ' ext. 389</p>',
    '<p>Call ' + phone + ' x389</p>',
    '<p>Tel: 04&nbsp;123&nbsp;4567</p>',
    '<p>Mobile: 050<span>123</span>4567</p>',
    '<p>Write to help&#64;example.test</p>',
    '<h3>Maya Ford</h3><p>Sales Manager</p><p>Direct: ' +
      phone +
      '</p><a href="mailto:' +
      mail +
      '">Email</a>',
    '<ul><li>Dubai: 04 123 4567</li><li>Sharjah: 06 555 8899</li></ul>',
    '<p>Unified number: 9200 12345</p>',
    ...[
      'Grades 1 to 12',
      'ISO 9001:2015',
      '500+ clients since 2005',
      '2,500 students across 3 campuses',
      '© 2026',
      'Established in 2013',
    ].flatMap((s) => ['<p>' + s + ' | ' + phone + '</p>', '<p>' + phone + '</p><p>' + s + '</p>']),
    ...['600 54 2222', '800 4567', '9200 12345'].flatMap((s) => [
      '<ul><li>' + s + '</li></ul>',
      '<div><i class="phone"></i>' + s + '</div>',
    ]),
  ];
  assert.equal(layouts.length, 66);
  for (const html of layouts) {
    for (const archive of [undefined, html]) {
      const { calls, payloads } = await run(
        evidenceText(html),
        clearSite,
        4,
        '',
        undefined,
        '',
        archive,
      );
      assert.deepEqual(calls, ['writer', 'script', 'site'], html);
      for (const payload of payloads)
        assert.doesNotMatch(
          JSON.stringify(payload),
          /4567|8899|2222|9200|12345|971|7123|389|[٠-٩]|@|example\.test|wa\.me|mailto:|tel:\+|Maya|Ford/i,
          html,
        );
    }
  }
});

test('Fable screens street and district addresses in the writer and both reviews', async (t) => {
  const run = noticeReview(t);
  const addresses = [
    'Opp. Lamcy Plaza, Oud Metha, Dubai',
    'Landmark: opposite Midmac Roundabout',
    'We are in Business Bay, Dubai.',
    'Hessa Street, Al Barsha South, Dubai',
    'Umm Suqeim Rd',
    'Tahlia St., Jeddah 23432',
    'Madinah Road, Exit 14',
    'Khalifa St and Electra St',
    'Hamdan Bin Mohammed St',
    'Prince Sultan Road, Jeddah',
    'Prince Sultan\tRoad, Jeddah',
    'Head office:\nPalm Gardens, Dubai',
    'Prince%20Sultan%20Road, Jeddah',
    'Head office: Corniche Road, Abu Dhabi',
    'Find us on Al Wasl Road, Jumeirah, Dubai.',
    'Our campus is on King Abdulaziz Road in Al Shati District, Jeddah.',
    '221B Baker Avenue, London',
    '1730 Baker Road, London',
    'Office 304, Al Manara Building, Sheikh Zayed Road, Dubai, UAE',
    '14th floor of Al Attar Tower, next to Emirates NBD, Sheikh Zayed Road',
    'Address: Palm Gardens, Dubai',
    'Al Shati District, Jeddah',
    'Al Shati, Jeddah',
    'Business Bay, Dubai',
    'Jumeirah, Dubai',
    'Corniche, Abu Dhabi',
    ...['Rd.', 'Street', 'St.', 'Ave', 'Boulevard', 'Lane', 'Highway', 'Drive', 'Way'].map(
      (suffix) => '28 Cedar ' + suffix + ', London',
    ),
    'شارع الأمير سلطان، حي الشاطئ، جدة',
    '१४ महात्मा गांधी मार्ग, दिल्ली',
    '北京市朝阳区建国路88号',
    '東京都中央区銀座四丁目',
    '20 Rue de Rivoli, Paris',
    'Hauptstraße 45, Berlin',
    'Calle Mayor 15, Madrid',
    'Via Roma 10, Milano',
    'Rua das Flores 22, Lisboa',
    'улица Ленина 52, Москва',
  ];
  const forbidden =
    /Lamcy|Metha|Midmac|Business Bay|Hessa|Barsha|Suqeim|Tahlia|23432|Madinah Road|Khalifa|Electra|Hamdan|Sultan|Corniche|Wasl|Jumeirah|Abdulaziz|Shati|221|Baker|304|Manara|Zayed|Attar|NBD|Palm Gardens|Cedar|الأمير|गांधी|建国|銀座|Rivoli|Haupt|Mayor|Roma|Flores|Ленина/iu;
  for (const address of addresses) {
    const { calls, payloads, review, input } = await run(address, clearSite, 4, address);
    assert.deepEqual(calls, ['writer', 'script', 'site'], address);
    assert.equal(review.draftOnly, false, address);
    assert.ok(!input.facts.includes(address));
    assert.ok(
      input.checkerPages.flat().some((p) => p.includes('[redacted]')),
      address,
    );
    for (const payload of payloads)
      assert.doesNotMatch(JSON.stringify(payload), forbidden, address);
  }
  const cities = 'We are based in Dubai, with offices in Riyadh and Jeddah.';
  const { payloads } = await run(cities, clearSite, 4, cities);
  for (const payload of payloads) assert.ok(JSON.stringify(payload).includes(cities));
  const card = await run('Maya Ford\nHead office: Baker Road, London, desk@example.test');
  assert.deepEqual(card.calls, ['writer', 'script', 'site']);
  for (const payload of card.payloads)
    assert.doesNotMatch(JSON.stringify(payload), /Maya|Ford|Baker|desk@/);
  // A writer can invent an address even when none was in the evidence.
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  assert.throws(
    () =>
      buildFlowScript(
        { ...card.raw, advisorScene: 'Staff member at 221B Baker Avenue.' },
        card.input,
        screen,
      ),
    /kit checks/,
  );
});

test('Fable keeps counted facts, navigation and masked footers from holding a tour', async (t) => {
  const run = noticeReview(t);
  for (const line of [
    'Over 2,500 students across 3 campuses.',
    'Trusted by 500+ clients since 2005.',
    'ISO 9001:2015 certified.',
    'Grades 1 to 12 follow the American curriculum.',
    'Call us on 04 123 4567 to arrange a campus tour.',
  ]) {
    const { calls, review, payloads } = await run(line);
    assert.deepEqual(calls, ['writer', 'script', 'site'], line);
    assert.equal(review.draftOnly, false, line);
    assert.doesNotMatch(JSON.stringify(payloads), /4567/);
  }
  const held = await run('Applications close at 1700 on Prince Sultan Road, Jeddah.');
  assert.equal(held.review.draftOnly, true);
  assert.doesNotMatch(JSON.stringify(held.payloads), /1700|Sultan/);
  const fixture = reviewFixture(companies.find((c) => c.service === flowServices[4])!);
  const copy = fixture.dna.flatMap((a) => a.quotes.map((q) => '<p>' + q.quote + '</p>')).join('');
  const html =
    '<nav><a href="/contact">Contact</a></nav><button>Contact us</button>' +
    copy +
    '<h2>Make an enquiry</h2><button>Send us a message</button>' +
    '<footer><p>Office 304, Al Manara Building, Sheikh Zayed Road, Dubai, UAE</p>' +
    '<p>Tel: 04 123 4567</p><p>admissions@example.test</p></footer>';
  const result = await run(
    evidenceText(html),
    clearSite,
    4,
    '',
    (db, lead) => {
      db.prepare("UPDATE dna_sources SET text='' WHERE project_id=? AND lead_id=?").run(
        lead.project_id,
        lead.id,
      );
    },
    '',
    html,
  );
  assert.deepEqual(result.calls, ['writer', 'script', 'site']);
  assert.equal(result.script.demo.title, 'Tour request');
  assert.ok(result.input.facts.some((q) => q.includes('Book a Tour')));
  for (const payload of result.payloads)
    assert.doesNotMatch(JSON.stringify(payload), /304|Manara|Zayed|4567|@/i);
});

test('joined headings preserve New versus No and a masked condition cannot clear review', async (t) => {
  const run = noticeReview(t);
  const quote = 'No campus tours this term.';
  const judge = (batch: SitePayload) =>
    batch.passages.some((p) => p.text.includes(quote))
      ? { ok: false, quote, why: 'Campus tours are unavailable.' }
      : clearSite(batch);
  const positive = await run('Admissions.New campus tours this term.', judge);
  const negative = await run('Admissions.No campus tours this term.', judge);
  assert.match(JSON.stringify(positive.site), /New campus tours this term\./);
  assert.equal(positive.review.draftOnly, false);
  assert.notDeepEqual(positive.site, negative.site);
  assert.equal(negative.review.draftOnly, true);
  assert.equal(negative.review.check?.problems[0].quote, quote);
  assert.ok(negative.site.some((b) => b.invitation.task === 'Book a Tour'));

  const ambiguous = await run('See https://school.example/tours.No visits today.');
  assert.equal(ambiguous.review.draftOnly, true);
  assert.match(ambiguous.review.illustrative, /restrictions/);
  assert.doesNotMatch(JSON.stringify(ambiguous.payloads), /school\.example/);

  const domains = 'Visit School.Com for tours. See SCHOOL.ORG, School.Edu or School.New for dates.';
  const links = await run(domains, clearSite, 4, domains);
  assert.equal(links.review.draftOnly, false);
  for (const payload of links.payloads)
    assert.doesNotMatch(JSON.stringify(payload), /school\.(com|org|edu|new)/i);
  assert.match(JSON.stringify(links.site), /Visit \[redacted\] for tours/);
  const hidden = await run('Visit School.No for tours.');
  assert.equal(hidden.review.draftOnly, true);
  assert.match(hidden.review.illustrative, /restrictions/);
});

test('the writer and both reviewers retain phone instructions without their numbers', async (t) => {
  const run = noticeReview(t);
  const routing = [
    'For visits, call admissions on 800 865.',
    'Tour hotline (800 865).',
    'For tours call: 800 865 (or 800 666).',
    'Phone the admissions department on 82-765.',
    'Call admissions-800 777.',
  ].join(' ');
  const hours = 'Hours 08:30–17:00. WhatsApp 24/7.';
  const keep = 'founded in 2024. Hours 08:30–17:00. WhatsApp 24/7. Date 28/12/2026.';
  // Neither a short phone group nor a date is a submission cutoff.
  const held = await run(
    routing + ' ' + keep + ' Directory 651.2079.',
    clearSite,
    4,
    routing + ' ' + keep,
  );
  assert.equal(held.review.draftOnly, false);
  assert.deepEqual(held.calls, ['writer', 'script', 'site']);
  assert.doesNotMatch(JSON.stringify(held.payloads), /800|865|666|777|82-765|651\.2079/);
  const clearRouting = routing.replace('82-765', '882-765');
  const { review, payloads, site } = await run(
    clearRouting + ' Directory 651.2079. ' + hours,
    clearSite,
    4,
    clearRouting + ' ' + hours,
  );
  assert.equal(review.draftOnly, false);
  assert.ok(site.length);
  const writer = payloads[0] as ReturnType<typeof flowPrompt>['input'];
  const checker = payloads[1] as ReturnType<typeof checkInput>;
  assert.ok(writer.service.description.includes(hours));
  assert.ok(checker.service.description.includes(hours));
  for (const payload of payloads)
    assert.doesNotMatch(JSON.stringify(payload), /800|865|666|777|82-765|651\.2079/);
  for (const text of [
    writer.service.description,
    writer.restrictions.join(' '),
    checker.restrictions.join(' '),
    site.flatMap((batch) => batch.passages.map((p) => p.text)).join(' '),
  ]) {
    assert.match(text, /For visits, call admissions on \[phone\]\./);
    assert.match(text, /Tour hotline \(\[phone\]\)\./);
    assert.match(text, /For tours call: \[phone\] \(or \[phone\]\)\./);
    assert.match(text, /Phone the admissions department on \[phone\]\./);
    assert.match(text, /Call admissions-\[phone\]\./);
  }
  assert.ok(site.some((b) => b.passages.some((p) => p.text.includes(hours))));
});

test('unlabelled numbers are screened before splitting DNA, descriptions and website batches', async (t) => {
  const run = noticeReview(t);
  const routing = [
    'For school tours, ring 800 865.',
    'For school tours, T: 800 865.',
    'For school tours, 800 865 (WhatsApp).',
    'For tours call 800 865.',
    'Directory 54389 or 789•654.',
  ].join(' ');
  const expected = routing.replace(/800 865|54389|789•654/g, '[phone]');
  const keep =
    'Hours (9-5 pm). Licence 05965. Date 28/12/2026. Open 08:00–17:00. Cost £12345 and 12.345%.';
  const original = routing + ' Licence No. 05965. ' + keep;
  const mixed = await run(original, clearSite, 4, original);
  assert.equal(mixed.review.draftOnly, false);
  assert.match(mixed.input.checkerPages.flat().join(' '), /\[name\] No\. \[phone\]\./);
  const message = routing + ' Hours (9-5 pm). Open 08:00–17:00.';
  const screened = expected + ' Hours (9-5 pm). Open 08:00–17:00.';
  const { review, payloads, site } = await run(
    message + ' Campus Support. '.repeat(650) + message,
    clearSite,
    4,
    message,
  );
  assert.equal(review.draftOnly, false);
  assert.ok(site.length > 1);
  assert.equal(payloads.length, site.length + 2);
  for (const payload of payloads) {
    assertScreened(payload);
    assert.doesNotMatch(JSON.stringify(payload), /800 865|865|54389|789|654/);
  }
  const writer = payloads[0] as ReturnType<typeof flowPrompt>['input'];
  const checker = payloads[1] as ReturnType<typeof checkInput>;
  for (const input of [writer, checker]) {
    assert.equal(input.service.description, screened);
    assert.ok(input.restrictions.join(' ').includes(expected));
  }
  for (const batch of site) assert.ok(batch.passages.some((p) => p.text.includes(screened)));
  assert.ok(!writer.facts.some((q) => q.includes('[phone]')));
  assert.ok(!checker.quotes?.some((q) => q.quote.includes('[phone]')));
});

// Independent of the production scanner. Only these exceptions appear in
// this corpus. Inspect individual strings so JSON syntax cannot join fields.
function assertScreened(payload: unknown, hours?: string) {
  for (const value of strings(payload)) {
    assert.doesNotMatch(value, /&(?:nbsp|bull|NewLine|lrm|rlm|#\d+);|<[!?/a-z]|\p{Cf}|%31|２|٣/iu);
    assert.doesNotMatch(value, /[⁰¹²³⁴-⁹⓪①-⑨⓿⓵-⓽❶-❾➀-➈➊-➒]/u);
    const text = (hours ? value.replaceAll(hours, 'hours') : value).normalize('NFKC');
    const withoutAllowed = text
      .replace(/Licence 05965|28\/12\/2026|08:00–17:00|£12345|12\.345%|F24 L24 INV-2024/g, '')
      .replaceAll('9:00 AM to 6:00 PM', '')
      .replace(
        /Vertical 9:16|At 22:20|0\.45 second pause|Finish by [56] seconds|top 20% and bottom 30%/g,
        '',
      );
    assert.doesNotMatch(withoutAllowed, /\p{Nd}(?:\P{Nd}*\p{Nd}){4}/u, value);
  }
}

// Inspect actual requests. On a local hold only the writer ran, so build
// the two reviewer projections in memory to verify the screening there too.
async function assertMaskedRequests(
  run: ReturnType<typeof noticeReview>,
  notice: string,
  expected: string,
  hold: boolean | 'restriction',
  phone: string,
  quote: string,
) {
  const { payloads, calls, site, review, script, input } = await run(
    notice,
    clearSite,
    4,
    quote,
    (_, lead) => {
      lead.company_phone = phone;
    },
  );
  const held = Boolean(hold);
  assert.equal(input.hiddenTime || !!input.hiddenLimits.times.length, hold === true, notice);
  assert.equal(review.draftOnly, held, notice);
  assert.deepEqual(calls, held ? ['writer'] : ['writer', 'script', 'site'], notice);
  if (hold === true) assert.match(review.illustrative, /website text could hide a time limit/);
  if (hold === 'restriction') assert.match(review.illustrative, /website restrictions/);
  const writer = payloads[0] as ReturnType<typeof flowPrompt>['input'];
  const checker = held ? checkInput(script, input) : (payloads[1] as ReturnType<typeof checkInput>);
  const { invitation, batches } = siteBatches(script, input.checkerPages);
  const websites = held ? batches.map((passages) => ({ invitation, passages })) : site;
  for (const payload of [writer, checker, ...websites]) assertScreened(payload);
  const description = quote && !expected.includes('[name]') ? expected : '';
  assert.equal(writer.service.description, description, notice);
  assert.equal(checker.service.description, description, notice);
  assert.ok(!writer.facts.some((q) => q.includes('[phone]')));
  assert.ok(!checker.quotes?.some((q) => q.quote.includes('[phone]')));
  assert.ok(websites.length, notice);
  for (const { passages } of websites)
    assert.ok(
      passages.some((p) => p.text === expected),
      notice,
    );
  return { writer, checker, websites };
}

// Detached contact excerpts are discarded locally. Check all three actual requests.
async function checkNumberRequests(
  run: ReturnType<typeof noticeReview>,
  page: string,
  excerpt: string,
  saved: string,
  forbidden: RegExp,
  mask: (s: string) => string,
  maskedInstruction: string | null = mask(excerpt),
  company?: string,
) {
  assert.ok(page.replace(/\s+/g, ' ').includes(excerpt.replace(/\s+/g, ' ')));
  for (const phone of ['', saved]) {
    for (const quote of ['', excerpt]) {
      const { calls, payloads, site, script, input } = await run(
        page,
        clearSite,
        4,
        quote,
        (db, lead) => {
          lead.company_phone = phone;
          if (company) lead.name = company;
          // seedFlowCompany copies every quote to a synthetic page. Verify
          // this excerpt against the actual notice, with its original layout.
          if (quote)
            db.prepare(
              "UPDATE dna_sources SET text=replace(text, ?, '') WHERE project_id=? AND lead_id=? AND content_hash='fixture'",
            ).run(quote, lead.project_id, lead.id);
        },
        '',
      );
      assert.deepEqual(calls, ['writer', 'script', 'site'], page);
      assert.equal(script.review?.draftOnly, false, page);
      const writer = payloads[0] as ReturnType<typeof flowPrompt>['input'];
      const checker = payloads[1] as ReturnType<typeof checkInput>;
      const websites = site.map((s) => s.passages);
      for (const value of strings([payloads, checker, websites]))
        assert.doesNotMatch(value, forbidden);
      assert.ok(writer.facts.length && checker.quotes?.length);
      for (const request of [writer, checker]) {
        assert.equal(request.service.description, '');
        assert.equal(
          request.restrictions.includes(maskedInstruction ?? mask(excerpt)),
          Boolean(quote && maskedInstruction && !maskedInstruction.includes('[name]')),
          page,
        );
      }
      assert.ok(
        websites.flat().some((p) => p.text === mask(page)),
        page,
      );
    }
  }
}

test('round 31 screens phone and email cards in the writer and both reviews, including detached quotes', async (t) => {
  const run = noticeReview(t);
  const heading = '<h3>Jane Mercer</h3>';
  const role = '<p>Sales Manager</p>';
  const email = '<a href="mailto:desk@example.test">desk@example.test</a>';
  const mobile = '<a href="tel:5559999">5559999</a>';
  const forbidden = /Jane|Mercer|5559999|889|desk@|mailto:|\[email\]/i;
  for (const [html, expected] of [
    [
      heading +
        '<ul><li>Sales Manager</li><li>Phone: 5559999</li><li>Email: ' +
        email +
        '</li></ul>',
      '[name] Sales Manager Phone: [phone] Email: [redacted]',
    ],
    [heading + mobile, '[name] [phone]'],
    [heading + '<ul><li>' + mobile + '</li></ul>', '[name] [phone]'],
    [
      '<h3>Jane Mercer – Sales Manager</h3><ul><li>Direct: 5559999</li></ul>',
      '[name] – Sales Manager Direct: [phone]',
    ],
    [
      '<h3>Jane Mercer – Sales Manager</h3><ul><li>Phone: 5559999</li></ul>',
      '[name] – Sales Manager Phone: [phone]',
    ],
    [heading + role + '<ul><li>x889</li></ul>', '[name] Sales Manager [phone]'],
    [
      '<p>For enquiries please email Jane Mercer at desk@example.test</p>',
      'For enquiries please email [name] at [redacted]',
    ],
    [
      '<p>For enquiries please email Jane Mercer at [redacted]</p>',
      'For enquiries please email [name] at [redacted]',
    ],
    [heading + role + '<p>' + email + '</p>', '[name] Sales Manager [redacted]'],
    [heading + role + '<p>desk@example.test</p>', '[name] Sales Manager [redacted]'],
    [heading + role + '<p>Direct</p>', '[name] Sales Manager Direct'],
  ]) {
    const page = evidenceText(html);
    const saved = html.includes('889') ? '889' : '5559999';
    for (const excerpt of [page.replace(/\s+/g, ' '), 'Jane Mercer']) {
      await checkNumberRequests(run, page, excerpt, saved, forbidden, () => expected, null);
    }
  }
});

test('round 32 screens whole contact runs in each request with no quote, full passages and detached excerpts', async (t) => {
  const run = noticeReview(t);
  const forbidden = /Sara|Meer|Cruz|Omar|Khalid|سارة|خالد|Maya|Ford|8899|desk@|mailto:|\[email\]/iu;
  const number = '+971 4 555 8899';
  const email = ' at desk@example.test';
  for (const [name, html, expected] of [
    [
      'Sara van der Meer',
      '<p>For tour enquiries call Sara van der Meer on ' + number + '.</p>',
      'For tour enquiries call [name] on [phone].',
    ],
    [
      'Sara de la Cruz',
      '<h3>Sara de la Cruz</h3><p>Sales Manager</p><p>Phone: ' + number + '</p>',
      '[name] Sales Manager Phone: [phone]',
    ],
    [
      'Omar bin Khalid',
      '<p>For tour enquiries please email Omar bin Khalid' + email + '</p>',
      'For tour enquiries please email [name] at [redacted]',
    ],
    [
      'سارة خالد',
      '<h3>سارة خالد</h3><p>مديرة المبيعات</p><a href="mailto:desk@example.test">Write</a>',
      '[name] مديرة المبيعات Write [redacted]',
    ],
    [
      'Maya Ford',
      '<p>For enquiries please email Maya Ford' + email + '</p>',
      'For enquiries please email [name] at [redacted]',
    ],
    [
      'Maya Ford',
      '<h3>Maya Ford Sales Manager</h3><p>Direct: ' + number + '</p>',
      '[name] Sales Manager Direct: [phone]',
    ],
  ]) {
    const page = evidenceText(html);
    const full = page.replace(/\s+/g, ' ');
    const excerpts = [full, name, name.split(' ').at(-1)!];
    if (full.startsWith('Maya Ford Sales')) excerpts.push('Maya Ford Sales Manager');
    for (const excerpt of excerpts) {
      await checkNumberRequests(run, page, excerpt, number, forbidden, () => expected, null);
    }
  }
});

test('round 33 screens icon links, message links and lowercase staff in each outgoing request', async (t) => {
  const run = noticeReview(t);
  const number = '+971 4 555 8899';
  const forbidden = /maya|ford|sara|meer|clara|winters|8899|desk@|mailto:|wa\.me|tel:/i;
  const heading = '<h3>Maya Ford</h3><p>Sales Manager</p>';
  for (const [name, html] of [
    [
      'Maya Ford',
      heading +
        '<a href="mailto:desk@example.test" aria-label="Email"><i class="fa fa-envelope"></i></a>',
    ],
    ['Maya Ford', heading + '<a href="mailto:desk@example.test"><img alt="Email"></a>'],
    [
      'Sara van der Meer',
      '<h3>Sara van der Meer</h3><p>Admissions Officer</p><a href="tel:+97145558899"><svg></svg></a>',
    ],
    ['Clara Winters', '<h3>Clara Winters</h3><a href="https://wa.me/97145558899">Message me</a>'],
    [
      'maya ford',
      '<div style="text-transform:capitalize">maya ford</div><div>Sales Manager</div><div>Direct: ' +
        number +
        '</div>',
    ],
  ]) {
    const page = evidenceText(html);
    assert.doesNotMatch(page, /mailto:|wa\.me|tel:|desk@/);
    for (const phone of ['', number]) {
      for (const quote of ['', name, page.replace(/\s+/g, ' ')]) {
        const result = await run(
          page,
          clearSite,
          4,
          quote,
          (db, lead) => {
            lead.company_phone = phone;
            db.prepare(
              "UPDATE dna_sources SET text='' WHERE project_id=? AND lead_id=? AND content_hash='fixture' AND text=?",
            ).run(lead.project_id, lead.id, quote);
          },
          '',
        );
        const { calls, payloads, input, script } = result;
        assert.deepEqual(calls, ['writer', 'script', 'site'], html);
        for (const [index, request] of payloads.entries())
          assert.doesNotMatch(JSON.stringify(request), forbidden, calls[index] + ' ' + html);
        assert.match(input.checkerPages.flat().join(' '), /\[name\]/);
        assert.doesNotMatch(
          JSON.stringify([checkInput(script, input), input.checkerPages]),
          forbidden,
        );
      }
    }
  }
});

test('round 33 restores lost markers from stored HTML and covers roles without HTML', async (t) => {
  const run = noticeReview(t);
  for (const [old, html] of [
    ['clara winters', '<h3>clara winters</h3><a href="sms:5558899"></a>'],
    ['clara winters\tSales Manager', ''],
    ['Admissions Officer\nclara winters', ''],
    ['clara winters sales manager', ''],
    ['clara winters\tMessage me', ''],
    ['Sales\tclara winters', ''],
  ]) {
    const { calls, payloads, input } = await run(
      old,
      clearSite,
      4,
      '',
      undefined,
      'clara winters',
      html,
    );
    assert.deepEqual(calls, ['writer', 'script', 'site']);
    for (const request of payloads)
      assert.doesNotMatch(JSON.stringify(request), /clara|winters|8899/i);
    assert.equal(input.service.description, '');
    assert.match(input.checkerPages.flat().join(' '), html ? /\[name\] \[redacted\]/ : /\[name\]/);
  }
});

test('round 33 recognises each link cue independently and records every unknown run', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  const allowed = 'and or the for of at on to please our your with by in us me we you';
  const card = screenDetails('Phone ' + allowed + ' avani nolan and mIxEd case', screen);
  assert.equal(card.text, 'Phone ' + allowed + ' [name] and [name]');
  assert.deepEqual(card.cards.get(0), ['avani nolan', 'mIxEd case']);
  assert.equal(evidenceText('<a href="/models">iPhone X</a>'), 'iPhone X');
  for (const link of [
    ...[
      'mailto:',
      'tel:',
      'sms:',
      'https://wa.me/',
      '//api.whatsapp.com/',
      'whatsapp:',
      'skype:',
      'viber:',
      'https://t.me/',
    ].map((prefix) => '<a href="' + prefix + 'private8899"></a>'),
    '<a href="/x">Email</a>',
    '<a href="/x" aria-label="Send Mail"></a>',
    '<a href="/x" title="Phone"></a>',
    '<a href="/x"><img alt="Call"></a>',
    '<a href="/x"><i class="fa-whatsapp"></i></a>',
    '<a href="/x" label="Message"></a>',
    '<a href="/x"><i class="fa fa-envelope"></i></a>',
    '<a href="/x"><svg class="icon-chat"></svg></a>',
  ]) {
    const html = '<p>maya ford and 青木 太郎</p>' + link;
    assert.doesNotMatch(evidenceText(html), /private8899/);
    for (const source of [html, evidenceText(html)]) {
      const result = screenDetails(source, screen);
      assert.deepEqual(result.cards.get(0), ['maya ford', '青木 太郎'], link);
      assert.match(result.text.trim(), /^\[name\] and \[name\]/);
      assert.doesNotMatch(result.text, /private8899/);
    }
  }
});

test('round 32 rejects detached card words even when a source substring would verify them', async (t) => {
  const run = noticeReview(t);
  // "Ford" is also a substring of Fordham. A bare includes check would pass.
  const page = ['Fordham campus.', ...Array(5).fill('background'), 'Maya Ford', 'Direct'].join(
    '\n',
  );
  for (const quote of ['', 'Ford']) {
    const { calls, payloads, input, script } = await run(
      page,
      clearSite,
      4,
      quote,
      (db, lead) => {
        if (quote)
          db.prepare(
            "UPDATE dna_sources SET text='' WHERE project_id=? AND lead_id=? AND content_hash='fixture' AND text=?",
          ).run(lead.project_id, lead.id, quote);
      },
      'Please ask Ford',
    );
    assert.deepEqual(calls, ['writer', 'script', 'site']);
    assert.equal(input.service.description, '');
    assert.match(input.checkerPages.flat().join(' '), /Fordham campus/);
    for (const field of strings([payloads, checkInput(script, input), input.checkerPages]))
      assert.doesNotMatch(field, /\b(?:Maya|Ford)\b/i);
  }
});

test('round 32 records folded runs and keeps company words, roles, places and calendar headings', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  const labels = ['Juniper Ridge', 'Cedar Bay', 'Costa Rica'];
  const kept =
    'Contact Us | Juniper Ridge | Ridge | Juniper | Sales Manager | Reception | Support Director | Customer Service | Front Desk | Cedar Bay | Costa Rica | Abu Dhabi | London | Monday | September';
  assert.equal(screenDetails(kept, screen, undefined, labels).text, kept);
  for (const name of [
    'Sara van der Meer',
    'Sara DE la Cruz',
    'Omar bin Khalid',
    'Zara bint Ali',
    'Noor al Hasan',
    'Tarek el Amin',
    'Ali ibn Yusuf',
    'Eva von Braun',
    'Bruno di Marco',
    'Ana da Silva',
    'Pierre le Roux',
    'Jean du Bois',
    'ابن خالد',
    '王小明',
    '山田 太郎',
    'Сергей Иванов',
    'Maya\nFord',
    'Élodie',
  ]) {
    const result = screenDetails(name + '\nSales Manager\nDirect', screen);
    assert.deepEqual(result.cards.get(0), [name]);
    assert.equal(result.text, '[name] Sales Manager Direct');
  }
  const models = 'Ford Mustang | Ford Explorer | BMW X5 | Toyota Corolla';
  assert.equal(
    maskDetails('Contact Us | ' + models, screen),
    'Contact Us | [name] | [name] | [name] | [name]',
  );
  const about = 'About Us\nMaya Ford founded the dealership.\n' + models;
  assert.equal(maskDetails(about, screen), about.replaceAll('\n', ' '));
  assert.equal(maskDetails('Contact Us | F24 L24 INV-2024', screen), 'Contact Us | [name]-[phone]');
});

test('round 31 uses six adjacent blocks in either direction and keeps roles, places and unrelated stories', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const cue of [
    'Phone',
    'Tel',
    'Mobile',
    'Direct',
    'Fax',
    'Email',
    'E-mail',
    'WhatsApp',
    'Ext',
    'Extension',
    'Contact',
    'enquiries',
    'Téléphone',
    'Correo',
    'هاتف',
    'संपर्क',
    '電話',
    '[phone]',
    '[mailto]',
    '[tel]',
  ]) {
    const blocks = [
      'Founded by Clara Winter.',
      'Élodie Morel',
      'Sales Manager',
      'Technical Support',
      'Contactless orders',
      'Opening Hours',
      cue,
    ];
    for (const ordered of [blocks, [...blocks].reverse()]) {
      for (const html of [
        ordered.map((v) => '<p>' + v + '</p>').join(''),
        ordered.join('<br>'),
        ordered.map((v) => '<tr><td>' + v + '</td></tr>').join(''),
      ]) {
        const result = screenDetails(evidenceText(html), screen);
        assert.equal(result.cards.size, 6, html);
        const expected = ordered
          .join(' ')
          .replace('Élodie Morel', '[name]')
          .replace('Contactless', '[name]')
          .replace('[mailto]', '[redacted]')
          .replace('[tel]', '[phone]');
        assert.equal(result.text, expected, html);
      }
    }
  }
  const kept = [
    'Contact Us',
    'Juniper Ridge',
    'Cedar Bay',
    'New York',
    'Abu Dhabi',
    'Customer Service',
  ];
  assert.equal(
    screenDetails(kept.join(' | '), screen, undefined, ['Juniper Ridge', 'Cedar Bay']).text,
    kept.join(' | '),
  );
  assert.equal(
    maskDetails('Jane Price – Sales Manager\nDirect', screen),
    '[name] – Sales Manager Direct',
  );
  const about = 'About Us\nOur founders Jane Mercer and Simon Ellis began in a workshop.';
  assert.equal(maskDetails(about, screen), about.replace('\n', ' '));
  assert.equal(
    maskDetails('Jane Mercer\nSales Manager\nSimon Ellis\nFinance Director\nDirect', screen),
    '[name] Sales Manager [name] Finance Director Direct',
  );
  for (const href of ['mailto:desk@example.test', 'tel:5559999']) {
    const html = '<h3>Jane<br>Mercer</h3><p>Sales Manager</p><a href="' + href + '">Write</a>';
    for (const source of [html, evidenceText(html)]) {
      const masked = maskDetails(source, screen);
      assert.doesNotMatch(masked, /Jane|Mercer|5559999|desk@|mailto|\[tel\]/i);
      assert.match(masked, /Sales Manager Write/);
    }
  }
});

test('round 30 screens department extensions in lists, breaks, paragraphs and excerpts', async (t) => {
  const run = noticeReview(t);
  const main = '<p>Main: <a href="tel:5559999">5559999</a></p>';
  const list = main + '<ul><li>Sales x1</li><li>Support x2</li></ul>';
  const breaks = '<p>Main: 5559999<br>Sales x1<br>Support x2</p>';
  const departments = '<p>Sales: x1</p><p>Tech Support: x2</p><p>Billing: x3</p>';
  const numbers = '<p>Main: 5559999</p><p>Text: 5558888</p>';
  for (const [html, excerpt, saved] of [
    [list, 'Sales x1', '5559999'],
    [list, 'Support x2', '2'],
    [breaks, 'Sales x1 Support x2', '5559999'],
    [numbers + departments, 'Tech Support: x2', '5559999'],
    [departments, 'Billing: x3', '3'],
    [main + '<ul><li>East x1</li><li>West x2</li></ul>', 'West x2', '5559999'],
  ]) {
    await checkNumberRequests(
      run,
      evidenceText(html),
      excerpt,
      saved,
      /5559999|5558888|\bx[123]\b/i,
      (s) =>
        s
          .replace(/5559999|5558888|x[123]/g, '[phone]')
          .replace(/East|West/g, '[name]')
          .replace(/\s+/g, ' '),
      excerpt === 'West x2' ? null : undefined,
    );
  }
});

test('round 30 screens directory names beside extensions and phone masks, even in name-only excerpts', async (t) => {
  const run = noticeReview(t);
  const manager = 'Jane Mercer - Lumberyard Manager - Extension 102';
  const staff = evidenceText(
    '<p>Main: 5559999</p><p>' + manager + '</p><p>Simon Ellis - President - Extension 103</p>',
  );
  const forbidden = /5559999|102|103|889|Jane|Mercer|Simon|Ellis/i;
  for (const excerpt of [manager, 'Jane Mercer', 'Simon Ellis']) {
    await checkNumberRequests(
      run,
      staff,
      excerpt,
      '5559999',
      forbidden,
      () => 'Main: [phone] [name] - Lumberyard Manager - [phone] [name] - President - [phone]',
      null,
    );
  }
  const linked = evidenceText('Jane Mercer, Sales (<a href="tel:889">Ext. 889</a>)');
  assert.match(linked, /Ext\. \[phone\]/);
  for (const [page, expected] of [
    ['Jane Mercer, Sales (Extension 889)', '[name], Sales (Extension [phone])'],
    ['Jane Mercer, Sales (Extn 889)', '[name], Sales (Extn [phone])'],
    ['Jane Mercer, Sales (x889)', '[name], Sales ([phone])'],
    [linked, '[name], Sales ( Ext. [phone])'],
    ['Jane Mercer, Sales ([phone])', '[name], Sales ([phone])'],
    ['Jane Mercer, Sales 5559999', '[name], Sales [phone]'],
  ]) {
    for (const excerpt of [page, 'Jane Mercer'])
      await checkNumberRequests(
        run,
        page,
        excerpt,
        page.includes('5559999') ? '5559999' : '889',
        forbidden,
        () => expected,
        null,
      );
  }
});

test('round 30 keeps extension context local and preserves quantities and models outside cards', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const cue of ['Extension', 'EXTENSION:', 'eXtN', 'EXTN.', 'Ext.', 'ext']) {
    for (const number of ['0', '9', '889', '123456']) {
      const label = cue + ' ' + number;
      const linked = '<a href="tel:5559999;ext=' + number + '">' + label + '</a>';
      for (const text of [label, linked, evidenceText(linked)]) {
        const result = maskDetails('Jane Mercer, Sales (' + text + ')', screen);
        assert.match(result, /\[phone\]/, text);
        assert.doesNotMatch(result, /\d|Jane|Mercer/, text);
      }
    }
  }
  for (const text of [
    'Manager (X1)',
    'Reception x0',
    'Tech Support: x2',
    'Sales x1',
    'Billing - x3',
    'Jane Mercer, CEO x1',
    'Jane Mercer, Sales x2',
    'Jane Mercer\nExt. 889',
    '[phone]\nx1\nx2',
    '[phone] x1 x2',
    '5559999\nEast x1\nWest x2',
    'Jane Mercer, Sales\n[phone]',
    '[phone]\nJane Mercer, Sales',
  ]) {
    const result = maskDetails(text, screen);
    assert.match(result, /\[phone\]/, text);
    assert.doesNotMatch(result, /\d|Jane|Mercer/, text);
  }
  assert.equal(maskDetails('[phone] BMW X5', screen), '[phone] [name]');
  for (const kept of ['x2', '2x', 'BMW X5', 'X3', '3 x 4 m']) {
    assert.equal(maskDetails(kept, screen), kept);
    const model = kept !== '3 x 4 m';
    assert.equal(
      maskDetails('[phone]. ' + kept, screen),
      '[phone]. ' + (model ? '[name]' : '3 [name] 4 [name]'),
    );
    assert.equal(
      maskDetails('[phone]\nProducts\n' + kept, screen),
      '[phone] [name]' + (model ? '' : ' 3 [name] 4 [name]'),
    );
  }
});

test('round 23 screens Vodafone bullets and Airtel codes before the writer and both reviews', async (t) => {
  const run = noticeReview(t);
  const intro = 'You can contact Vodafone customer care by webchat or over the phone by dialling:';
  const first = '191 from your Vodafone mobile while you’re in the UK,';
  const vodafone = (extra: string) =>
    evidenceText(`<p>${intro}</p><ul><li>${first}</li>${extra}</ul>`);
  const rows = [
    ['Balance Check Code', '*123#'],
    ['Check Airtel Unlimited Packs', '*121*1#'],
    ['Offers Check Code', '*121#'],
    ['Plan Validity Check Code', '*123#'],
    ['Airtel Customer Care Number', '198'],
    ['Complain Number', '121'],
  ];
  const airtel = evidenceText(
    '<table>' +
      rows.map(([task, code]) => `<tr><td>${task}</td><td>${code}</td></tr>`).join('') +
      '</table>',
  );
  const full = vodafone(
    '<li>0333 304 0191 from a landline or other mobile (standard charges apply),</li>' +
      '<li>0044 7836 191 191 from your Vodafone mobile when you’re abroad (free from a Vodafone mobile)</li>',
  );
  for (const [page, excerpt, saved] of [
    [full, first, '191'],
    [vodafone(''), first, '191'],
    [airtel, airtel, '123 or 121 or 1211 or 198'],
    [airtel, 'Balance Check Code *123#', '*123#'],
    [airtel, 'Check Airtel Unlimited Packs *121*1#', '*121*1#'],
    [airtel, 'Offers Check Code *121#', '*121#'],
  ]) {
    await checkNumberRequests(
      run,
      page,
      excerpt,
      saved,
      /191|0333|304|0044|7836|123|121|198|[*#]\d|\d#/,
      (s) =>
        s
          .replace(/0333 304 0191|0044 7836 191 191|[*#\d]+/g, '[phone]')
          .replaceAll('\n', ' ')
          .replace(
            /can|over|(?:while|when) you’re(?: abroad)?|other|standard charges|(?:free )?from(?: a)?|Unlimited Packs/g,
            '[name]',
          ),
      undefined,
      page === airtel ? 'Airtel' : 'Vodafone',
    );
  }
});

test('round 24 screens mobiles beside headings and the Jio IVR instruction in every request', async (t) => {
  const run = noticeReview(t);
  const mobile = '<div>Mobile: 9876543210</div><h2>Business hours</h2>';
  const instruction = 'Jio नंबर से 1991 पर कॉल करें';
  const ivr = `<table><tr><td>IVR</td><td>${instruction}</td></tr></table>`;
  for (const [html, digits, excerpt] of [
    [mobile, '9876543210'],
    [mobile + '<p>Mon - Fri: 9:00 AM to 5:00 PM</p>', '9876543210'],
    ['<div>9876543210</div><h2>Services</h2>', '9876543210'],
    ['<div>789</div><h2>Timings</h2>', '789'],
    [ivr, '1991', instruction],
    [instruction, '1991'],
  ]) {
    const page = evidenceText(html);
    await checkNumberRequests(
      run,
      page,
      excerpt ?? page,
      digits,
      new RegExp(digits),
      (s) => s.replace(digits, '[phone]').replace(/\s+/g, ' '),
      undefined,
      'Jio',
    );
  }
});

test('round 29 screens staff lists and detached extensions in all three requests', async (t) => {
  const run = noticeReview(t);
  const role = 'CEO & Director of Sales (x102)';
  const staff = '<ul><li>Jane Mercer, ' + role + '</li><li>Simon Ellis, President (x101)</li></ul>';
  const linked = '<p>Main <a href="tel:5559999">5559999</a></p>';
  const plain = '<p>Phone: 5559999 Fax: 5558888</p>';
  const parts = 'x102 - Parts Sales';
  const listing = linked + '<ul><li>' + parts + '</li></ul>';
  for (const [html, excerpt, saved] of [
    [plain + staff, role, '5559999'],
    [linked + staff, role, '5559999'],
    [linked + staff, role, '102'],
    [linked + staff, 'Jane Mercer', '5559999'],
    [linked + staff, 'Simon Ellis, President (x101)', '101'],
    [listing, parts, '5559999102'],
    ['<li>x889 - Parts Sales</li>', 'x889 - Parts Sales', '889'],
  ]) {
    await checkNumberRequests(
      run,
      evidenceText(html),
      excerpt,
      saved,
      /5559999|5558888|101|102|889|Jane|Mercer|Simon|Ellis/i,
      (s) =>
        s
          .replace(/Jane Mercer|Simon Ellis/g, '[name]')
          .replace(/5559999|5558888|x(?:101|102|889)/g, '[phone]')
          .replaceAll('\n', ' '),
      /Mercer|Ellis/.test(excerpt) ? null : undefined,
    );
  }
});

test('round 29 screens emergency headings, paragraphs and reversed rows in every request', async (t) => {
  const run = noticeReview(t);
  const police = '17 : POLICE SECOURS';
  const rows = ['15 : SAMU', police, '18 : Pompiers'];
  const heading = '<h2>' + police + '</h2><p>Pour signaler une infraction</p>';
  for (const [html, excerpt, saved] of [
    ['<h1>Numéros d’urgence</h1><ul><li>' + rows.join('</li><li>') + '</li></ul>', police, '17'],
    [heading, police, '17'],
    [
      '<p>15 : SAMU Aide médicale</p>' + heading + '<p>18 : Pompiers En cas de feu</p>',
      police,
      '17',
    ],
    ['Police - 17', 'Police - 17', '17'],
    ['Police (17)', 'Police (17)', '17'],
    ['<table><tr><td>998</td><td>Ambulance</td></tr></table>', '998 Ambulance', '998'],
  ]) {
    await checkNumberRequests(
      run,
      evidenceText(html),
      excerpt,
      saved,
      /\b(?:15|17|18|998)\b *(?::? *(?:SAMU|POLICE|Pompiers|Ambulance))|Police [- (]*17/i,
      (s) =>
        s
          .replace(/signaler une infraction|médicale/g, '[name]')
          .replace(/\b(?:15|17|18|998)\b/g, '[phone]')
          .replace(/\s+/g, ' '),
    );
  }
});

test('round 29 rejects a vanity-only excerpt when the linked digits are on the next row', async (t) => {
  const heading = 'After Hours: 13SICK';
  const page = evidenceText(
    '<p>' + heading + '</p><ul><li><a href="tel:137425">13 74 25</a></li></ul>',
  );
  assert.equal(page, heading + '\n[phone]');
  await checkNumberRequests(
    noticeReview(t),
    page,
    heading,
    '137425',
    /SICK|\b13\b|137425|74 25/i,
    () => 'After Hours: [phone] [phone]',
    null,
  );
});

test('round 29 covers extension markers, both label orders, and non-phone uses', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const marker of ['x', 'ext', 'ext.', 'extn', 'poste', '#']) {
    for (const digits of ['11', '102', '1234', '12345']) {
      const ext = marker + digits;
      for (const row of [
        ext,
        '(' + ext + ')',
        '[Jane Mercer] (' + ext + ')',
        ext + ' - Jane Mercer',
        'Jane Mercer [' + marker + ' ' + digits + ']',
      ]) {
        const result = maskDetails(row, screen);
        assert.match(result, /\[phone\]/, row);
        assert.doesNotMatch(result, /\d|Jane|Mercer/, row);
      }
    }
  }
  for (const name of ['Jane de Silva', 'Ellis, Simon', 'Élodie Morel', 'Jane M. Mercer']) {
    assert.equal(maskDetails(name + ' (x102)', screen), '[name] ([phone])');
  }
  for (const label of [
    'POLICE SECOURS',
    'SAMU',
    'Pompiers',
    'Ambulance',
    'Reception',
    'Reservations',
    'Urgences',
    'Sapeurs Pompiers',
    'BOMBEROS',
    'SOS',
    'Emergências',
    'Paramedics',
    'إسعاف',
    'सहायता',
    '救急',
  ]) {
    for (const sep of [' : ', ' - ', ' ', ' — ']) {
      for (const row of ['17' + sep + label, label + sep + '17'])
        assert.doesNotMatch(maskDetails(row, screen), /\d/, row);
    }
  }
  for (const row of [
    '17 (Police)',
    '(17) Police',
    '١٧ شرطة',
    '７：救急',
    '0 Reception',
    '1234 - Maintenance',
  ])
    assert.doesNotMatch(maskDetails(row, screen), /\d/, row);
  assert.equal(maskDetails('[phone]\n13SICK', screen), '[phone] [phone]');
  for (const kept of [
    'BMW X5',
    'X3',
    'iPhone X',
    'Xbox',
    'x2',
    '2x',
    '3 x 4 m',
    'Size 3 x 4 m',
    '9 am Reception',
    '9:30 Reception',
    'AED 450',
    'Price SOS 450',
    '17.50 SOS',
    '120 rooms',
    '24 hours',
    '7 days',
    'since 1998',
    '2026-12-28',
    '28/12/2026',
    'F24',
    'Step 2',
    '13SICK operates across Australia.',
  ])
    assert.equal(maskDetails(kept, screen), kept.replaceAll('\n', ' '), kept);
  assert.equal(maskDetails('13SICK operates here.\n[phone]', screen), '[name]. [phone]');
});

test('round 28 screens linked vanity numbers on the page and in quoted instructions', async (t) => {
  const run = noticeReview(t);
  for (const [html, saved, expected] of [
    ['After Hours: 13SICK (<a href="tel:137425">13 74 25</a>)', '137425', 'After Hours: [phone]'],
    ['13 HEALTH <a href="tel:13432584">13 43 25 84</a>', '13432584', '[phone]'],
    ['13SICK (Ph: <a href="tel:137425">13 74 25</a>)', '137425', '[phone] (Ph: [phone])'],
  ]) {
    const page = evidenceText('<p>' + html + '</p>');
    assert.ok(page.includes('[phone]'));
    await checkNumberRequests(
      run,
      page,
      page,
      saved,
      /SICK|HEALTH|\b13\b|137425|13432584/i,
      () => expected,
    );
  }
});

test('round 28 screens comma extensions with the main or combined number saved', async (t) => {
  const run = noticeReview(t);
  for (const [suffix, saved] of [
    ['x11', '48225557799'],
    ['x12', '4822555779912'],
    ['x11', '11'],
  ]) {
    const page = evidenceText('<p>Technical specialist +48 22 555 77 99, ' + suffix + '</p>');
    await checkNumberRequests(
      run,
      page,
      page,
      saved,
      /555 77|x1[12]|,\s*1[12]\b/i,
      () => 'Technical specialist [phone]',
    );
  }
});

test('round 28 screens short directory entries across all request paths', async (t) => {
  const run = noticeReview(t);
  const rows = ['Police : 17', 'Pompiers : 18', 'SAMU : 15'];
  const mask = (s: string) => s.replace(/\b1[578]\b/g, '[phone]').replace(/\s+/g, ' ');
  for (const html of [
    '<p>Numéros d’urgence<br>' + rows.join('<br>') + '</p>',
    '<ul><li>' + rows.join('</li><li>') + '</li></ul>',
    '<table><tr><td>Police</td><td>: 17</td></tr></table>',
  ]) {
    await checkNumberRequests(
      run,
      evidenceText(html),
      rows[0],
      '17',
      /(?:Police|Pompiers|SAMU)\s*:\s*1[578]/i,
      mask,
    );
  }
});

test('round 28 dispatches all three screened requests when the numbers cannot hide a time', async (t) => {
  const run = noticeReview(t);
  const linked = evidenceText('<p>Assistance 777HELP <a href="tel:7774357">7774357</a></p>');
  await checkNumberRequests(
    run,
    linked,
    linked,
    '7774357',
    /777|4357|HELP\b/,
    () => 'Assistance [phone]',
  );
  const extension = 'Technical specialist 5559999, extn 889';
  await checkNumberRequests(
    run,
    extension,
    extension,
    '5559999',
    /5559999|889|extn/,
    () => 'Technical specialist [phone]',
  );
  await checkNumberRequests(run, 'Ambulance 998', 'Ambulance 998', '998', /998/, (s) =>
    s.replace('998', '[phone]'),
  );
});

test('round 28 screens either order without a country prefix or a service dictionary', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const label of [
    'Ph',
    'Tel',
    'Phone',
    'Mobile',
    'Call',
    'Fax',
    'WhatsApp',
    'Hotline',
    'Téléphone',
    'هاتف',
  ]) {
    assert.equal(maskDetails('42CURE (' + label + ')', screen), '[phone] (' + label + ')');
    assert.equal(maskDetails(label + ': 42 CURE', screen), label + ': [phone]');
  }
  for (const suffix of ['x11', 'ext 12', 'extn. 13', '42 HELP', '42HEALTH', '77']) {
    assert.equal(maskDetails('[phone], (' + suffix + ')', screen), '[phone]', suffix);
    assert.equal(maskDetails(suffix + ', [phone]', screen), '[phone]', suffix);
  }
  assert.equal(maskDetails('TEL X11', screen), 'TEL [phone]');
  assert.equal(maskDetails('x11, Police : 17', screen), '[phone], Police : [phone]');
  assert.doesNotMatch(maskDetails('Police 17 Pompiers 18 SAMU 15', screen), /\d/);
  assert.equal(maskDetails('13 HEALTH: [phone]', screen), '[phone]: [phone]');
  assert.equal(
    screenDetails('13SICK operates here.\nPh: [phone]', screen, undefined, ['13SICK']).text,
    '13SICK [name]. Ph: [phone]',
  );
  for (const row of [
    'Police : 17',
    'Reception 0',
    'SAMU 15',
    'Urgences | 89',
    '救急：１１',
    'إسعاف ١٢',
    'सहायता ७',
    'Billing is limited to branch 1.',
    'Dental appointment notice 2.',
  ]) {
    assert.equal(
      maskDetails(row, screen),
      row
        .normalize('NFKC')
        .replace(/\p{Nd}+/gu, '[phone]')
        .replace(/is limited|notice/g, '[name]'),
      row,
    );
  }
  for (const kept of [
    'Open 9 am',
    'Doors 9:30',
    'Price AED 450',
    'Capacity 120 rooms',
    'Open 24 hours',
    'Duration 7 days',
    '[phone] 24 hours, 7 DAYS',
    'Allow 2 business hours',
    'Open since 1998',
    'Date 2026-12-28',
    'Date 28/12/2026',
    'Date 4 October 2024',
    'Model F24',
    'Step 2',
    '13SICK operates across Australia.',
  ])
    assert.equal(maskDetails(kept, screen), kept, kept);
});

test('round 27 screens department rows in the page, writer and both reviews', async (t) => {
  const run = noticeReview(t);
  const reception =
    '<tr><td>Reception</td><td>0</td><td>Here to help 24 hours, 7 days a week</td></tr>';
  const housekeeping = '<tr><td>Housekeeping</td><td>0</td><td>Guest room requests</td></tr>';
  for (const [html, excerpt] of [
    ['<table>' + reception + '</table>', 'Reception 0 Here to help 24 hours, 7 days a week'],
    [
      '<h2>Who To Call</h2><table>' + reception + housekeeping + '</table>',
      'Housekeeping 0 Guest room requests',
    ],
  ]) {
    await checkNumberRequests(
      run,
      evidenceText(html),
      excerpt,
      '0',
      /\b(?:Reception|Housekeeping)\s+0\b/i,
      (s) => s.replace(/\b0\b/g, '[phone]').replace(/\s+/g, ' ').replace('a week', '[name]'),
    );
  }
});

test('round 27 screens both forms of letter numbers before the writer and reviews', async (t) => {
  const run = noticeReview(t);
  for (const [excerpt, expected, digits] of [
    ['After Hours: 13SICK (13 74 25)', 'After Hours: [phone]', '13 74 25'],
    ['13 HEALTH 13 43 25 84', '[phone]', '13 43 25 84'],
  ]) {
    await checkNumberRequests(
      run,
      evidenceText('<p>' + excerpt + '</p>'),
      excerpt,
      digits.replaceAll(' ', ''),
      /SICK|HEALTH|\b13\b|74 25|43 25 84/i,
      () => expected,
    );
  }
});

test('round 27 keeps the page mask when a quote omits the dialling context', async (t) => {
  const run = noticeReview(t);
  await checkNumberRequests(
    run,
    evidenceText('<h2>Extensions</h2><ul><li>Flowers 8</li><li>Pool 9</li></ul>'),
    'Flowers 8 Pool 9',
    '9',
    /Pool 9|Flowers 8/,
    (s) => s.replace(/[89]/g, '[phone]').replace(/\s+/g, ' '),
    'Flowers [phone] Pool [phone]',
  );
  await checkNumberRequests(
    run,
    'After Hours: 13SICK (13 74 25)',
    'After Hours: 13SICK',
    '137425',
    /SICK|74 25/,
    (s) => s.replace(/13SICK.*/, '[phone]'),
    null,
  );
});

test('round 27 screens listings in all three dispatched requests', async (t) => {
  const run = noticeReview(t);
  for (const [excerpt, label, phone] of [
    ['Front desk 555 Assistance', '555', '555'],
    ['Call anytime 13 HEALTH', '13 HEALTH', '13432584'],
  ]) {
    await checkNumberRequests(run, excerpt, excerpt, phone, /555|HEALTH|\b13\b/, (s) =>
      s.replace(label, '[phone]').replace('anytime', '[name]'),
    );
  }
});

test('round 27 recognises directory rows and keeps counts, hours and brand prose', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const service of [
    'RECEPTION',
    'Housekeeping',
    'concierge',
    'Room service',
    'Front desk',
    'Security',
    'Maintenance',
    'Spa',
    'Restaurant',
    'Duty Manager',
    'Guest Services',
    'Switchboard',
  ]) {
    for (const number of ['0', '9', '13', '555', '2026']) {
      const row = service + ' | ' + number + ' | Here to help 24 hours, 7 days a week';
      assert.equal(
        maskDetails(row, screen),
        row.replace(number, '[phone]').replace('a week', '[name]'),
        row,
      );
    }
  }
  for (const heading of ['Who To Call', 'USEFUL NUMBERS', 'Directory', 'Extensions', 'Dial']) {
    const page = heading + '\nDepartment Number\nPool 9\nFlowers 12\nBakery 1';
    assert.equal(
      maskDetails(page, screen),
      heading + ' Department Number Pool [phone] Flowers [phone] Bakery [phone]',
    );
  }
  for (const [text, expected] of [
    ['Reception 0 24 hours, 7 days a week', 'Reception [phone] 24 hours, 7 days [name]'],
    ['Spa 8 Restaurant 12', 'Spa [phone] Restaurant [phone]'],
    ['Reception 8 Reservations 3', 'Reception [phone] Reservations [phone]'],
    ['Useful numbers\nHospital 13 HEALTH', 'Useful numbers Hospital [phone]'],
    ['13SICK, 13 74 25', '[phone]'],
    ['Directory\nHousekeeping 13 rooms', 'Directory Housekeeping 13 rooms'],
    ['13 43 25 84 | 13 HEALTH', '[phone] | [phone]'],
    ['13 74 25 (13SICK)', '[phone]'],
    ['13health: 13-43-25-84', '[phone]: [phone]'],
    ['1300-flowers 1300 3569', '[phone]'],
    ['1800-FLOWERS 13 74', '[phone]'],
    ['800flowers (13 74 25)', '[phone]'],
    ['13 HEALTH (helpline)', '[phone] (helpline)'],
    ['Call 13HOMEDOCTOR', 'Call [phone]'],
    ['Please call 1300-INSURANCE', 'Please call [phone]'],
  ])
    assert.equal(maskDetails(text, screen), expected, text);
  for (const text of [
    'Reception 24 hours, 7 days a week',
    'Housekeeping 13 rooms',
    'Spa 15 minutes',
    'Restaurant 120 seats',
    'Room service 24/7',
    'Front desk 9:30',
    'Spa 800 clients',
    '13SICK operates across Australia.',
    'Learn about 13 HEALTH.',
    'We work with 13 MAXI.',
    '800FLOWERS delivers gifts.',
    '1300 FLOWERS offers delivery.',
    '1300-FLOWERS delivers locally.',
    'We work with 1800-FLOWERS.',
  ])
    assert.equal(maskDetails(text, screen), text, text);
});

test('round 26 screens reception extensions on the page and in quoted instructions', async (t) => {
  const run = noticeReview(t);
  for (const [excerpt, digit] of [
    ['Please contact Reception on 0.', '0'],
    ['contact Reception at 9', '9'],
  ]) {
    await checkNumberRequests(
      run,
      evidenceText('<p>' + excerpt + '</p>'),
      excerpt,
      digit,
      /Reception (?:on|at) [09]/i,
      (s) => s.replace(digit, '[phone]'),
      // The name guard excludes the entire "contact Reception ..." route.
      null,
    );
  }
});

test('round 26 screens vanity listings before the writer and both reviews', async (t) => {
  const run = noticeReview(t);
  const listing = evidenceText(
    '<h2>Cab Booking Phone Numbers</h2><table><tr><td>Maxi Taxi</td>' +
      '<td>13 MAXI<br>13 6294</td></tr></table>',
  );
  await checkNumberRequests(
    run,
    listing,
    'Maxi Taxi 13 MAXI 13 6294',
    '136294',
    /\bMAXI\b|\b13\b|6294/,
    (s) => s.replace(/\s+/g, ' ').replace('13 MAXI 13 6294', '[phone]'),
  );
  for (const [label, phone] of [
    ['13 MAXI', '136294'],
    ['1300 Flowers', '13003569377'],
    ['1800-FLOWERS', '18003569377'],
    ['800-BMW (269)', '800269'],
  ]) {
    const excerpt = 'Call ' + label + ' for bookings.';
    await checkNumberRequests(
      run,
      evidenceText('<p>' + excerpt + '</p>'),
      excerpt,
      phone,
      /MAXI\b|Flowers|BMW|269|1300|1800|800|\b13\b/i,
      (s) => s.replace(label, '[phone]'),
    );
  }
});

test('round 26 distinguishes addressed numbers from clocks, counts and brand prose', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const cue of ['contact', 'call', 'ring', 'phone', 'dial']) {
    for (const destination of ['on', 'Reception at', 'housekeeping via', 'the front desk by']) {
      const prefix = cue + ' ' + destination + ' ';
      for (const digits of ['0', '9', '12', '333', '2026', '123456789'])
        assert.equal(
          maskDetails(prefix + digits + ' requests', screen),
          prefix.replace('via', '[name]') + '[phone] requests',
        );
    }
    for (const time of ['9 am', '9:30', "9 o'clock", '9 o’clock']) {
      const text = cue + ' Reception at ' + time;
      assert.equal(maskDetails(text, screen), text);
    }
  }
  for (const [text, expected] of [
    ['Contact Reception on 0 9:30', 'Contact Reception on [phone] 9:30'],
    ['Contact Reception on 0 or 9', 'Contact Reception on [phone] or [phone]'],
    ['Phone Reception on 13 today', 'Phone Reception on [phone] [name]'],
    ['Phone housekeeping via 12 9 am', 'Phone housekeeping [name] [phone] 9 am'],
    ['13 MAXI', '[phone]'],
    ['13CABS (13 2227)', '[phone]'],
    ['13CABS | 13 2227', '[phone] | [phone]'],
    ['13MAXI (call now)', '[phone] (call [name])'],
    ['Call 13 MAXI or 13CABS', 'Call [phone] or [phone]'],
    ['Call 13 CARE', 'Call [phone]'],
    ['13 6294 – 13 Maxi', '[phone]–[phone]'],
    ['13 6294 or 13MAXI', '[phone] or [phone]'],
    ['Booking phone numbers\n13CABS', 'Booking phone numbers [phone]'],
    ['Phone bookings: 13CABS', 'Phone bookings: [phone]'],
    ['Phone 13 flowers', 'Phone [phone]'],
    ['Call anytime 13CABS', 'Call [name] [phone]'],
    ['Call 13CABS', 'Call [phone]'],
    ['Phone 1300-FLOWERS', 'Phone [phone]'],
    ['1300-flowers', '[phone]'],
    ['Phone 1300 CALLME', 'Phone [phone]'],
    ['Telephone listings\nTaxi service 13CABS', 'Telephone listings Taxi service [phone]'],
    ['Dial 1800-FLOWERS', 'Dial [phone]'],
  ])
    assert.equal(maskDetails(text, screen), expected, text);
  for (const text of [
    '13CABS',
    'Book a ride with 13CABS today.',
    '13CABS operates across Australia.',
    'Call the front desk at 9:13 HELP',
    '13 rooms',
    'Call back in 13 minutes',
    'From 1300 to 1800 hours',
  ])
    assert.equal(maskDetails(text, screen), text.replace('13 minutes', '13 [name]'), text);
  assert.equal(maskDetails('13CABS offers phone bookings.', screen), '[name] phone bookings.');
});

test('round 26 keeps brand prose and explicit clocks in all three requests', async (t) => {
  const copy = "13CABS Australia. Call the desk at 9 am, 9:30 or 9 o'clock.";
  const { calls, payloads, site } = await noticeReview(t)(copy, clearSite, 4, copy, (_, lead) => {
    lead.company_phone = '132227';
    lead.name = '13CABS';
  });
  assert.deepEqual(calls, ['writer', 'script', 'site']);
  for (const request of payloads.slice(0, 2)) assert.ok(strings(request).includes(copy));
  assert.ok(site.some((batch) => batch.passages.some((p) => p.text === copy)));
});

test('round 25 screens grouped numbers and short instructions on pages and in quotes', async (t) => {
  const run = noticeReview(t);
  const free = 'Contactez-nous par téléphone au 32 44';
  const desk = 'Please call our Guest Service desk for assistance. Extension 0';
  const clinic = 'En cas d’urgence, composez le 15';
  for (const [html, excerpt, number, forbidden] of [
    [
      `<p>Faites votre choix</p><p>${free}</p><p>Suivez les instructions de l’appel</p>`,
      free,
      '32 44',
      /32[ .-]?44/,
    ],
    [`<p>${desk}</p>`, desk, '0', /Extension\s*0/i],
    [`<p>${clinic}</p>`, clinic, '15', /composez le\s*15/i],
  ] as const) {
    await checkNumberRequests(
      run,
      evidenceText(html),
      excerpt,
      number.replace(' ', ''),
      forbidden,
      (s) =>
        s
          .replace(number, '[phone]')
          .replace(/\s+/g, ' ')
          .replace(/par |au /g, '[name] '),
      // Only the second sentence contains a destination.
      excerpt === desk ? 'Extension [phone]' : undefined,
    );
  }
});

test('round 25 counts joined digits before considering a noun and masks dial instructions', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const number of ['32 44', '32.44', '32-44', '8 00', '1.2-3', '800 55']) {
    for (const prefix of ['', 'Call ']) {
      assert.equal(
        maskDetails(prefix + number + ' customers', screen),
        prefix + '[phone] customers',
      );
    }
  }
  for (const cue of [
    'Call the desk on',
    'dialling',
    'composez le',
    'Appelez le',
    'ring',
    'Ext.',
    'Extension',
    'poste',
    'press',
    'option',
  ]) {
    for (const digits of ['0', '1', '15', '123', '1944', '12345'])
      assert.equal(maskDetails(cue + ' ' + digits, screen), cue + ' [phone]', cue);
  }
  for (const kept of [
    '2 rooms',
    '15 minutes',
    'Call back in 15 minutes',
    'Call at 09:30',
    'Ring at 5 pm',
    '24-48 hours',
    'Hours 08-17',
    'Price £32.44',
    'F24',
    'INV-2024',
    'AED 32.44',
    '£8.00',
    '32.44 USD',
    '24/7',
  ])
    assert.equal(maskDetails(kept, screen), kept.replace('in 15 minutes', 'in 15 [name]'), kept);
  assert.equal(maskDetails('Extension 0 09:30', screen), 'Extension [phone] 09:30');
  assert.equal(maskDetails('Call for F24', screen), 'Call for [name]');
  assert.equal(maskDetails('Dial 1 or 2', screen), 'Dial [phone] or [phone]');
  assert.equal(maskDetails('Dial 1-23 only', screen), 'Dial [phone] [name]');
  assert.equal(maskDetails('32 44 09:30', screen), '[phone] 09:30');
});

test('round 24 only short counts within a block can use a following noun', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const tag of ['div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'td']) {
    for (const html of [`191<${tag}>Customers</${tag}>`, `<${tag}>191</${tag}>Customers`]) {
      assert.equal(maskDetails(evidenceText(html), screen), '[phone] Customers', html);
      assert.equal(maskDetails(html, screen).trim(), '[phone] Customers', html);
    }
  }
  for (const label of ['Mobile', 'Mob', 'Mob.'])
    assert.equal(maskDetails(label + ': 456 rooms', screen), label + ': [phone] [name]');
  for (const number of ['10000', '123456', '9876543', '987 654 3210', '9876543210']) {
    for (const unit of ['people', 'rooms', 'kg', 'Business hours'])
      assert.equal(
        maskDetails(number + ' ' + unit, screen),
        '[phone] ' + (unit === 'Business hours' ? unit : '[name]'),
      );
  }
  for (const unit of ['%', ' USD', ' kg'])
    assert.equal(
      maskDetails('9,876,543' + unit, screen),
      '[phone]' + (unit === '%' ? unit : ' [name]'),
    );
  assert.equal(maskDetails(evidenceText('<div>120 <b>rooms</b></div>'), screen), '120 rooms');
});

test('round 24 requires evidence for a standalone year in its own clause', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const text of [
    'since 1998',
    'est. 2004',
    'established 2004',
    'Founded 1991',
    'in 2026',
    'from 1991 to 2026',
    'Copyright 2026',
    '© 2026',
    'December 2026',
    'Feb. 1991',
  ])
    assert.equal(maskDetails(text, screen), text, text);
  for (const text of [
    '1900',
    '1991',
    '2001',
    '2099',
    'IVR 1991',
    'Established elsewhere. IVR 1991',
    'Since; 1991',
    'from 1991',
    '1991 to 2026',
    'Valid until 2099',
    'Call us in 1991',
  ])
    assert.equal(
      maskDetails(text, screen),
      text
        .replace(/\d{4}/g, '[phone]')
        .replace(/Established elsewhere|Since|Valid until|from/, '[name]'),
      text,
    );
  assert.equal(maskDetails('May 31, 1991. IVR 1991', screen), 'May 31, 1991. IVR [phone]');
  assert.equal(maskDetails('May 31, 2025 IVR 1991', screen), 'May 31, 2025 IVR [phone]');
});

test('round 24 retains counts, years, prices and references in all three requests', async (t) => {
  const copy =
    '2 rooms, 15 minutes, 120 rooms, 800 customers, trading since 1998, established 2004, AED 450, F24 L24 INV-2024.';
  const { calls, payloads, site } = await noticeReview(t)(copy, clearSite, 4, copy);
  assert.deepEqual(calls, ['writer', 'script', 'site']);
  const writer = payloads[0] as ReturnType<typeof flowPrompt>['input'];
  const checker = payloads[1] as ReturnType<typeof checkInput>;
  assert.equal(writer.service.description, copy);
  assert.equal(checker.service.description, copy);
  assert.ok(writer.facts.includes(copy));
  assert.ok(checker.quotes?.some((q) => q.quote === copy));
  assert.ok(site.some((batch) => batch.passages.some((p) => p.text === copy)));
});

test('round 23 defaults to masking standalone numbers and keeps counts and explicit shapes', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const word of 'from to or and on at for via by in with then if when while'.split(' ')) {
    assert.equal(
      maskDetails('191 ' + word + ' your mobile', screen),
      '[phone] ' +
        (/^(from|via|then|if|when|while)$/.test(word) ? '[name]' : word) +
        ' your mobile',
    );
  }
  for (const value of [
    '191',
    '1899',
    '2100',
    '12345',
    '*123#',
    '*121*1#',
    '#100#',
    '*101#',
    '*1998#',
    '#7',
    '9#',
    '＊１２１＃',
  ])
    assert.equal(maskDetails(value, screen), '[phone]', value);
  for (const kept of [
    '120 rooms',
    '800 customers',
    '300 sq ft',
    '500 employees',
    '9999 people',
    'since 1998',
    'AED 450',
    '100%',
    'F24',
    'X5',
    'F123',
    'X1234',
    'Licence 456',
    '09:30',
    'Hours 0800',
    '1700 hrs',
  ])
    assert.equal(maskDetails(kept, screen), kept);
  assert.equal(maskDetails('Code 191. More information', screen), 'Code [phone]. More information');
  assert.equal(maskDetails('191\nrooms', screen), '[phone] [name]');
  for (const html of [
    '<table><tr><td>191</td><td>Customers</td></tr></table>',
    '<ul><li>191</li><li>Customers</li></ul>',
  ]) {
    assert.equal(maskDetails(evidenceText(html), screen), '[phone] Customers');
    assert.equal(maskDetails(html, screen).trim(), '[phone] Customers');
  }
  assert.equal(maskDetails('191 Vodafone UK', screen), '[phone] [name] UK');
  assert.equal(maskDetails('Recall 1600. Spring 123', screen), '[name] [phone]. [name] [phone]');
  const saved = providerScreen({ maskShortPhones: true, names: [], phones: ['120'], notes: '' });
  assert.equal(maskDetails('120 rooms', saved), '[phone] [name]');
  assert.equal(maskDetails('Call 120 rooms', screen), 'Call [phone] [name]');
});

test('round 22 screens published e& and Airtel instructions before all three requests', async (t) => {
  const run = noticeReview(t);
  for (const [html, digits, expected] of [
    [
      '<p>You can pay the exit charges by calling 101.</p>',
      '101',
      'You [name] the [name] by calling [phone].',
    ],
    [
      '<ul><li>By dialling *101#</li><li>By calling 101</li></ul>',
      '101',
      'By dialling [phone] By calling [phone]',
    ],
    [
      '<table><tr><td>Airtel Customer Care Number</td><td>198</td></tr></table>',
      '198',
      'Airtel Customer Care Number [phone]',
    ],
    [
      '<table><tr><td>Complain Number</td><td>121</td></tr></table>',
      '121',
      'Complain Number [phone]',
    ],
  ]) {
    const notice = evidenceText(html);
    assert.ok(notice.includes(digits));
    for (const phone of ['', digits]) {
      for (const quote of ['', notice]) {
        const { calls, review, payloads, site } = await run(
          notice,
          clearSite,
          4,
          quote,
          (_, lead) => {
            lead.company_phone = phone;
            lead.name = 'Airtel';
          },
          '',
        );
        assert.deepEqual(calls, ['writer', 'script', 'site'], notice);
        assert.equal(review.draftOnly, false, notice);
        const writer = payloads[0] as ReturnType<typeof flowPrompt>['input'];
        const checker = payloads[1] as ReturnType<typeof checkInput>;
        assert.ok(writer.facts.length && checker.quotes?.length);
        for (const input of [writer, checker]) {
          assert.equal(input.service.description, '');
          assert.equal(
            input.restrictions.includes(expected),
            Boolean(quote && !expected.includes('[name]')),
            notice,
          );
        }
        assert.ok(
          site[0].passages.some((p) => p.text === expected),
          notice,
        );
        for (const value of strings(payloads)) assert.ok(!value.includes(digits), value);
      }
    }
  }
});

test('round 22 uses contact stems across a clause and keeps separate rows and items readable', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const cue of [
    'Calling',
    'dialling',
    'DIALING',
    'ringing',
    'phoning',
    'telephone',
    'texting',
    'SMSes',
    'WhatsApping',
    'hotlines',
    'helplines',
    'contacting',
    'reaching',
    'customer care',
    'customer service',
    'complaints',
    'supporting',
    'enquiries',
    'inquiries',
    'numbers',
  ]) {
    const text = '123 or #7, ' + cue + ' | 456 or *101*2# at 09:00–17:00 and 6 pm.';
    assert.equal(
      maskDetails(text, screen),
      '[phone] or [phone], ' + cue + ' | [phone] or [phone] at 09:00–17:00 and 6 pm.',
    );
  }
  for (const [text, expected] of [
    ['No. 121 or 198', 'No. [phone] or [phone]'],
    ['No. Open since 2026', 'No. Open since 2026'],
    ['Customer Care Number | 198', 'Customer Care Number | [phone]'],
    ['Complain Number | 121', 'Complain Number | [phone]'],
    ['By dialing *101# at 9 am', 'By dialing [phone] at 9 am'],
    ['Dial *1# 09:00', 'Dial [phone] 09:00'],
    ['Call 101 at 9 a.m. or 198', 'Call [phone] at 9 a.m. or [phone]'],
    ['1\n101 for support', '1 [phone] for support'],
    ['Call 101. £250 per person.', 'Call [phone]. £250 [name].'],
    ['Support 121\n€250', 'Support [phone] €250'],
    ['Call 101# or #12# or *7', 'Call [phone] or [phone] or [phone]'],
    [
      'Call 123. Founded in 2026. F24 is £123. Open 24/7.',
      'Call [phone]. [name] in 2026. [name] £123. Open 24/7.',
    ],
    [
      evidenceText('<ul><li>Call 101</li><li>Founded in 2026</li></ul>'),
      'Call [phone] [name] in 2026',
    ],
    [
      evidenceText(
        '<table><tr><td>Price</td><td>AED 250</td></tr><tr><th>Care</th><td>121</td></tr></table>',
      ),
      '[name] 250 Care [phone]',
    ],
  ])
    assert.equal(maskDetails(text, screen), expected, text);
});

test('round 21 screens du and Emaar instructions in facts, quotes and website passages', async (t) => {
  const run = noticeReview(t);
  for (const [source, digits, expected] of [
    ['call us on 155', '155', 'call us on [phone]'],
    ['Call Centre (155)', '155', 'Call Centre ([phone])'],
    ['SMS ‘Renew’ to 1355', '1355', 'SMS ‘Renew’ to [phone]'],
    ['800 Emaar', '80036227', '[phone]'],
    ['Call 800 emaar', '80036227', 'Call [phone]'],
    ['800-Agmc (2462)', '8002462', '[phone]'],
  ]) {
    const notice = evidenceText('<p>' + source + '</p>');
    assert.equal(notice, source);
    for (const phone of ['', digits]) {
      const { calls, review, payloads, site } = await run(
        notice,
        clearSite,
        4,
        notice,
        (_, lead) => {
          lead.company_phone = phone;
        },
        '',
      );
      assert.deepEqual(calls, ['writer', 'script', 'site'], source);
      assert.equal(review.draftOnly, false, source);
      const writer = payloads[0] as ReturnType<typeof flowPrompt>['input'];
      const checker = payloads[1] as ReturnType<typeof checkInput>;
      assert.ok(writer.facts.length && checker.quotes?.length);
      for (const input of [writer, checker]) {
        assert.equal(input.service.description, '');
        assert.ok(input.restrictions.includes(expected), source);
      }
      assert.ok(
        site[0].passages.some((p) => p.text === expected),
        source,
      );
      for (const value of strings(payloads))
        assert.doesNotMatch(value, /155|1355|800|2462|emaar|agmc/i, source);
    }
  }
});

test('round 21 applies contact instructions across a clause and preserves other clauses', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const cue of [
    'call us at',
    'Call Center',
    'dial',
    'ring',
    'phone',
    'Tel.',
    'hotline',
    'contact',
    'reach us',
    'SMS',
    'text',
    "send 'Renew' to",
    'WhatsApp',
    'toll free',
  ]) {
    const text = '123 or (456), ' + cue + ' our team on 789 or 1355.';
    assert.equal(maskDetails(text, screen), text.replace(/\d+/g, '[phone]'), cue);
  }
  for (const text of [
    '800 customers',
    'Over 800 students',
    '800 seats',
    '800 AED',
    'Send 155 parcels',
    'Founded in 1900',
    'Valid from 1998 to 2099',
    'Open 24/7',
    'F24',
    'Hours 0800 to 1700',
  ])
    assert.equal(
      maskDetails(text + '; call us on 155.', screen),
      text.replace(/Over|students|seats|parcels|AED|Founded|Valid from|F24/g, '[name]') +
        '; call us on [phone].',
    );
  for (const text of [
    'Call 1900',
    'Contact us since 1900',
    'Call us in 2099',
    'Dial (2099)',
    'call us on 2001',
    'Call Centre (2026)',
    'Send HELP to 2001',
  ])
    assert.equal(
      maskDetails(text, screen),
      text.replace(/\d+/, '[phone]').replace('since', '[name]'),
    );
  assert.equal(maskDetails('Call us on 155 9:00 AM.', screen), 'Call us on [phone] 9:00 AM.');
  assert.equal(maskDetails('Call Centre (155) 9:00 AM', screen), 'Call Centre ([phone]) 9:00 AM');
  assert.equal(maskDetails('Call 800 for help.', screen), 'Call [phone] for help.');
  assert.equal(maskDetails('800 call 155', screen), '[phone] call [phone]');
  assert.equal(maskDetails('800 eMaAr (toll free)', screen), '[phone] (toll free)');
  const reasons = new Set<string>();
  assert.equal(
    maskDetails('Call us from 0800 to 1700', screen, (reason) => reasons.add(reason)),
    'Call us [name] [phone] to [phone]',
  );
  assert.ok(reasons.has('time'));
});

test('round 20 screens branded phones in the writer and both reviews, saved or unsaved', async (t) => {
  const run = noticeReview(t);
  for (const [label, digits] of [
    ['800-BMW (269)', '800269'],
    ['800-AGMC (2462)', '8002462'],
    ['800 BMW', '800269'],
    ['800 HELLO', '80043556'],
    ['600 5 COSTA', '600526782'],
    ['8000BANK2265', '80002265'],
    ['1800-SUPPORT', '18007877678'],
    ['9200 HELP 4357', '92004357'],
  ]) {
    const html = `<p>Tel: <a href="tel:${digits}">${label}</a></p>`;
    for (const notice of [evidenceText(html), 'Tel: ' + label]) {
      for (const phone of ['', digits]) {
        const requests = await assertMaskedRequests(
          run,
          notice,
          'Tel: [phone]',
          false,
          phone,
          notice,
        );
        for (const input of [requests.writer, requests.checker])
          assert.ok(input.restrictions.includes('Tel: [phone]'), label);
        assert.ok(!requests.writer.companyFacts.includes(notice));
        for (const value of strings(requests))
          assert.doesNotMatch(
            value,
            /BMW|AGMC|HELLO|COSTA|BANK|SUPPORT|HELP|800|269|2462|4357|2265/,
          );
      }
    }
  }
});

test('round 20 masks the entire numeric tel link while it still has a target', async (t) => {
  const run = noticeReview(t);
  const html = `Appointments <a title="a > b" href='TEL:42'>Desk <strong>4</strong>2 here</a> today.`;
  const expected = 'Appointments [phone] [name].';
  assert.equal(evidenceText(html), 'Appointments [phone] today.');
  for (const phone of ['', '42'])
    await assertMaskedRequests(run, evidenceText(html), expected, false, phone, html);
  assert.equal(
    evidenceText('<a href="/cars">BMW X5</a> <a href="tel:42">Call us</a>'),
    'BMW X5 Call us',
  );
  assert.equal(evidenceText('<a hidden href="tel:42">Desk 42</a>Public'), 'Public');
  const limited = evidenceText('<a href="tel:42">Call 42 before 17:30</a>');
  await assertMaskedRequests(run, limited, '[phone]', false, '', '');
});

test('round 20 covers labelled short codes and complete international phones', async (t) => {
  const run = noticeReview(t);
  for (const [notice, expected, digits] of [
    ['Call 1600 for appointments.', 'Call [phone] for appointments.', '1600'],
    ['Reception: +971-4-555-5555.', 'Reception: [phone].', '97145555555'],
  ])
    for (const phone of ['', digits])
      await assertMaskedRequests(run, notice, expected, false, phone, notice);
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const label of [
    'Call',
    'tel:',
    'Phone',
    'Ring',
    'HOTLINE',
    'toll free',
    'Toll-free',
    'WhatsApp',
    'T:',
  ])
    for (const digits of ['123', '1600'])
      assert.equal(maskDetails(label + ' ' + digits + '.', screen), label + ' [phone].');
  for (const text of [
    'F24 L24',
    'BMW X5',
    'Series 3',
    'Recall 1600 products',
    'Spring 123 events',
    '800 customers',
    '800 AED',
  ])
    assert.equal(maskDetails(text, screen), text);
  assert.equal(
    maskDetails('BMW X5 or Series 3, call 800 BMW for F24 or L24.', screen),
    '[name] or [name] 3, call [phone] for [name] or [name].',
  );
  assert.equal(maskDetails('F24 800-BMW (269) L24', screen), '[name] [phone] [name]');
  assert.equal(maskDetails('Call 800 (5) for visits.', screen), 'Call [phone] for visits.');
  assert.equal(maskDetails('Use tel:42 for visits.', screen), 'Use [phone] for visits.');
  assert.equal(maskDetails('Use tel:800269;ext=123.', screen), 'Use [phone].');
  assert.equal(maskDetails('Call 1600 9:00 AM.', screen), 'Call [phone] 9:00 AM.');
  assert.equal(maskDetails('800 555 AND 800 222', screen), '[phone] AND [phone]');
  assert.equal(maskDetails('800-BMW (269) or 800-AGMC (2462)', screen), '[phone] or [phone]');
  for (const text of [
    '17\n+971-4-555-5555',
    '17h30. Call 1600',
    '17\n800-BMW (269)',
    '800 BMW 17',
  ]) {
    const reasons = new Set<string>();
    maskDetails(text, screen, (reason) => reasons.add(reason));
    assert.ok(reasons.has('time'), text);
  }
});

test('rounds 10–15 screen each reported phone in every model request', async (t) => {
  const run = noticeReview(t);
  const cases = [
    'For school tours, ring 800 555.',
    'For school tours, T: 800 555.',
    'For school tours, 800 555 (WhatsApp).',
    'call 800 555',
    'For tours call 800 555 (9-5 pm).',
    'For tours, Tel. No. 0501234567.',
    'For tours, Tel. No. 800555.',
    'For visits, call 0800-1234.',
    'For visits, ring 0800-1234.',
    'For tours, Phone No. 800555.',
    'For tours, call our school admissions team on 0800-1234.',
    'For tours, call our admissions team on 0800-1234.',
    'For tours, call our school admissions team on 0800-1234 before noon.',
    'For tours, call our admissions team on 0800-1234 before noon.',
    'Reception: 0800-1234.',
    'Hours: 0800-1234.',
    'Hours: 08&#48;0-%31２٣4.',
    'Reception: 050•123•4567.',
    'Reception: 050&bull;123&bull;4567.',
    'Reception: 050 123 4567.',
    'Reception: 050.123.4567.',
    'Reception: 050  -  123  -  4567.',
    'Reception: 050 - 123 - 4567.',
    'For tours, call 800&nbsp; – &nbsp;555.',
    'For tours, call 800 – 555.',
    'For tours, call 800\n555.',
    'Reach us on 0800-1234 daily.',
    'For tours ring 800 555 (office), or 0800-1234 on Monday.',
    'For tours ring 800 555, or 0800-1234 on Monday.',
    'Reception: 050&lrm; - &lrm;123&lrm; - &lrm;4567.',
    'Reception: 050\u200f - \u200b123\u200d - \ufeff4567.',
    'Reception: 050&#x2066; - &#x2069;123\u{e0001} - &rlm;4567.',
    'Reception: 050<br />123<span class="gap"></span>4567.',
    'For visits, call 800<br>555.',
    'For visits, call 800&lt;br&gt;555.',
    'For visits, call 800&amp;lt;br&amp;gt;555.',
    'Tel: 800 555 - 9:00 AM to 6:00 PM.',
    'Tel: 800 555-9:00 AM to 6:00 PM.',
  ];
  for (const sentence of cases) {
    const masked = sentence
      .replace('before noon', '[name]')
      .replace(/050.*?123.*?4567|800.*?555|800\n555|0800-1234|08&#48;0-%31２٣4/g, '[phone]')
      .replace('[phone]-9:00', '[phone] - 9:00');
    const saved = sentence.includes('050')
      ? '0501234567'
      : sentence.includes('555')
        ? '800555'
        : '08001234';
    for (const phone of ['', saved])
      await assertMaskedRequests(
        run,
        sentence,
        masked,
        sentence.includes('before noon'),
        phone,
        sentence,
      );
  }
});

test('round 16 screens complete numbers on the page alone and in DNA and service copy', async (t) => {
  const run = noticeReview(t);
  for (const [notice, expected, digits, held] of [
    ['For visits, call (800) - 5555.', 'For visits, call [phone].', '8005555', false],
    ['Reception: 050<!--gap-->123<!--gap-->4567.', 'Reception: [phone].', '0501234567', false],
    ['800<!-- -->555', '[phone]', '800555', false],
    [
      'Reception: 050<!--\n<b>gap</b>-->123<span title=">">4567</span>.',
      'Reception: [phone] .',
      '0501234567',
      false,
    ],
    // Earlier routing examples are also valid as 8 and 23:45 or 5:43 and 21.
    [
      'Phone the admissions department on 82-345.',
      'Phone the admissions department on [phone].',
      '82345',
      false,
    ],
    ['Directory 54321 or 789•654.', 'Directory [phone] or [phone].', '54321', false],
  ] as const) {
    for (const phone of ['', digits])
      for (const quote of ['', notice])
        await assertMaskedRequests(run, notice, expected, held, phone, quote);
  }
});

test('round 16 form deadlines stop after the screened writer in every layout', async (t) => {
  const run = noticeReview(t);
  for (const prefix of [
    'Online tour form hours: 08.30–',
    'Online tour form open daily 8.30–',
    'Online tour requests accepted\n8.30–',
  ]) {
    for (const close of ['17', '23']) {
      const notice = prefix + close + '.';
      const expected = prefix
        .replace('accepted', '[name]')
        .replace(/\n/g, ' ')
        .replace(/\d.*$/, '[phone].');
      for (const quote of ['', notice])
        await assertMaskedRequests(run, notice, expected, true, '', quote);
    }
  }
});

test('round 17 masks dotted groups and compatibility digits in all three requests', async (t) => {
  const run = noticeReview(t);
  for (const [number, digits] of [
    ['(800). 5555', '8005555'],
    ['800. (5555)', '8005555'],
    ['⁰⁵⁰ ¹²³ ⁴⁵⁶⁷', '0501234567'],
    ['⓪⑤⓪ ①②③ ④⑤⑥⑦', '0501234567'],
    ['⓿❺⓿ ➀➋⓷ ➃❺➏⓻', '0501234567'],
  ]) {
    const notice = 'Reception: ' + number + '.';
    for (const phone of ['', digits])
      for (const quote of ['', notice])
        await assertMaskedRequests(run, notice, 'Reception: [phone].', false, phone, quote);
  }
});

test('round 17 holds every masked closing time before a next-line phone', async (t) => {
  const run = noticeReview(t);
  for (const [label, start] of [
    ['Online tour form hours: ', '08.30'],
    ['Online tour form open daily ', '8.30'],
    ['Online tour requests accepted\n', '8.30'],
  ]) {
    for (const close of ['17', '23']) {
      const notice = label + start + '–' + close + '\n+966 55 555 5555.';
      const expected = label.trimEnd().replace('accepted', '[name]') + ' [phone].';
      for (const phone of ['', '966555555555'])
        for (const quote of ['', notice])
          await assertMaskedRequests(run, notice, expected, true, phone, quote);
    }
  }
});

test('round 18 masks single letters and terminal punctuation in all three requests', async (t) => {
  const run = noticeReview(t);
  for (const [number, digits] of [
    ['050\u0640123\u06404567', '0501234567'],
    ['050\u3164123\u31644567', '0501234567'],
    ['800。5555', '8005555'],
    ['800｡5555', '8005555'],
    ['０５０x١٢٣𐐀４５６７', '0501234567'],
  ]) {
    const notice = 'Reception: ' + number + '.';
    for (const phone of ['', digits])
      for (const quote of ['', notice])
        await assertMaskedRequests(run, notice, 'Reception: [phone].', false, phone, quote);
  }
});

test('round 18 holds a hidden deadline and preserves an explicit clock before a phone', async (t) => {
  const run = noticeReview(t);
  for (const [label, number] of [
    ['Online tour form closes daily at ', '+966 50 123 4567'],
    ['Online tour form closes at ', '0501234567'],
  ]) {
    for (const clock of ['17.30', '22.30', '17.45', '22.45', '17:30', '22:30']) {
      const notice = label + clock + '\n' + number + '.';
      const hidden = clock.includes('.');
      const expected = label + (hidden ? '' : clock + ' ') + '[phone].';
      for (const phone of ['', number.replace(/\D/g, '')])
        for (const quote of ['', notice]) {
          // A quoted closing rule independently blocks this tour request.
          const hold = hidden || (quote ? 'restriction' : false);
          await assertMaskedRequests(run, notice, expected, hold, phone, quote);
        }
    }
  }
});

test('round 19 masks repeated modifiers and fillers in every outgoing field', async (t) => {
  const run = noticeReview(t);
  // U+02B0 would become a regular Latin letter under NFKC.
  for (const padding of ['\u0640', '\u02b0', '\u115f', '\u1160', '\u3164', '\uffa0']) {
    for (const gap of [padding.repeat(2), '. ' + padding]) {
      const notice = 'Reception: 050' + gap + '123' + gap + '4567.';
      for (const phone of ['', '0501234567'])
        for (const quote of ['', notice])
          await assertMaskedRequests(run, notice, 'Reception: [phone].', false, phone, quote);
    }
  }
});

test('round 19 holds every ambiguous deadline before a phone after just the writer', async (t) => {
  const run = noticeReview(t);
  const label = 'Online tour form closes daily at ';
  for (const number of ['+966 50 123 4567', '0501234567']) {
    for (const clock of ['17h30', '22h30', '17∶30', '22∶30', '17 30', '22 30', '17', '23']) {
      const notice = label + clock + '\n' + number + '.';
      for (const phone of ['', number.replace(/\D/g, '')])
        for (const quote of ['', notice])
          await assertMaskedRequests(run, notice, label + '[phone].', true, phone, quote);
    }
  }
});

test('round 19 checks the preceding clause or line and ignores visible clocks', async (t) => {
  const run = noticeReview(t);
  const ambiguous = ['7', '17', '22h30', '17∶30', '17 30', '17.30'];
  for (const separator of ['. ', '; ', '\n', ' ']) {
    for (const clock of [...ambiguous, '17:30', '5 PM', '9:30 am']) {
      const notice = 'Campus ' + clock + separator + 'Reception: 0501234567.';
      // The campus number is unrelated to the tour submission time.
      const expected = notice
        .replace('\n', ' ')
        .replace(/17[ .]30|0501234567|(?<=Campus )(?:17|7)(?![:∶])/g, '[phone]');
      await assertMaskedRequests(run, notice, expected, false, '', notice);
    }
  }
  for (const number of ['+971 4 555 5555', '+966 50 123 4567', '0501234567']) {
    for (const clock of ['', '17:30\n', '5 p.m.\n', '9:30 AM\n']) {
      const notice = clock + number + '.';
      const expected = clock.replace('\n', ' ') + '[phone].';
      for (const phone of ['', number.replace(/\D/g, '')])
        await assertMaskedRequests(run, notice, expected, false, phone, notice);
    }
  }
  const reception = 'Reception: +971 4 555 5555.';
  await assertMaskedRequests(run, reception, 'Reception: [phone].', false, '', reception);
});

test('round 19 checks short numbers around masks without time wording', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const mask of [
    '0501234567',
    'office@example.test',
    'https://school.example',
    'Suite 345',
    'Dr. Sue Hall',
  ]) {
    for (const prefix of ['7; ', '17. ', '17. Next heading,\n', '١٧h٣٠\n', '99\n']) {
      const reasons = new Set<string>();
      const text = prefix + mask;
      maskDetails(text, screen, (reason) => reasons.add(reason));
      assert.ok(reasons.has('time'), text);
    }
  }
  for (const number of ['57,000', '+971 4 555 5555', '0501234567']) {
    const reasons = new Set<string>();
    maskDetails('17\n' + number, screen, (reason) => reasons.add(reason));
    assert.ok(reasons.has('time'), number);
  }
});

test('a single masked clock needs no surrounding time cues', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: ['9'], notes: '' });
  for (const clock of ['0.00', '7.04', '１７.٣٠', '23.59', '0000', '2359']) {
    for (const value of [clock + '\n0501234567', '0501234567\n' + clock]) {
      const reasons = new Set<string>();
      assert.equal(
        maskDetails(value, screen, (reason) => reasons.add(reason)),
        '[phone]',
        value,
      );
      assert.ok(reasons.has('time'), value);
    }
  }
  for (const [value, expected] of [
    ['9 am', '[phone] am'],
    ['9P.M.', '[phone]P.M.'],
    ['Suite 1730', '[redacted]'],
    ['https://school.example/8:07', '[redacted]'],
    ['https://school.example/11pm', '[redacted]'],
  ]) {
    const reasons = new Set<string>();
    assert.equal(
      maskDetails(value, screen, (reason) => reasons.add(reason)),
      expected,
      value,
    );
    assert.ok(reasons.has('time'), value);
  }
});

test('a range anywhere in a longer masked run raises a time warning', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const range of [
    '8.30–17',
    '08–17',
    '0830-1700',
    '8-5',
    '8–17.30',
    '08 | 30–17',
    '⁸–⑤',
    '٨–٥',
  ]) {
    for (const value of [range + '\n+966 55 555 5555', '55555. ' + range + ' (77777)']) {
      const reasons = new Set<string>();
      assert.equal(
        maskDetails(value, screen, (reason) => reasons.add(reason)),
        '[phone]',
        value,
      );
      assert.ok(reasons.has('time'), value);
    }
  }
});

test('digit folding preserves source offsets and matches saved digits before exceptions', () => {
  const screen = providerScreen({
    maskShortPhones: true,
    names: [],
    phones: ['⓪⑧⓪⓪¹²³⁴'],
    notes: '',
  });
  assert.equal(screen('Open 08:00–12:34.'), 'Open [redacted].');
  const raw = 'Café ﬂowers 🪴 ⑩%EF%BC%92𞥓➃⁵ end';
  const start = raw.indexOf('⑩');
  const original = raw.slice(start, raw.indexOf(' end'));
  assert.equal(
    screen(raw, (source, offset, normalized) => {
      assert.equal(offset, start);
      assert.equal(source, original);
      assert.equal(normalized, '102345');
      return '[phone]';
    }),
    'Café flowers 🪴 [phone] end',
  );
  assert.equal(providerScreen()(raw.replace('⁵', '⁵⁶')), 'Café ﬂowers 🪴 [redacted] end');
});

test('a phone is masked and explicit hours reach the website reviewer', async (t) => {
  const run = noticeReview(t);
  const { input, review, payloads } = await run('Tel: 800 555 - 9:00 AM to 6:00 PM.');
  assert.equal(input.hiddenTime, false);
  assert.equal(review.draftOnly, false);
  assert.equal(payloads.length, 3);
  for (const payload of payloads) assertScreened(payload);
  assert.ok(input.checkerPages.flat().includes('Tel: [phone] - 9:00 AM to 6:00 PM.'));
});

test('time cues on either side of a masked number hold only the same clause', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  const held = (text: string) => {
    const reasons = new Set<string>();
    const masked = maskDetails(text, screen, (reason) => reasons.add(reason));
    assert.ok(masked.includes('[phone]'), text);
    return reasons.has('time');
  };
  for (const cue of [
    'only',
    'until',
    'before',
    'after',
    'between',
    'accepted',
    'window',
    'requests',
    'submission',
    'deadlines',
    'Monday',
    'Tues',
    'Wed',
    'Thursday',
    'Fri',
    'Sat',
    'Sunday',
    'days',
    'noon',
    'midnight',
    '7 visits',
    'group ٢',
  ]) {
    assert.equal(held(cue + ', call 0501234567.'), true, cue);
    assert.equal(held('Call 0501234567 for ' + cue + '.'), true, cue);
  }
  for (const cue of ['at 12:30', 'at 9 am']) {
    assert.equal(held(cue + ', call 0501234567.'), false, cue);
    assert.equal(held('Call 0501234567 for ' + cue + '.'), false, cue);
  }
  for (const separator of ['. ', '! ', '? ', '; ', '\n', '\r\n', '&NewLine;', '\u2028']) {
    assert.equal(held('Requests accepted Monday' + separator + 'Call 0501234567.'), false);
    assert.equal(held('Call 0501234567' + separator + 'Requests accepted Monday.'), false);
  }
  assert.equal(held('Requests accepted via Tel. No. 0501234567.'), true);
  assert.equal(held('Call 0501234567 for windownetwork information.'), false);
  assert.equal(held('Call 0501234567, 7.'), true);
  assert.equal(held('050 123 4567. 8.30–17.'), true);
  assert.equal(held('7, 8.30–17.'), true);
  assert.equal(held('57,000 towers.'), false);
  assert.equal(held('Call 0501234567; 9 am.'), false);
  assert.equal(held('0501234567\n9:00 AM.'), false);
  assert.equal(held('Call 050 123 45 - 9:00 AM.'), true);
  assert.equal(maskDetails('Call 050 123 45 - 9:00 AM.', screen), 'Call [phone] - 9:00 AM.');
  assert.equal(maskDetails('Call 05-01 234 567 only.', screen), 'Call [phone] [name].');
  assert.equal(maskDetails('Call 800 865 - 9 AM.', screen), 'Call [phone] - 9 AM.');
  assert.equal(maskDetails('Call 800 865 (9-5 pm).', screen), 'Call [phone] (9-5 pm).');
  const reasons = new Set<string>();
  assert.equal(
    maskDetails('Requests via https://campus.test/8-5', screen, (reason) => reasons.add(reason)),
    'Requests via [redacted]',
  );
  assert.ok(reasons.has('time'));
});

test('layout is folded before screening and the same masked text reaches every batch', async (t) => {
  const run = noticeReview(t);
  const text = 'Sales\t 123\n476 Support&nbsp;789    654 Billing\u2009987&NewLine;654.';
  const masked = 'Sales [phone] Support [phone] Billing [phone].';
  const { payloads, site } = await run(
    text + ' Campus Support. '.repeat(650) + text,
    clearSite,
    4,
    text,
  );
  assert.ok(site.length > 1);
  assert.equal(payloads.length, site.length + 2);
  for (const payload of payloads) {
    assertScreened(payload);
    assert.ok(strings(payload).some((field) => field.includes(masked)));
  }
});

test('contact and inbox phones override numeric exceptions only for the matching project and lead', async (t) => {
  const run = noticeReview(t);
  const sentence = 'Licence No. 65432. TRN 87654. VAT 76543. CR 67894. Reg. 98765.';
  const { payloads, calls, script, input } = await run(
    sentence,
    clearSite,
    4,
    sentence,
    (db, lead) => {
      lead.contact_phone = '65&bull;432 or 11111';
      lead.company_phone = '67. \u3164894';
      db.prepare(
        "INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role_category,phone,source_url,evidence,created_at,created_by) VALUES(?,?,'Test','test','other','87•654','','','','')",
      ).run(lead.project_id, lead.id);
      const add = db.prepare(
        "INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at) VALUES('fixture','1',?,'','[]','','','','',?,'',?,?,'')",
      );
      add.run(1, 'Private signature ⑦ــ⁶&#53;&lrm;<br>43', lead.project_id, lead.id);
      const other = seedFlowCompany(db, companies[0]);
      add.run(2, '98 765', other.project_id, other.id);
    },
  );
  // A masked licence number does not change the invitation. The other
  // company's inbox digits must still be visible on the screened page.
  assert.deepEqual(calls, ['writer', 'script', 'site']);
  assert.equal(input.missingRestriction, false);
  for (const payload of [...payloads, checkInput(script, input), input.checkerPages]) {
    assert.doesNotMatch(JSON.stringify(payload), /65432|87654|76543|67894|Private signature/);
  }
  assert.match(input.checkerPages.flat().join(' '), /\[name\]\. 98765/);
});

test('saved digits take precedence over every Flow numeric exception', () => {
  const screen = providerScreen({
    maskShortPhones: true,
    names: [],
    phones: ['0800 1234', '28-12-2026', '2026', '12\u3164345', '311220'],
    notes: '',
  });
  for (const [text, expected] of [
    ['Opening 08:00–12:34', 'Opening [phone]'],
    ['Opening 08:00–12:34, 7 days', 'Opening [phone], 7 days'],
    ['7, 08:00–12:34, 19:00–21:00', '[phone], 19:00–21:00'],
    ['12 .... 345', '[phone]'],
    ['28 .... 12 .... 2026', '[phone]'],
    ['Daily ０８００-١٢٣٤', 'Daily [phone]'],
    ['Daily %30%38%30%30%2D1234', 'Daily [phone]'],
    ['28/12/2026', '[phone]'],
    ['Founded in 2026', '[name] in [phone]'],
    ['31.12.20', '[phone]'],
    ['£12,345', '£[phone]'],
    ['12.345%', '[phone]%'],
    ['VAT 12345', '[name] [phone]'],
    ['Licence No. 12+345', '[name] No. [phone]'],
  ])
    assert.equal(maskDetails(text, screen), expected, text);
});

test('masked endpoints independently allow whole hours or minutes across layout gaps', () => {
  for (const start of ['8', '08', '8.30', '08.30', '0830']) {
    for (const end of ['5', '17', '5.15', '23.59', '2300', '24']) {
      const reasons = new Set<string>();
      const screen = providerScreen({
        maskShortPhones: true,
        names: [],
        phones: [start + '<!--saved-->' + end],
        notes: '',
      });
      const notice = start + '\n<!--gap--> | | | \n' + end;
      assert.equal(
        maskDetails(notice, screen, (reason) => reasons.add(reason)),
        '[phone]',
        notice,
      );
      assert.ok(reasons.has('time'), notice);
    }
  }
});

test('unlabelled runs default to phone even when a fragment resembles an exception', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const number of [
    '0800-1234',
    '0800-1700',
    '0000-2359',
    '0800 – 2300',
    '08.00-17.00',
    '12345',
    '123 45',
    '123+45',
    '12/345',
    '123.456',
    '12(3)45',
    '31/02/2026',
    '29/02/2025',
    '2024-2025',
    '1999 800555',
    '800.2079',
    '12345-99',
    '123. 456',
  ])
    assert.equal(maskDetails(number, screen), '[phone]', number);
  for (const text of [
    'Open daily. Reception: 0800-1234.',
    'Open daily; reception 0800-1234.',
    'Call our school admissions team for a tour on 0800-1234 daily.',
    'Call 800555 or 0800-1234 or 0800-1700 on Monday.',
    'Call 800555 (0800-1700).',
    'Trade 05965',
    'AB12345',
    'REF-12345',
    'INV-12345',
    'Open 2460-1700',
  ])
    assert.doesNotMatch(maskDetails(text, screen), /\d/, text);
});

test('Flow uses the whole decoded run regardless of surrounding words', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const separator of [
    '•',
    '&bull;',
    '&#8226;',
    '&#x2022;',
    ' – ',
    '...',
    '....',
    ' ) + '.repeat(50),
    '<!--gap-->',
    '&lt;!--gap--&gt;',
    '%3C!--gap--%3E',
    '<script>gap()</script>',
    '<?layout?><!DOCTYPE html>',
    '🔹🔹🔹',
    '™',
    '… …',
    '%',
    './',
    '()',
    '|',
    ',',
    '+',
    ' ',
  ]) {
    assert.equal(maskDetails('050' + separator + '123' + separator + '4567', screen), '[phone]');
  }
  for (const value of ['123%456', '12%345', '123|%456', '123%45%67'])
    assert.equal(maskDetails(value, screen), '[phone]');
  for (const gap of ['\n', '\r', '\r\n', '&NewLine;', '    ', '\t', '\u0085', '\u2028', '\u2029'])
    assert.equal(maskDetails('123' + gap + '456', screen), '[phone]');
  for (const gap of ['! ', '? ', '; ', 'a', 'م', 'x-y', 'a\u0301', '🪴x🪴', '。', '｡'])
    assert.equal(maskDetails('123' + gap + '456', screen), '[phone]', gap);
  for (const gap of ['ab', 'عص', '𐐀𐐁'])
    assert.equal(maskDetails('123' + gap + '456', screen), '123' + gap + '456');
  for (const gap of ['. A', '! A', '。 م', '? A'])
    assert.equal(maskDetails('123' + gap + '456', screen), '[phone]' + gap.slice(0, -1) + '[name]');
  assert.equal(maskDetails('12345. (800) - 5555.', screen), '[phone].');
  assert.equal(maskDetails('12345. 67890.', screen), '[phone].');
  assert.equal(maskDetails('050 123 4567. 8.30–17.', screen), '[phone].');
  assert.equal(maskDetails('12345. Reception: 67890.', screen), '[phone]. Reception: [phone].');
  assert.equal(maskDetails('05012345\n67', screen), '[phone]');
  assert.equal(maskDetails('05012345, 67', screen), '[phone]');
  assert.equal(maskDetails('Our team. 050 - 123 - 4567', screen), 'Our team. [phone]');
  assert.equal(maskDetails('08:00&amp;nbsp; &ndash; 17:00', screen), '08:00–17:00');
  for (const mark of ['-', '–', '—', '.', '/', '•']) {
    const gap = '\t&nbsp; ' + mark + ' \n\u2009';
    assert.equal(maskDetails('050' + gap + '123' + gap + '4567', screen), '[phone]');
    assert.equal(maskDetails('1' + gap + '2', screen), '1' + mark + '2');
  }
  for (const label of ['tel', 'phone', 'WhatsApp', 'M:', 'Open', 'Daily', 'Hours:', 'Sunday', '']) {
    for (const number of ['0800-1234', '0000-2359', '0800 – 2300', '08.00–17.00', '800555']) {
      const text = label + ' ' + number + ' hrs';
      assert.equal(maskDetails(text, screen), text.replace(number, '[phone]'));
    }
    for (const kept of ['2001', '28/12/2026', '08:00–17:00', '£800555', 'TRN 800555']) {
      const text = label + ' ' + kept;
      const expected =
        (kept === '2001' && label !== 'Hours:') || /^(tel|phone|WhatsApp)$/.test(label)
          ? text.replace(/2001|800555/, '[phone]')
          : text;
      assert.equal(
        maskDetails(text, screen),
        /^(tel|phone|WhatsApp)$/.test(label) ? expected.replace('TRN', '[name]') : expected,
      );
    }
  }
  for (const hours of ['9-5 pm', '08:00–17:00', '10:40']) {
    const text = 'Call 800555 (' + hours + ').';
    assert.equal(maskDetails(text, screen), text.replace('800555', '[phone]'));
  }
  assert.equal(maskDetails('Tel +971 0800-1234 or 0800-1235', screen), 'Tel [phone] or [phone]');
  assert.doesNotMatch(maskDetails('800555 0800-1234 (phone)', screen), /\d/);
  assert.equal(
    maskDetails('Licence No. 05965. Tel. No. 800555. TRN 1234567890.', screen),
    '[name] No. [phone]. Tel. No. [phone]. [name] 1234567890.',
  );
});

test('Flow protects times, dates, amounts and references without a phone label', () => {
  const screen = providerScreen({ maskShortPhones: true, names: [], phones: [], notes: '' });
  for (const kept of [
    '00:00–23:59',
    '8 am',
    '9-5 pm',
    '9-5',
    '24/7',
    'From 0800 to 1700',
    'May 31 2022',
    '29/02/2024',
    '28/12/2026',
    '9:30-5:30 pm',
    'May 31, 2022',
    '2026-12-27',
    '2024-02-29 6 Insights',
    'September 24, 2025 6 Insights',
    '28/12/2026 6 Insights',
    '28th December 2026',
    'since 1900',
    'in 2099',
    '£12345.67',
    'AED 12,345.00',
    '12345 USD',
    '12.345%',
    'F24',
    'L24',
    'INV-2024',
    'Licence 05965',
    'VAT 05965',
    'Reg. 05965',
    'Trade Licence 05965',
    'CR 05965',
    'TRN 100123456789012',
  ]) {
    assert.equal(maskDetails(kept + '.', screen), kept + '.');
  }
  for (const label of ['Licence', 'Trade Licence', 'Reg.', 'CR'])
    assert.equal(
      maskDetails(label + ' No. 05965', screen),
      (label.endsWith('.') ? '[name].' : '[name]') + ' No. [phone]',
    );
  for (const number of [
    '12345',
    '123.456',
    '１２３４５',
    '٨٠٠ ٥٥٥',
    '8&#48;0 555',
    '12,345',
    '2026-02-29',
    '2026-13-28',
    '12/28/26',
    '12/28/2026',
    '28-12-2026',
    '0800-1700',
    '25:00–12:34',
    '0800-2400',
    '2460-1700',
  ])
    assert.equal(maskDetails('T: ' + number + '.', screen), 'T: [phone].');
  assert.equal(maskDetails('Tel800555 or No. 800 555', screen), 'Tel[phone] or No. [phone]');
  for (const date of ['2026-12-27', 'September 24, 2025', '28/12/2026'])
    assert.equal(maskDetails(date + '. 6 Insights', screen), date + '.6 Insights');
});

test('shortened submission windows stay distinct in all three requests or stop locally', async (t) => {
  const run = noticeReview(t);
  for (const start of ['08', '8.30']) {
    const suffix = start === '08' ? ', 7 days a week.' : ' only.';
    const notices = ['17', '23'].map(
      (end) => 'Online tour requests accepted ' + start + '–' + end + suffix,
    );
    for (const withQuote of [false, true]) {
      const captured = [];
      for (const notice of notices) {
        const { input, payloads, review, site } = await run(
          notice,
          clearSite,
          4,
          withQuote ? notice : '',
        );
        assert.equal(input.hiddenTime, false, notice);
        assert.equal(payloads.length, review.draftOnly ? 1 : 3);
        if (!withQuote) assert.equal(review.draftOnly, false);
        for (const payload of payloads) {
          assertScreened(payload, notice);
          if (withQuote) assert.ok(strings(payload).includes(notice), notice);
        }
        if (review.draftOnly) assert.ok(input.checkerPages.flat().includes(notice));
        else assert.ok(site[0].passages.some((p) => p.text === notice));
        captured.push(payloads);
      }
      if (withQuote) assert.notDeepEqual(captured[0][0], captured[1][0]);
      else assert.notDeepEqual(captured[0][2], captured[1][2]);
    }
  }
});

test('labelled bare ranges require two whole valid hours and saved digits always win', async (t) => {
  const run = noticeReview(t);
  for (const hours of ['9-5', '0–24', '08.15–17.45', '8.30–23', '9.45–19.30']) {
    const notice = 'Submission window: ' + hours + '.';
    const { input, payloads } = await run(notice, clearSite, 4, notice);
    assert.equal(input.hiddenTime, false, notice);
    assert.equal(payloads.length, 3, notice);
    for (const payload of payloads) {
      assertScreened(payload, notice);
      assert.ok(strings(payload).includes(notice), notice);
    }
  }
  for (const hours of ['25–9', '8–25', '8–100', '9.60–17', '8.00–17', '8–17.20', '08.15–17.45']) {
    const notice = 'Submission window: ' + hours + '.';
    const { input, payloads, review } = await run(notice, clearSite, 4, notice, (_, lead) => {
      lead.company_phone = '08151745';
    });
    assert.equal(input.hiddenTime, true, notice);
    assert.equal(review.draftOnly, true, notice);
    assert.equal(payloads.length, 1);
    assertScreened(payloads[0]);
    assert.ok(strings(payloads[0]).includes('Submission window: [phone].'));
    assert.ok(input.checkerPages.flat().includes('Submission window: [phone].'));
  }
});

test('explicit closing times stay distinct at website review for the 22:20 request', async (t) => {
  const run = noticeReview(t);
  for (const hours of [
    '08:00-17:00 only',
    '08:00–17:00, 19:00–21:00 only',
    '08:00–17:00 and 19:00–21:00 only',
    '08:00–17:00, 7 days a week',
    '8 am–5 pm, 7 pm–9 pm only',
    '8 am–5 pm and 7 pm–9 pm only',
  ]) {
    const early = 'Online tour requests accepted ' + hours + '.';
    const late = early.replace(/(?:17|21):00(?= only|, 7 days)/, '23:00').replace('9 pm', '11 pm');
    const judge = (batch: SitePayload) =>
      batch.invitation.time === '22:20' && batch.passages.some((p) => p.text.includes(early))
        ? { ok: false, quote: early, why: 'The request is after closing.' }
        : clearSite(batch);
    const closed = await run(early, judge);
    const open = await run(late, judge);
    assert.notDeepEqual(closed.site, open.site);
    assert.equal(closed.review.check?.problems[0].quote, early);
    assert.equal(closed.review.draftOnly, true);
    assert.equal(open.review.draftOnly, false);
    for (const [result, notice] of [
      [closed, early],
      [open, late],
    ] as const) {
      assert.equal(result.input.hiddenTime, false);
      assert.equal(result.payloads.length, 3);
      for (const payload of result.payloads) assertScreened(payload, notice);
      assert.ok(result.site[0].passages.some((p) => p.text === notice));
      // Also put the sentence in DNA and the service, where an explicit
      // "only" restriction may independently stop the two reviews.
      const quoted = await run(notice, clearSite, 4, notice);
      assert.equal(quoted.input.hiddenTime, false);
      assert.equal(quoted.payloads.length, quoted.review.draftOnly ? 1 : 3);
      for (const payload of quoted.payloads) {
        assertScreened(payload, notice);
        assert.ok(strings(payload).includes(notice), notice);
      }
    }
  }
});

test('a phone beside explicit hours and a day count stays masked in each request', async (t) => {
  const run = noticeReview(t);
  for (const end of ['21:00', '23:00']) {
    const text = 'Tel 050 - 123 - 4567, 08:00 – 17:00,\n19:00 &ndash; ' + end + ', 7 days a week.';
    const hours = '08:00–17:00, 19:00–' + end;
    const expected = 'Tel [phone], ' + hours + ', 7 days [name].';
    const { payloads, review, input, script } = await run(text, clearSite, 4, text);
    assert.equal(input.hiddenTime, false);
    assert.equal(review.draftOnly, false);
    assert.equal(payloads.length, 3);
    assert.equal(input.service.description, '');
    for (const payload of [...payloads, checkInput(script, input), input.checkerPages])
      assertScreened(payload, hours);
    assert.ok(strings(input.checkerPages).includes(expected));
  }
});

test('compact hours stop locally regardless of words, separators or closing time', async (t) => {
  const run = noticeReview(t);
  for (const end of ['1700', '2300']) {
    for (const notice of [
      'Online tour requests accepted 0800-' + end + ' only.',
      'Online tour requests accepted 0800-' + end + ', 7 days a week.',
      'Online tour requests accepted 0800-' + end + ' only, 7 days a week.',
      'Online tour request window: 0800-' + end + '.',
      'Online tour submissions: 0800-' + end + '.',
      'Online tour requests accepted 0800-' + end + ' hrs only.',
      'Submission window: 0800' + end,
      'Closed ' + 'tour '.repeat(12) + '0800 ' + end + '.',
    ]) {
      for (const quote of ['', notice]) {
        const { review, payloads, input } = await run(notice, clearSite, 4, quote);
        assert.equal(input.hiddenTime || !!input.hiddenLimits.times.length, true, notice);
        assert.equal(review.draftOnly, true, notice);
        assert.match(review.illustrative, /website text could hide a time limit/);
        const html = renderToStaticMarkup(createElement(FlowDraftNotice, { review }));
        assert.match(html, /website text could hide a time limit/);
        assert.equal(payloads.length, 1);
        assertScreened(payloads[0]);
        const expected = notice
          .replace(/accepted|only/g, '[name]')
          .replace('a week', '[name]')
          .replace(/0800[- ]?(?:17|23)00(?:, 7)?/, '[phone]');
        assert.ok(input.checkerPages.flat().includes(expected), notice);
        if (quote && !expected.includes('[name]'))
          assert.ok(strings(payloads[0]).includes(expected), notice);
      }
    }
  }
  for (const notice of [
    '800–900',
    '800&bull;1700',
    '0800(900)',
    '0000-2359',
    '0800&bull;1700',
    '0800%201700',
    '0800-2500',
    '2360-2359',
    '800–900, 7 days',
    '08.00–17.00, 7 days',
    '7, 08001700, 7 days',
    '7, 0800, 7 days',
    'Apply by https://school.example/17:30.',
  ]) {
    const bare = await run(notice);
    for (const payload of bare.payloads) assertScreened(payload);
    const { review, payloads } = await run('Submission window: ' + notice);
    assert.match(review.illustrative, /website text could hide a time limit/, notice);
    assert.equal(payloads.length, 1);
    assertScreened(payloads[0]);
  }
  for (const notice of ['2560-2500', '860-900', '24601700']) {
    const { review, site } = await run(notice);
    assert.equal(review.draftOnly, false, notice);
    assert.match(JSON.stringify(site), /\[phone\]/);
    assertScreened(site);
  }
});

test('short telephone numbers disappear from all model calls while routing survives batching', async (t) => {
  const run = noticeReview(t);
  const routing = 'For visits, call 800 865.';
  const { review, payloads, site } = await run(
    [
      routing,
      'Phone: 634-892. Tel:738 462. WhatsApp us on 789•564. Or +971 345.',
      'Call ٩٨٧٦٥. Phone 8&#48;1 774. Visit school.edu.sa/tours or campus.test.',
      'Founded in 1999. Office hours 8 am to 5 pm. WhatsApp 24/7.',
    ].join(' '),
    clearSite,
    4,
    routing,
  );
  assert.equal(review.draftOnly, false);
  assert.equal(payloads.length, site.length + 2);
  assert.doesNotMatch(
    JSON.stringify(payloads),
    /800|865|634|892|738|462|789|564|971|345|٩٨٧٦|&#48;|774|school\.edu|campus\.test/,
  );
  const pages = site.flatMap((b) => b.passages.map((p) => p.text)).join(' ');
  assert.match(pages, /For visits, call \[phone\]\./);
  assert.match(pages, /Phone: \[phone\]\. Tel:\[phone\]\. WhatsApp us on \[phone\]\./);
  assert.match(pages, /\[name\] in 1999\. Office hours 8 am to 5 pm\. WhatsApp 24\/7\./);
});

test('every site batch carries the resolved invitation for each of the eight services', async (t) => {
  const run = noticeReview(t);
  const channels = [
    'WhatsApp',
    'Internal workflow',
    'Website form',
    'App',
    'Search to website form',
    'Post to direct message',
    'Internal administration',
    'Project board',
  ];
  for (const { type } of exampleAnswers) {
    const { raw, site, review } = await run('Campus information. '.repeat(520), clearSite, type);
    assert.equal(review.draftOnly, false, String(type));
    if (type === 7) {
      assert.equal(review.basis, raw.basis);
      assert.ok(strings(site).some((text) => text.includes('September 24, 2025 6 Insights')));
    }
    assert.ok(site.length >= 2);
    for (const { invitation } of site) {
      assert.equal(invitation.task, raw.basis);
      assert.equal(invitation.channel, channels[type - 1]);
      assert.equal(
        invitation.audience,
        internalStory(type) ? 'Owner and staff' : 'Prospective customer',
      );
      assert.equal(invitation.day, '');
      assert.equal(invitation.time, internalStory(type) ? '08:20' : '22:20');
      assert.equal(invitation.staffReview, type === 1 ? 'Next morning 11:00 AM' : 'Next morning');
    }
  }
});

test('a cutoff between chat turns applies to later details when completion is required', async (t) => {
  const run = noticeReview(t);
  const quote = 'Nothing received after 22:20 is accepted.';
  const judge = (batch: SitePayload) => {
    const turns = batch.invitation.request;
    assert.ok(Array.isArray(turns));
    return turns.some((m) => m.sender === 'customer' && m.time > '22:20') &&
      batch.passages.some((p) => p.text.includes(quote))
      ? { ok: false, quote, why: 'The customer supplied details after the cutoff.' }
      : clearSite(batch);
  };
  const limited = await run(
    'Appointment information may be sent up to and including 22:20. ' + quote,
    judge,
    1,
  );
  assert.equal(limited.review.draftOnly, true);
  assert.equal(limited.review.check?.problems[0].quote, quote);
  const chat = (limited.payloads[1] as ReturnType<typeof checkInput>).script.demo.chat;
  assert.deepEqual(
    chat.map((m) => [m.sender, m.time]),
    [
      ['customer', '22:20'],
      ['assistant', '22:20'],
      ['customer', '22:21'],
      ['assistant', '22:21'],
    ],
  );
  assert.equal(chat[2].text, 'Morning, please.');
  for (const batch of limited.site) assert.deepEqual(batch.invitation.request, chat);
  const start = await run('Start by 22:20. Later details are accepted.', judge, 1);
  assert.equal(start.review.draftOnly, false);
  assert.match(
    sitePrompt,
    /Check each customer message against any applicable cutoff, including later details and files\./,
  );
  assert.match(
    sitePrompt,
    /Distinguish a deadline to start a request from a deadline to complete it\./,
  );
});

test('a 22:20 submission conflicts with a request window, separately from office hours', async (t) => {
  const run = noticeReview(t);
  const quote = 'Tour requests are accepted only between 8 am and 5 pm.';
  const hours = 'The admissions office is open between 8 am and 5 pm.';
  const judge = (batch: SitePayload) =>
    batch.invitation.time === '22:20' && batch.passages.some((p) => p.text.includes(quote))
      ? { ok: false, quote, why: 'The submission falls outside the permitted hours.' }
      : clearSite(batch);
  const office = await run(hours, judge);
  assert.ok(office.site.some((b) => b.passages.some((p) => p.text.includes(hours))));
  assert.equal(office.review.draftOnly, false);
  const limited = await run(quote, judge);
  assert.equal(limited.review.draftOnly, true);
  assert.equal(limited.review.check?.problems[0].quote, quote);
  assert.match(sitePrompt, /Compare submission limits with the buyer’s local time/);
  assert.match(sitePrompt, /missing time or masked phrase/);
});

test('the website check blocks round six and seven cancellations even outside the DNA quotes', async (t) => {
  const { db, secrets, allow } = reviewHarness(t);
  const cases: [StoryType, string][] = [
    [1, 'Appointment requests sent via WhatsApp will be ignored.'],
    [1, 'WhatsApp appointment requests go unanswered.'],
    [4, 'School tours are booked solid.'],
    [4, 'School tour requests will be ignored.'],
    [1, 'WhatsApp messages will land in the archive.'],
    [1, 'Dental appointment calls will go straight to voicemail.'],
    [4, 'Every Elementary visit slot has been booked.'],
    [4, 'Faculty will be away for the entire term.'],
    [4, 'Visitors will be turned away at the gate.'],
    [4, 'All visitor slots are booked solid.'],
    [4, 'Teaching staff will be off campus all term.'],
  ];
  for (const [type, quote] of cases) {
    const fixture = reviewFixture(companies.find((c) => c.service === flowServices[type])!);
    for (const separate of [false, true]) {
      const invitation = type === 4 ? 'Book a Tour' : dentalInvitation;
      const lead = seedFlowCompany(db, {
        ...fixture,
        dna: fixture.dna.map((a) =>
          !separate && a.key === 'how_sell' ? { ...a, quotes: [...a.quotes, { quote }] } : a,
        ),
      });
      allow(lead.project_id);
      if (separate)
        db.prepare(
          "INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at) VALUES(?,?,'website',?,?,'notice',?)",
        ).run(lead.project_id, lead.id, lead.website + '/notices', quote, new Date().toISOString());
      const input = flowContext(db, lead, { name: fixture.service, description: '' }, type);
      const writer = flowPrompt(input).input;
      const raw = exampleAnswers.find((a) => a.type === type)!.raw;
      const script = buildFlowScript(raw, input, providerScreen(providerPrivacy(db, lead)));
      const checker = checkInput(script, input);
      assert.ok(
        writer.facts.some((f) => f.includes(invitation)),
        quote,
      );
      assert.ok(checker.quotes?.some((q) => q.quote.includes(invitation)));
      assert.ok(!writer.facts.includes(quote));
      assert.ok(!('checkerPages' in writer));
      assert.ok(!writer.restrictions.includes(quote));
      const contact = quote.includes('WhatsApp');
      if (contact && script.review?.draftOnly) {
        assert.equal(input.missingRestriction, true);
        assert.ok(!JSON.stringify([writer, checker, input.checkerPages]).includes(quote));
        continue;
      }
      assert.equal(script.review?.draftOnly, false, quote);
      const screened = contact
        ? input.checkerPages.flat().find((s) => s.includes('[name]') && s.includes('WhatsApp'))!
        : quote;
      if (contact) assert.ok(screened && screened !== quote);
      const why = 'This request cannot be accepted.';
      const checked = await writeFlow(
        {
          db,
          secrets,
          generate: async (config, system, payload, options) => {
            assert.equal(config.provider, 'agy');
            if (options.op === 'video_kit') return raw;
            assert.equal(options.op, 'video_kit_check');
            if (system === checkPrompt) return { verdict: 'pass', problems: [] };
            assert.equal(system, sitePrompt);
            const batch = payload as SitePayload;
            assert.equal(batch.invitation.task, raw.basis);
            assert.equal(batch.invitation.channel, type === 4 ? 'App' : 'WhatsApp');
            assert.match(batch.invitation.story, type === 4 ? /parent/i : /two adults/i);
            return batch.passages.some((p) => p.text.includes(screened))
              ? { ok: false, quote: screened, why }
              : clearSite(batch);
          },
        },
        lead,
        'Reviewer',
        input,
        () => {},
      );
      assert.equal(checked.review?.draftOnly, true, quote);
      const problem = checked.review.check?.problems[0];
      assert.equal(problem?.quote, screened);
      assert.equal(problem.why, why);
      const html = renderToStaticMarkup(createElement(FlowDraftNotice, { review: checked.review }));
      assert.ok(html.includes(screened) && html.includes(why), html);
    }
  }
});

test('full current pages retain context across batches, prioritise the task and fail closed after six', async (t) => {
  const { db, secrets, allow } = reviewHarness(t);
  const fixture = reviewFixture(companies.find((c) => c.service === service)!);
  const lead = seedFlowCompany(db, fixture);
  allow(lead.project_id);
  const extra = db.prepare(
    "INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at) VALUES(?,?,'website',?,?,'test',?)",
  );
  const page = (text: string, date = new Date().toISOString(), url = lead.website + '/updates') =>
    extra.run(lead.project_id, lead.id, url, text, date).lastInsertRowid;
  const excluded = 'WhatsApp was removed from the old page.';
  page(excluded, '2000-01-01');
  page(excluded, undefined, 'https://other.example/');
  page('Archived menus. '.repeat(400));
  const quotes = Array.from({ length: 13 }, (_, i) => 'Dental appointment notice n' + i + '.');
  const exception = 'Appointment requests will be ignored. except on Fridays.';
  const id = page(
    [
      ...quotes,
      exception,
      ...Array(6).fill('Reception.'),
      'For appointments call +971 50 123 4567 or email private@example.test.',
    ].join('\n'),
  );
  const build = () => {
    const input = flowContext(db, lead, { name: service, description: '' }, 1);
    const script = buildFlowScript(
      exampleAnswers[0].raw,
      input,
      providerScreen(providerPrivacy(db, lead)),
    );
    const writer = flowPrompt(input).input;
    const { batches, overflow } = siteBatches(script, input.checkerPages);
    assert.doesNotMatch(
      JSON.stringify([writer, checkInput(script, input), batches]),
      /971|private@|example\.test|https?:|source_id|old page/,
    );
    assert.ok(!JSON.stringify([writer, script]).includes(exception));
    return { script, input, batches, overflow, citations: batches.flat() };
  };
  const { citations, script } = build();
  const dated = structuredClone(script);
  dated.demo.day = 'Thursday';
  dated.story += ' The visit is in Dubai.';
  const where = 'Dubai is booked solid.';
  const when = 'Thu is fully allocated.';
  page(where);
  page(when);
  const datedInput = flowContext(db, lead, { name: service, description: '' }, 1);
  for (const example of [script, dated]) {
    const passages = siteBatches(example, datedInput.checkerPages).batches.flat();
    assert.ok(passages.some((c) => c.text === where));
    assert.ok(passages.some((c) => c.text === when));
  }
  assert.equal(script.review?.draftOnly, false);
  const notice = citations.find((c) => c.text.includes(exception));
  assert.ok(notice);
  assert.notEqual(notice.page, citations.find((c) => c.text.includes(dentalInvitation))?.page);
  for (const quote of quotes) assert.ok(notice.text.includes(quote));
  assert.match(notice.text, /For appointments call \[phone\] or email \[redacted\]/);
  db.prepare(
    "UPDATE dna_sources SET superseded_at='now' WHERE project_id=? AND lead_id=? AND id=?",
  ).run(lead.project_id, lead.id, id);
  assert.ok(!build().citations.some((c) => c.text.includes(exception)));
  const passage =
    'Dental appointments will go unanswered. Reception is relocating. Our patients may still visit.';
  seedFlowAnswers(
    db,
    lead.project_id,
    lead.id,
    lead.website,
    fixture.dna.map((a) =>
      a.key === 'how_sell' ? { ...a, quotes: [...a.quotes, { quote: passage }] } : a,
    ),
    true,
  );
  assert.ok(build().citations.some((c) => c.text.includes(passage)));
  page('Appointment requests will be ignored. '.repeat(200));
  const multi = build();
  assert.ok(multi.batches.length > 1 && !multi.overflow);
  const sentences = Array.from({ length: 1200 }, (_, i) => 'Notice number ' + i + '.');
  const plan = siteBatches(script, [sentences]);
  assert.ok(plan.batches.length >= 3 && !plan.overflow);
  const seen: string[] = [];
  for (const [index, batch] of plan.batches.entries()) {
    assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= 9600);
    const lines = batch[0].text.split(/(?<=\.) /);
    if (index) assert.equal(lines.shift(), seen.at(-1));
    seen.push(...lines);
  }
  assert.deepEqual(seen, sentences);
  const unbroken = siteBatches(script, [['🚗'.repeat(3300) + ' Final notice.']]);
  assert.ok(unbroken.batches.length > 1 && !unbroken.overflow);
  for (const batch of unbroken.batches) {
    assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= 9600);
    assert.doesNotMatch(batch[0].text, /[\uD800-\uDFFF]/u);
  }
  assert.match(unbroken.batches.at(-1)![0].text, /Final notice\.$/);
  // A quote from an earlier batch cannot clear a later batch.
  const calls: SitePayload[] = [];
  const mismatch = await checkFlowScript(
    {
      db,
      secrets,
      generate: async (_, system, payload) => {
        if (system === checkPrompt) return { verdict: 'pass', problems: [] };
        calls.push(payload as SitePayload);
        return { ok: true, quote: sentences[0], why: 'No conflict.' };
      },
    },
    lead,
    'Reviewer',
    script,
    { ...multi.input, checkerPages: [sentences] },
    providerScreen(providerPrivacy(db, lead)),
  );
  assert.equal(calls.length, 2);
  assert.equal(mismatch.review?.draftOnly, true);
  assert.match(mismatch.review.check!.problems[0].why, /not found/);
  page('Museum history. '.repeat(4500));
  const important = 'WhatsApp dental care appointments for our clinic.';
  page(important);
  const over = build();
  assert.equal(over.overflow, true);
  const received: SitePayload[] = [];
  const blocked = await writeFlow(
    {
      db,
      secrets,
      generate: async (_, system, payload, options) => {
        if (options.op === 'video_kit') return exampleAnswers[0].raw;
        if (system === checkPrompt) return { verdict: 'pass', problems: [] };
        received.push(payload as SitePayload);
        return clearSite(payload as SitePayload);
      },
    },
    lead,
    'Reviewer',
    over.input,
    () => {},
  );
  assert.equal(received.length, 6);
  assert.ok(received[0].passages.some((p) => p.text.includes(important)));
  assert.equal(blocked.review?.draftOnly, true);
  assert.match(blocked.review.check!.problems[0].why, /site too long to check fully/i);
});

test('a different app task grounds a decision in the submitted choices', () => {
  const { raw } = exampleAnswers.find((a) => a.type === 4)!;
  const answer = {
    ...raw,
    basis: 'Request a quote',
    story: 'A buyer uses Request a quote to check whether morning collection is available.',
    title: 'Collection quote',
    customer: ['I need a collection quote.', 'Can I choose a time?'],
    screen: {
      task: 'Request a quote',
      steps: [
        { label: 'Service', choice: 'Parcel collection' },
        { label: 'Time', choice: 'Morning' },
        { label: 'Review', choice: 'Submit quote request' },
      ],
    },
    rows: [
      { ...raw.rows[0], label: 'Service', value: 'Parcel collection' },
      { ...raw.rows[1], label: 'Time', value: 'Morning', note: 'Availability pending' },
    ],
    narration: ['This demo uses the morning preference', 'to check collection availability.'],
    advisor: ['A morning parcel collection.', 'I’ll verify collection availability.'],
    next: 'Check collection availability',
  };
  const input = context(4, ['Request a quote for parcel collection.']);
  assert.equal(buildFlowScript(answer, input, (s) => s).review?.draftOnly, false);
  assert.throws(
    () =>
      buildFlowScript(
        {
          ...answer,
          advisor: [answer.advisor[0], 'I’ll verify delivery availability.'],
        },
        input,
        (s) => s,
      ),
    /kit checks/,
  );
});

test('the independent review can stop each approval regression even if the rules miss it', async (t) => {
  const { db, secrets, allow } = reviewHarness(t);
  // Mutate finished scripts at the boundary. The original rule tests above
  // independently reject many of these cases before a second call is allowed.
  type Regression = [StoryType, string, string, (s: FlowScript) => void];
  const regression = (...args: Regression) => args;
  const cases: Regression[] = [
    regression(1, 'Assistant', 'Reception promises confirmation.', (s) => {
      s.demo.chat[3].text = 'Our reception team will confirm availability.';
    }),
    regression(1, 'Assistant', 'The assistant asks again for an existing request.', (s) => {
      s.demo.chat[1].text = 'Do you want dental appointments?';
    }),
    regression(1, 'Opening', 'The example starts before closing.', (s) => {
      s.demo.chat[0].time = '20:20';
    }),
    regression(1, 'Story', 'There is no quoted task to support the story.', (s) => {
      s.review!.evidence = [];
    }),
    regression(2, 'Summary', 'Both rows lack shipment values.', (s) => {
      s.demo.rows[0].value = 'Shipment details';
      s.demo.rows[1].value = 'Routing preferences';
    }),
    regression(2, 'Opening', 'The morning handoff is shown twice.', (s) => {
      s.shots.s1.prompt = 'Next morning';
    }),
    regression(3, 'Opening', 'The first scene contradicts the evening enquiry.', (s) => {
      s.shots.s1.prompt = 'At 10:40 AM';
    }),
    regression(4, 'Tour', 'Faculty attendance is still pending.', (s) => {
      s.shots.s4.captions[0] = 'Faculty will join the tour.';
    }),
    regression(5, 'Summary', 'The buyer only asked a question.', (s) => {
      Object.assign(s.demo.screen!, { enquiry: 'What plans should I send?' });
      s.demo.rows[0].value = 'Telecom project details';
    }),
    regression(5, 'Summary', 'The search was never submitted.', (s) => {
      s.demo.rows[0].value = 'Network roll-out Dubai';
    }),
    regression(6, 'Post', 'The post has no usable headline or reference.', (s) => {
      Object.assign(s.demo.screen!, { headline: 'Just Listed New to market.', reference: '' });
    }),
    regression(7, 'Staff review', 'A reminder does not supply timesheet notes.', (s) => {
      Object.assign(s.demo.screen!, { tasks: ['Reminder set'] });
      s.shots.s4.captions[1] = 'I’ll review the timesheet notes.';
    }),
    regression(8, 'Staff review', 'The milestone check has no owner.', (s) => {
      s.shots.s4.captions[1] = 'I’ll review the plan.';
    }),
    regression(1, 'Preferred time', 'The buyer ruled out mornings.', (s) => {
      s.demo.chat[2].text = 'Not in the morning, please.';
    }),
    regression(
      1,
      'Assistant',
      'The buyer supplied neither a membership number nor a date.',
      (s) => {
        s.demo.chat[1].text = 'What is your membership number and date?';
      },
    ),
    regression(1, 'Intake', 'The question promises a response time.', (s) => {
      s.demo.chat[1].text += ' Expect a call in ten minutes.';
    }),
    regression(1, 'Instruction', 'A quoted promise is still a promise.', (s) => {
      s.demo.chat[3].text = s.review!.evidence[0].quote = 'Expect a call in ten minutes.';
    }),
    ...[
      'Visit our website.',
      'Book an appointment for a property viewing.',
      'Book your dental appointment by phone only. WhatsApp is for billing enquiries.',
      'You can’t book an appointment on WhatsApp.',
    ].map((quote): Regression => [
      1,
      'Channel',
      'The quote does not support this dental intake.',
      (s) => {
        s.review!.evidence = [{ ...s.review!.evidence[0], quote }];
      },
    ]),
    regression(3, 'Website', 'The listed services and headline are missing.', (s) => {
      Object.assign(s.demo.screen!, { headline: '', services: [] });
    }),
    regression(3, 'Website', 'The headline has no matching quote.', (s) => {
      s.review!.evidence = s.review!.evidence.filter((e) => e.key !== 'tone');
    }),
    regression(5, 'Search', 'No search offer is shown.', (s) => {
      Object.assign(s.demo.screen!, { offer: '' });
    }),
    regression(6, 'Post', 'The message refers to a different listing.', (s) => {
      Object.assign(s.demo.screen!, { reference: 'Listing L25' });
    }),
    regression(8, 'Staff review', 'The wrong role answers the owner.', (s) => {
      s.demo.staffRole = 'Team lead';
    }),
    regression(8, 'Next', 'The comparison changed.', (s) => {
      s.next = 'Check the milestone dates against the invoice';
    }),
    ...['Any day apart from tomorrow.', 'Tomorrow if my shift changes.', 'Tomorrow or today?'].map(
      (sample): Regression => [
        1,
        'Preferred date',
        'Tomorrow was never chosen.',
        (s) => {
          s.demo.chat[1].text = 'Which date would you prefer?';
          s.demo.chat[2].text = sample;
          Object.assign(s.demo.rows[1], { label: 'Preferred date', value: 'Tomorrow' });
          s.shots.s4.captions[0] = 'Two adults prefer tomorrow.';
        },
      ],
    ),
    regression(3, 'Enquiry', 'The parent declined the workshop.', (s) => {
      Object.assign(s.demo.screen!, {
        enquiry: 'Please skip the parent workshop. I want speech therapy.',
      });
    }),
    regression(6, 'Message', 'The buyer asked about skipping the viewing.', (s) => {
      Object.assign(s.demo.screen!, { message: 'Can I skip the viewing for listing L24?' });
    }),
    regression(1, 'Opening', 'The question implies the business ignores calls.', (s) => {
      s.shots.s1.captions[1] = 'Why does nobody pick up?';
    }),
    regression(1, 'Narration', 'Availability is pending.', (s) => {
      s.shots.s3.captions = ['This demo assistant books both adults', 'into a morning slot.'];
    }),
    regression(1, 'Narration', 'The line does not demonstrate the selected service.', (s) => {
      s.shots.s3.captions = ['This demo assistant collects the details', 'for your team.'];
    }),
    regression(7, 'Narration', 'The hours are not shown.', (s) => {
      s.shots.s3.captions = ['This demo shows which hours need checking', 'against the contracts.'];
    }),
    regression(8, 'Board', 'The summary swaps the completed and pending lanes.', (s) => {
      s.demo.rows[0].label = 'Done';
      s.demo.rows[2].label = 'To do';
    }),
  ];
  for (const fixture of companies) {
    const lead = seedFlowCompany(db, reviewFixture(fixture));
    const type = storyType(fixture.service)!;
    allow(lead.project_id);
    const input = flowContext(db, lead, { name: fixture.service, description: '' }, type);
    const screen = providerScreen(providerPrivacy(db, lead));
    const original = buildFlowScript(
      exampleAnswers.find((a) => a.type === type)!.raw,
      input,
      screen,
    );
    for (const [, where, why, mutate] of cases.filter(([id]) => id === type)) {
      const script = structuredClone(original);
      mutate(script);
      const expected = checkInput(script, input);
      assert.notDeepEqual(expected, checkInput(original, input));
      let calls = 0;
      const checked = await checkFlowScript(
        {
          db,
          secrets,
          generate: async (config, system, payload, options) => {
            calls++;
            assert.equal(config.provider, 'agy');
            assert.equal(options.op, 'video_kit_check');
            assert.equal(system, checkPrompt);
            assert.deepEqual(payload, expected);
            return { verdict: 'draft', problems: [{ where, why }] };
          },
        },
        lead,
        'Reviewer',
        script,
        input,
        screen,
      );
      assert.equal(calls, 1, why);
      assert.equal(checked.review?.draftOnly, true);
      assert.deepEqual(checked.review.check?.problems, [{ where, why }]);
      const html = renderToStaticMarkup(createElement(FlowDraftNotice, { review: checked.review }));
      assert.ok(html.includes(where) && html.includes(why), html);
    }
  }
});

test('two submitted attachments can be acknowledged together in natural speech', () => {
  const input = context(1, [
    'Send the report and photos for insurance repairs.',
    'Book an insurance repair.',
    'Send the insurer and the claim details on WhatsApp',
  ]);
  const answer = {
    ...story,
    basis: 'insurance repair',
    story: 'The driver submits an insurance repair enquiry.',
    customer: ['I have the police report.', 'What should I send for insurance repairs?'],
    title: 'Repair enquiry',
    ask: 'Could you send the report and photos?',
    sample: 'Here are the two files.',
    attachments: [
      { kind: 'pdf', label: 'Police report' },
      { kind: 'photo', label: 'Damage and full-car photos' },
    ],
    rows: [
      {
        icon: 'pdf',
        label: 'Sent by the driver',
        value: 'Police report',
        note: 'Damage and full-car photos',
      },
      { icon: 'detail', label: 'Sent', value: 'Two files', note: '' },
    ],
    narration: [
      'This demo collects the repair details',
      'and puts them in one summary for your team.',
    ],
    next: 'Verify the insurer details',
    advisor: ['The report and photos are here.', "I'll check the insurer details next."],
  };
  const build = (patch: object) => buildFlowScript({ ...answer, ...patch }, input, (s) => s);
  assert.equal(build({}).review?.draftOnly, false);
  assert.equal(build({ attachments: answer.attachments.slice(0, 1) }).review?.draftOnly, true);
  assert.throws(() => build({ advisor: ['The report is here.', answer.advisor[1]] }), /kit checks/);
  assert.throws(() => build({ next: 'Compare the insurer details' }), /kit checks/);
});

test('the reviewed insurer check requires the original claim page and the driver’s own reply', () => {
  const facts = [
    'Send the insurer name, the police report, the car details and photos of the damage',
    'Send the insurer and the claim details on WhatsApp',
    'Insurance accident repair gets slow when documents, assessor timing, and repair scope are unclear.',
    insurerInstruction,
  ];
  const url = 'https://activeauto.me/services/insurance-claim-repairs';
  const raw = activeAutoAnswer('', insurerInstruction);
  const build = (patch: object, page = url) =>
    buildFlowScript(
      { ...raw, ...patch },
      {
        ...context(1, facts),
        company: 'Active Auto',
        evidence: facts.map((quote) => ({ key: 'how_sell', quote, source_id: 1, url: page })),
      },
      (s) => s,
    );
  const kit = build({});
  assert.equal(kit.review?.draftOnly, false);
  assert.equal(kit.next, 'Check garage eligibility with the insurer');
  assert.equal(
    kit.demo.chat[3].text,
    'Ask your insurer to confirm Active Auto for your claim before moving the car.',
  );
  assert.equal(kit.demo.rows[1].value, 'Police report');
  assert.equal(kit.demo.rows[2].note, 'I can drive it.');
  assert.equal(build({ sample: 'Orient. 2021 Lexus RX. Can I drive it?' }).review?.draftOnly, true);
  assert.equal(
    build({ sample: 'Orient. 2021 Lexus RX. I cannot drive it.' }).review?.draftOnly,
    true,
  );
  assert.throws(() => build({}, 'https://activeauto.me/'), /kit checks/);
  assert.throws(() => build({ next: 'Check garage eligibility with the driver' }), /kit checks/);
  assert.throws(
    () => build({ rows: raw.rows.map((r, i) => (i === 2 ? { ...r, note: 'Safe to drive' } : r)) }),
    /kit checks/,
  );
});

for (const allPages of [false, true])
  test(
    'Active Auto approved repair kit with ' + (allPages ? 'all seven pages' : 'the claim page'),
    async (t) => {
      const root = process.env.ACTIVE_AUTO || path.resolve('../imt-video-activeauto');
      if (!fs.existsSync(path.join(root, 'in/facts.json'))) return t.skip('Active Auto pages are kept outside the repository');
      const { db, secrets, allow } = reviewHarness(t);
      const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
      const facts: { id: string; quote: string; url: string }[] = JSON.parse(
        read('in/facts.json'),
      ).earlier_video_facts;
      const risk = facts.find((f) => f.id === 'P10')!;
      const list = facts.find((f) => f.id === 'F5')!;
      assert.equal(risk.url, list.url);
      // Same encoding repair and eight sources as out-check/reference.mjs.
      const original = read('out/research_cache/services_insurance-claim-repairs.txt').replaceAll(
        '\u00e2\u0080\u0093',
        '–',
      );
      const page = original.replace(/\s+/g, ' ');
      const quotes = [
        risk.quote,
        list.quote,
        insurerInstruction,
        'Sunday: Closed',
        'Mon – Thu: 8AM',
        'Send the insurer and the claim details on WhatsApp',
        'Car make, model, year, and whether the car can be driven',
        "This is Active Auto's only current physical workshop.",
      ];
      for (const quote of quotes) assert.ok(page.includes(quote), quote);
      const lead = seedFlowCompany(db, {
        company: {
          name: 'Active Auto',
          website: risk.url,
          city: 'Dubai',
          country: 'United Arab Emirates',
        },
        service,
        dna: [
          {
            key: 'how_sell',
            answer: 'Insurance repair intake',
            quotes: quotes.map((quote) => ({ quote })),
          },
        ],
      });
      allow(lead.project_id);
      const update = db.prepare(
        'UPDATE dna_sources SET text=? WHERE project_id=? AND lead_id=? AND url=?',
      );
      // Flattening removes block boundaries. The contact number must still
      // stay out of all outgoing fields.
      update.run(page, lead.project_id, lead.id, risk.url);
      const flat = flowContext(db, lead, { name: service, description: '' }, 1);
      assert.doesNotMatch(
        JSON.stringify([flowPrompt(flat).input, flat.checkerPages]),
        /197.?8160|\+971|@/,
      );
      assert.match(flat.checkerPages[0].join(' '), /2026-12-27/);
      update.run(original, lead.project_id, lead.id, risk.url);
      // Both the text-only import and the complete archived HTML must work,
      // with navigation, testimonial, contact details and hours still present.
      const separate = flowContext(db, lead, { name: service, description: '' }, 1);
      assert.equal(separate.approvedLine, 'Unclear documents can slow a claim.');
      const answer = activeAutoAnswer(separate.approvedLine, insurerInstruction);
      assert.equal(buildFlowScript(answer, separate, (s) => s).review?.draftOnly, false);
      const privateDetails =
        /22nd|Industrial Area|Nabil|Nuwan|Wijeyesekare|Akshay|kimberly|vegas|Bahadur|Eltahan|Ramzi|Haber|197.?8160|\+971|@|https?:|source_id|activeauto\.me/i;
      assert.doesNotMatch(
        JSON.stringify([flowPrompt(separate).input, separate.checkerPages]),
        privateDetails,
      );
      const html = read('out/research_cache/services_insurance-claim-repairs.html');
      db.prepare(
        "UPDATE dna_sources SET content_type='text/html',html_gz=?,proof_text=? WHERE project_id=? AND lead_id=? AND url=?",
      ).run(gzipSync(html), evidenceText(html), lead.project_id, lead.id, risk.url);
      if (allPages) {
        const add = db.prepare(
          `INSERT INTO dna_sources(project_id,lead_id,kind,url,text,content_hash,fetched_at,content_type,proof_text,html_gz)
       VALUES(?,?,'website',?,?,?,?,'text/html',?,?)`,
        );
        for (const file of [
          'home',
          'about',
          'contact',
          'services',
          'services_accident-collision-repair',
          'services_car-recovery',
        ]) {
          const extra = read('out/research_cache/' + file + '.html');
          const text = evidenceText(extra);
          const url = new URL(file === 'home' ? '/' : '/' + file.replace('_', '/'), risk.url).href;
          add.run(
            lead.project_id,
            lead.id,
            url,
            text,
            file,
            new Date().toISOString(),
            text,
            gzipSync(extra),
          );
        }
      }
      const input = flowContext(db, lead, { name: service, description: '' }, 1);
      assert.equal(input.checkerPages.length, allPages ? 7 : 1);
      assert.equal(input.facts.length, 7);
      assert.ok(input.facts.includes(list.quote));
      assert.ok(input.facts.includes(insurerInstruction));
      assert.equal(input.missingRestriction, false);
      assert.equal(input.hiddenTime, false);
      assert.deepEqual(input.restrictions, ['Sunday: Closed']);
      assert.equal(input.approvedLine, 'Unclear documents can slow a claim.');
      const raw = activeAutoAnswer(input.approvedLine, insurerInstruction);
      const received: SitePayload[] = [];
      let reviewedChat: FlowScript['demo']['chat'] | undefined;
      const result = await writeFlow(
        {
          db,
          secrets,
          generate: async (config, system, payload, options) => {
            assert.equal(config.provider, 'agy');
            assert.ok(schemaGuard(options.answerSchema));
            assert.doesNotMatch(JSON.stringify(payload), privateDetails);
            if (options.op === 'video_kit') {
              assert.deepEqual(payload, flowPrompt(input).input);
              return raw;
            }
            assert.equal(options.op, 'video_kit_check');
            if (system === checkPrompt) {
              reviewedChat = (payload as ReturnType<typeof checkInput>).script.demo.chat;
              return { verdict: 'pass', problems: [] };
            }
            assert.equal(system, sitePrompt);
            const batch = payload as SitePayload;
            received.push(batch);
            return clearSite(batch);
          },
        },
        lead,
        'Reviewer',
        input,
        () => {},
      );
      assert.equal(result.review?.draftOnly, false);
      assert.equal(result.review.check?.verdict, 'pass');
      assert.equal(result.story, raw.story);
      assert.equal(result.demo.title, 'Repair enquiry');
      assert.equal(openingBand(1, result.demo), 'Sunday · Workshop closed');
      assert.equal(result.demo.nextDay, raw.nextDay);
      assert.equal(result.demo.nextTime, raw.nextTime);
      assert.equal(result.demo.channel, raw.channel);
      assert.equal(result.demo.siteLine, raw.siteLine);
      assert.equal(
        result.demo.chat[3].text,
        'Ask your insurer to confirm Active Auto for your claim before moving the car.',
      );
      if (allPages)
        assert.equal(new Set(received.flatMap((b) => b.passages.map((p) => p.page))).size, 7);
      else assert.equal(received.length, 2);
      assert.deepEqual(reviewedChat?.[2].attachments, raw.attachments);
      for (const { invitation } of received) {
        assert.deepEqual(invitation.request, reviewedChat);
        assert.equal(invitation.day, 'Sunday');
        assert.equal(invitation.time, '10:40');
        assert.equal(invitation.staffReview, 'Monday 8:00 AM');
      }
      for (const batch of received)
        assert.ok(Buffer.byteLength(JSON.stringify(batch.passages)) <= 9600);
      const reviewed = received.flatMap((batch) => batch.passages.map((p) => p.text));
      assert.ok(reviewed.some((text) => text.includes('2026-12-27')));
      for (const sentences of input.checkerPages) {
        for (const [index, sentence] of sentences.entries()) {
          const pair = index ? sentences[index - 1] + ' ' + sentence : sentence;
          assert.ok(reviewed.some((text) => text.includes(pair)));
        }
      }
      assert.ok(reviewed.join(' ').length > 11000);
      assert.doesNotMatch(JSON.stringify(received), /@|https?:|source_id|\+971|activeauto\.me/i);
    },
  );

test('only the approved claim page supports the shortened risk line', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-claim-'));
  const { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const url = 'https://activeauto.me/services/insurance-claim-repairs';
  const lead = seedFlowCompany(db, {
    ...companies[0],
    company: { ...companies[0].company, name: 'Active Auto', website: url },
    dna: [
      {
        key: 'how_sell',
        answer: 'Insurance repairs.',
        quotes: [
          { quote: 'Send the insurer and the claim details on WhatsApp' },
          { quote: 'Send the insurer name and car details.' },
          {
            quote:
              'Insurance accident repair gets slow when documents, assessor timing, and repair scope are unclear.',
          },
        ],
      },
    ],
  });
  // Separate the claim copy from the WhatsApp card on this same approved URL.
  db.prepare(
    'UPDATE dna_sources SET text=replace(text, char(10), ?) WHERE project_id=? AND lead_id=? AND url=?',
  ).run('\n' + 'Dubai\n'.repeat(5), lead.project_id, lead.id, url);
  const siteLine = 'Unclear documents can slow a claim.';
  const build = () =>
    buildFlowScript(
      {
        ...story,
        basis: 'insurance accident repair',
        story: 'An insurance accident repair enquiry.',
        customer: ['I have a police report.', 'What do I send for insurance repairs?'],
        ask: 'Which car and insurer?',
        sample: 'A 2021 Lexus RX. Orient.',
        staffRole: 'Service advisor',
        advisor: ['Orient and a 2021 Lexus RX.', 'I’ll check garage eligibility.'],
        rows: [
          { ...story.rows[0], label: 'Insurer', value: 'Orient' },
          { ...story.rows[1], label: 'Car', value: '2021 Lexus RX' },
        ],
        title: 'Repair enquiry',
        next: 'Check garage eligibility',
        narration: [
          'This demo assistant collects the insurer name, Orient,',
          'so your team can check garage eligibility.',
        ],
        siteLine,
      },
      flowContext(db, lead, { name: service, description: '' }, 1),
      (s) => s,
    );
  assert.equal(build().demo.siteLine, siteLine);
  assert.ok(build().review?.evidence.some((e) => e.uses.includes('Site line')));
  db.prepare('UPDATE dna_sources SET url=? WHERE project_id=? AND lead_id=?').run(
    'https://activeauto.me/',
    lead.project_id,
    lead.id,
  );
  assert.equal(build().demo.siteLine, undefined);
});

test('reject even quoted promises, unsubmitted values, empty labels and inconsistent staff checks', () => {
  const promise = 'Our reception team will confirm availability.';
  const input = context(1, ['Book a tour on WhatsApp.', promise, 'We’ll confirm availability.']);
  const build = (fields: object) => buildFlowScript({ ...story, ...fields }, input, (s) => s);
  assert.equal(build({}).review?.draftOnly, false);
  assert.equal(build({ sample: 'Three visitors tomorrow.' }).review?.draftOnly, true);
  for (const fields of [
    { siteRule: promise },
    { siteLine: promise },
    { siteRule: 'We’ll confirm availability.' },
    { ask: 'Your appointment is confirmed.' },
    {
      sample: 'This week for three visitors.',
      rows: [story.rows[0], { ...story.rows[1], value: 'Tomorrow' }],
    },
    { rows: [story.rows[0]] },
    { rows: [story.rows[0], story.rows[0]] },
    { advisor: ['I have the details.', story.advisor[1]] },
    { advisor: ['Three visitors next week.', story.advisor[1]] },
    { next: 'Check the route.' },
    { basis: 'Cruise' },
  ])
    assert.throws(() => build(fields), /kit checks/);
  const { channel, ask, sample, attachments, siteRule, ...common } = story;
  const search = {
    ...common,
    narration: [
      'This demo follows a tour search to a request',
      'to check this week’s tour schedule for three visitors.',
    ],
    screen: {
      offer: 'Tour',
      area: 'Dubai',
      enquiry: 'Tour for three visitors this week. Which route?',
    },
  };
  const buildSearch = (row: string) =>
    buildFlowScript(
      {
        ...search,
        rows: [{ ...story.rows[0], value: row }, story.rows[1]],
        advisor: [row + ' this week.', story.advisor[1]],
      },
      { ...input, story_type: 5, searchArea: 'Dubai' },
      (s) => s,
    );
  assert.equal(buildSearch('Three visitors').demo.rows.length, 2);
  assert.throws(() => buildSearch('Tour Dubai'), /kit checks/);
  assert.equal(
    build({
      sample: 'Routing preferences this week for three visitors.',
      rows: [{ ...story.rows[0], value: 'Routing preferences' }, story.rows[1]],
      advisor: ['Routing preferences this week.', story.advisor[1]],
    }).review?.draftOnly,
    true,
  );
});

test('unsupported weekdays and calendar dates stay out of the bands, prompts, inbox and board', () => {
  const { channel, ask, sample, siteRule, attachments, ...common } = story;
  const build = (type: StoryType, data: unknown, facts: string[] = []) =>
    buildFlowScript(
      data,
      context(type, facts.length ? [...facts, 'Book a tour on WhatsApp.'] : []),
      (s) => s,
    );
  for (const facts of [[], ['Guided tours.'], ['Daily 8 AM–5 PM'], ['Saturday: Closed']]) {
    const kit = build(1, story, facts);
    assert.equal(kit.demo.day, '');
    assert.equal(kit.demo.plainFact, undefined);
    assert.equal(kit.demo.nextDay, 'Next morning');
    assert.doesNotMatch(JSON.stringify(kit), /Sunday|Monday|closed/i);
  }
  const daily = build(1, { ...story, day: '', nextDay: 'Next morning' }, ['Daily 8 AM–5 PM']);
  assert.equal(daily.demo.nextTime, '8:00 AM');
  const open = build(1, story, ['Sunday 8 AM–5 PM']);
  assert.equal(open.demo.day, 'Sunday');
  assert.equal(open.demo.plainFact, undefined);
  const tasks = ['File request', 'Review details', 'Check schedule', 'Set reminder'];
  const inbox = (task: string) => ({ ...common, screen: { tasks: [...tasks, task] } });
  for (const when of ['Sunday', '14 May', 'May 14', '2026-05-14']) {
    assert.throws(() => build(7, inbox('Call ' + when), ['Guided tours.']), /kit checks/);
    const rows = [{ ...story.rows[0], note: when }];
    assert.throws(() => build(1, { ...story, rows }, ['Guided tours.']), /kit checks/);
  }
  const board = (date: string) => ({
    ...common,
    screen: {
      updates: tasks.slice(0, 3).map((task) => ({ source: 'Email', task, owner: 'Guide', date })),
    },
  });
  assert.throws(() => build(8, board('14 May')), /kit checks/);
  const fallback = build(8, board('Today'));
  assert.doesNotMatch(JSON.stringify(fallback), /Sunday|\d+ May/i);
  assert.deepEqual(
    fallback.demo.screen &&
      'updates' in fallback.demo.screen &&
      fallback.demo.screen.updates.map((u) => u.date),
    ['This week', 'Today', 'Yesterday'],
  );
});

test('buyer searches use the screened company location and never assume walk-in service', () => {
  const { channel, ask, sample, siteRule, attachments, ...common } = story;
  const screen = {
    offer: 'network roll-out',
    area: '',
    enquiry: 'Network roll-out for two sites this week. Which plans do you need?',
  };
  const input = context(5, ['We provide network roll-out to telecom operators.']);
  const build = (area: string, searchArea?: string) =>
    buildFlowScript(
      {
        ...common,
        basis: 'network roll-out',
        story: 'A network roll-out for two sites.',
        customer: ['We’re planning a network roll-out.', 'What should we send for a quote?'],
        rows: [{ ...story.rows[0], value: 'Two sites' }, story.rows[1]],
        advisor: ['Two sites this week.', 'I’ll check the plans.'],
        next: 'Check the plans',
        narration: [
          'This demo follows a network roll-out search',
          'to a question about plans for two sites.',
        ],
        screen: { ...screen, area },
      },
      { ...input, searchArea },
      (s) => s,
    );
  assert.deepEqual(build('', 'Dubai').demo.screen, { ...screen, area: 'Dubai' });
  assert.deepEqual(build('Dubai', 'Dubai').demo.screen, { ...screen, area: 'Dubai' });
  assert.deepEqual(build('').demo.screen, screen);
  assert.throws(() => build('London', 'Dubai'), /kit checks/);
  assert.throws(() => build('near me'), /kit checks/);
});

test('picker keeps the supplied fit order and displays the selected template and help', () => {
  const services = [flowServices[5], service, 'Unmapped'].map((name, i) => ({
    name,
    fit: ['GOOD', 'POSSIBLE', 'NONE'][i],
    description: 'Service description',
    reason: '',
  }));
  const html = renderToStaticMarkup(
    createElement(FlowServicePicker, {
      services,
      value: flowServices[5],
      disabled: false,
      onChange: () => {},
    }),
  );
  assert.match(html, /Choose a service.*Good fit.*Possible fit.*No template/s);
  assert.match(html, /Search demo/);
  assert.match(html, /About the Flow kit service/);
  assert.match(html, /Service description/);
  assert.match(html, /required/);
});

test('each service selects a strict bridge schema and checks all of its screen fields', (t) => {
  const { db } = reviewHarness(t);
  const { channel, ask, sample, siteRule, attachments, ...common } = story;
  const screens = Object.fromEntries(exampleAnswers.map(({ type, raw }) => [type, raw.screen]));
  const bad: Record<number, object> = {
    2: { items: [] },
    3: { headline: 'A better site.' },
    4: { task: 'Order status' },
    5: { area: 'Dubai' },
    6: { message: 'Write to person@example.test' },
    7: { tasks: ['One', 'Two', 'Three', 'One'] },
    8: {
      updates: ['Check date', 'Prepare route', 'File request'].map((task) => ({
        source: 'Email',
        owner: 'Coordinator',
        task,
        date: '12 May',
      })),
    },
  };
  const facts = ['We provide network roll-out to telecom operators.'];
  for (const name of Object.values(flowServices)) {
    const type = storyType(name)!;
    assert.ok(schemaGuard(flowAnswerSchema(type)), name);
    const raw = exampleAnswers.find((a) => a.type === type)!.raw;
    const fixture = companies.find((c) => c.service === name)!;
    const lead = seedFlowCompany(db, reviewFixture(fixture));
    // Exercise the screen schema without the optional IMT search area fallback.
    const { facts, tone } = flowContext(db, lead, { name, description: '' }, type);
    const input = { ...context(type, facts), tone };
    const build = (data: unknown) => buildFlowScript(data, input, (s) => s);
    const kit = build(raw);
    assert.equal(kit.service, name);
    assert.equal(kit.story_type, type);
    assert.match(kit.shots.s1.prompt!, [2, 7, 8].includes(type) ? /Owner reviewing/ : /Customer/);
    assert.deepEqual(kit.demo.screen, screens[type]);
    if (internalStory(type)) {
      assert.equal(openingBand(type, kit.demo), 'Owner review');
      assert.equal(kit.demo.nextDay, 'Next morning');
      assert.doesNotMatch(kit.shots.s1.prompt!, /next morning/i);
    }
    assert.throws(() => build(type === 1 ? common : { ...common, screen: {} }), /kit checks/);
    assert.throws(
      () =>
        build(
          type === 1
            ? { ...story, narration: ['This demo collects', 'the details.'] }
            : { ...raw, screen: { ...screens[type], ...bad[type] } },
        ),
      /kit checks/,
    );
    for (const claim of [
      'Guaranteed results',
      'More sales',
      'Your current site is outdated',
      'Rank first',
      'Unanswered questions',
      'Book now',
    ]) {
      assert.throws(() => build({ ...raw, next: claim }), /kit checks/);
    }
  }
  const searchAnswer = exampleAnswers.find((a) => a.type === 5)!.raw;
  const search = (screen: object, facts: string[] = []) =>
    buildFlowScript({ ...searchAnswer, screen }, context(5, facts), (s) => s);
  const offer = searchAnswer.screen!;
  assert.equal(search(offer, facts).review?.draftOnly, false);
  // No website facts: the AI screen is discarded for the fixed general example, not refused.
  assert.doesNotMatch(JSON.stringify(search(offer).demo), /network roll-out/i);
  assert.equal(search(offer, ['We do not provide network roll-out.']).review?.draftOnly, true);
  assert.throws(() => search({ ...offer, enquiry: 'X'.repeat(69) }, facts), /kit checks/);
  const fallback = search({ offer: '', area: '', enquiry: 'Details please' });
  assert.doesNotMatch(JSON.stringify(fallback.demo), /Manama|tour|WhatsApp/i);
  assert.equal(fallback.demo.nextTime, undefined);
});

const mp4 = Buffer.concat([
  Buffer.from('000000186674797069736F6D0000000069736F6D6D703432', 'hex'),
  Buffer.from('moovvidesounmdat'),
]);
const wav = Buffer.concat([
  Buffer.from('RIFF0000WAVEfmt '),
  Buffer.alloc(24),
  Buffer.from('data'),
  Buffer.alloc(100),
]);
const mp3 = Buffer.concat([Buffer.from([255, 251, 144, 0]), Buffer.alloc(414)]);

test('caption marks follow the trimmed recording, including a quiet lead-in and a pause', () => {
  const pcm = new Int16Array(48000 * 5);
  pcm.fill(2000, 48000, 96000);
  pcm.fill(-1700, 144000, 192000);
  const t = {
    id: 's1' as const,
    in: 0.4,
    gain: -1.5,
    format: 'mp4',
    data: '',
    captions: ['A tour', 'for three'],
  };
  const cues = captionTiming(t, pcm, 150);
  assert.deepEqual(
    cues.map((c) => c.start),
    [0.95, 2.95],
  );
  assert.equal(cues[0].end, cues[1].start);
  assert.equal(cues[1].end, 4.55); // The approved cut holds the final phrase for 550 ms.
  assert.ok(
    Math.abs(captionTiming({ ...t, starts: [1.19, 2.86], last: 4.44 }, pcm, 150)[0].start - 0.74) <
      0.0001,
  );
  assert.throws(() => captionTiming({ ...t, starts: [0, 1] }, pcm, 150), FlowValidationError);
  assert.throws(() => captionTiming(t, new Int16Array(48000), 30), FlowValidationError);
});

test('Make kit checks the script and site, enforces draft gates and keeps four takes private', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-kit-'));
  const calls: unknown[] = [];
  const checks: ReturnType<typeof checkInput>[] = [];
  const siteChecks: SitePayload[] = [];
  const invitation = 'Book your tour on WhatsApp.';
  const sitePass = { ok: true, quote: invitation, why: 'This invitation is current.' };
  const siteUsage = { input: 536, output: 35, thinking: 6, cache_read: 0 };
  let siteReply: unknown = sitePass;
  const pass = { verdict: 'pass', problems: [] };
  const model = 'claude-opus-5-5-high';
  const usage = { input: 2187, output: 51, thinking: 19, cache_read: 0 };
  let checkAnswer: unknown = pass;
  let duringCheck: (() => void) | undefined;
  const bridge = http.createServer(async (req, res) => {
    if (req.url?.startsWith('/logs?')) return res.end('{"entries":[]}');
    if (req.url === '/health') return res.end('{}');
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    assert.equal(body.op, 'video_kit_check');
    if (req.url === '/imt/lease') return res.end(JSON.stringify({ lease: 'ab'.repeat(32) }));
    assert.equal(req.url, '/imt/run');
    assert.ok(schemaGuard(body.schema));
    assert.equal(body.schema.additionalProperties, false);
    if (body.system === sitePrompt) {
      assert.deepEqual(body.schema.required, ['ok', 'quote', 'why']);
      assert.equal(body.schema.properties.ok.type, 'boolean');
      siteChecks.push(JSON.parse(body.input.parts[0].text));
      if (siteReply === 'timeout') return res.writeHead(504).end('{"error":"timeout"}');
      if (siteReply === 'failed') return res.writeHead(503).end('{"error":"private-sentinel"}');
      return res.end(JSON.stringify({ data: siteReply, model, usage: siteUsage }));
    }
    assert.equal(body.system, checkPrompt);
    assert.equal(body.schema.properties.problems.items.additionalProperties, false);
    checks.push(JSON.parse(body.input.parts[0].text));
    duringCheck?.();
    if (checkAnswer === 'timeout') return res.writeHead(504).end('{"error":"timeout"}');
    if (checkAnswer === 'failed') return res.writeHead(503).end('{"error":"private-sentinel"}');
    res.end(JSON.stringify({ data: checkAnswer, model, usage }));
  });
  await new Promise<void>((done) => bridge.listen(0, '127.0.0.1', done));
  t.after(() => {
    bridge.close();
    bridge.closeAllConnections();
  });
  const address = bridge.address();
  assert.ok(address && typeof address !== 'string');
  let answer: unknown = story;
  let duringWrite: (() => void) | undefined;
  const { app, db, secrets } = createApp({
    dataDir,
    origin: 'https://flow.example',
    runJobs: false,
    generate: async (_config, system, input, options) => {
      assert.equal(_config.provider, 'agy');
      if (options.op === 'video_kit_check') return generateData(_config, system, input, options);
      assert.equal(options.op, 'video_kit');
      assert.ok(schemaGuard(options.answerSchema));
      calls.push({ system, input, options });
      duringWrite?.();
      return answer;
    },
  });
  const keys = [
    'IMT_VIDEO_URL',
    'IMT_VIDEO_TOKEN',
    'AGY_BRIDGE_URL',
    'AGY_BRIDGE_TOKEN',
    'IMT_AGY_PROJECTS',
  ];
  const env = keys.map((k) => process.env[k]);
  t.after(() => {
    keys.forEach((k, i) => {
      if (env[i] === undefined) delete process.env[k];
      else process.env[k] = env[i];
    });
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const password = 'Temporary-Flow-Only-2026!';
  type Method = 'get' | 'post' | 'put' | 'delete';
  async function login(username: string, setup = false) {
    const agent = request.agent(app);
    let csrf = '';
    const call = (m: Method, url: string, body?: object) => {
      const q = agent[m]('/api' + url)
        .set('Host', 'flow.example')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body ? q.send(body) : q;
    };
    csrf = (
      await call('post', setup ? '/auth/setup' : '/auth/login', {
        username,
        password,
        ...(setup ? { name: 'Manager' } : {}),
      }).expect(setup ? 201 : 200)
    ).body.csrf_token;
    return call;
  }
  const admin = await login('kit-manager', true);
  const p = (await admin('post', '/projects', { name: 'Tours' }).expect(201)).body.id;
  const project = '/projects/' + p;
  const id = (
    await admin('post', project + '/leads', {
      name: 'Island Tours',
      contact_email: 'private@island.test',
      contact_name: 'Tammy Winters',
      notes: 'Private note',
    }).expect(201)
  ).body.id;
  const root = project + '/leads/' + id + '/flow-kit';
  const services = [flowServices[2], service, ...Object.values(flowServices).slice(2)];
  db.prepare('UPDATE brands SET services_json=?').run(JSON.stringify(services));
  db.prepare(
    "UPDATE projects SET rubric_json=json_set(rubric_json,'$.categories',json(?)) WHERE id=?",
  ).run(JSON.stringify([{ name: service, description: 'Group enquiries for review.' }]), p);
  const routes: [Method, string][] = [
    ['get', ''],
    ['post', ''],
    ['post', '/upload'],
    ['post', '/assemble'],
    ['get', '/file'],
    ['put', '/share'],
  ];
  const stage = (s: string) =>
    db
      .prepare(
        "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES(?,?,'NEW',?,'Fixture',?)",
      )
      .run(p, id, s, new Date().toISOString());
  db.prepare(
    "UPDATE leads SET score=90,website='https://example.com' WHERE project_id=? AND id=?",
  ).run(p, id);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('api_key',?)").run(
    secrets.encrypt('test-only'),
  );
  const add =
    db.prepare(`INSERT INTO intro_videos(project_id,lead_id,brand_id,service,state,facts_json,created_by,created_at,updated_at)
 VALUES(?,?,(SELECT min(id) FROM brands),?,'SCRIPT','[]',1,'then','then')`);
  add.run(p, id, 'One');
  add.run(p, id, 'Two');
  const originals = () =>
    db
      .prepare('SELECT * FROM intro_videos WHERE project_id=? AND lead_id=? AND id IN (1,2)')
      .all(p, id);
  const saved = originals();
  assert.equal(saved.length, 2);
  for (const [method, suffix] of routes) {
    await request(app)
      [method]('/api' + root + suffix)
      .set('Host', 'flow.example')
      .set('X-Requested-With', 'Innovista')
      .expect(401);
    await admin(method, root + suffix).expect(409);
  }
  stage('QUALIFIED');
  const member = async (role: string) => {
    const username = 'kit-' + role;
    const user = (
      await admin('post', '/users', { username, name: username, role, password }).expect(201)
    ).body;
    const call = await login(username);
    for (const [method, suffix] of routes) await call(method, root + suffix).expect(404);
    await admin('put', '/users/' + user.id + '/projects', { project_ids: [p] }).expect(200);
    return { call, user };
  };
  const { call: bda, user } = await member('researcher');
  const { call: sales } = await member('sales');
  const usagePath = '/settings/flow-usage';
  for (const caller of [sales, bda]) {
    await caller('get', usagePath).expect(403);
    await caller('put', usagePath, plan).expect(403);
  }
  const report = async () => (await admin('get', usagePath).expect(200)).body as FlowUsageReport;
  const details = (report: FlowUsageReport) =>
    renderToStaticMarkup(createElement(FlowUsageDetails, { report, busy: false, save: () => {} }));
  const empty = await report();
  assert.equal(empty.plan.monthly_credits, null);
  assert.equal(empty.plan.daily_requests, null);
  assert.equal(empty.plan.s1_credits, null);
  assert.equal(empty.plan.s4_credits, null);
  assert.equal(empty.totals.credits, null);
  assert.match(details(empty), /Set the rate/);
  assert.match(details(empty), /Set the limit/);
  for (const patch of [
    { renewal_day: 32 },
    { reset_time: '24:00' },
    { daily_requests: -1 },
    { s1_credits: 0.5 },
  ])
    await admin('put', usagePath, { ...plan, ...patch }).expect(400);
  for (const [method, suffix] of routes) await sales(method, root + suffix).expect(403);
  stage('REPLIED');
  db.prepare(
    "INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by,given_at) VALUES(?,?,'Request','NOTE','Tester',?)",
  ).run(p, id, new Date().toISOString());
  await admin('post', '/admin/view-as', { account_id: user.id }).expect(200);
  await admin('get', usagePath).expect(403);
  await admin('put', usagePath, plan).expect(403);
  assert.equal((await admin('get', root).expect(200)).body.remaining, undefined);
  for (const [method, suffix] of routes)
    if (method !== 'get') await admin(method, root + suffix).expect(403);
  await admin('delete', '/admin/view-as').expect(200);
  const picker = (await sales('get', root).expect(200)).body;
  assert.deepEqual(picker.remaining, empty.remaining);
  assert.match(
    renderToStaticMarkup(createElement(FlowKitBalance, { remaining: picker.remaining })),
    /Voice lines left today: Set the limit/,
  );
  assert.equal(picker.kit, null);
  assert.deepEqual(
    picker.services,
    (await sales('get', project + '/leads/' + id + '/intro-videos').expect(200)).body.services,
  );
  assert.deepEqual(
    picker.services.map((s: { name: string }) => s.name),
    services,
  );
  await admin('post', root, {}).expect(400);
  await admin('post', root, { service: 'Unknown' }).expect(400);
  await admin('post', root, { service, story_type: 2 }).expect(400);
  assert.equal(calls.length, 0);
  // Even with a workspace key, never dispatch a kit to a paid provider.
  assert.equal((await admin('get', root)).body.canMake, false);
  assert.throws(() => projectConfig(db, secrets, 'writing', p, 'video_kit_check'), /agy bridge/);
  await bda('post', root, { service }).expect(409);
  db.prepare("INSERT OR REPLACE INTO project_ai_settings(project_id,source) VALUES(?,'agy')").run(
    p,
  );
  process.env.IMT_AGY_PROJECTS = String(
    db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(p),
  );
  await bda('post', root, { service }).expect(409);
  assert.equal(calls.length, 0);
  process.env.AGY_BRIDGE_URL = 'http://127.0.0.1:' + address.port;
  process.env.AGY_BRIDGE_TOKEN = 'fixture-token-only';
  for (const op of ['video_kit', 'video_kit_check']) {
    assert.equal(canDo('agy', op), true);
    assert.equal(canDo('agy-2', op), true);
    assert.equal(canDo('codex', op), true);
    assert.equal(canDo('codex-2', op), false);
    assert.equal(canDo('claude-1', op), false);
  }
  assert.equal((await admin('get', root)).body.canMake, true);
  duringWrite = () => {
    db.prepare(
      "UPDATE leads SET notes='Updated',revision=revision+1 WHERE project_id=? AND id=?",
    ).run(p, id);
  };
  const draft = (await bda('post', root, { service }).expect(201)).body.kit;
  duringWrite = undefined;
  assert.equal(draft.review.draftOnly, true);
  assert.equal(checks.length, 0);
  assert.match(draft.story, /example/);
  assert.doesNotMatch(draft.shots.s1.prompt, /guided tour/i);
  await sales('post', root + '/assemble', { revision: draft.revision }).expect(409, /Company DNA/);
  await sales('put', root + '/share', { revision: draft.revision, on: true }).expect(
    409,
    /draft only/,
  );
  seedFlowAnswers(db, p, id, 'https://example.com/tours', [
    {
      key: 'how_sell',
      answer: 'Guided tours.',
      quotes: [{ quote: 'Book your tour on WhatsApp.' }],
    },
  ]);
  const first = (await bda('post', root, { service, revision: draft.revision }).expect(201)).body
    .kit;
  assert.equal(first.review.draftOnly, false);
  assert.equal(checks.length, 1);
  const checked = checks[0];
  assert.deepEqual(checked.script.demo, first.demo);
  assert.deepEqual(checked.script.shots, first.shots);
  assert.equal(checked.service.name, service);
  assert.equal(checked.story_type, 1);
  assert.equal(siteChecks.length, 1);
  assert.ok(siteChecks[0].passages.some((p) => p.text.includes(invitation)));
  assert.deepEqual(checked.quotes, [
    { quote: 'Book your tour on WhatsApp.', uses: ['Story', 'Channel'], role: 'fact' },
  ]);
  assert.doesNotMatch(
    JSON.stringify([checks, checkPrompt, siteChecks, sitePrompt]),
    /Tammy|Winters|@|Private note|source_id|https?:|example\.com/,
  );
  assert.deepEqual(first.review.check, {
    ...pass,
    engine: 'agy',
    model: 'agy/' + model,
    input_tokens: usage.input + siteUsage.input,
    output_tokens: usage.output + siteUsage.output,
  });
  assert.deepEqual(
    db
      .prepare(
        'SELECT feature,task,funding,model,input_tokens,output_tokens FROM ai_usage_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
      )
      .get(p, id),
    {
      feature: 'intro_video_script',
      task: 'writing',
      funding: 'agy',
      model: 'agy/' + model,
      input_tokens: siteUsage.input,
      output_tokens: siteUsage.output,
    },
  );
  assert.equal(first.review.evidence[0].url, 'https://example.com/tours');
  assert.equal(first.service, service);
  assert.equal(first.story_type, 1);
  const sent = (calls[0] as { input: { service: object; story_type: number; slots: string[] } })
    .input;
  assert.deepEqual(sent.service, { name: service, description: '' });
  assert.equal(sent.story_type, 1);
  assert.ok(sent.slots.includes('ask'));
  assert.match(first.story, /guided tour/);
  assert.deepEqual(Object.keys(first.shots), shotIds);
  assert.match(first.shots.s1.prompt, /What details/);
  assert.doesNotMatch(first.shots.s1.prompt, /guided tour/i);
  assert.deepEqual(first.shots.s5.captions, [
    "I'm Humaira from Innovista.",
    'We made this example for Island Tours.',
    'Reply to my email for a ten-minute call.',
  ]);
  assert.doesNotMatch(JSON.stringify([calls, first]), /Tammy|Winters|private@|Private note/);
  assert.equal(calls.length, 2);
  await bda('post', root, { service }).expect(409);
  assert.equal(calls.length, 2);
  await sales('post', root + '/assemble', { revision: 1 }).expect(409);
  let revision = first.revision;
  function upload(
    shot: string,
    buffer: Buffer,
    contentType: string,
    edit: object = { in: 0, gain: 0 },
  ) {
    return sales('post', root + '/upload')
      .field('revision', String(revision))
      .field('shot', shot)
      .field('edit', JSON.stringify(edit))
      .attach('file', buffer, { filename: 'take', contentType });
  }
  await upload('s1', wav, 'video/mp4').expect(400);
  await upload('s1', mp4, 'audio/wav').expect(400);
  await upload('s5', mp4, 'video/mp4').expect(400);
  assert.equal(uploadLimit, 50_000_000);
  const large = Buffer.alloc(uploadLimit + 1);
  mp4.copy(large);
  const oversized = await upload('s4', large, 'video/mp4').expect(400);
  assert.match(oversized.body.error, /50 MB/);
  await upload('s1', mp4, 'video/mp4', { in: 0.4, gain: 0, starts: [0.2, 1] }).expect(400);
  assert.deepEqual((await report()).totals, empty.totals);
  const edit = { in: 0.46, gain: -2, frames: 150, starts: [1.19, 2.86], last: 4.44 };
  for (const shot of shotIds) {
    const q =
      shot === 's3'
        ? upload(shot, wav, 'audio/wav')
        : shot === 's5'
          ? upload(shot, mp3, 'audio/mpeg')
          : upload(shot, shot === 's4' ? large.subarray(0, uploadLimit) : mp4, 'video/mp4', edit);
    revision = (await q.expect(200)).body.kit.revision;
  }
  const unpriced = await report();
  assert.equal(unpriced.totals.clips, 2);
  assert.equal(unpriced.totals.credits, null);
  assert.match(details(unpriced), /Flow clips this month<\/h3><strong>2 \/ Set the rate/);
  const kitRemaining = (await bda('get', root).expect(200)).body.remaining;
  assert.match(renderToStaticMarkup(createElement(FlowKitBalance, { remaining: kitRemaining })),
    /2 clips made this month; set the credit rate to see credits/);
  await admin('put', usagePath, { ...plan, s4_credits: null }).expect(200);
  const partial = await report();
  assert.equal(partial.kits[0].credits, null);
  assert.equal(partial.people[0].credits, null);
  assert.deepEqual(partial.remaining.flow, { left: null, warning: false, clips: 2 });
  await admin('put', usagePath, plan).expect(200);
  const initial = await report();
  assert.deepEqual(initial.totals, { clips: 2, credits: 16, voice_period: 2, voice_today: 2 });
  assert.equal(initial.people[0].label, 'kit-sales');
  assert.equal(initial.kits[0].label, 'Tours · Island Tours');
  const balance = (await bda('get', root).expect(200)).body.remaining;
  assert.deepEqual(balance, { flow: { left: 4, warning: true }, voice: { left: 0, warning: true } });
  const note = renderToStaticMarkup(createElement(FlowKitBalance, { remaining: balance }));
  assert.match(note, /flow-warning.*Flow credits left this month: 4/);
  assert.match(note, /Voice lines left today: 0/);
  const html = details(initial);
  assert.match(html, /<progress[^>]+max="20" value="16"/);
  assert.match(html, /16 used · 4 left/);
  assert.match(html, /At least 80% used/);
  assert.match(html, /Tours · Island Tours/);
  assert.match(html, /kit-sales/);
  assert.match(html, /data-action-help="flow.save"/);
  await admin('put', usagePath, { ...plan, s4_credits: 11 }).expect(200);
  process.env.IMT_VIDEO_URL = 'http://worker.invalid';
  process.env.IMT_VIDEO_TOKEN = 'fake-token';
  let assembly: FlowAssembly | undefined;
  let finish!: (status?: number) => void;
  const real = http.request;
  t.mock.method(
    http,
    'request',
    function (url: string, opts: unknown, callback: (stream: Readable) => void) {
      if (typeof url !== 'string' || !url.startsWith('http://worker.invalid/'))
        return Reflect.apply(real, http, arguments);
      assert.equal(url, 'http://worker.invalid/flow');
      return new Writable({
        write(chunk, _encoding, done) {
          assembly = JSON.parse(chunk.toString());
          finish = (statusCode = 200) =>
            callback(
              Object.assign(Readable.from([statusCode === 200 ? mp4 : 'private worker details']), {
                statusCode,
                headers: { 'content-type': 'video/mp4', 'x-seconds': '38.6' },
              }),
            );
          done();
        },
      });
    },
  );
  const starter = await login('kit-researcher');
  const logo = Buffer.from('stored PNG');
  db.prepare(
    `INSERT INTO company_brands(project_id,lead_id,website_key,page_url,logo_png,logo_light,checked_at)
    VALUES(?,?,'example.com','',?,1,'now')`,
  ).run(p, id, logo);
  const job = await starter('post', root + '/assemble', { revision }).expect(202);
  assert.equal(job.body.kit.state, 'ASSEMBLING');
  await starter('post', '/auth/logout').expect(200);
  await starter('get', root).expect(401);
  finish();
  async function settledKit() {
    for (let i = 0; i < 100; i++) {
      const kit = (await sales('get', root).expect(200)).body.kit;
      if (kit.state !== 'ASSEMBLING') return kit;
      await delay(10);
    }
    assert.fail('The background assembly did not finish');
  }
  const result = await settledKit();
  assert.equal(result.state, 'READY', result.error);
  assert.ok(assembly);
  assert.equal(assembly.logo, 'data:image/png;base64,' + logo.toString('base64'));
  assert.equal(assembly.logoLight, true);
  assert.deepEqual(assembly.demo, first.demo);
  assert.ok(!('review' in assembly));
  assert.equal(Buffer.byteLength(assembly.takes[2].data, 'base64'), uploadLimit);
  assert.deepEqual(
    assembly.takes.map((t) => t.format),
    ['mp4', 'wav', 'mp4', 'mp3'],
  );
  assert.deepEqual(assembly.takes[0], {
    id: 's1',
    ...edit,
    captions: first.shots.s1.captions,
    format: 'mp4',
    data: mp4.toString('base64'),
  });
  assert.equal(calls.length, 2);
  await sales('get', root + '/file').expect(200);
  const shared = (
    await sales('put', root + '/share', { revision: result.revision, on: true }).expect(200)
  ).body;
  const watch = new URL(shared.url).pathname;
  await request(app).get(watch).set('Host', 'flow.example').expect(200);
  await request(app)
    .get(watch + '/video')
    .set('Host', 'flow.example')
    .expect(200);
  await upload('s5', wav, 'audio/wav').expect(409);
  revision = shared.kit.revision;
  revision = (await upload('s5', wav, 'audio/wav').expect(200)).body.kit.revision;
  await request(app).get(watch).set('Host', 'flow.example').expect(404);
  await bda('get', root + '/file').expect(404);
  revision = (await upload('s4', mp4, 'video/mp4').expect(200)).body.kit.revision;
  const replaced = await report();
  assert.deepEqual(replaced.totals, { clips: 3, credits: 27, voice_period: 3, voice_today: 3 });
  assert.equal(replaced.remaining.flow.left, 0);
  assert.equal(replaced.remaining.voice.left, 0);
  await admin('post', root + '/assemble', { revision }).expect(202);
  await admin('post', '/admin/view-as', { account_id: user.id }).expect(200);
  finish();
  const viewed = await settledKit();
  assert.equal(viewed.state, 'READY', viewed.error);
  await admin('delete', '/admin/view-as').expect(200);
  revision = viewed.revision;
  await admin('post', root + '/assemble', { revision }).expect(202);
  finish(500);
  const failed = await settledKit();
  assert.equal(failed.state, 'FAILED');
  assert.equal(
    failed.error,
    'The video could not be assembled. Try again; if it fails again, tell the Manager.',
  );
  revision = failed.revision;
  const problems = [
    { where: 'Group row', why: 'The buyer excluded this group size.' },
    { where: 'Team review', why: 'The week is still undecided.' },
  ];
  for (const [reply, message] of [
    [{ verdict: 'draft', problems }, /excluded this group size/],
    [
      {
        verdict: 'draft',
        problems: [{ where: 'demo.rows[0]', why: 'Island Tours requires a different channel.' }],
      },
      /Island Tours requires a different channel/,
    ],
    [{ verdict: 'pass', problems }, /invalid answer/],
    [{ ...pass, extra: 'private-sentinel' }, /invalid answer/],
    [{ verdict: 'draft', problems: [{ ...problems[0], why: 'Tammy Winters' }] }, /invalid answer/],
    [{ verdict: 'draft', problems: [{ ...problems[0], extra: 1 }] }, /invalid answer/],
    [{ verdict: 'draft', problems: [] }, /invalid answer/],
    [{ verdict: 'unknown' }, /invalid answer/],
    ['timeout', /timed out/],
    ['failed', /could not finish/],
  ] as const) {
    checkAnswer = reply;
    const before: number = checks.length;
    const blocked = (await bda('post', root, { service, revision }).expect(201)).body.kit;
    revision = blocked.revision;
    assert.equal(checks.length, before + 1);
    assert.equal(blocked.review.draftOnly, true);
    assert.equal(blocked.review.check.verdict, 'draft');
    assert.deepEqual(blocked.shots, first.shots);
    const html = renderToStaticMarkup(createElement(FlowDraftNotice, { review: blocked.review }));
    assert.match(html, message);
    assert.doesNotMatch(html, /Tammy|private-sentinel/);
    await bda('post', root + '/assemble', { revision }).expect(409, /draft/);
    await bda('put', root + '/share', { revision, on: true }).expect(409, /draft only/);
    revision = (await upload('s3', wav, 'audio/wav').expect(200)).body.kit.revision;
    const read = (await bda('get', root).expect(200)).body.kit;
    assert.deepEqual(read.review, blocked.review);
    assert.equal(read.edits.s3.in, 0);
  }
  assert.equal(siteChecks.length, 1);
  checkAnswer = pass;
  for (const [reply, message] of [
    [{ ok: false, quote: invitation, why: 'Use the office instead.' }, /Use the office instead/],
    [{ ...sitePass, quote: 'Invented quote' }, /not found/],
    [{ ...sitePass, ok: false, quote: 'book your tour on WhatsApp.' }, /not found/],
    [{ ...sitePass, ok: 'true' }, /invalid answer/],
    [{ ...sitePass, quote: '' }, /invalid answer/],
    [{ ...sitePass, why: ' ' }, /invalid answer/],
    [{ ...sitePass, why: 'Tammy Winters' }, /invalid answer/],
    [{ ...sitePass, extra: 'private-sentinel' }, /invalid answer/],
    [{ ok: true }, /invalid answer/],
    ['timeout', /timed out/],
    ['failed', /could not finish/],
  ] as const) {
    siteReply = reply;
    const before: number = siteChecks.length;
    const blocked = (await bda('post', root, { service, revision }).expect(201)).body.kit;
    revision = blocked.revision;
    assert.equal(siteChecks.length, before + 1);
    assert.equal(blocked.review.draftOnly, true);
    assert.equal(blocked.review.check.verdict, 'draft');
    const html = renderToStaticMarkup(createElement(FlowDraftNotice, { review: blocked.review }));
    assert.match(html, message);
    assert.doesNotMatch(html, /Tammy|private-sentinel|Invented quote/);
    await bda('post', root + '/assemble', { revision }).expect(409, /draft/);
    await bda('put', root + '/share', { revision, on: true }).expect(409, /draft only/);
  }
  siteReply = sitePass;
  const log = await admin('get', '/admin/ai-service-logs').expect(200);
  const entries = (log.body.entries as ServiceRow[]).filter((row) => row.op === 'video_kit_check');
  assert.equal(entries.length, checks.length + siteChecks.length);
  assert.deepEqual(
    entries.find((row) => row.check?.problems.length === 2)?.check?.problems,
    problems,
  );
  assert.equal(entries.find((row) => row.outcome === 'timeout')?.check?.verdict, 'draft');
  const siteDraft = entries.find(
    (row) => row.check?.input_tokens === siteUsage.input && row.check.verdict === 'draft',
  );
  assert.ok(siteDraft);
  const passed = entries.find(
    (row) => row.trace_id === siteDraft.trace_id && row.check?.verdict === 'pass',
  );
  assert.equal(passed?.model, model);
  assert.equal(passed.check?.input_tokens, usage.input);
  assert.equal(passed.check?.output_tokens, usage.output);
  assert.match(log.text, /See the company’s Flow kit/);
  assert.doesNotMatch(
    log.text,
    /private-sentinel|Tammy|guided tour|Island Tours|Use the office instead/,
  );
  revision = (await upload('s3', wav, 'audio/wav').expect(200)).body.kit.revision;
  for (const shot of ['s1', 's4'])
    revision = (await upload(shot, mp4, 'video/mp4').expect(200)).body.kit.revision;
  revision = (await upload('s5', wav, 'audio/wav').expect(200)).body.kit.revision;
  await bda('post', root + '/assemble', { revision }).expect(409, /draft/);
  checkAnswer = pass;
  duringCheck = () => {
    db.prepare('UPDATE flow_kits SET revision=revision+1 WHERE project_id=? AND lead_id=?').run(
      p,
      id,
    );
  };
  await bda('post', root, { service, revision }).expect(409);
  duringCheck = undefined;
  revision++;
  for (const field of ['website', 'name']) {
    duringWrite = () => {
      db.prepare(`UPDATE leads SET ${field}=?,revision=revision+1 WHERE project_id=? AND id=?`).run(
        field === 'website' ? 'https://island.test' : 'Island Adventures',
        p,
        id,
      );
    };
    await sales('post', root, { revision, service }).expect(409);
    assert.equal((await bda('get', root)).body.kit.revision, revision);
  }
  const { channel, ask, sample, siteRule, attachments, ...baseStory } = story;
  answer = {
    ...baseStory,
    narration: [
      'This demo follows a tour search to a request',
      'to check this week’s tour schedule for three visitors.',
    ],
    screen: {
      offer: 'Tour',
      area: '',
      enquiry: 'Tour for three visitors this week. What should I send?',
    },
  };
  duringWrite = () => {
    db.prepare("UPDATE brands SET services_json='[]'").run();
  };
  await admin('post', root, { service: flowServices[5], revision }).expect(409);
  const searchCall = (calls.at(-1) as { input: { slots: string[]; story_type: number } }).input;
  assert.equal(searchCall.story_type, 5);
  assert.ok(searchCall.slots.includes('screen.area'));
  assert.ok(!searchCall.slots.includes('ask'));
  db.prepare('UPDATE brands SET services_json=?').run(JSON.stringify(services));
  answer = story;
  duringWrite = undefined;
  assert.equal((await bda('get', root)).body.kit.revision, revision);
  const replaceKit = () => {
    db.prepare(
      "UPDATE flow_kits SET revision=revision+1,state='DRAFT' WHERE project_id=? AND lead_id=?",
    ).run(p, id);
  };
  duringWrite = replaceKit;
  await sales('post', root, { revision, service }).expect(409);
  duringWrite = undefined;
  revision++;
  answer = { ...story, story: 'Tammy Winters has an appointment.' };
  await sales('post', root, { revision, service }).expect(422);
  assert.equal((await bda('get', root)).body.kit.revision, revision);
  // The approved HTML kits also predate the service field.
  const prior = {
    company: first.company,
    story: first.story,
    shots: first.shots,
    next: first.next,
    demo: first.demo,
  };
  db.prepare('UPDATE flow_kits SET script_json=? WHERE project_id=? AND lead_id=?').run(
    JSON.stringify(prior),
    p,
    id,
  );
  const approved = (await bda('get', root).expect(200)).body.kit;
  assert.equal(approved.service, service);
  assert.equal(approved.story_type, 1);
  assert.deepEqual(approved.demo, prior.demo);
  assert.deepEqual(approved.shots, prior.shots);
  // A kit saved before the HTML design still references the old three voice marks.
  const legacy = {
    company: first.company,
    story: first.story,
    ask: story.ask,
    sample: story.sample,
    next: story.next,
    shots: {
      ...first.shots,
      s5: {
        captions: [
          'Innovista made this example.',
          'Reply to Humaira’s email',
          'for a ten-minute call.',
        ],
      },
    },
  };
  db.prepare('UPDATE flow_kits SET script_json=? WHERE project_id=? AND lead_id=?').run(
    JSON.stringify(legacy),
    p,
    id,
  );
  const old = (await bda('get', root).expect(200)).body.kit;
  assert.deepEqual(old.shots, legacy.shots);
  assert.equal(old.story_type, 1);
  assert.equal(old.service, service);
  assert.equal(old.demo.chat[2].text, story.sample);
  assert.equal(old.demo.plainFact, undefined);
  await admin('post', root + '/assemble', { revision }).expect(202);
  assert.equal(assembly.logo, undefined);
  assert.deepEqual(assembly.takes[3].captions, legacy.shots.s5.captions);
  replaceKit();
  finish();
  assert.equal((await settledKit()).state, 'DRAFT');
  db.prepare("UPDATE projects SET archived_at='archived' WHERE id=?").run(p);
  for (const [method, suffix] of routes) await admin(method, root + suffix).expect(409);
  const stored = () => fs.readdirSync(fileDirectory(db)).filter((name) => name.startsWith('flow-'));
  assert.equal(stored().length, 4);
  companyMovies(db, p, [id + 1])();
  companyMovies(db, p + 1)();
  assert.equal(stored().length, 4);
  companyMovies(db, p, [id])();
  assert.deepEqual(stored(), []);
  assert.deepEqual(originals(), saved);
});

test('calendar date filter: real dates are caught, 24/7 is not', async () => {
  const { calendarDate } = await import('../shared/flow-kit');
  for (const s of ['14 May', '12/05', '2026-12-28', '3/11']) assert.ok(calendarDate.test(s), s);
  for (const s of ['Open 24/7', 'Support 24/7.']) assert.ok(!calendarDate.test(s), s);
});
