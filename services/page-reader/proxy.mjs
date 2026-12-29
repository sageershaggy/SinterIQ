import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';

function responseHeaders(headers) {
  const forwarded = { ...headers };
  for (const name of [
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'proxy-connection',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    ...(headers.connection ?? '').split(','),
  ])
    delete forwarded[name.trim().toLowerCase()];
  return forwarded;
}

// Playwright routing alone cannot pin Chromium's DNS or guard all redirect
// connections. Keep TLS in Chromium, including SNI and certificate validation.
export async function openProxy(guard, signal, tooLarge) {
  const sockets = new Set();
  const server = http.createServer();
  let remaining = 12 * 1024 * 1024;
  function track(socket) {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    return socket;
  }
  server.on('connection', track);
  function count(chunk) {
    remaining -= chunk.length;
    if (remaining < 0) tooLarge();
  }

  server.on('connect', async (request, client, head) => {
    try {
      if (!/^(?:\[[\da-f:]+\]|[\w.-]+):443$/i.test(request.url)) throw Error('port');
      const { address } = await guard('https://' + request.url);
      if (client.destroyed || signal.aborted) return client.destroy();
      const upstream = track(net.connect(443, address));
      client.once('close', () => upstream.destroy());
      upstream.once('close', () => client.destroy());
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.on('data', count);
        upstream.pipe(client).pipe(upstream);
      });
    } catch {
      client.destroy();
    }
  });

  server.on('request', async (request, response) => {
    try {
      const { url, address } = await guard(request.url);
      if (
        url.protocol !== 'http:' ||
        request.method !== 'GET' ||
        response.destroyed ||
        signal.aborted
      )
        return response.destroy();
      const headers = { ...request.headers, host: url.host, connection: 'close' };
      for (const key of [
        'proxy-authorization',
        'proxy-connection',
        'content-length',
        'transfer-encoding',
        'upgrade',
      ])
        delete headers[key];
      const upstream = http.get(
        {
          host: address,
          port: 80,
          path: url.pathname + url.search,
          headers,
          agent: false,
          signal,
        },
        (incoming) => {
          incoming.on('error', () => response.destroy());
          try {
            response.writeHead(incoming.statusCode, responseHeaders(incoming.headers));
            incoming.on('data', count);
            incoming.pipe(response);
          } catch {
            // Header validation can throw synchronously after http.get has returned.
            incoming.destroy();
            response.destroy();
          }
        },
      );
      response.once('close', () => upstream.destroy());
      upstream.on('error', () => response.destroy());
    } catch {
      response.destroy();
    }
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const close = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  signal.throwIfAborted();
  return 'http://127.0.0.1:' + server.address().port;
}
