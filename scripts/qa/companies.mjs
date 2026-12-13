export async function companies({
  manager,
  owner,
  sales,
  project,
  base,
  go,
  check,
  instance,
  out,
  id,
}) {
  const name = 'Disposable Company';
  const lead = await manager.req('POST', base + '/leads', { name }, 201);
  const page = await go(manager, 'leads', 'Find the right fit.');
  const button = (name, context = page) => context.getByRole('button', { name, exact: true });
  const grid = page.locator('.company-grid');
  const bar = page.locator('.selection-bar');
  const select = page.getByLabel('Select ' + name, { exact: true });
  const modal = page.getByRole('dialog');
  const exists = () =>
    !!instance.db
      .prepare('SELECT id FROM leads WHERE project_id=? AND id=?')
      .get(project.id, lead.id);
  await page.setViewportSize({ width: 1280, height: 800 });
  await select.check();
  await button('Delete selected').waitFor();
  for (const width of [1440, 1280, 1024, 901, 900, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await bar.scrollIntoViewIfNeeded();
    const stats = await bar.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return (
        [...e.querySelectorAll('button')]
          .filter((b) => b.offsetWidth)
          .every((b) => {
            const box = b.getBoundingClientRect();
            return (
              box.left >= r.left - 1 &&
              box.right <= r.right + 1 &&
              box.right <= innerWidth + 1 &&
              box.left >= -1 &&
              b.scrollWidth <= b.clientWidth + 2
            );
          }) && document.documentElement.scrollWidth <= innerWidth + 1
      );
    });
    check('Selected controls fit at ' + width, stats);
    for (const end of [false, true]) {
      const pinned = await grid.evaluate((e, end) => {
        e.scrollLeft = end ? e.scrollWidth : 0;
        const b = e
          .querySelector('tbody .company-quick-actions button.danger')
          .getBoundingClientRect();
        const r = e.getBoundingClientRect();
        return b.x >= r.x && b.right <= r.right + 1 && b.right <= innerWidth && b.width >= 24;
      }, end);
      check('Delete stays visible at ' + width + ' ' + (end ? 'end' : 'start'), pinned);
    }
    await grid.evaluate((e) => (e.scrollLeft = 0));
    if ([390, 1024, 1280].includes(width))
      await page.screenshot({ path: out + '/selected-' + width + '.png' });
  }
  await button('Delete selected').click();
  check('Confirmation names the selected company', (await modal.innerText()).includes(name));
  await button('Cancel', modal).click();
  check('Cancel keeps company', exists());
  await page.setViewportSize({ width: 1100, height: 800 });
  await button('Collapse navigation').click();
  check(
    'Desktop gets full width',
    await page.locator('.main-shell').evaluate((e) => e.getBoundingClientRect().x === 0),
  );
  await page.reload();
  await button('Expand navigation').waitFor();
  check('Preference survives refresh', await page.locator('.sidebar').isHidden());
  await page.setViewportSize({ width: 390, height: 850 });
  await button('Open navigation').click();
  await page.locator('.sidebar.sidebar-open').waitFor();
  check('Mobile drawer independent', await page.locator('.sidebar').isVisible());
  await button('Close navigation').click({ position: { x: 365, y: 300 } });
  await page.setViewportSize({ width: 1100, height: 800 });
  await button('Expand navigation').click();
  check('Desktop opens again', await page.locator('.sidebar').isVisible());
  await button('Delete ' + name).click();
  await button('Cancel', modal).click();
  await button('Open company page for ' + name).click();
  await button('Delete company').click();
  await button('Delete company', modal).click();
  await page.waitForURL('**/#projects/' + project.id + '/leads');
  check(
    'Only the disposable company deleted',
    !exists() &&
      !!instance.db.prepare('SELECT id FROM leads WHERE project_id=? AND id=?').get(project.id, id),
  );
  const samples = ['Sample Elm', 'Sample Fir'];
  for (const company of samples) await manager.req('POST', base + '/leads', { name: company }, 201);
  await page.reload();
  for (const company of samples)
    await page.getByLabel('Select ' + company, { exact: true }).check();
  await button('Delete selected').click();
  const names = await modal.locator('li').allTextContents();
  check(
    'Confirmation lists only selected companies',
    names.length === 2 && samples.every((company) => names.includes(company)),
  );
  await button('Delete companies', modal).click();
  await modal.waitFor({ state: 'hidden' });
  check(
    'Batch deletes just the selected companies',
    instance.db.prepare('SELECT COUNT(*) FROM leads WHERE project_id=?').pluck().get(project.id) ===
      1,
  );
  check('References intact', instance.db.pragma('foreign_key_check').length === 0);
  for (const user of [sales, owner]) {
    const profile = await go(user, 'leads/' + id + '/profile', 'Company DNA');
    check(
      user.name + ' deletion permission',
      (await button('Delete company', profile).count()) === (user === sales ? 0 : 1),
    );
  }
}
