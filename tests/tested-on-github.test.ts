import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
// @ts-expect-error Plain script that Jenkins runs without a build step.
import { required, testedOnGitHub } from '../deploy/jenkins/tested-on-github.mjs';

const sha = 'a'.repeat(40);
const run = { id: 7, head_sha: sha, head_branch: 'production', event: 'push' };
const jobs = (required as string[]).map((name) => ({ name, head_sha: sha, conclusion: 'success' }));
const check = (runs: object[], list: object[], commit = sha) =>
  testedOnGitHub(commit, async (address: string) => {
    const url = new URL(address);
    assert.equal(url.origin, 'https://api.github.com');
    if (url.pathname.endsWith('/jobs')) {
      // The latest attempt of the newest matching run, never an older one.
      assert.ok(url.pathname.endsWith('/actions/runs/7/jobs'), url.pathname);
      assert.equal(url.searchParams.get('filter'), 'latest');
      return { jobs: list };
    }
    assert.ok(url.pathname.endsWith('/actions/workflows/production.yml/runs'), url.pathname);
    assert.equal(url.searchParams.get('head_sha'), commit);
    assert.equal(url.searchParams.get('branch'), 'production');
    assert.equal(url.searchParams.get('event'), 'push');
    return { workflow_runs: runs };
  }) as Promise<boolean>;

test('Jenkins skips its tests only for a complete pass of the same commit', async () => {
  const deploying = { name: 'deploy', head_sha: sha, conclusion: null };
  assert.equal(await check([run], [...jobs, deploying]), true);

  assert.equal(await check([run, { ...run, id: 6 }], jobs), true, 'the newest run');

  assert.equal(await check([], jobs), false, 'no run');
  assert.equal(await check([{ ...run, head_sha: 'b'.repeat(40) }], jobs), false, 'other commit');
  assert.equal(await check([{ ...run, head_branch: 'main' }], jobs), false, 'other branch');
  assert.equal(await check([{ ...run, event: 'pull_request' }], jobs), false, 'pull request');
  assert.equal(await check([run], jobs, 'production'), false, 'not a commit');
  for (let i = 0; i < jobs.length; i++) {
    assert.equal(
      await check(
        [run],
        jobs.filter((_, at) => at !== i),
      ),
      false,
      'missing part',
    );
    for (const conclusion of ['failure', 'cancelled', 'skipped', null])
      assert.equal(
        await check(
          [run],
          jobs.map((job, at) => (at === i ? { ...job, conclusion } : job)),
        ),
        false,
        `part ${i} ${conclusion}`,
      );
  }
  await assert.rejects(
    testedOnGitHub(sha, async () => {
      throw new Error('offline');
    }),
  );
});

test('the script exits 0 only for a pass, and 1 when GitHub fails or cannot be reached', () => {
  const script = fileURLToPath(new URL('../deploy/jenkins/tested-on-github.mjs', import.meta.url));
  const status = (fetchBody: string) => {
    const mock =
      'data:text/javascript,' +
      encodeURIComponent(`globalThis.fetch = async (url) => {${fetchBody}};`);
    return spawnSync(process.execPath, ['--import', mock, script, sha]).status;
  };
  const answer = `Response.json(String(url).includes('/jobs?') ? ${JSON.stringify({ jobs })} : ${JSON.stringify({ workflow_runs: [run] })})`;
  assert.equal(status(`return ${answer}`), 0);
  assert.equal(status(`return new Response('{}', { status: 403 })`), 1);
  assert.equal(status(`throw new Error('offline')`), 1);
  assert.equal(status(`return new Response('not json')`), 1);
});

const workflow = new URL('../.github/workflows/production.yml', import.meta.url);
// The Docker build context leaves out .github; GitHub Actions runs this check on every release.
const skip = !existsSync(workflow) && 'The workflow is not in the build context';
test(
  'the workflow runs exactly the parts Jenkins asks for, and deploys only after them',
  { skip },
  () => {
    const flow = readFileSync(workflow, 'utf8');
    const parts = JSON.parse(/part: (\[[^\]]+\])/.exec(flow)![1]) as number[];
    assert.deepEqual(required, ['validate', ...parts.map((part) => `tests (${part})`)]);
    assert.ok(flow.includes(`--test-shard=\${{ matrix.part }}/${parts.length} tests/*.test.ts`));
    assert.match(flow, /needs: \[validate, tests\]/);
  },
);
