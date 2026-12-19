import { isCapturedPost } from '../shared/extension-capture';
import { publicUrl } from '../shared/public-url';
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
const active = { active: true, currentWindow: true } as const;

// Keep the preview local. Only the button click reads page content.
async function preview() {
  try {
    const [tab] = await browser.tabs.query(active);
    if (!tab?.url) return;
    const url = publicUrl(tab.url);
    if (!url) {
      document.getElementById('domain')!.textContent = 'Open a public website to capture it.';
      return;
    }
    document.getElementById('title')!.textContent =
      tab.title?.trim().slice(0, 500) || 'Current page';
    document.getElementById('domain')!.textContent = url.hostname;
  } catch {
    // Chrome can withhold tab metadata. Keep the generic preview.
  }
}
void preview();

send.addEventListener('click', async () => {
  if (send.disabled) return;
  send.disabled = true;
  status.classList.remove('error');
  status.textContent = 'Reading this page…';
  try {
    const [tab] = await browser.tabs.query(active);
    if (tab?.id === undefined || !tab.url || !publicUrl(tab.url))
      throw new Error('Open a public web page and try again.');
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
        throw new Error('Chrome cannot read this tab. Open a public web page and try again.');
      });
    if (!isCapturedPost(capture?.result))
      throw new Error('Choose a public page with a title and visible text.');
    const result = await browser.runtime.sendMessage({
      type: 'innovista-stage',
      post: capture.result,
    });
    if (!result.ok) throw new Error('Could not open IMT. Try again.');
    status.textContent = 'Review your capture in the IMT tab.';
  } catch (error) {
    status.classList.add('error');
    status.textContent = error instanceof Error ? error.message : 'Could not open IMT.';
  } finally {
    send.disabled = false;
  }
});
