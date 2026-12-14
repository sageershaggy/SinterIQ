export async function qualification({
  manager,
  go,
  instance,
  base,
  project,
  id,
  origin,
  web,
  check,
  sent,
}) {
  const { db } = instance;
  const rule = 'Distributes industrial valves';
  const key = [project.id, id];
  const run = () =>
    db
      .prepare(
        'SELECT id,input_tokens,output_tokens FROM qualification_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
      )
      .get(...key);
  const previous = run();
  db.prepare(
    "UPDATE training_versions SET snapshot_json=json_set(snapshot_json,'$.rubric.criteria',json_array(?)) WHERE project_id=? AND version=1",
  ).run(rule, project.id);
  const attempts = [];
  web.evaluate = (input, opts) => {
    attempts.push(input.format_issues);
    opts.onUsage({ input_tokens: 100, output_tokens: 20 });
    const source = input.evidence.find((e) => e.kind === 'website');
    return {
      decision: 'QUALIFIED',
      score: attempts.length === 4 ? 80 : 'invalid',
      confidence: 90,
      summary: 'Industrial valves distributor',
      criteria: [
        {
          criterion: rule,
          outcome: 'MATCH',
          evidence: 'Kestrel distributes industrial valves.',
          source_ids: source ? [source.id] : [],
        },
      ],
      exclusions: [],
      gaps: [],
      next_steps: [],
    };
  };
  const page = await go(manager, 'leads/' + id + '/profile', 'Company DNA');
  const endpoint = origin + '/api' + base + '/leads/' + id + '/qualify';
  async function evaluate() {
    const response = page.waitForResponse(
      (r) => r.url() === endpoint && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Run AI qualification again', exact: true }).click();
    return (await response).status();
  }
  web.expectedFailure = endpoint;
  check('Invalid second score rejected', (await evaluate()) === 502);
  await page
    .getByText(/incomplete answer after one retry.*score is missing/)
    .first()
    .waitFor();
  check('Prior qualification preserved', attempts.length === 2 && run().id === previous.id);
  check('One click recovers on second response', (await evaluate()) === 200);
  check(
    'Only one repair for each evaluation',
    attempts.length === 4 &&
      attempts[1][0].startsWith('score') &&
      attempts[3][0].startsWith('score'),
  );
  const saved = run();
  check(
    'Both attempts metered on the new run',
    saved.id !== previous.id && saved.input_tokens === 200 && saved.output_tokens === 40,
  );
  await page.getByText(/incomplete answer after one retry/).waitFor({ state: 'hidden' });
  check('No outreach', sent.length === 0);
}
