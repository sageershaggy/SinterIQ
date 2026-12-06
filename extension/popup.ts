import { isCapturedPost } from '../shared/extension-capture';
import { browser } from './chrome';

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
    if (!result.ok) throw new Error('Could not open Innovista. Try again.');
    status.textContent = 'Review your capture in the Innovista tab.';
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Could not open Innovista.';
  } finally {
    send.disabled = false;
  }
});
