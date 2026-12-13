export async function refresh({
  instance,
  web,
  sent,
  manager,
  owner,
  sales,
  other,
  project,
  base,
  id,
  go,
  check,
  out,
}) {
  const { db } = instance;
  const leadPath = base + '/leads/' + id;
  // Align simulated ticks to 23:00 Dubai time after the seeded qualification.
  const now = new Date().setUTCHours(19, 0, 0, 0) + 86400000;
  const day = 86400000;
  const qualification = () =>
    db
      .prepare('SELECT score,status,latest_run_id,revision FROM leads WHERE project_id=? AND id=?')
      .get(project.id, id);
  const initial = qualification();
  const handle = async (time) => {
    web.now = time;
    const tick = await instance.dnaRefresh.runDue(time);
    const last = db
      .prepare(
        'SELECT status,trigger,material,requalify_suggested FROM dna_refresh_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
      )
      .get(project.id, id);

    return { ...tick, ...last };
  };
  check(
    'Disabled schedule performs no fetch',
    (await handle(now)).paused === 'disabled' && web.reads === 0,
  );
  await manager.req(
    'PUT',
    '/settings/dna-refresh',
    { dna_refresh_enabled: true },
    200,
    'Manager enables schedule on disposable data',
  );
  check(
    'Dubai afternoon skips scheduled work',
    (await handle(now - 9 * 3600000)).paused === 'outside window' && web.reads === 0,
  );
  const baseRun = await handle(now);
  check(
    'First overnight run stores a baseline',
    baseRun.checked === 1 && baseRun.status === 'BASELINE' && baseRun.trigger === 'SCHEDULE',
  );

  const reads = web.reads;
  check(
    'Weekly interval blocks early reread',
    (await handle(now + 6 * day)).checked === 0 && web.reads === reads,
  );
  web.changed = true;
  const changed = await handle(now + 8 * day);
  check(
    'Material update stored',
    changed.checked === 1 &&
      changed.status === 'CHANGED' &&
      changed.material === 1 &&
      web.calls === 1,
  );
  check(
    'Owner gets a requalification suggestion',
    changed.requalify_suggested === 1 &&
      (await owner.req('GET', leadPath + '/dna/changes')).requalify_suggested,
  );
  check(
    'No automatic qualification run',
    db
      .prepare('SELECT COUNT(*) AS n FROM qualification_runs WHERE project_id=? AND lead_id=?')
      .get(project.id, id).n === 1,
  );
  check(
    'No automatic qualification job',
    db.prepare('SELECT COUNT(*) AS n FROM qualification_jobs WHERE project_id=?').get(project.id)
      .n === 0,
  );
  check(
    'Stage-independent qualification fields untouched',
    JSON.stringify(initial) === JSON.stringify(qualification()),
  );
  for (const [u, allowed] of [
    [owner, true],
    [manager, true],
    [other, false],
    [sales, false],
  ]) {
    const page = await go(u, 'leads/' + id + '/profile', 'Qualification');
    const card = page.locator('[aria-label="What changed"]').first();
    await card
      .getByText(/Shifted focus/i)
      .first()
      .waitFor();
    const canSee = (await card.getByText('Material change detected').count()) === 1;
    check(u.name + ' material change notice permissions', canSee === allowed);
    check(
      u.name + ' requalify action visibility',
      (await card.getByRole('button', { name: 'Requalify' }).count()) === (allowed ? 1 : 0),
    );
    if (u === owner) await card.screenshot({ path: out + '/changes.png' });
  }
  check(
    'Unchanged follow-up does not call model again',
    (await handle(now + 16 * day)).status === 'NO_CHANGE' && web.calls === 1,
  );
  check('No email triggered by schedule', sent.length === 0);
}
