import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, type DB } from '../server/database';
import { installAuditSchema } from '../server/audit-schema';
import {
  AUDIT_RESERVATION_TTL_MS,
  auditsInRange,
  auditUsage,
  auditUsageSummary,
  deleteLeadAudits,
  finishAudit,
  getLeadAuditById,
  getLiveLeadAudit,
  getWeekAuditsSummary,
  isMondayCalendarDay,
  listLeadAudits,
  listWeekAudits,
  parseMondayWeek,
  recordManualAudit,
  releaseAudit,
  reserveAudit,
  validateWeeklyCap,
  voidAudit,
  weekStart,
} from '../server/audits';
import { HttpError } from '../server/validation';
import { parseTimeZone } from '../shared/lead-filters';

interface DisposableFixture {
  dir: string;
  db: DB;
  accountId: number;
  project1Id: number;
  project2Id: number;
  createLead: (projectId: number, name: string) => number;
  createEmailMessage: (projectId: number, leadId: number, subject?: string) => number;
  close: () => void;
}

function createFixture(options?: { createLeadVideosTable?: boolean }): DisposableFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-audits-'));
  const { db } = openDatabase(dir);
  const stamp = '2026-12-01T00:00:00.000Z';

  if (options?.createLeadVideosTable) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS lead_videos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id),
        lead_id INTEGER NOT NULL REFERENCES leads(id),
        url TEXT NOT NULL DEFAULT ''
      );
    `);
  }

  installAuditSchema(db);

  const accountId = Number(
    db
      .prepare(
        `INSERT INTO accounts (username, name, password_hash, role, active, created_at)
         VALUES ('audit-tester', 'Audit Tester', 'hash', 'admin', 1, ?)`,
      )
      .run(stamp).lastInsertRowid,
  );

  const insertProject = db.prepare(
    `INSERT INTO projects (name, description, website, created_at, updated_at)
     VALUES (?, '', '', ?, ?)`,
  );
  const project1Id = Number(insertProject.run('Alpha Project', stamp, stamp).lastInsertRowid);
  const project2Id = Number(insertProject.run('Beta Project', stamp, stamp).lastInsertRowid);

  let leadSeq = 0;
  const insertLead = db.prepare(
    `INSERT INTO leads (project_id, name, name_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const createLead = (projectId: number, name: string) => {
    leadSeq += 1;
    return Number(
      insertLead.run(projectId, name, `company${leadSeq}`, stamp, stamp).lastInsertRowid,
    );
  };

  const insertMessage = db.prepare(
    `INSERT INTO email_messages
       (project_id, lead_id, to_email, subject, body, status, error, created_by, created_at)
     VALUES (?, ?, 'contact@example.com', ?, 'Body', 'SENT', '', 'Audit Tester', ?)`,
  );
  const createEmailMessage = (projectId: number, leadId: number, subject = 'Audit video') =>
    Number(insertMessage.run(projectId, leadId, subject, stamp).lastInsertRowid);

  const close = () => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    dir,
    db,
    accountId,
    project1Id,
    project2Id,
    createLead,
    createEmailMessage,
    close,
  };
}

function assertHttpError(fn: () => unknown, status: number, pattern?: RegExp) {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof HttpError, `Expected HttpError, got ${String(error)}`);
    assert.equal(error.status, status);
    if (pattern) {
      assert.match(error.message, pattern);
    }
    return true;
  });
}

test('weekStart computes Monday boundaries across time zones, year rollovers, leap years and DST', () => {
  // Sunday 2026-12-13 in Asia/Dubai -> week starts Monday 2026-12-07.
  assert.equal(weekStart(Date.parse('2026-12-13T12:00:00.000Z'), 'Asia/Dubai'), '2026-12-07');

  // 2026-12-14 00:30 Dubai time is 2026-12-13 20:30 UTC: Monday in Dubai, Sunday in UTC.
  const dubaiMondayEarly = Date.parse('2026-12-13T20:30:00.000Z');
  assert.equal(weekStart(dubaiMondayEarly, 'Asia/Dubai'), '2026-12-14');
  assert.equal(weekStart(dubaiMondayEarly, 'UTC'), '2026-12-07');

  // Exact midnight boundary in Asia/Dubai (UTC+4).
  assert.equal(weekStart(Date.parse('2026-12-13T19:59:59.999Z'), 'Asia/Dubai'), '2026-12-07');
  assert.equal(weekStart(Date.parse('2026-12-13T20:00:00.000Z'), 'Asia/Dubai'), '2026-12-14');

  // Negative UTC offset: Monday 02:30 UTC is still Sunday 21:30 in America/New_York.
  assert.equal(weekStart(Date.parse('2026-12-14T02:30:00.000Z'), 'America/New_York'), '2026-12-07');
  assert.equal(weekStart(Date.parse('2026-12-14T05:00:00.000Z'), 'America/New_York'), '2026-12-14');

  // Year rollover and leap year rollover.
  assert.equal(weekStart(Date.parse('2026-01-01T10:00:00.000Z'), 'UTC'), '2025-12-29');
  assert.equal(weekStart(Date.parse('2024-03-01T10:00:00.000Z'), 'UTC'), '2024-02-26');

  // DST transition Sundays in America/New_York.
  assert.equal(weekStart(Date.parse('2026-03-08T12:00:00.000Z'), 'America/New_York'), '2026-03-02');
  assert.equal(weekStart(Date.parse('2026-11-01T12:00:00.000Z'), 'America/New_York'), '2026-10-26');

  // ParsedTimeZone offset input works without assuming any default zone.
  const plusFour = parseTimeZone(240);
  assert.ok(plusFour);
  assert.equal(weekStart(dubaiMondayEarly, plusFour), '2026-12-14');

  // Invalid time zones and timestamps throw HttpError 400.
  assertHttpError(() => weekStart(dubaiMondayEarly, ''), 400);
  assertHttpError(() => weekStart(dubaiMondayEarly, 'Mars/Olympus'), 400);
  assertHttpError(() => weekStart(Number.NaN, 'UTC'), 400);
});

test('isMondayCalendarDay and parseMondayWeek validate Monday YYYY-MM-DD values', () => {
  assert.equal(isMondayCalendarDay('2026-12-07'), true);
  assert.equal(isMondayCalendarDay('2026-12-14'), true);
  assert.equal(isMondayCalendarDay('2026-12-09'), false); // Wednesday
  assert.equal(isMondayCalendarDay('2026-12-13'), false); // Sunday
  assert.equal(isMondayCalendarDay('2026-02-30'), false); // Impossible date
  assert.equal(isMondayCalendarDay('not-a-date'), false);

  assert.equal(parseMondayWeek('2026-12-07'), '2026-12-07');
  assertHttpError(() => parseMondayWeek('2026-12-09'), 400, /Monday/i);
  assertHttpError(() => parseMondayWeek('2026-02-30'), 400);
});

test('installAuditSchema is idempotent, avoids rebuilt-table FKs, does not seed settings, and attaches lead_videos FK when present', () => {
  const fixture = createFixture();
  try {
    // Re-installing is a safe no-op.
    installAuditSchema(fixture.db);

    const indexes = (
      fixture.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'lead_audits'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.ok(indexes.includes('one_live_audit_per_lead'));
    assert.ok(indexes.includes('lead_audits_week'));
    assert.ok(indexes.includes('lead_audits_sent_at'));

    const fks = fixture.db.prepare("PRAGMA foreign_key_list('lead_audits')").all() as Array<{
      table: string;
      from: string;
    }>;
    const fkTables = new Set(fks.map((fk) => fk.table));
    for (const forbidden of ['call_logs', 'funnel_enrollments', 'signals', 'signal_queries']) {
      assert.equal(fkTables.has(forbidden), false, `Must never FK to ${forbidden}`);
    }
    assert.equal(fkTables.has('projects'), true);
    assert.equal(fkTables.has('leads'), true);
    assert.equal(fkTables.has('email_messages'), true);
    assert.equal(fkTables.has('accounts'), true);
    assert.equal(fkTables.has('lead_videos'), false);

    // No pending audit settings defaults are written by schema install.
    const seededSettings = fixture.db
      .prepare(
        "SELECT key FROM settings WHERE key IN ('audit_weekly_cap','workspace_time_zone','stage_audit_sent_enabled')",
      )
      .all();
    assert.deepEqual(seededSettings, []);

    assert.deepEqual(fixture.db.pragma('foreign_key_check'), []);
  } finally {
    fixture.close();
  }

  // When lead_videos exists beforehand (Phase 4.2), installAuditSchema adds the FK to lead_videos.
  const withVideos = createFixture({ createLeadVideosTable: true });
  try {
    const fks = withVideos.db.prepare("PRAGMA foreign_key_list('lead_audits')").all() as Array<{
      table: string;
      from: string;
    }>;
    assert.ok(fks.some((fk) => fk.table === 'lead_videos' && fk.from === 'video_id'));
    assert.deepEqual(withVideos.db.pragma('foreign_key_check'), []);
  } finally {
    withVideos.close();
  }
});

test('cap enforcement across projects, Monday rollover, cap=0 switched off, and input validation', () => {
  const fixture = createFixture();
  try {
    const leadA = fixture.createLead(fixture.project1Id, 'Alpha Co');
    const leadB = fixture.createLead(fixture.project2Id, 'Beta Co');
    const leadC = fixture.createLead(fixture.project1Id, 'Gamma Co');

    const sundayMs = Date.parse('2026-12-13T10:00:00.000Z'); // Sunday in Asia/Dubai -> week 2026-12-07
    const nextMondayMs = Date.parse('2026-12-14T10:00:00.000Z'); // Monday in Asia/Dubai -> week 2026-12-14

    // Invalid caps and note lengths fail with 400.
    assertHttpError(() => validateWeeklyCap(-1), 400);
    assertHttpError(() => validateWeeklyCap(101), 400);
    assertHttpError(() => validateWeeklyCap(2.5), 400);
    assertHttpError(
      () =>
        reserveAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: leadA,
          channel: 'MANUAL',
          note: 'x'.repeat(501),
          sentById: fixture.accountId,
          sentBy: 'Audit Tester',
          cap: 2,
          timeZone: 'Asia/Dubai',
          nowMs: sundayMs,
        }),
      400,
    );

    // Cap = 0 switches audits off.
    assertHttpError(
      () =>
        reserveAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: leadA,
          channel: 'VIDEO_EMAIL',
          sentById: fixture.accountId,
          sentBy: 'Audit Tester',
          cap: 0,
          timeZone: 'Asia/Dubai',
          nowMs: sundayMs,
        }),
      409,
      /^Audits are switched off\.$/,
    );
    assertHttpError(
      () =>
        recordManualAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: leadA,
          sentById: fixture.accountId,
          sentBy: 'Audit Tester',
          cap: 0,
          timeZone: 'Asia/Dubai',
          nowMs: sundayMs,
        }),
      409,
      /^Audits are switched off\.$/,
    );

    // Cap = 2 across two different projects: first two succeed, third fails with "2 of 2".
    const first = reserveAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: leadA,
      channel: 'VIDEO_EMAIL',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 2,
      timeZone: 'Asia/Dubai',
      nowMs: sundayMs,
    });
    assert.equal(first.audit.week_start, '2026-12-07');
    assert.equal(first.audit.status, 'RESERVED');
    assert.equal(first.audit.sent_at, null);
    assert.deepEqual(first.usage, { week_start: '2026-12-07', cap: 2, used: 1, remaining: 1 });

    const second = recordManualAudit(fixture.db, {
      projectId: fixture.project2Id,
      leadId: leadB,
      note: 'Reviewed on screen share',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 2,
      timeZone: 'Asia/Dubai',
      nowMs: sundayMs,
    });
    assert.equal(second.created, true);
    assert.equal(second.audit.status, 'SENT');
    assert.deepEqual(second.usage, { week_start: '2026-12-07', cap: 2, used: 2, remaining: 0 });

    assertHttpError(
      () =>
        reserveAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: leadC,
          channel: 'VIDEO_EMAIL',
          sentById: fixture.accountId,
          sentBy: 'Audit Tester',
          cap: 2,
          timeZone: 'Asia/Dubai',
          nowMs: sundayMs,
        }),
      409,
      /2 of 2 audits sent this week\./,
    );

    // Next Monday starts a fresh week at 0 used.
    const nextWeek = weekStart(nextMondayMs, 'Asia/Dubai');
    assert.equal(nextWeek, '2026-12-14');
    assert.equal(auditUsage(fixture.db, nextWeek, nextMondayMs), 0);

    const thirdNextWeek = reserveAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: leadC,
      channel: 'VIDEO_EMAIL',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 2,
      timeZone: 'Asia/Dubai',
      nowMs: nextMondayMs,
    });
    assert.equal(thirdNextWeek.audit.week_start, '2026-12-14');
    assert.deepEqual(thirdNextWeek.usage, {
      week_start: '2026-12-14',
      cap: 2,
      used: 1,
      remaining: 1,
    });
  } finally {
    fixture.close();
  }
});

test('12 simultaneous reservation attempts with cap 10 yield exactly 10 successes and 2 cap refusals', async () => {
  const fixture = createFixture();
  try {
    const nowMs = Date.parse('2026-12-08T09:00:00.000Z');
    const leadIds = Array.from({ length: 12 }, (_, i) =>
      fixture.createLead(i % 2 === 0 ? fixture.project1Id : fixture.project2Id, `Lead ${i + 1}`),
    );

    const results = await Promise.all(
      leadIds.map(async (leadId, i) => {
        const projectId = i % 2 === 0 ? fixture.project1Id : fixture.project2Id;
        try {
          const res = reserveAudit(fixture.db, {
            projectId,
            leadId,
            channel: 'VIDEO_EMAIL',
            sentById: fixture.accountId,
            sentBy: 'Audit Tester',
            cap: 10,
            timeZone: 'UTC',
            nowMs,
          });
          return { ok: true as const, id: res.audit.id };
        } catch (error) {
          assert.ok(error instanceof HttpError);
          assert.equal(error.status, 409);
          assert.match(error.message, /10 of 10/);
          return { ok: false as const, status: error.status };
        }
      }),
    );

    const successes = results.filter((r) => r.ok);
    const refusals = results.filter((r) => !r.ok);
    assert.equal(successes.length, 10);
    assert.equal(refusals.length, 2);
    assert.equal(auditUsage(fixture.db, '2026-12-07', nowMs), 10);
  } finally {
    fixture.close();
  }
});

test('reservation lifecycle: finishAudit links scoped email message without stage mutation; releaseAudit frees slot', () => {
  const fixture = createFixture();
  try {
    const lead1 = fixture.createLead(fixture.project1Id, 'Finishable Co');
    const lead2 = fixture.createLead(fixture.project1Id, 'Released Co');
    const otherProjectLead = fixture.createLead(fixture.project2Id, 'Other Project Co');

    const msg1 = fixture.createEmailMessage(fixture.project1Id, lead1, 'Your AI audit');
    const msgOtherLead = fixture.createEmailMessage(fixture.project1Id, lead2, 'Wrong lead');
    const msgOtherProject = fixture.createEmailMessage(
      fixture.project2Id,
      otherProjectLead,
      'Wrong project',
    );

    const t0 = Date.parse('2026-12-09T10:00:00.000Z');
    const t1 = Date.parse('2026-12-09T10:01:00.000Z');

    const reserved1 = reserveAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead1,
      channel: 'VIDEO_EMAIL',
      videoId: 77,
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 2,
      timeZone: 'UTC',
      nowMs: t0,
    });

    // Cross-lead and cross-project message IDs are refused with 404.
    assertHttpError(
      () =>
        finishAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: lead1,
          auditId: reserved1.audit.id,
          messageId: msgOtherLead,
          nowMs: t1,
        }),
      404,
    );
    assertHttpError(
      () =>
        finishAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: lead1,
          auditId: reserved1.audit.id,
          messageId: msgOtherProject,
          nowMs: t1,
        }),
      404,
    );

    // Cross-project/lead audit lookup is refused with 404.
    assertHttpError(
      () =>
        finishAudit(fixture.db, {
          projectId: fixture.project2Id,
          leadId: lead1,
          auditId: reserved1.audit.id,
          messageId: msg1,
          nowMs: t1,
        }),
      404,
    );

    const finished = finishAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead1,
      auditId: reserved1.audit.id,
      messageId: msg1,
      nowMs: t1,
    });
    assert.equal(finished.status, 'SENT');
    assert.equal(finished.sent_at, new Date(t1).toISOString());
    assert.equal(finished.message_id, msg1);
    assert.equal(finished.video_id, 77);

    // Finishing an already-sent audit fails with 409.
    assertHttpError(
      () =>
        finishAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: lead1,
          auditId: reserved1.audit.id,
          nowMs: t1,
        }),
      409,
    );

    // Offline helper must not write any stage move into lead_status_events.
    const stageEvents = fixture.db
      .prepare('SELECT * FROM lead_status_events WHERE project_id = ? AND lead_id = ?')
      .all(fixture.project1Id, lead1);
    assert.equal(stageEvents.length, 0);

    // releaseAudit never deletes a SENT audit.
    assert.equal(
      releaseAudit(fixture.db, {
        projectId: fixture.project1Id,
        leadId: lead1,
        auditId: reserved1.audit.id,
      }),
      false,
    );
    assert.ok(getLiveLeadAudit(fixture.db, fixture.project1Id, lead1));

    // Reserve for lead2, then simulate a refused send -> releaseAudit frees the slot.
    const reserved2 = reserveAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead2,
      channel: 'VIDEO_EMAIL',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 2,
      timeZone: 'UTC',
      nowMs: t1,
    });
    assert.equal(auditUsage(fixture.db, '2026-12-07', t1), 2);

    // Wrong project/lead cannot release lead2's reservation.
    assert.equal(
      releaseAudit(fixture.db, {
        projectId: fixture.project2Id,
        leadId: lead2,
        auditId: reserved2.audit.id,
      }),
      false,
    );
    assert.equal(auditUsage(fixture.db, '2026-12-07', t1), 2);

    // Correct project/lead releases it and usage returns to 1.
    assert.equal(
      releaseAudit(fixture.db, {
        projectId: fixture.project1Id,
        leadId: lead2,
        auditId: reserved2.audit.id,
      }),
      true,
    );
    assert.equal(auditUsage(fixture.db, '2026-12-07', t1), 1);
    assert.equal(getLiveLeadAudit(fixture.db, fixture.project1Id, lead2), null);
  } finally {
    fixture.close();
  }
});

test('reservations older than 15 minutes stop counting and allow clean retry', () => {
  const fixture = createFixture();
  try {
    const lead1 = fixture.createLead(fixture.project1Id, 'Crashed Send Co');
    const lead2 = fixture.createLead(fixture.project1Id, 'Next Co');

    const t0 = Date.parse('2026-12-10T08:00:00.000Z');
    const first = reserveAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead1,
      channel: 'VIDEO_EMAIL',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 1,
      timeZone: 'UTC',
      nowMs: t0,
    });

    // At 14m 59s, reservation still counts and blocks lead2 (cap 1) and lead1 retry.
    const almostExpired = t0 + AUDIT_RESERVATION_TTL_MS - 1_000;
    assert.equal(auditUsage(fixture.db, '2026-12-07', almostExpired), 1);
    assertHttpError(
      () =>
        reserveAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: lead2,
          channel: 'VIDEO_EMAIL',
          sentById: fixture.accountId,
          sentBy: 'Audit Tester',
          cap: 1,
          timeZone: 'UTC',
          nowMs: almostExpired,
        }),
      409,
      /1 of 1/,
    );

    // At exactly 15m 00s and at 16m 00s, reservation no longer counts.
    const exactExpiry = t0 + AUDIT_RESERVATION_TTL_MS;
    const pastExpiry = t0 + AUDIT_RESERVATION_TTL_MS + 60_000;
    assert.equal(auditUsage(fixture.db, '2026-12-07', exactExpiry), 0);
    assert.equal(auditUsage(fixture.db, '2026-12-07', pastExpiry), 0);

    // Caller-configured TTL override works explicitly.
    assert.equal(auditUsage(fixture.db, '2026-12-07', t0 + 30_000, 60_000), 1);
    assert.equal(auditUsage(fixture.db, '2026-12-07', t0 + 60_000, 60_000), 0);

    // Retrying lead1 after expiry replaces the stale RESERVED row without violating unique index.
    const retried = reserveAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead1,
      channel: 'VIDEO_EMAIL',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 1,
      timeZone: 'UTC',
      nowMs: pastExpiry,
    });
    assert.notEqual(retried.audit.id, first.audit.id);
    assert.equal(auditUsage(fixture.db, '2026-12-07', pastExpiry), 1);

    // Once marked SENT, it stays counted even hours later.
    finishAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead1,
      auditId: retried.audit.id,
      nowMs: pastExpiry + 5_000,
    });
    const hoursLater = pastExpiry + 4 * 60 * 60_000;
    assert.equal(auditUsage(fixture.db, '2026-12-07', hoursLater), 1);
  } finally {
    fixture.close();
  }
});

test('manual audit is idempotent and voidAudit frees slot and allows re-recording via partial unique index', () => {
  const fixture = createFixture();
  try {
    const lead1 = fixture.createLead(fixture.project1Id, 'Manual Co');
    const lead2 = fixture.createLead(fixture.project1Id, 'Second Co');
    const t0 = Date.parse('2026-12-10T12:00:00.000Z');
    const t1 = Date.parse('2026-12-10T12:05:00.000Z');
    const t2 = Date.parse('2026-12-10T12:10:00.000Z');

    // Cap = 1: first manual record creates row.
    const first = recordManualAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead1,
      note: 'Sent PDF teardown',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 1,
      timeZone: 'UTC',
      nowMs: t0,
    });
    assert.equal(first.created, true);
    assert.equal(first.audit.channel, 'MANUAL');
    assert.equal(first.audit.status, 'SENT');
    assert.equal(first.audit.note, 'Sent PDF teardown');

    // Second manual record on the same lead is idempotent even though cap (1 of 1) is full.
    const repeat = recordManualAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead1,
      note: 'Duplicate click',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 1,
      timeZone: 'UTC',
      nowMs: t0 + 10_000,
    });
    assert.equal(repeat.created, false);
    assert.equal(repeat.audit.id, first.audit.id);
    assert.equal(repeat.audit.note, 'Sent PDF teardown');
    assert.equal(listLeadAudits(fixture.db, fixture.project1Id, lead1).length, 1);

    // Meanwhile lead2 is blocked by the cap.
    assertHttpError(
      () =>
        recordManualAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: lead2,
          sentById: fixture.accountId,
          sentBy: 'Audit Tester',
          cap: 1,
          timeZone: 'UTC',
          nowMs: t0 + 20_000,
        }),
      409,
      /1 of 1/,
    );

    // Voiding lead1's audit frees the weekly slot and does not write any stage move.
    const voided = voidAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead1,
      voidedBy: 'Manager QA',
      nowMs: t1,
    });
    assert.equal(voided.id, first.audit.id);
    assert.equal(voided.voided_at, new Date(t1).toISOString());
    assert.equal(voided.voided_by, 'Manager QA');
    assert.equal(auditUsage(fixture.db, '2026-12-07', t1), 0);
    assert.equal(getLiveLeadAudit(fixture.db, fixture.project1Id, lead1), null);

    // Voiding again fails with 409.
    assertHttpError(
      () =>
        voidAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: lead1,
          voidedBy: 'Manager QA',
          nowMs: t1 + 1_000,
        }),
      409,
    );

    // Partial unique index allows a new live audit for the same lead after voiding.
    const recreated = recordManualAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: lead1,
      note: 'Re-sent audit',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 1,
      timeZone: 'UTC',
      nowMs: t2,
    });
    assert.equal(recreated.created, true);
    assert.notEqual(recreated.audit.id, first.audit.id);
    assert.equal(auditUsage(fixture.db, '2026-12-07', t2), 1);
    assert.equal(listLeadAudits(fixture.db, fixture.project1Id, lead1).length, 2);
  } finally {
    fixture.close();
  }
});

test('project-scoped lookups isolate projects while weekly summary keeps workspace-wide counts', () => {
  const fixture = createFixture();
  try {
    const leadP1 = fixture.createLead(fixture.project1Id, 'Project One Co');
    const leadP2 = fixture.createLead(fixture.project2Id, 'Project Two Co');
    const nowMs = Date.parse('2026-12-11T09:00:00.000Z');

    // Cross-project lead lookup fails with 404.
    assertHttpError(
      () =>
        reserveAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: leadP2,
          channel: 'MANUAL',
          sentById: fixture.accountId,
          sentBy: 'Audit Tester',
          cap: 5,
          timeZone: 'UTC',
          nowMs,
        }),
      404,
    );
    assertHttpError(
      () =>
        voidAudit(fixture.db, {
          projectId: fixture.project1Id,
          leadId: leadP2,
          voidedBy: 'Manager',
          nowMs,
        }),
      404,
    );

    const a1 = recordManualAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: leadP1,
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 5,
      timeZone: 'UTC',
      nowMs,
    });
    const a2 = recordManualAudit(fixture.db, {
      projectId: fixture.project2Id,
      leadId: leadP2,
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 5,
      timeZone: 'UTC',
      nowMs: nowMs + 1_000,
    });

    // Scoped single-row getters return null for wrong project.
    assert.equal(getLiveLeadAudit(fixture.db, fixture.project2Id, leadP1), null);
    assert.equal(getLeadAuditById(fixture.db, fixture.project2Id, leadP1, a1.audit.id), null);
    assert.equal(getLeadAuditById(fixture.db, fixture.project1Id, leadP1, a1.audit.id)?.id, a1.audit.id);

    // Weekly summary: workspace-wide used = 2, items scoped only to reachable projectIds.
    const summaryP1Only = getWeekAuditsSummary(fixture.db, {
      weekStart: '2026-12-07',
      cap: 5,
      nowMs: nowMs + 2_000,
      projectIds: [fixture.project1Id],
    });
    assert.equal(summaryP1Only.used, 2);
    assert.equal(summaryP1Only.remaining, 3);
    assert.equal(summaryP1Only.items.length, 1);
    assert.equal(summaryP1Only.items[0].id, a1.audit.id);

    const summaryNone = getWeekAuditsSummary(fixture.db, {
      weekStart: '2026-12-07',
      cap: 5,
      nowMs: nowMs + 2_000,
      projectIds: [],
    });
    assert.equal(summaryNone.used, 2);
    assert.deepEqual(summaryNone.items, []);

    const summaryBoth = listWeekAudits(fixture.db, {
      weekStart: '2026-12-07',
      nowMs: nowMs + 2_000,
      projectIds: [fixture.project1Id, fixture.project2Id],
    });
    assert.deepEqual(
      summaryBoth.map((row) => row.id),
      [a2.audit.id, a1.audit.id],
    );

    // Non-Monday week rejected with 400.
    assertHttpError(
      () =>
        auditUsageSummary(fixture.db, {
          weekStart: '2026-12-09',
          cap: 5,
          nowMs,
        }),
      400,
      /Monday/i,
    );
  } finally {
    fixture.close();
  }
});

test('auditsInRange counts SENT non-voided audits in [fromIso, toIso) and deleteLeadAudits keeps foreign keys clean', () => {
  const fixture = createFixture();
  try {
    const leadP1A = fixture.createLead(fixture.project1Id, 'Range A');
    const leadP1B = fixture.createLead(fixture.project1Id, 'Range B');
    const leadP1C = fixture.createLead(fixture.project1Id, 'Range C');
    const leadP2 = fixture.createLead(fixture.project2Id, 'Range P2');

    const msgP1A = fixture.createEmailMessage(fixture.project1Id, leadP1A);

    const inRangeStart = Date.parse('2026-12-07T00:00:00.000Z');
    const inRangeMid = Date.parse('2026-12-10T10:00:00.000Z');
    const atRangeEnd = Date.parse('2026-12-14T00:00:00.000Z');

    // 1) SENT inside range on project 1 (with message_id linked).
    const rA = reserveAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: leadP1A,
      channel: 'VIDEO_EMAIL',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 10,
      timeZone: 'UTC',
      nowMs: inRangeStart,
    });
    finishAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: leadP1A,
      auditId: rA.audit.id,
      messageId: msgP1A,
      nowMs: inRangeStart,
    });

    // 2) RESERVED only on project 1 (must NOT be counted by auditsInRange).
    reserveAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: leadP1B,
      channel: 'VIDEO_EMAIL',
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 10,
      timeZone: 'UTC',
      nowMs: inRangeMid,
    });

    // 3) SENT then VOIDED on project 1 (must NOT be counted).
    recordManualAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: leadP1C,
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 10,
      timeZone: 'UTC',
      nowMs: inRangeMid,
    });
    voidAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: leadP1C,
      voidedBy: 'Manager',
      nowMs: inRangeMid + 1_000,
    });

    // 4) SENT on project 2 inside range.
    recordManualAudit(fixture.db, {
      projectId: fixture.project2Id,
      leadId: leadP2,
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 10,
      timeZone: 'UTC',
      nowMs: inRangeMid,
    });

    // 5) SENT exactly at toIso boundary on leadP1C (new live row after void): excluded by half-open [from, to).
    recordManualAudit(fixture.db, {
      projectId: fixture.project1Id,
      leadId: leadP1C,
      sentById: fixture.accountId,
      sentBy: 'Audit Tester',
      cap: 10,
      timeZone: 'UTC',
      nowMs: atRangeEnd,
    });

    const fromIso = '2026-12-07T00:00:00.000Z';
    const toIso = '2026-12-14T00:00:00.000Z';
    assert.equal(auditsInRange(fixture.db, fixture.project1Id, fromIso, toIso), 1);
    assert.equal(auditsInRange(fixture.db, fixture.project2Id, fromIso, toIso), 1);
    assert.equal(auditsInRange(fixture.db, null, fromIso, toIso), 2);

    // Deleting leadP1A's audits before email_messages and leads leaves foreign_key_check clean.
    assert.equal(deleteLeadAudits(fixture.db, fixture.project2Id, leadP1A), 0); // wrong project deletes nothing
    assert.equal(deleteLeadAudits(fixture.db, fixture.project1Id, leadP1A), 1);
    fixture.db
      .prepare('DELETE FROM email_messages WHERE project_id = ? AND lead_id = ?')
      .run(fixture.project1Id, leadP1A);
    fixture.db
      .prepare('DELETE FROM leads WHERE project_id = ? AND id = ?')
      .run(fixture.project1Id, leadP1A);
    assert.deepEqual(fixture.db.pragma('foreign_key_check'), []);
  } finally {
    fixture.close();
  }
});
