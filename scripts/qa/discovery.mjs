export async function discovery({ manager, base, go, project, instance, web, check, out }) {
  const services = [
    'Web Design & Development',
    'Solution Engineering & UI/UX',
    'Digital Marketing & SEO',
    'AI Workflow Automation & Integration',
    'AI Agents & Custom AI Workflows',
    'Project Management',
  ];
  web.searches = [];
  let plans = 0;
  web.plan = (slots, opts) => {
    plans++;
    opts?.onUsage?.({ input_tokens: 400, output_tokens: 50 });
    return {
      queries: slots.map(({ id }) => ({
        id,
        industry: 'Wholesale distributors',
        phrase: 'credit application',
        terms: 'email completed form',
        reason: 'Check for manual approvals.',
      })),
    };
  };
  instance.db
    .prepare(
      "UPDATE training_versions SET snapshot_json=json_set(snapshot_json,'$.rubric.categories',json(?)) WHERE project_id=? AND version=1",
    )
    .run(JSON.stringify(services.map((name) => ({ name, description: '' }))), project.id);
  await manager.req('PUT', '/settings/tavily', { api_key: 'tvly-test-key-123456789' });
  const page = await go(manager, 'leads', 'Add companies');
  await page.getByRole('button', { name: 'Add companies' }).click();
  await page.getByRole('menuitem', { name: /Find online/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Published training v1').waitFor();
  const picker = dialog.locator('.discovery-picker summary');
  const search = dialog.getByRole('button', { name: 'Search companies' });
  await picker.click();
  check(
    'Published categories plus Other',
    (await dialog.locator('.discovery-options label').allTextContents()).length === 7,
  );
  await dialog.locator('.discovery-picker').screenshot({ path: out + '/dropdown.png' });
  check(
    'All service choices visible together on desktop',
    await dialog
      .locator('.discovery-options')
      .evaluate((e) => e.scrollHeight <= e.clientHeight + 1),
  );
  await dialog.getByLabel(services[3]).check();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  const locations = dialog.getByLabel(/Location\(s\)/);
  await locations.fill('Dubai');
  await dialog.getByRole('button', { name: 'Create templates & preview' }).click();
  const preview = dialog.locator('.discovery-suggestion code').first();
  await preview.waitFor();
  check(
    'Generate templates once without running a search',
    plans === 1 && web.searches.length === 0 && (await preview.innerText()).includes('Dubai'),
  );
  await locations.fill('Sharjah');
  await dialog.getByRole('button', { name: 'Preview searches' }).click();
  await preview.waitFor();
  check(
    'New location reuses templates without another AI or search charge',
    plans === 1 && web.searches.length === 0 && (await preview.innerText()).includes('Sharjah'),
  );
  await dialog.screenshot({ path: out + '/reused-templates.png' });
  await picker.click();
  await dialog.getByLabel(services[4]).check();
  await dialog.getByLabel('Other', { exact: true }).check();
  await dialog.getByLabel(/Other service or buyer/).fill('seeking ERP support');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await dialog.getByLabel(/Location\(s\)/).fill('Dubai; Sharjah; Dubai');
  check(
    'AI templates require a preview before search',
    await dialog.getByRole('button', { name: 'Preview searches' }).isEnabled() &&
      (await search.count()) === 0,
  );
  // Exercise the deterministic plan without spending AI credits.
  await dialog.getByLabel(/Use AI search templates/).uncheck();
  await dialog.getByLabel(/AI buyer screening/).uncheck();
  check('Search with optional niche empty', await search.isEnabled());
  await dialog.getByLabel(/Business type/).fill('freight forwarders');
  const plan = dialog.locator('.discovery-plan');
  await plan.getByText('2 search credits', { exact: true }).waitFor();
  const queries = await plan.locator('div').allTextContents();
  check(
    'Combined buyer signals and custom requirement',
    queries.length === 2 &&
      queries[0].includes('bill of lading') &&
      queries[0].includes('high volume of enquiries') &&
      queries[0].includes('seeking ERP support') &&
      queries[0].includes('freight forwarders'),
  );
  check('No search before user confirms', web.searches.length === 0);
  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: 950 });
    check(
      'No horizontal overflow at ' + width,
      await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
    );
    await page.screenshot({ path: out + '/services-' + width + '.png' });
  }
  await dialog.getByLabel(/Run free website health/).uncheck();
  const res = page.waitForResponse((r) => r.url().endsWith(base + '/leads/discover'));
  await search.click();
  const data = await (await res).json();
  check(
    'Provider queries match preview exactly',
    JSON.stringify(web.searches) === JSON.stringify(queries),
  );
  check(
    'Only buyer niche stored as industry',
    data.candidates?.[0]?.industry === 'freight forwarders' && data.credits_used === 2,
  );
  await dialog.locator('.discovery-results').waitFor();
  await dialog.getByLabel(/Business type/).fill('clinics');
  check(
    'Previous results cleared after edits',
    (await dialog.locator('.discovery-results').count()) === 0,
  );
  await picker.click();
  await dialog.getByRole('button', { name: 'Clear selection' }).click();
  check('Clearing selections requires a new choice', await search.isDisabled());
  await dialog.getByLabel('Other', { exact: true }).check();
  await dialog.getByLabel(/Other service or buyer/).fill('seeking a technical audit');
  check('Custom requirement alone works', await search.isEnabled());
  await dialog.getByRole('tab', { name: /Website Design/ }).click();
  check(
    'Places mode uses business type only',
    (await dialog.locator('.discovery-picker').count()) === 0 &&
      !(await plan.innerText()).includes('technical audit'),
  );
  check('No extra search while editing', web.searches.length === 2);
}
