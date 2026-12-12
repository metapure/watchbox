// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Handoffs, bodyHash, parseCrossSession } from '../src/handoffs.js';

function setup() {
  /** @type {any[]} */
  const out = [];
  let n = 0;
  const h = new Handoffs((x) => out.push(x), () => `h${n++}`);
  const last = (/** @type {string} */ id) => out.filter((x) => x.handoffId === id).at(-1);
  return { h, out, last };
}
const SPEC = 'T-1/steps/01-a/spec.md';
const route = { from: 'orchestrator', to: ['implementer', 'reviewer'] };

test('body hash ignores surrounding and repeated whitespace', () => {
  assert.equal(bodyHash('  a  b\n c '), bodyHash('a b c'));
  assert.notEqual(bodyHash('a b'), bodyHash('a c'));
});

test('cross-session tag parsing', () => {
  const [m] = parseCrossSession('Another Claude session sent a message: <cross-session-message from="uds:/tmp/x.sock" hop-chain="1" from-name="orchestrator" from-mode="prompting">\nhello\n</cross-session-message>');
  assert.equal(m.fromName, 'orchestrator');
  assert.equal(m.body.trim(), 'hello');
});

test('message pairs with delivery by body hash; latency = delivered - sent', () => {
  const { h, last } = setup();
  h.messageSent({ ts: 1000, from: 'orchestrator', toRole: null, paths: [], hash: bodyHash('go now') });
  assert.equal(last('h0').status, 'sent');
  assert.equal(last('h0').to, null);
  h.messageDelivered({ ts: 4000, to: 'reviewer', fromRole: 'orchestrator', hash: bodyHash(' go   now ') });
  assert.deepEqual([last('h0').status, last('h0').to, last('h0').latencyMs], ['delivered', 'reviewer', 3000]);
  // The same delivery seen again (transcript + prompt) changes nothing.
  h.messageDelivered({ ts: 4100, to: 'reviewer', fromRole: 'orchestrator', hash: bodyHash('go now') });
  assert.equal(last('h0').deliveredTs, 4000);
});

test('undelivered message becomes orphan after 10 minutes', () => {
  const { h, last } = setup();
  h.messageSent({ ts: 0, from: 'orchestrator', toRole: 'implementer', paths: [], hash: 'x' });
  h.tick(9 * 60_000);
  assert.equal(last('h0').status, 'sent');
  h.tick(11 * 60_000);
  assert.equal(last('h0').status, 'orphan');
});

test('file write then pointer message: one parcel, upgraded to the message channel', () => {
  const { h, out, last } = setup();
  h.noteWritten({ ts: 0, role: 'orchestrator', rel: SPEC, route, snippet: '## Задача' });
  assert.equal(last('h0').to, null);
  h.noteWritten({ ts: 20_000, role: 'orchestrator', rel: SPEC, route }); // second command, merged
  h.messageSent({ ts: 30_000, from: 'orchestrator', toRole: 'implementer', paths: [SPEC], hash: 'm' });
  h.messageDelivered({ ts: 33_000, to: 'implementer', fromRole: 'orchestrator', hash: 'm' });
  assert.equal(new Set(out.map((x) => x.handoffId)).size, 1);
  // Sent when the pointer went out; the write time is kept.
  assert.deepEqual([last('h0').channel, last('h0').to, last('h0').status, last('h0').sentTs, last('h0').lastWriteTs, last('h0').latencyMs],
    ['message', 'implementer', 'delivered', 30_000, 20_000, 3000]);
});

test('a spec written ahead: the later message naming it takes it; a fresh write takes a pointer without the path', () => {
  const { h, out, last } = setup();
  h.noteWritten({ ts: 0, role: 'orchestrator', rel: SPEC, route });
  h.messageSent({ ts: 5 * 60_000, from: 'orchestrator', toRole: 'implementer', paths: [SPEC], hash: 'm1' });
  assert.deepEqual([last('h0').channel, last('h0').sentTs, last('h0').to], ['message', 5 * 60_000, 'implementer']);
  // Fresh write, then "spec updated, go" with no path, to a role the route allows: the same parcel.
  h.noteWritten({ ts: 20 * 60_000, role: 'orchestrator', rel: SPEC, route });
  h.messageSent({ ts: 20 * 60_000 + 1000, from: 'orchestrator', toRole: 'implementer', paths: [], hash: 'm2' });
  assert.equal(new Set(out.map((x) => x.handoffId)).size, 2);
  assert.deepEqual([last('h1').channel, last('h1').to], ['message', 'implementer']);
  // A message to a role the route does not allow leaves a fresh file parcel alone.
  h.noteWritten({ ts: 40 * 60_000, role: 'orchestrator', rel: SPEC, route });
  h.messageSent({ ts: 40 * 60_000 + 1000, from: 'orchestrator', toRole: 'qa', paths: [], hash: 'm3' });
  assert.deepEqual([last('h2').channel, last('h2').to], ['file', null]);
});

test('file-only handoff: multi-addressee route resolved by the first reader', () => {
  const { h, last } = setup();
  h.noteWritten({ ts: 0, role: 'orchestrator', rel: SPEC, route });
  h.noteRead({ ts: 5000, role: 'orchestrator', rel: SPEC }); // own read does not deliver
  assert.equal(last('h0').status, 'sent');
  h.noteRead({ ts: 9000, role: 'reviewer', rel: SPEC });
  assert.deepEqual([last('h0').to, last('h0').status, last('h0').latencyMs], ['reviewer', 'delivered', 9000]);
});

test('bookkeeping and writes by a role not in the route give no handoff', () => {
  const { h, out } = setup();
  h.noteWritten({ ts: 0, role: 'orchestrator', rel: 'INDEX.md', route: { from: 'orchestrator', to: [], bookkeeping: true } });
  h.noteWritten({ ts: 0, role: 'reviewer', rel: SPEC, route });
  assert.equal(out.length, 0);
});

test('rewrites of a file nobody has picked up stay one parcel; a committed step closes what is left unread', () => {
  const { h, out, last } = setup();
  const loc = { ticket: 'T-1', step: '01-a' };
  h.noteWritten({ ts: 0, role: 'orchestrator', rel: SPEC, route, ...loc });
  h.noteWritten({ ts: 5 * 60_000, role: 'orchestrator', rel: SPEC, route, ...loc });
  assert.equal(new Set(out.map((x) => x.handoffId)).size, 1);
  assert.equal(last('h0').lastWriteTs, 5 * 60_000);
  const review = 'T-1/steps/01-a/review.md';
  h.noteWritten({ ts: 6 * 60_000, role: 'reviewer', rel: review, route: { from: 'reviewer', to: ['orchestrator'] }, ...loc });
  h.stepDone({ ticket: 'T-1', step: '01-b' });
  assert.equal(last('h0').status, 'sent');
  h.stepDone(loc);
  assert.deepEqual([last('h0').status, last('h1').status], ['unread', 'unread']);
});

test('after a restart, open handoffs are restored and updated under a new event id', async () => {
  const { Pipeline } = await import('../src/pipeline.js');
  const { memStore, testConfig } = await import('./helpers.js');
  const store = memStore();
  const ev = { id: 'e1', ts: 1, role: 'orchestrator', type: 'handoff', handoffId: 'h1', from: 'orchestrator', to: null,
    channel: 'file', path: SPEC, sentTs: 1, status: 'sent', ticket: 'T-1', step: '01-a', candidates: ['implementer'] };
  const p = new Pipeline({ config: testConfig(), store });
  p.restore([ev]);
  p.handoffs.stepDone({ ticket: 'T-1', step: '01-a' });
  const up = store.events.at(-1);
  assert.deepEqual([up.handoffId, up.status], ['h1', 'unread']);
  assert.notEqual(up.id, 'e1');
});
