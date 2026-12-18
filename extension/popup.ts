import { isCapturedPost } from '../shared/extension-capture';
import { appOrigin, browser } from './chrome';

interface Company {
  project: string;
  company: string;
  stage: string;
  owner: string;
  days: number;
  next_step: string;
  link: string;
}
async function showStatus() {
  const panel = document.querySelector('#company')!;
  const response = (await browser.runtime.sendMessage({ type: 'imt-status' })) as {
    rows?: Company[];
    pair?: boolean;
    error?: string;
  };
  if (response.pair) {
    const link = document.createElement('a');
    link.href = appOrigin + '/#settings?section=website-status';
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = 'Connect in Settings to see company status';
    panel.append(link);
  }
  if (response.error) panel.textContent = response.error;
  for (const row of response.rows ?? []) {
    const url = new URL(row.link, appOrigin);
    if (url.origin !== appOrigin) continue;
    const card = document.createElement('article');
    const link = document.createElement('a');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = row.company + ' · ' + row.project;
    const details = document.createElement('p');
    const age = row.days === 0 ? 'Today' : row.days === 1 ? '1 day ago' : row.days + ' days ago';
    details.textContent = 'In IMT: ' + row.stage + ' · Owner ' + row.owner + ' · ' + age;
    const next = document.createElement('small');
    next.textContent = row.next_step;
    card.append(link, details, next);
    panel.append(card);
  }
}
void showStatus().catch(() => undefined);

const send = document.querySelector<HTMLButtonElement>('#send')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;

send.addEventListener('click', async () => {
  if (send.disabled) return;
  send.disabled = true;
  status.textContent = 'Reading this page…';
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error('Open a public job posting to continue.');
    const [capture] = await browser.scripting
      .executeScript({
        target: { tabId: tab.id },
        func: () => {
          const url = new URL(location.href);
          url.hash = '';
          return {
            url: url.href,
            title: document.title.slice(0, 500),
            text: (document.body?.innerText ?? '').slice(0, 20_000),
          };
        },
      })
      .catch(() => {
        throw new Error('Chrome could not read this tab. Open a public job posting to continue.');
      });
    if (!isCapturedPost(capture?.result)) throw new Error('Open a public job posting to continue.');
    const result = await browser.runtime.sendMessage({
      type: 'innovista-stage',
      post: capture.result,
    });
    if (!result.ok) throw new Error('Could not open IMT. Try again.');
    status.textContent = 'Review your capture in the IMT tab.';
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Could not open IMT.';
  } finally {
    send.disabled = false;
  }
});
