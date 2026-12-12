// @ts-check
// Sessions without a role (SPEC 6.1): each is its own, an empty one is not shown, the human can hide them.
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { Pipeline } from '../src/pipeline.js';
import { createServer } from '../src/server.js';
import { shownOthers } from '../src/state.js';
import { memStore, testConfig, tmpDir } from './helpers.js';

/** @param {Pipeline} p @param {string} id @param {string} cwd @param {boolean} prompt */
function stray(p, id, cwd, prompt) {
  p.hook({ session_id: id, cwd, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5-5' });
  if (prompt) p.hook({ session_id: id, cwd, hook_event_name: 'UserPromptSubmit', prompt: 'просто вопрос' });
}

test('sessions without a role: one agent each, labelled by folder; a bare start is not shown', () => {
  const store = memStore();
  const p = new Pipeline({ config: testConfig(), store });
  stray(p, 'aaaa1111-x', `${tmpDir()}/shop`, true);
  stray(p, 'bbbb2222-y', `${tmpDir()}/blog`, true);
  stray(p, 'cccc3333-z', `${tmpDir()}/shop`, false);
  assert.deepEqual(shownOthers(p.state), ['other:aaaa1111', 'other:bbbb2222']);
  assert.equal(p.state.agents['other:aaaa1111'].label, 'shop');
  assert.equal(p.state.agents['other:bbbb2222'].status, 'working');
  // The prompt goes to that session, not to one shared "other".
  assert.deepEqual(p.state.handoffs.map((/** @type {any} */ h) => h.to), ['other:aaaa1111', 'other:bbbb2222']);

  p.hide('other:aaaa1111', true);
  assert.deepEqual(shownOthers(p.state), ['other:bbbb2222']);
  const p2 = new Pipeline({ config: testConfig(), store: memStore() });
  p2.restore(store.events);
  assert.deepEqual(p2.state, p.state);
  p.hide(null, false);
  assert.deepEqual(shownOthers(p.state), ['other:aaaa1111', 'other:bbbb2222']);
});

/** @param {number} port @param {{ origin?: string, type?: string, body: string }} o */
function post(port, o) {
  return new Promise((resolve, reject) => {
    /** @type {Record<string, string>} */
    const headers = { host: `127.0.0.1:${port}`, 'content-type': o.type ?? 'application/json' };
    if (o.origin) headers.origin = o.origin;
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/hide', headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    r.on('error', reject);
    r.end(o.body);
  });
}

test('POST /api/hide: own page only, JSON only, sessions without a role only', async () => {
  const pipeline = new Pipeline({ config: testConfig(), store: memStore() });
  const probe = http.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => probe.once('listening', r));
  const port = /** @type {import('node:net').AddressInfo} */ (probe.address()).port;
  probe.close();
  const server = createServer({ pipeline, port, meta: { mode: 'live' }, readEvents: () => [] });
  await new Promise((r) => server.listen(port, '127.0.0.1', () => r(null)));
  const body = JSON.stringify({ target: 'other:aaaa1111', hidden: true });
  try {
    assert.equal(await post(port, { origin: 'https://evil.example', body }), 403);
    // A plain form needs no CORS preflight: refused by its content type.
    assert.equal(await post(port, { type: 'text/plain', body }), 403);
    assert.equal(await post(port, { body: JSON.stringify({ target: 'reviewer', hidden: true }) }), 400);
    assert.deepEqual(pipeline.state.hidden, {});
    assert.equal(await post(port, { origin: `http://127.0.0.1:${port}`, body }), 204);
    assert.deepEqual(pipeline.state.hidden, { 'other:aaaa1111': true });
  } finally {
    server.close();
  }
});
