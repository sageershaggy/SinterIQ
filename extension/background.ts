import { appOrigin, browser, isToken, readToken, saveToken } from './chrome';

browser.runtime.onMessageExternal.addListener((message, sender, reply) => {
  if (sender.origin !== appOrigin || !message || typeof message !== 'object') return;
  const { type, token } = message as { type?: unknown; token?: unknown };
  if (type === 'innovista-ping') {
    void readToken().then(
      (stored) => reply({ installed: true, connected: Boolean(stored) }),
      () => reply({ installed: true, connected: false }),
    );
    return true;
  }
  if (type === 'innovista-connect' && isToken(token)) {
    void saveToken(token).then(
      () => reply({ installed: true, connected: true, ok: true }),
      () => reply({ installed: true, connected: false, ok: false }),
    );
    return true;
  }
});
