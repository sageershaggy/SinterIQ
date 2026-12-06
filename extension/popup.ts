import { appOrigin, browser, clearToken, readToken } from './chrome';

const connect = document.querySelector<HTMLParagraphElement>('#connect')!;
const options = document.querySelector<HTMLButtonElement>('#options')!;
const capture = document.querySelector<HTMLFormElement>('#capture')!;
const picker = document.querySelector<HTMLSelectElement>('#project')!;
const send = document.querySelector<HTMLButtonElement>('#send')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
document.querySelector<HTMLAnchorElement>('#app')!.href = appOrigin;

function showConnect() {
  connect.hidden = false;
  options.hidden = false;
  capture.hidden = true;
}

async function request(token: string, path: string, body?: object) {
  const response = await fetch(appOrigin + path, {
    credentials: 'omit',
    redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  if (response.status === 401) {
    if ((await readToken()) === token) await clearToken();
    showConnect();
    throw new Error('Connect again to continue.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      typeof result?.error === 'string' ? result.error : `Innovista returned HTTP ${response.status}.`,
    );
  }
  return result;
}

function showError(error: unknown) {
  status.textContent = error instanceof Error ? error.message : 'Could not reach Innovista.';
}

options.addEventListener('click', () => void browser.runtime.openOptionsPage().catch(showError));

capture.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (send.disabled || !picker.value) return;
  send.disabled = true;
  status.textContent = 'Saving…';
  try {
    const token = await readToken();
    if (!token) {
      showConnect();
      throw new Error('Connect again to continue.');
    }
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error('Open a web page to send.');
    const [captureResult] = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        url: location.href,
        title: document.title,
        text: document.body.innerText.slice(0, 20000),
      }),
    }).catch(() => {
      throw new Error('Chrome could not read this tab. Open a web page to send.');
    });
    const page = captureResult?.result;
    if (!page || !/^https?:\/\//.test(page.url)) throw new Error('Open a web page to send.');
    const result = await request(token, `/api/ext/projects/${encodeURIComponent(picker.value)}/signals`, page);
    status.textContent = result?.duplicate === true ? 'Already saved' : 'Saved';
  } catch (error) {
    showError(error);
  } finally {
    send.disabled = false;
  }
});

async function loadProjects() {
  const token = await readToken();
  if (!token) {
    showConnect();
    return;
  }
  const { projects }: { projects: { id: string | number; name: string }[] } = await request(
    token,
    '/api/ext/projects',
  );
  if (!projects.length) {
    status.textContent = 'No projects are available for this connection.';
    return;
  }
  picker.replaceChildren(...projects.map(({ id, name }) => new Option(name, String(id))));
  capture.hidden = false;
}

void loadProjects().catch(showError);
