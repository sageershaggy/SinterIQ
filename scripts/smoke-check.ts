import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { pageTitles, type ProjectChildView } from '../shared/project-nav';

// Only stored data. In particular, never browse IMAP folders or test a connection.
const pages: Record<ProjectChildView | 'today', string> = {
  today: '/today',
  overview: '',
  leads: '/leads?page_size=1',
  'lead-library': 'lead-library/catalog',
  review: '/leads?status=REVIEW_QUEUE&page_size=1',
  campaigns: '/campaigns',
  signals: '/signals',
  pipeline: '/pipeline-board',
  tasks: '/my-tasks',
  funnels: '/funnels',
  inbox: '/inbox',
  calls: '/calls',
  sales: '/sales',
  training: '/training/analyses',
  answers: '/approved-answers',
  activity: '/research-log',
  inquiries: '/inquiries',
  duplicates: '/duplicates',
  'assign-rules': '/assignment-rules',
  'website-forms': '/website-forms',
  'check-outcomes': '/reports/check-outcomes',
  'daily-list': '/daily-list',
  mailbox: '/mailboxes',
};

class Failure extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Failure(message);
}

function retryDelay(value: string | null) {
  if (value && /^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value ?? '');
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 60_000;
}

export async function smoke(env = process.env, print = console.log) {
  let failed = false;
  let cookie = '';
  let throttled = false;
  print('Check                        Result  Time');
  async function run(label: string, probe: () => Promise<string | void>) {
    if (throttled) return false;
    const start = performance.now();
    let result = 'PASS';
    let detail;
    try {
      detail = await probe();
    } catch (error) {
      failed = true;
      result = 'FAIL';
      // Fetch and validation errors can contain the URL or response data.
      detail = error instanceof Failure ? error.message : 'request or response invalid';
    }
    print(
      label.padEnd(29) +
        result +
        '  ' +
        Math.round(performance.now() - start) +
        'ms ' +
        (detail ?? ''),
    );
    return result === 'PASS';
  }

  const { SMOKE_ORIGIN, SMOKE_USERNAME: username, SMOKE_PASSWORD: password } = env;
  let origin = '';
  if (
    !(await run('Environment', async () => {
      check(SMOKE_ORIGIN && username && password, 'missing smoke variables');
      const url = new URL(SMOKE_ORIGIN);
      check(
        /^https?:$/.test(url.protocol) && url.href === url.origin + '/',
        'expected a site origin',
      );
      origin = url.origin;
    }))
  )
    return 1;

  async function request(path: string, expected = 200) {
    const login = path === '/api/auth/login';
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(origin + path, {
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        method: login ? 'POST' : 'GET',
        headers: {
          Origin: origin,
          'X-Requested-With': 'Innovista',
          ...(cookie && { Cookie: cookie }),
          ...(login && { 'Content-Type': 'application/json' }),
        },
        body: login ? JSON.stringify({ username, password }) : undefined,
      });
      if (res.status !== 429) {
        if (res.status !== expected) {
          await res.body?.cancel();
          throw new Failure('HTTP ' + res.status + ', expected ' + expected);
        }
        return res;
      }
      await res.body?.cancel();
      const delay = retryDelay(res.headers.get('retry-after'));
      if (attempt >= 2 || delay > 900_000) {
        throttled = true;
        throw new Failure('rate limited, stopping');
      }
      await wait(delay);
    }
  }

  async function json(path: string, expected = 200) {
    const res = await request('/api/' + path, expected);
    check(/^application\/json\b/i.test(res.headers.get('content-type') ?? ''), 'expected JSON');
    const data: unknown = await res.json();
    check(data && typeof data === 'object', 'invalid JSON payload');
    return data;
  }

  await run('Page and headers', async () => {
    const res = await request('/');
    const csp = res.headers.get('content-security-policy') ?? '';
    check(
      res.headers.get('content-type')?.startsWith('text/html') &&
        (await res.text()).includes('id="root"'),
      'missing app HTML',
    );
    check(/(?:^|;)\s*default-src\s+'self'\s*(?:;|$)/i.test(csp), 'invalid CSP');
    check(/(?:^|;)\s*frame-ancestors\s+'none'\s*(?:;|$)/i.test(csp), 'invalid frame-ancestors');
    check(res.headers.get('x-content-type-options') === 'nosniff', 'missing nosniff');
    if (origin.startsWith('https:')) {
      check(
        /^max-age=[1-9]\d*\s*(;|$)/i.test(res.headers.get('strict-transport-security') ?? ''),
        'invalid HSTS',
      );
    }
  });
  await run('Health and build', async () => {
    z.object({ ok: z.literal(true), build: z.object({ version: z.string().min(1) }) }).parse(
      await json('health'),
    );
  });
  await run('Anonymous access', async () => {
    await json('projects', 401);
  });
  if (
    !(await run('Login', async () => {
      const res = await request('/api/auth/login');
      await res.json();
      cookie =
        res.headers
          .getSetCookie()
          .find((v) => v.startsWith('innovista_session='))
          ?.split(';')[0] ?? '';
      check(cookie, 'missing session');
    }))
  )
    return 1;
  if (
    !(await run('Manager role', async () => {
      z.object({ user: z.object({ role: z.literal('admin') }) }).parse(await json('auth/me'));
    }))
  )
    return 1;
  await run('Unknown route', async () => {
    z.object({ error: z.string() }).parse(await json('smoke-missing-route', 404));
  });
  let projectId: number | undefined;
  await run('Projects', async () => {
    const projects = z
      .array(z.object({ id: z.number().int().positive(), archived_at: z.string().nullish() }))
      .parse(await json('projects'));
    projectId = projects.find((p) => !p.archived_at)?.id;
    check(projectId, 'no active project');
  });
  const reads = new Map<string, string>([
    ['Setup checklist', 'workspace/onboarding'],
    ['AI settings', 'settings/llm'],
    ['Qualification', 'settings/qualification'],
    ['Working hours', 'settings/working-hours'],
    ['Sending', 'settings/sending'],
    ['Assistant', 'settings/assistant'],
    ['Workspace mailboxes', 'mailboxes'],
  ]);
  if (projectId) {
    for (const [view, route] of Object.entries(pages)) {
      const label =
        view === 'check-outcomes' ? 'Check outcomes' : pageTitles[view as keyof typeof pages];
      reads.set(
        label,
        route === '' || route.startsWith('/') ? 'projects/' + projectId + route : route,
      );
    }
  }
  for (const [label, path] of reads) {
    if (throttled) break;
    await run(label, async () => {
      const data = await json(path);
      if (path === 'settings/assistant') {
        const { reason } = z
          .object({
            reason: z
              .enum(['locked', 'wrong_provider', 'no_key', 'untested_model', 'off'])
              .nullable(),
          })
          .parse(data);
        return reason ?? 'ready';
      }
      if (path.endsWith('mailboxes')) {
        const { items } = z
          .object({ items: z.array(z.object({ configured: z.boolean() })) })
          .parse(data);
        return items.filter((m) => m.configured).length + '/' + items.length + ' configured';
      }
    });
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await smoke();
}
