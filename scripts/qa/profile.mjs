export async function profile({ manager, base, go, web, check, out, sent }) {
  const { id } = await manager.req(
    'POST',
    base + '/leads',
    {
      name: 'Kestrel Distribution',
      website: 'https://kestrel.example.net',
      notes: 'Kestrel distributes industrial valves across regional service centers.',
    },
    201,
  );
  const path = base + '/leads/' + id + '/dna';
  const page = await go(manager, 'leads/' + id + '/profile', 'Company DNA');
  const section = page.locator('.company-dna');
  const notice = section.locator('.dna-website-notice');
  await notice
    .getByText(/reserved example domain/)
    .first()
    .waitFor();
  check('Example address explained before running', await notice.isVisible());
  const run = async (name) => {
    const response = page.waitForResponse(
      (r) => r.url().endsWith(path) && r.request().method() === 'POST',
    );
    await section.getByRole('button', { name, exact: true }).click();
    const result = await response;
    check('DNA check completed', result.ok(), result.status());
    return (await result.json()).run;
  };
  const first = await run('Run the DNA check');
  check(
    'Notes only, no example website request',
    web.reads === 0 && first.evidence_counts.website === 0 && first.evidence_counts.other > 0,
  );
  await section.getByText(/No website pages were used/).waitFor();
  await section.getByText(/questions answered/).waitFor();
  check(
    'DNA appears first',
    await section.evaluate((e) => e.parentElement.firstElementChild === e),
  );
  await page.locator('.toast').waitFor({ state: 'hidden' });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    check(
      'Profile fits ' + width,
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    );
    await section
      .locator('.dna-overview')
      .screenshot({ path: out + '/coverage-' + width + '.png' });
  }
  await section.getByRole('button', { name: 'Edit website' }).click();
  await page.locator('input[name=website]').fill('https://kestrel.example/');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await section.getByText(/Check the website address/).waitFor();
  const second = await run('Run again');
  check('Rerun includes site evidence', web.reads > 0 && second.evidence_counts.website > 0);
  await section.getByText(/1 website page/).waitFor();
  await notice.waitFor({ state: 'detached' });
  check('New analysis clears the warning', (await notice.count()) === 0);
  await section.getByRole('button', { name: 'See sources' }).click();
  await page.getByRole('heading', { name: 'Company DNA sources' }).waitFor();
  await page.keyboard.press('Escape');
  await section.getByRole('button', { name: 'Go to qualification' }).click();
  await page.waitForFunction(() => {
    const rect = document.querySelector('.company-dna')?.nextElementSibling?.getBoundingClientRect();
    return rect && rect.top >= -2 && rect.top < innerHeight / 2;
  });
  check('Qualification jump reaches the check panel', true);
  check('No messages sent', sent.length === 0);
}
