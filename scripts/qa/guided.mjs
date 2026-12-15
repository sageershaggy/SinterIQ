export async function guided({
  owner,
  manager,
  sales,
  project,
  base,
  id,
  go,
  instance: { db },
  sent,
  check,
  out,
}) {
  const key = [project.id, id];
  db.prepare(
    "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at) VALUES (?,?,'QUALIFIED','ASSIGNED','Tester',?)",
  ).run(...key, new Date().toISOString());
  db.prepare(
    'UPDATE qualification_runs SET result_json=json_patch(result_json,?) WHERE project_id=? AND lead_id=?',
  ).run(
    JSON.stringify({
      score: 85,
      confidence: 90,
      decision: 'QUALIFIED',
      summary: 'Kestrel distributes pumps.',
      criteria: [
        {
          criterion: 'Industrial distributor',
          outcome: 'MATCH',
          evidence: 'Kestrel distributes pumps.',
          source_ids: ['E1'],
        },
      ],
      gaps: ['Confirm who manages the catalog.'],
    }),
    ...key,
  );
  const path = base + '/leads/' + id,
    view = 'leads/' + id + '/qualification/reasoning';
  const read = () => owner.req('GET', path);
  const b = await go(owner, view, 'Your decision');
  const panel = b.locator('.guide-layout');
  const inspect = async (p, tag) => {
    const bar = p.locator('.lead-stage-bar'),
      current = bar.locator('[aria-current=step]');
    await current.waitFor();
    for (const [width, height] of [
      [1886, 847],
      [1509, 678],
      [1366, 768],
      [1024, 768],
      [390, 844],
      [320, 720],
    ]) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(250);
      const stats = await p.evaluate(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect(),
          cur = box('[aria-current=step]'),
          bar = box('.lead-stage-bar');
        return {
          overflow: document.documentElement.scrollWidth > innerWidth,
          active: cur.left >= bar.left && cur.right <= bar.right,
          arrows:
            document.querySelectorAll('.lead-stage-step').length === 7 &&
            getComputedStyle(
              document.querySelector('.lead-stage-step:nth-child(2)'),
            ).clipPath.includes('polygon'),
          last: Math.round(
            document.querySelectorAll('.guide-option')[2].getBoundingClientRect().bottom,
          ),
        };
      });
      check('Current arrow fits at ' + width, stats.active && stats.arrows && !stats.overflow);
      if (width >= 1366) check('All three decisions visible at ' + width, stats.last <= height);
      check('Check is current at ' + width, (await current.innerText()).trim() === 'Check');
      check(
        'Find and Assign completed at ' + width,
        (await bar.locator('.is-done svg').count()) === 2,
      );
      await p.screenshot({ path: out + '/' + tag + width + '.png' });
    }
    await p.setViewportSize({ width: 1440, height: 950 });
    await p.getByRole('button', { name: 'Company details & actions' }).click();
    await p.locator('.lead-header-controls').waitFor();
    await p.getByRole('button', { name: 'Company details & actions' }).click();
    for (const [target, text] of [
      ['evidence', 'Review supporting evidence'],
      ['history', 'Decision history'],
    ]) {
      await p.getByRole('button', { name: text, exact: true }).first().click();
      await p.locator('#lead-section-' + target + '.is-open').waitFor();
    }
    await p.evaluate(() => window.scrollTo(0, 0));
  };
  await inspect(b, 'local');
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: out + '/bda.png' });
  const choice = (p, n) => p.locator('.guide-option').filter({ hasText: n }).click();
  const btn = (p, name) => p.getByRole('button', { name, exact: true });
  await btn(b, 'Prepare qualification').click();
  check(
    'Draft is editable and does not save',
    (await panel.locator('textarea').isEditable()) && (await read()).stage === 'ASSIGNED',
  );
  await choice(b, 'Needs research');
  check('Override requires a note', await btn(b, 'Save research note').isDisabled());
  await panel.locator('textarea').fill('Confirm who manages the catalog.');
  await btn(b, 'Save research note').click();
  await b
    .getByText(/Research requested by/)
    .first()
    .waitFor();
  check(
    'Research queue and outreach lock',
    (await owner.req('GET', base + '/leads?status=RESEARCH_QUEUE')).leads.some(
      (x) => x.id === id,
    ) && (await read()).contact_locked,
  );
  await b.setViewportSize({ width: 390, height: 844 });
  await panel.screenshot({ path: out + '/mobile.png' });
  check('Mobile fits', await b.evaluate(() => document.documentElement.scrollWidth <= 390));
  const s = await go(sales, 'leads/' + id + '/profile', 'Company DNA');
  check('Sales cannot decide', (await s.locator('.guide-option').count()) === 0);
  await sales.req(
    'POST',
    path + '/check-decision',
    { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    403,
    'Sales refused by server',
  );
  await s.screenshot({ path: out + '/sales.png' });
  const m = await go(manager, view, 'Your decision');
  await choice(m, 'Not a fit');
  await btn(m, 'Wrong use case').click();
  check('Reason alone cannot override', await btn(m, 'Mark as not a fit').isDisabled());
  await m.locator('.guide-layout textarea').fill('This team only handles insurance claims.');
  await m.locator('.guide-layout').screenshot({ path: out + '/manager.png' });
  const reply = m.waitForResponse((r) => r.url().endsWith('/check-decision'));
  await btn(m, 'Mark as not a fit').click();
  check('Manager decision saved', (await reply).ok() && (await read()).stage === 'NOT_A_FIT');
  await owner.req('POST', path + '/reopen', { from_stage: 'NOT_A_FIT' }, 403, 'BDA cannot reopen');
  await manager.req('POST', path + '/reopen', { from_stage: 'NOT_A_FIT' }, 200, 'Manager reopens');
  check(
    'Reopening preserves the owner and lock',
    (await read()).stage === 'ASSIGNED' && (await read()).contact_locked,
  );
  await b.goto('about:blank');
  await go(owner, view, 'Your decision');
  await btn(b, 'Prepare qualification').click();
  const submit = b.waitForResponse((r) => r.url().endsWith('/check-decision'));
  await btn(b, 'Mark as qualified').click();
  check(
    'BDA confirms before outreach unlocks',
    (await submit).ok() && (await read()).stage === 'QUALIFIED' && !(await read()).contact_locked,
  );
  check(
    'Research queue clears on qualification',
    !(await owner.req('GET', base + '/leads?status=RESEARCH_QUEUE')).leads.some((x) => x.id === id),
  );
  await manager.req(
    'GET',
    base + '/decision-insights',
    undefined,
    200,
    'Manager can see decisions',
  );
  await owner.req(
    'GET',
    base + '/decision-insights',
    undefined,
    403,
    'BDA cannot see manager report',
  );
  check('No outreach', sent.length === 0);
}
