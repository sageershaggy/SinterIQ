import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const token = 't'.repeat(40), port = 18792;
const png = 'data:image/png;base64,AAAA';
const job = () => ({
  script: { scenes: Array.from({ length: 5 }, (_, i) => ({ name: 'Scene ' + i, sentences: ['One.', 'Two.'] })) },
  storyboard: { drawings: {}, scenes: [1, 2, 3, 4, 5] },
  look: { ink: '#000000', accent: '#ffcc00', on_accent: '#000000', paper: '#ffffff' },
  company: { name: 'Sample Clinic' },
  sender: { logo: png, facts: ['A fact'], meeting: 'm', reply: 'r', person: 'p', website: 'w', email: 'e', also: 'a' },
});
test('refuses a job that is not safe before it starts any work', async (t) => {
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'server.mjs')], { env: { ...process.env, VIDEO_TOKEN: token, PORT: port, HOST: '127.0.0.1', WORK_DIR: path.join(mkdtempSync(path.join(tmpdir(), 'video-')), 'work'), PYTHON: 'no-such-program' }, stdio: 'ignore' });
  t.after(() => p.kill());
  const send = (b, key = token) => fetch(`http://127.0.0.1:${port}/check`, { method: 'POST', headers: { authorization: 'Bearer ' + key }, body: JSON.stringify(b) });
  for (let i = 0; i < 50; i++) { try { await send({}); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  assert.equal((await send(job(), 'wrong')).status, 401);
  const refused = async (change) => { const b = job(); change(b); const r = await send(b); assert.equal(r.status, 400); return (await r.json()).error; };
  for (const svg of [
    '<svg viewBox="0 0 9 9"><script>alert(1)</script></svg>',
    '<svg viewBox="0 0 9 9" onload="alert(1)"><path d="M0 0"/></svg>',
    '<svg viewBox="0 0 9 9"><foreignObject><iframe src="file:///etc/passwd"/></foreignObject></svg>',
    '<svg viewBox="0 0 9 9"><image href="file:///etc/passwd"/></svg>',
    '<svg viewBox="0 0 9 9"><rect fill="url(http://example.com/a)"/></svg>',
  ]) assert.match(await refused((b) => (b.storyboard.drawings.a = svg)), /plain shapes/);
  assert.match(await refused((b) => (b.script.say = { a: 'x'.repeat(61) })), /pronunciations/);
  assert.match(await refused((b) => (b.script.say = Object.fromEntries(Array.from({ length: 21 }, (_, i) => ['w' + i, 'x'])))), /pronunciations/);
  assert.match(await refused((b) => (b.script.say = ['a'])), /pronunciations/);
  // A clean job gets past the checks and stops at the missing voice program.
  const good = job(); good.storyboard.drawings.a = '<svg viewBox="0 0 9 9"><rect x="0" y="0" width="9" height="9" fill="#ccc"/></svg>'; good.script.say = { Shahmin: 'Shah-meen' };
  assert.equal((await send(good)).status, 500);
});
