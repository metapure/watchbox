// @ts-check
// M3: tokens from transcripts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Pipeline } from '../src/pipeline.js';
import { createState, reduce, tokensWithin } from '../src/state.js';
import { Store } from '../src/store.js';
import { memStore, testConfig, tmpDir } from './helpers.js';

const usage = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 };
const line = (/** @type {string} */ id, u = usage) =>
  JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, model: 'm', usage: u } }) + '\n';

test('restart in the middle of a session does not double tokens', () => {
  const dir = tmpDir();
  const tr = path.join(dir, 't.jsonl');
  fs.writeFileSync(tr, line('a') + line('a') + line('b'));
  const cfg = testConfig();
  const p1 = new Pipeline({ config: cfg, store: new Store(path.join(dir, 'data')) });
  p1.hook({ session_id: 's', hook_event_name: 'SessionStart', agent_type: 'implementer', cwd: dir, transcript_path: tr });
  assert.equal(p1.state.agents.implementer.tokens.total, 2 * 1110);

  // The session keeps writing while watchbox is down.
  fs.appendFileSync(tr, line('b') + line('c'));
  const p2 = new Pipeline({ config: cfg, store: new Store(path.join(dir, 'data')) });
  p2.restore(new Store(path.join(dir, 'data')).readAll());
  p2.poll(); // known transcript is followed right after restart, no hook needed
  assert.equal(p2.state.agents.implementer.tokens.total, 3 * 1110);
  p2.hook({ session_id: 's', hook_event_name: 'Stop', agent_type: 'implementer', cwd: dir, transcript_path: tr });
  p2.poll();
  assert.equal(p2.state.agents.implementer.tokens.total, 3 * 1110);
  const ids = new Store(path.join(dir, 'data')).readAll().filter((e) => e.type === 'tokens').map((e) => e.messageId);
  assert.deepEqual(ids, ['a', 'b', 'c']);
});

test('a transcript written after its hook is caught by polling within 3 s', async () => {
  const dir = tmpDir();
  const tr = path.join(dir, 't.jsonl');
  fs.writeFileSync(tr, '');
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  p.hook({ session_id: 's', hook_event_name: 'Stop', agent_type: 'reviewer', cwd: dir, transcript_path: tr });
  const stop = p.start();
  const t0 = Date.now();
  fs.appendFileSync(tr, line('late'));
  await new Promise((resolve, reject) => {
    p.listeners.add((ev) => ev.type === 'tokens' && resolve(null));
    setTimeout(() => reject(new Error('not caught within 3 s')), 3000);
  });
  stop();
  assert.ok(Date.now() - t0 < 3000);
});

test('broken and unknown transcript lines do not break anything', () => {
  const dir = tmpDir();
  const tr = path.join(dir, 't.jsonl');
  const junk = ['not json', '{', 'null', '42', '[]', '"str"', '{"type":"assistant"}', '{"type":"assistant","message":null}',
    '{"type":"assistant","message":{"id":"x","usage":"bad"}}', '{"type":"assistant","message":{"id":5,"usage":{}}}',
    '{"type":"queue-operation","operation":"enqueue","content":42}', '{"type":"user","message":{"content":null}}',
    '{"type":"something-new","payload":{"deep":[1,2,3]}}', '\u0000\u0001'];
  fs.writeFileSync(tr, junk.join('\n') + '\n' + line('ok'));
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  assert.doesNotThrow(() => p.hook({ session_id: 's', hook_event_name: 'SessionStart', agent_type: 'reviewer', cwd: dir, transcript_path: tr }));
  // "x" with a non-object usage counts as zero tokens; "ok" counts normally.
  assert.equal(p.state.agents.reviewer.tokens.total, 1110);
});

test('weighted tokens, subagent line, 5 min / 1 h windows', () => {
  const s = createState({ roles: [{ id: 'reviewer' }], tokenWeights: { input: 1, output: 5, cacheRead: 0.1, cacheCreation: 1.25 } });
  const t0 = 10 * 3600_000;
  let n = 0;
  const tok = (/** @type {number} */ ts, /** @type {any} */ extra = {}) =>
    reduce(s, { id: `e${n++}`, ts, type: 'tokens', session: 's', role: 'reviewer', input: 10, output: 100, cacheRead: 1000, cacheCreation: 8, ...extra });
  tok(t0 - 2 * 3600_000); // old: outside both windows
  tok(t0 - 30 * 60_000);
  tok(t0 - 60_000);
  tok(t0, { sub: { id: 'a', type: 'Explore' } });
  const w = 10 + 500 + 100 + 10; // 620 per event
  const a = s.agents.reviewer;
  assert.equal(a.tokens.weighted, 3 * w);
  assert.equal(a.subagents.tokens.weighted, w);
  assert.equal(a.subagents.tokens.total, 1118);
  assert.equal(a.weightedAll, 4 * w);
  assert.equal(s.weightedTotal, 4 * w);
  assert.equal(tokensWithin(a, t0, 5 * 60_000), 2 * w);
  assert.equal(tokensWithin(a, t0, 3600_000), 3 * w);
});
