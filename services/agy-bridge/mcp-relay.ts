import { chmod, readFile } from 'node:fs/promises';
import { createConnection, createServer, type Socket } from 'node:net';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';

export type Tool = { name: string; description: string; parameters: Record<string, unknown> };
export type Reply = { text: string; isError?: boolean; final?: boolean };
type Invoke = (name: string, args: Record<string, unknown>) => Promise<Reply>;

function address(dir: string) {
  return process.platform === 'win32'
    ? '\\\\.\\pipe\\imt-' + basename(dir)
    : join(dir, 'relay.sock');
}

// One request per connection. The socket itself correlates the asynchronous reply.
function receive(socket: Socket, accept: (data: string) => void) {
  let data = '';
  socket.setEncoding('utf8').on('data', (chunk) => {
    data += chunk;
    if (data.length > 4 * 1024 * 1024) return socket.destroy();
    if (data.includes('\n')) {
      socket.pause();
      accept(data);
    }
  });
}

export async function listenRelay(dir: string, invoke: Invoke, failed: () => void) {
  const clients = new Set<Socket>();
  const server = createServer((socket) => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('error', failed);
    receive(socket, async (data) => {
      try {
        const { name, args } = JSON.parse(data);
        const reply = await invoke(name, args);
        socket.end(JSON.stringify(reply) + '\n');
        socket.resume();
      } catch {
        socket.destroy();
        failed();
      }
    });
  });
  function close() {
    server.close();
    for (const client of clients) client.destroy();
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address(dir), resolve);
    });
    server.on('error', failed);
    // uid 10001 needs connect permission. Only the bridge can enumerate the parent,
    // and the random session directory is never disclosed outside the worker.
    if (process.platform !== 'win32') await chmod(address(dir), 0o660);
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

export function forward(dir: string, name: string, args: Record<string, unknown>) {
  return new Promise<Reply>((resolve, reject) => {
    const socket = createConnection(address(dir));
    socket.on('error', reject);
    socket.on('close', () => reject(Error('Relay closed')));
    receive(socket, (data) => {
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(Error('Invalid reply'));
      }
      socket.destroy();
    });
    socket.write(JSON.stringify({ name, args }) + '\n');
  });
}

export async function rpc(line: string, tools: Tool[], invoke: Invoke) {
  const error = (code: number, message: string, id: unknown = null) => ({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  });
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return error(-32700, 'Parse error');
  }
  if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string')
    return error(-32600, 'Invalid request');
  const { id, method, params } = request;
  if (id === undefined) return; // notifications/initialized etc.
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(-32600, 'Invalid request');
  const result = (value: unknown) => ({ jsonrpc: '2.0', id, result: value });
  switch (method) {
    case 'initialize':
      return result({
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'imt', version: '1' },
      });
    case 'tools/list':
      return result({
        tools: tools.map(({ name, description, parameters }) => ({
          name,
          description,
          inputSchema: parameters,
        })),
      });
    case 'tools/call': {
      const args = params?.arguments ?? {};
      if (
        !tools.some((t) => t.name === params?.name) ||
        typeof args !== 'object' ||
        Array.isArray(args)
      )
        return error(-32602, 'Invalid tool or arguments', id);
      const reply = await invoke(params.name, args);
      const content = [{ type: 'text', text: reply.text }];
      if (reply.final)
        content.push({ type: 'text', text: 'Give the final answer now. Do not call more tools.' });
      return result({ content, isError: !!reply.isError });
    }
    default:
      return error(-32601, 'Method not found', id);
  }
}

if (import.meta.main) {
  const dir = process.argv[2] ?? process.cwd();
  const tools: Tool[] = JSON.parse(await readFile(join(dir, 'tools.json'), 'utf8'));
  // Do not await calls serially. Parallel requests must reach the same IMT step.
  createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
    void rpc(line, tools, (name, args) => forward(dir, name, args))
      .then((reply) => {
        if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
      })
      .catch(() => process.exit(1));
  });
}
