// @ts-check
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { Pipeline } from '../src/pipeline.js';
import { createServer } from '../src/server.js';
import { memStore, testConfig } from './helpers.js';

/** @param {number} port @param {{ method?: string, path: string, host?: string, body?: string }} o */
function req(port, o) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: o.method ?? 'GET', path: o.path, headers: { host: o.host ?? `127.0.0.1:${port}` } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    r.on('error', reject);
    r.end(o.body);
  });
}

test('server: Host check, hook accepted with 204 and processed, state API, static', async () => {
  const store = memStore();
  const pipeline = new Pipeline({ config: testConfig(), store });
  const server = createServer({ pipeline, port: 0, meta: { mode: 'live' }, readEvents: () => store.events });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  // Port 0 in tests: rebuild with the real port so the Host check knows it.
  server.close();
  const s2 = createServer({ pipeline, port, meta: { mode: 'live' }, readEvents: () => store.events });
  await new Promise((r) => s2.listen(port, '127.0.0.1', () => r(null)));
  try {
    assert.equal((/** @type {any} */ (await req(port, { path: '/api/state', host: 'evil.example:80' }))).status, 403);
    const hook = /** @type {any} */ (await req(port, { method: 'POST', path: '/hook?src=watchbox', body: JSON.stringify({ session_id: 's1', hook_event_name: 'SessionStart', agent_type: 'reviewer' }) }));
    assert.equal(hook.status, 204);
    await new Promise((r) => setTimeout(r, 20));
    const st = JSON.parse(/** @type {any} */ (await req(port, { path: '/api/state', host: `localhost:${port}` })).data);
    assert.equal(st.state.sessions.s1.role, 'reviewer');
    assert.equal((/** @type {any} */ (await req(port, { path: '/' }))).status, 200);
    assert.equal((/** @type {any} */ (await req(port, { path: '/src/state.js' }))).status, 200);
    assert.equal((/** @type {any} */ (await req(port, { path: '/src/server.js' }))).status, 404);
    assert.equal((/** @type {any} */ (await req(port, { path: '/../SPEC.md' }))).status, 404);
  } finally {
    s2.close();
  }
});
