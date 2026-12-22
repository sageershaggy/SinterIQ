// Exit 0 only when GitHub Actions passed every production check for this exact commit.
// Jenkins asks GitHub itself, so nobody who starts a build can claim that a commit was tested.
// Anything else (no run, a failed or missing part, GitHub not answering) exits 1, and Jenkins
// then runs all the tests.
import { pathToFileURL } from 'node:url';

const API = 'https://api.github.com/repos/sageershaggy/SinterIQ/actions';
export const required = ['validate', 'tests (1)', 'tests (2)', 'tests (3)', 'tests (4)'];

export async function testedOnGitHub(sha, get = read) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) return false;
  const query = new URLSearchParams({ head_sha: sha, branch: 'production', event: 'push' });
  const { workflow_runs: runs } = await get(`${API}/workflows/production.yml/runs?${query}`);
  const run = runs?.find(
    (r) => r.head_sha === sha && r.head_branch === 'production' && r.event === 'push',
  );
  if (!Number.isSafeInteger(run?.id)) return false;
  // Only the latest attempt counts. The deploy job is still running while Jenkins asks.
  const { jobs } = await get(`${API}/runs/${run.id}/jobs?filter=latest&per_page=100`);
  return required.every((name) => {
    const found = jobs?.filter((job) => job.name === name && job.head_sha === sha) ?? [];
    return found.length === 1 && found[0].conclusion === 'success';
  });
}

async function read(url) {
  const response = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'imt-production-deploy' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('GitHub answered HTTP ' + response.status);
  return response.json();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let tested = false;
  try {
    tested = await testedOnGitHub(process.argv[2]);
  } catch (error) {
    console.log('Could not read the GitHub result: ' + error.message);
  }
  console.log(
    tested
      ? 'GitHub Actions passed every test for this commit.'
      : 'No complete GitHub Actions pass for this commit. Running all tests here.',
  );
  process.exitCode = tested ? 0 : 1;
}
