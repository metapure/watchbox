// @ts-check
// M4: `watchbox replay <file>` serves a recording: read-only, no live hooks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'watchbox.js');

/** @param {number} port @param {string} method @param {string} p @param {string} [body] */
const req = (port, method, p, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p }, (res) => {
    let data = '';
    res.on('data', (c) => (data += c));
    res.on('end', () => resolve({ status: res.statusCode, data }));
  });
  r.on('error', reject);
  r.end(body);
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const port = /** @type {net.AddressInfo} */ (s.address()).port;
    s.close(() => resolve(port));
  });
});

test('replay: state from the file, hooks refused, file untouched, clock frozen at the last event', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'rec.jsonl');
  const evs = [
    { id: '1', ts: 1000, type: 'session_start', session: 's', role: 'reviewer' },
    { id: '2', ts: 2000, type: 'turn_start', session: 's', role: 'reviewer', origin: 'me' },
    { id: '3', ts: 5000, type: 'turn_end', session: 's', role: 'reviewer', durationMs: 3000 },
  ];
  fs.writeFileSync(file, evs.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const before = fs.readFileSync(file);
  const port = /** @type {number} */ (await freePort());
  const child = spawn(process.execPath, [BIN, 'replay', file, '--port', String(port), '--data-dir', path.join(dir, 'data')], { stdio: 'pipe' });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (d) => String(d).includes('replay of') && resolve(null));
      child.on('exit', (c) => reject(new Error(`exited ${c}`)));
    });
    const hook = /** @type {any} */ (await req(port, 'POST', '/hook?src=watchbox', JSON.stringify({ session_id: 'x', hook_event_name: 'SessionStart', agent_type: 'implementer' })));
    assert.equal(hook.status, 404);
    const st = JSON.parse(/** @type {any} */ (await req(port, 'GET', '/api/state')).data);
    assert.equal(st.meta.mode, 'replay');
    assert.equal(st.meta.frozenAt, 5000);
    assert.equal(st.state.agents.reviewer.turns.count, 1);
    assert.equal(st.state.agents.implementer, undefined);
    assert.equal(JSON.parse(/** @type {any} */ (await req(port, 'GET', '/api/events')).data).length, 3);
  } finally {
    child.kill();
  }
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.existsSync(path.join(dir, 'data')), false);
});
