import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
// @ts-expect-error Plain script that Jenkins runs without a build step.
import { required, testedOnGitHub } from '../deploy/jenkins/tested-on-github.mjs';

const sha = 'a'.repeat(40);
const run = { id: 7, head_sha: sha, head_branch: 'production', event: 'push' };
const jobs = (required as string[]).map((name) => ({ name, head_sha: sha, conclusion: 'success' }));
const check = (runs: object[], list: object[], commit = sha) =>
  testedOnGitHub(commit, async (url: string) =>
    url.includes('/jobs?') ? { jobs: list } : { workflow_runs: runs },
  ) as Promise<boolean>;

test('Jenkins skips its tests only for a complete pass of the same commit', async () => {
  const deploying = { name: 'deploy', head_sha: sha, conclusion: null };
  assert.equal(await check([run], [...jobs, deploying]), true);

  assert.equal(await check([], jobs), false, 'no run');
  assert.equal(await check([{ ...run, head_sha: 'b'.repeat(40) }], jobs), false, 'other commit');
  assert.equal(await check([{ ...run, head_branch: 'main' }], jobs), false, 'other branch');
  assert.equal(await check([{ ...run, event: 'pull_request' }], jobs), false, 'pull request');
  assert.equal(await check([run], jobs, 'production'), false, 'not a commit');
  for (let i = 0; i < jobs.length; i++) {
    assert.equal(await check([run], jobs.filter((_, at) => at !== i)), false, 'missing part');
    for (const conclusion of ['failure', 'cancelled', 'skipped', null])
      assert.equal(
        await check([run], jobs.map((job, at) => (at === i ? { ...job, conclusion } : job))),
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

test('the workflow runs exactly the parts Jenkins asks for, and deploys only after them', () => {
  const flow = readFileSync(new URL('../.github/workflows/production.yml', import.meta.url), 'utf8');
  const parts = JSON.parse(/part: (\[[^\]]+\])/.exec(flow)![1]) as number[];
  assert.deepEqual(required, ['validate', ...parts.map((part) => `tests (${part})`)]);
  assert.ok(flow.includes(`--test-shard=\${{ matrix.part }}/${parts.length} tests/*.test.ts`));
  assert.match(flow, /needs: \[validate, tests\]/);
});
