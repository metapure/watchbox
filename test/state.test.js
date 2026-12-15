// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  agentStatus, aliveSubs, bgWaitStart, createState, createWaitTracker, reduce, subEnd, subWaitStart, SUB_SILENCE_MS,
  waitEnd,
} from '../src/state.js';

const roles = [{ id: 'orchestrator' }, { id: 'implementer' }, { id: 'reviewer' }];
let n = 0;
const ev = (/** @type {any} */ e) => ({ id: `e${n++}`, ts: 0, session: 's', role: 'implementer', ...e });

test('node status: working -> needs input -> working -> idle, current tool, skill, subagent', () => {
  const s = createState({ roles });
  reduce(s, ev({ type: 'turn_start', ts: 1000, origin: 'message' }));
  assert.equal(s.agents.implementer.status, 'working');
  reduce(s, ev({ type: 'tool_start', toolUseId: 't', tool: 'Bash' }));
  reduce(s, ev({ type: 'skill', name: 'code-review' }));
  reduce(s, ev({ type: 'subagent_start', agentId: 'a', agentType: 'Explore' }));
  assert.equal(s.agents.implementer.tool.name, 'Bash');
  assert.equal(s.agents.implementer.skill, 'code-review');
  assert.equal(s.agents.implementer.subs[0].type, 'Explore');
  reduce(s, ev({ type: 'needs_input', kind: 'permission' }));
  assert.equal(s.agents.implementer.status, 'needs_input');
  reduce(s, ev({ type: 'input_resolved' }));
  assert.equal(s.agents.implementer.status, 'working');
  reduce(s, ev({ type: 'tool_end', toolUseId: 't' }));
  reduce(s, ev({ type: 'subagent_stop', agentId: 'a' }));
  assert.equal(s.agents.implementer.tool, null);
  assert.equal(s.agents.implementer.subs.length, 0);
  reduce(s, ev({ type: 'turn_end', durationMs: 4000 }));
  reduce(s, ev({ type: 'turn_start', origin: 'message' }));
  reduce(s, ev({ type: 'turn_end', durationMs: 2000 }));
  assert.equal(s.agents.implementer.status, 'idle');
  assert.deepEqual(s.agents.implementer.turns, { count: 2, totalMs: 6000, lastMs: 2000 });
  assert.equal(s.agents.implementer.toolCount, 1);
});

test('subagent tool calls do not replace the role current tool; idle notification is not needs input', () => {
  const s = createState({ roles });
  reduce(s, ev({ type: 'tool_start', toolUseId: 'g', tool: 'Grep', sub: { id: 'a', type: 'Explore' } }));
  assert.equal(s.agents.implementer.tool, null);
  reduce(s, ev({ type: 'needs_input', kind: 'idle' }));
  assert.equal(s.agents.implementer.status, 'idle');
});

test('tokens: sum of the four counted fields, thinking shown apart', () => {
  const s = createState({ roles });
  reduce(s, ev({ type: 'tokens', input: 1, output: 10, cacheRead: 100, cacheCreation: 1000, thinking: 5, model: 'm' }));
  reduce(s, ev({ type: 'tokens', role: 'reviewer', input: 1, output: 1, cacheRead: 1, cacheCreation: 1 }));
  assert.equal(s.agents.implementer.tokens.total, 1111);
  assert.equal(s.agents.implementer.tokens.thinking, 5);
  assert.equal(s.tokensTotal, 1115);
});

test('handoffs upsert by id; edge counted once when both ends are known; human prompt is a handoff from me', () => {
  const s = createState({ roles });
  reduce(s, ev({ type: 'handoff', role: 'orchestrator', handoffId: 'h', from: 'orchestrator', to: null, channel: 'message', status: 'sent', sentTs: 0 }));
  assert.deepEqual(s.edges, {});
  reduce(s, ev({ type: 'handoff', role: 'orchestrator', handoffId: 'h', from: 'orchestrator', to: 'reviewer', channel: 'message', status: 'delivered', sentTs: 0, latencyMs: 5 }));
  reduce(s, ev({ type: 'handoff', role: 'orchestrator', handoffId: 'h', from: 'orchestrator', to: 'reviewer', channel: 'message', status: 'delivered', sentTs: 0, latencyMs: 5, snippet: 'x' }));
  assert.deepEqual(s.edges, { 'orchestrator>reviewer': 1 });
  assert.equal(s.handoffs.length, 1);
  assert.equal(s.handoffs[0].snippet, 'x');
  reduce(s, ev({ type: 'turn_start', role: 'orchestrator', origin: 'me', slashCommand: 'review-domain' }));
  assert.equal(s.edges['me>orchestrator'], 1);
  assert.equal(s.handoffs[1].snippet, '/review-domain');
});

test('note markers land on the ticket step', () => {
  const s = createState({ roles });
  reduce(s, ev({ type: 'note_write', role: 'orchestrator', ticket: 'T-1', step: '01-a', file: 'spec.md', markers: { specStatus: 'принят' } }));
  reduce(s, ev({ type: 'note_write', role: 'reviewer', ticket: 'T-1', step: '01-a', file: 'review.md', markers: { reviewVerdict: 'можно коммитить' } }));
  assert.equal(s.tickets['T-1'].steps['01-a'].status, 'принят');
  assert.equal(s.tickets['T-1'].steps['01-a'].verdict, 'можно коммитить');
  assert.deepEqual(s.current, { ticket: 'T-1', step: '01-a' });
});

/** State after the events, all of them of one role. @param {any[]} events */
const run = (events) => events.reduce((s, e) => reduce(s, ev(e)), createState({ roles }));
const subStart = (/** @type {number} */ ts, agentId = 'a') => ({ type: 'subagent_start', ts, agentId, agentType: 'general-purpose' });
const subStop = (/** @type {number} */ ts, agentId = 'a') => ({ type: 'subagent_stop', ts, agentId, agentType: 'general-purpose' });
const sub = { id: 'a', type: 'general-purpose' };
/** A turn that ends at 3000 while subagent `a` runs. */
const waiting = [
  { type: 'turn_start', ts: 1000, origin: 'message' }, subStart(2000), { type: 'turn_end', ts: 3000, durationMs: 2000 },
];
/** Two background subagents: the report of the first starts a turn while the second still runs. */
const overlap = [
  { type: 'turn_start', ts: 1000, origin: 'message' }, subStart(1500, 'a'), subStart(2000, 'b'),
  { type: 'turn_end', ts: 3000, durationMs: 2000 }, subStop(5000, 'a'), { type: 'turn_start', ts: 5100, origin: 'task' },
  { type: 'turn_end', ts: 7000, durationMs: 1900 },
];

test('subwait: a background subagent outlives the turn, the wait is not a turn', () => {
  const s = run(waiting);
  const a = s.agents.implementer;
  const turns = { count: 1, totalMs: 2000, lastMs: 2000 };
  assert.equal(a.status, 'idle');
  assert.equal(a.turnEndTs, 3000);
  assert.equal(agentStatus(a, 3000), 'subwait');
  assert.equal(subWaitStart(a, 3000), 3000);
  assert.deepEqual(a.turns, turns);
  reduce(s, ev({ type: 'tool_start', ts: 5000, toolUseId: 'g', tool: 'Grep', sub }));
  assert.equal(a.subs[0].lastTs, 5000);
  assert.equal(a.tool, null);
  assert.equal(a.toolCount, 0);
  reduce(s, ev(subStop(6000)));
  assert.deepEqual(a.subs, []);
  assert.equal(agentStatus(a, 6000), 'idle');
  assert.equal(subWaitStart(a, 6000), null);
  assert.deepEqual(a.turns, turns);
});

test('subwait: a subagent that stops before the turn ends changes nothing', () => {
  const start = { type: 'turn_start', ts: 1000, origin: 'message' };
  const end = { type: 'turn_end', ts: 4000, durationMs: 3000 };
  const withSub = run([start, subStart(2000), subStop(3000), end]).agents.implementer;
  const without = run([start, end]).agents.implementer;
  assert.equal(withSub.subagents.count, 1);
  without.subagents.count = 1;
  assert.deepEqual(withSub, without);
  assert.equal(withSub.subWaitTs, null);
  for (const now of [4000, 4001, 4000 + SUB_SILENCE_MS]) {
    assert.equal(agentStatus(withSub, now), 'idle');
    assert.equal(agentStatus(without, now), 'idle');
  }
});

test('subwait: a lost stop runs out after the silence limit with no new event; turn_start drops the entry', () => {
  const events = [...waiting, { type: 'tool_start', ts: 5000, toolUseId: 'g', tool: 'Grep', sub }];
  const limit = 5000 + SUB_SILENCE_MS;
  const a = run(events).agents.implementer;
  assert.equal(agentStatus(a, limit - 1), 'subwait');
  assert.equal(agentStatus(a, limit), 'idle');
  assert.deepEqual(aliveSubs(a, limit), []);
  assert.equal(a.subs.length, 1);
  const turnAt = (/** @type {number} */ ts) => run([...events, { type: 'turn_start', ts, origin: 'me' }]).agents.implementer;
  assert.equal(turnAt(limit - 1).subs.length, 1);
  assert.equal(turnAt(limit).subs.length, 0);
});

test('subwait: a new turn does not end the wait for the second subagent', () => {
  const s = run(overlap.slice(0, -1));
  const a = s.agents.implementer;
  assert.equal(agentStatus(a, 5100), 'working');
  assert.equal(subWaitStart(a, 5100), null);
  reduce(s, ev(overlap.at(-1)));
  assert.equal(agentStatus(a, 7000), 'subwait');
  assert.equal(subWaitStart(a, 7000), 7000);
  assert.deepEqual(a.subs.map((/** @type {any} */ x) => x.id), ['b']);
});

test('subwait: session_end ends the wait; needs_input wins over it and gives it back', () => {
  const ended = run([...waiting, { type: 'session_end', ts: 4000 }]).agents.implementer;
  assert.deepEqual(ended.subs, []);
  assert.equal(ended.subWaitTs, null);
  assert.equal(agentStatus(ended, 4000), 'idle');

  const s = run([...waiting, { type: 'needs_input', ts: 4000, kind: 'permission', sub }]);
  const a = s.agents.implementer;
  assert.equal(agentStatus(a, 4000), 'needs_input');
  assert.equal(a.subs[0].lastTs, 4000);
  reduce(s, ev({ type: 'input_resolved', ts: 4500, sub }));
  assert.equal(agentStatus(a, 4500), 'subwait');
});

test('subwait: an unknown subagent id creates no entry; its tokens still count', () => {
  const s = run([{ type: 'tokens', ts: 1000, input: 1, output: 10, cacheRead: 100, cacheCreation: 1000, sub: { id: 'x', type: 'Explore' } }]);
  const a = s.agents.implementer;
  assert.deepEqual(a.subs, []);
  assert.equal(a.subagents.tokens.total, 1111);
  const before = structuredClone(a);
  reduce(s, ev(subStop(1000, 'x')));
  assert.deepEqual(a, before);
});

test('subwait: a repeated start replaces the entry', () => {
  const a = run([subStart(1000), subStart(4000)]).agents.implementer;
  assert.deepEqual(a.subs, [{ ...sub, startTs: 4000, lastTs: 4000 }]);
  assert.equal(a.subagents.count, 2);
});

test('subwait: a subagent started with no open turn is waited for from its own start', () => {
  for (const events of [[{ type: 'turn_end', ts: 1000 }, subStart(9000)], [subStart(9000)]]) {
    const a = run(events).agents.implementer;
    assert.equal(agentStatus(a, 9500), 'subwait');
    assert.equal(subWaitStart(a, 9500), 9000);
  }
});

test('subwait: a pool role never waits, its nested subagent is still listed', () => {
  const pool = { agentId: 'p', agentType: 'implementer', pool: true };
  const a = run([
    { type: 'subagent_start', ts: 1000, ...pool }, { ...subStart(2000, 'n'), nested: true },
    { type: 'subagent_stop', ts: 3000, ...pool },
  ]).agents.implementer;
  assert.equal(a.status, 'idle');
  assert.equal(a.pool, true);
  assert.equal(agentStatus(a, 3000), 'idle');
  assert.deepEqual(aliveSubs(a, 3000).map((x) => x.id), ['n']);
});

test('subwait: the state depends on events only, no clock is read', (t) => {
  const events = overlap.map(ev);
  const replay = () => events.reduce((s, e) => reduce(s, e), createState({ roles }));
  t.mock.method(Date, 'now', () => { throw new Error('clock read'); });
  const s = replay();
  assert.deepEqual(s, replay());
  const a = s.agents.implementer;
  assert.equal(agentStatus(a, 7000), 'subwait');
  assert.equal(aliveSubs(a, 7000).length, 1);
  assert.equal(subWaitStart(a, 7000), 7000);
});

test('subwait: the start does not move while the wait lasts', () => {
  assert.equal(run(waiting.slice(0, 2)).agents.implementer.subWaitTs, null);
  const s = run([...waiting, subStart(5000, 'b')]);
  const a = s.agents.implementer;
  assert.equal(subWaitStart(a, 5500), 3000);
  reduce(s, ev(subStop(6000, 'a')));
  assert.equal(subWaitStart(a, 6500), 3000);
  reduce(s, ev(subStop(7000, 'b')));
  assert.equal(a.subWaitTs, null);
  assert.equal(subWaitStart(a, 7000), null);

  const again = run([...waiting, subStart(4000)]).agents.implementer;
  assert.equal(subWaitStart(again, 4000), 3000);
});

test('subwait: after a lost stop ran out a new subagent starts a new wait', () => {
  const limit = 2000 + SUB_SILENCE_MS;
  const startAt = (/** @type {number} */ ts) => subWaitStart(run([...waiting, subStart(ts, 'b')]).agents.implementer, ts);
  assert.equal(startAt(limit), limit);
  assert.equal(startAt(limit - 1), 3000);
});

test('subwait: a new turn clears the start, a message mixed into a turn does not', () => {
  const turn = { type: 'turn_start', ts: 4000, origin: 'task' };
  assert.equal(run([...waiting, turn]).agents.implementer.subWaitTs, null);
  assert.equal(run([...waiting, { ...turn, continued: true }]).agents.implementer.subWaitTs, 3000);
});

test('subwait: a subagent silent at the end of the turn is waited for from that end once it shows up', () => {
  const end = 2000 + SUB_SILENCE_MS + 1000;
  const s = run([
    { type: 'turn_start', ts: 1000, origin: 'message' }, subStart(2000), { type: 'turn_end', ts: end, durationMs: end - 1000 },
  ]);
  const a = s.agents.implementer;
  assert.equal(agentStatus(a, end), 'idle');
  assert.equal(subWaitStart(a, end), null);
  reduce(s, ev({ type: 'tool_start', ts: end + 1000, toolUseId: 'g', tool: 'Grep', sub }));
  assert.equal(agentStatus(a, end + 1000), 'subwait');
  assert.equal(subWaitStart(a, end + 1000), end);
});

const toolStart = (/** @type {number} */ ts) => ({ type: 'tool_start', ts, toolUseId: 'g', tool: 'Grep', sub });
/** Waits collected from the events, all of one role. @param {any[]} events */
const track = (events) => {
  const t = createWaitTracker();
  for (const e of events) t.push(ev(e));
  return t;
};
const spansOf = (/** @type {any[]} */ events) => track(events).spans('implementer');
/** The start holds while one of two subagents stops. */
const steady = [...waiting, subStart(5000, 'b'), subStop(6000, 'a'), subStop(7000, 'b')];

test('subwait: a skill of a plain subagent is counted but is not the role current skill', () => {
  const s = run([...waiting, { type: 'skill', ts: 4000, name: 'code-review', sub }]);
  assert.equal(s.agents.implementer.skill, null);
  assert.equal(s.agents.implementer.skills['code-review'], 1);
  const own = run([waiting[0], { type: 'skill', ts: 2000, name: 'code-review' }]);
  assert.equal(own.agents.implementer.skill, 'code-review');
});

test('subwait: tracker gives one span from the end of the turn to the stop', () => {
  const events = [...waiting, toolStart(5000), subStop(6000)];
  const [running] = spansOf(waiting);
  assert.equal(running.cap, null);
  assert.equal(waitEnd(running, 4000), 4000);
  const spans = spansOf(events);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].start, 3000);
  assert.equal(spans[0].cap, 6000);
  for (const now of [6000, 6001, 6000 + SUB_SILENCE_MS]) assert.equal(waitEnd(spans[0], now), 6000);
});

test('subwait: tracker has nothing to draw for a subagent that stops before the turn ends', () => {
  const spans = spansOf([waiting[0], subStart(2000), subStop(2500), waiting[2]]);
  assert.deepEqual(spans.filter((s) => waitEnd(s, 9000) > s.start), []);
});

test('subwait: tracker splits the wait by a turn in between', () => {
  const spans = spansOf([...overlap, subStop(9000, 'b')]);
  assert.deepEqual(spans.map((s) => [s.start, s.cap]), [[3000, 5100], [7000, 9000]]);
  assert.ok(spans.every((s) => 'b' in s.subs));
  assert.equal(waitEnd(spans[0], 9000 + 2 * SUB_SILENCE_MS), 5100);
});

test('subwait: a finished bar does not shrink when its subagent goes on', () => {
  const t = track([...waiting, { type: 'turn_start', ts: 63_000, origin: 'me' }]);
  const [span] = t.spans('implementer');
  const late = 2000 + SUB_SILENCE_MS + 1;
  assert.equal(waitEnd(span, 63_000), 63_000);
  t.push(ev(toolStart(90_000)));
  assert.equal(waitEnd(span, 63_000), 63_000);
  assert.equal(waitEnd(span, late), 63_000);
  t.push(ev(subStop(120_000)));
  assert.equal(waitEnd(span, 63_000), 63_000);
  assert.equal(waitEnd(span, late), 63_000);
});

test('subwait: a subagent started again inside a wait loses its old stop', () => {
  const spans = spansOf([
    waiting[0], subStart(2000, 'a'), subStart(2500, 'b'), waiting[2],
    subStop(6000, 'a'), subStart(7000, 'a'), subStop(8000, 'b'), toolStart(20_000),
  ]);
  assert.equal(spans.length, 1);
  assert.equal(waitEnd(spans[0], 21_000), 21_000);
});

test('subwait: tracker keeps one span while the start does not move', () => {
  const spans = spansOf(steady);
  assert.deepEqual(spans.map((s) => [s.start, s.cap]), [[3000, 7000]]);
  assert.deepEqual(Object.values(spans[0].subs).map((s) => s.type), ['general-purpose', 'general-purpose']);
});

test('subwait: a bar with a lost stop shortens to the last sign of life', () => {
  const [span] = spansOf(waiting);
  const limit = 2000 + SUB_SILENCE_MS;
  assert.equal(waitEnd(span, limit - 1), limit - 1);
  assert.equal(subEnd(span.subs.a, limit), 2000);
  assert.equal(waitEnd(span, limit), 2000);
  const [seen] = spansOf([...waiting, toolStart(5000)]);
  assert.equal(waitEnd(seen, 5000 + SUB_SILENCE_MS), 5000);
});

test('subwait: tracker caps the wait at session_end and skips a pool role', () => {
  const [span] = spansOf([...waiting, { type: 'session_end', ts: 4000 }]);
  assert.equal(span.cap, 4000);
  const pool = { agentId: 'p', agentType: 'implementer', pool: true };
  assert.deepEqual(spansOf([
    { type: 'subagent_start', ts: 1000, ...pool }, { ...subStart(2000, 'n'), nested: true }, { type: 'subagent_stop', ts: 3000, ...pool },
  ]), []);
});

test('subwait: tracker and reducer agree on the start after every event', () => {
  const agree = (/** @type {any[]} */ events) => {
    const s = createState({ roles });
    const t = createWaitTracker();
    for (const e of events.map(ev)) {
      reduce(s, e);
      t.push(e);
      const open = t.spans('implementer').filter((x) => x.cap === null);
      const start = subWaitStart(s.agents.implementer, e.ts);
      assert.deepEqual(open.map((x) => x.start), start === null ? [] : [start], JSON.stringify(e));
    }
  };
  agree([...waiting, toolStart(5000), subStop(6000)]);
  agree([...overlap, subStop(9000, 'b')]);
  agree(steady);
});

test('subwait: tracker stores no content', () => {
  const marker = 'SECRET-MARKER';
  const t = track([
    ...waiting, { ...toolStart(4000), tool: marker, target: marker, snippet: marker },
    { ...subStart(5000, 'b'), prompt: marker }, { type: 'turn_start', ts: 6000, origin: 'task', snippet: marker },
  ]);
  const spans = t.spans('implementer');
  assert.equal(spans.length, 1);
  assert.ok(!JSON.stringify(spans).includes(marker));
  for (const s of spans) assert.ok(!JSON.stringify(s).includes(marker));
});

test('project: from the event, else the folder of cwd; the latest start wins, a start without one keeps it', () => {
  const s = createState({ roles });
  assert.equal(s.project, null);
  reduce(s, ev({ type: 'session_start', session: 'a' }));
  assert.equal(s.project, null);
  assert.equal(s.sessions.a.project, undefined);
  reduce(s, ev({ type: 'session_start', session: 'a', cwd: '/w/acme-shop/sub', project: 'acme-shop' }));
  assert.equal(s.project, 'acme-shop');
  // A log written before M7: the last segment of cwd, a trailing slash too.
  reduce(s, ev({ type: 'session_start', session: 'b', role: 'reviewer', cwd: '/w/old-blog/' }));
  assert.equal(s.project, 'old-blog');
  reduce(s, ev({ type: 'session_start', session: 'c', role: 'reviewer' }));
  assert.equal(s.project, 'old-blog');
  assert.deepEqual([s.sessions.a.project, s.sessions.b.project, s.sessions.c.project], ['acme-shop', 'old-blog', undefined]);
  // A pool subagent's compaction names the project but adds no session.
  reduce(s, ev({ type: 'session_start', session: 'p', pool: true, project: 'pool-proj' }));
  assert.equal(s.project, 'pool-proj');
  assert.equal(s.sessions.p, undefined);
});

// Waiting for background commands (SPEC 6.1.2).
const BG = { shell: 1, monitor: 1 };
/** A turn that ends at 3000 with a shell and a monitor still running. */
const bgTurn = [{ type: 'turn_start', ts: 1000, origin: 'message' }, { type: 'turn_end', ts: 3000, durationMs: 2000, bg: BG }];
const H24 = 24 * 60 * 60 * 1000;

test('bgwait: a turn end with bg waits from its ts; the wait is not a turn', () => {
  const a = run(bgTurn).agents.implementer;
  assert.equal(a.status, 'idle');
  assert.equal(agentStatus(a, 3000), 'bgwait');
  assert.equal(a.bgWaitTs, 3000);
  assert.equal(bgWaitStart(a, 3000), 3000);
  assert.deepEqual(a.bg, BG);
  const plain = run(bgTurn.map(({ bg, ...e }) => e)).agents.implementer;
  assert.deepEqual(a.turns, plain.turns);
  assert.equal(agentStatus(plain, 3000), 'idle');
  assert.equal(bgWaitStart(plain, 3000), null);
});

test('bgwait: no time limit, still waiting a day later with no event', () => {
  const a = run(bgTurn).agents.implementer;
  assert.equal(agentStatus(a, 3000 + H24), 'bgwait');
  assert.equal(bgWaitStart(a, 3000 + H24), 3000);
});

test('bgwait: ended by turn_start, session_end, a turn_end without bg; kept by continued, session_start, a subagent turn_end', () => {
  const after = (/** @type {any} */ e) => run([...bgTurn, e]).agents.implementer;
  const cleared = (/** @type {any} */ a) => a.bg === null && a.bgWaitTs === null;
  assert.ok(cleared(after({ type: 'turn_start', ts: 4000, origin: 'task' })));
  assert.ok(!cleared(after({ type: 'turn_start', ts: 4000, origin: 'message', continued: true })));
  assert.ok(!cleared(after({ type: 'session_start', ts: 4000, source: 'resume' })));
  assert.ok(cleared(after({ type: 'session_end', ts: 4000 })));
  assert.ok(cleared(after({ type: 'turn_end', ts: 4000, durationMs: 1 })));
  const kept = after({ type: 'turn_end', ts: 4000, sub });
  assert.deepEqual([kept.bg, kept.bgWaitTs], [BG, 3000]);
  assert.equal(agentStatus(after({ type: 'session_end', ts: 4000 }), 4000), 'idle');
});

test('bgwait: a running subagent wins; its stop with no new turn leaves bgwait; so does a lost stop past the limit', () => {
  const both = [{ type: 'turn_start', ts: 1000, origin: 'message' }, subStart(2000), { type: 'turn_end', ts: 3000, durationMs: 2000, bg: BG }];
  const a = run(both).agents.implementer;
  assert.equal(agentStatus(a, 3000), 'subwait');
  assert.equal(bgWaitStart(a, 3000), null);
  assert.equal(agentStatus(a, 2000 + SUB_SILENCE_MS), 'bgwait');
  assert.equal(bgWaitStart(a, 2000 + SUB_SILENCE_MS), 3000);
  const stopped = run([...both, subStop(5000)]).agents.implementer;
  assert.equal(agentStatus(stopped, 5000), 'bgwait');
});

test('bgwait: needs_input wins; a pool role with bg stored is idle', () => {
  const s = run(bgTurn);
  reduce(s, ev({ type: 'needs_input', ts: 4000, kind: 'permission' }));
  assert.equal(agentStatus(s.agents.implementer, 4000), 'needs_input');
  const pool = { agentId: 'p', agentType: 'implementer', pool: true };
  const p = run([...bgTurn, { type: 'subagent_start', ts: 4000, ...pool }, { type: 'subagent_stop', ts: 5000, ...pool }]).agents.implementer;
  assert.equal(p.pool, true);
  assert.deepEqual(p.bg, BG);
  assert.equal(agentStatus(p, 5000), 'idle');
  assert.equal(bgWaitStart(p, 5000), null);
});

test('bgwait: a log without bg leaves both fields null and never gives bgwait', () => {
  const lists = [waiting, overlap, steady, [...waiting, { type: 'session_end', ts: 4000 }]];
  for (const list of lists) {
    const s = createState({ roles });
    for (const e of list.map(ev)) {
      reduce(s, e);
      for (const a of Object.values(s.agents)) {
        assert.deepEqual([a.bg, a.bgWaitTs], [null, null]);
        for (const now of [e.ts, e.ts + SUB_SILENCE_MS, e.ts + H24]) assert.notEqual(agentStatus(a, now), 'bgwait');
      }
    }
  }
});

const bgSpansOf = (/** @type {any[]} */ events) => track(events).bgSpans('implementer');

test('bgwait: tracker gives one span per wait, closed by turn_start or session_end', () => {
  assert.deepEqual(bgSpansOf(bgTurn), [{ start: 3000, end: null, bg: BG }]);
  assert.deepEqual(bgSpansOf([...bgTurn, { type: 'turn_start', ts: 5000, origin: 'task' }]), [{ start: 3000, end: 5000, bg: BG }]);
  assert.deepEqual(bgSpansOf([...bgTurn, { type: 'session_end', ts: 6000 }]), [{ start: 3000, end: 6000, bg: BG }]);
});

test('bgwait: a turn_end with bg during a wait closes the span at its ts and opens the next', () => {
  const later = { type: 'turn_end', ts: 8000, durationMs: 1, bg: { monitor: 1 } };
  assert.deepEqual(bgSpansOf([...bgTurn, later]), [
    { start: 3000, end: 8000, bg: BG }, { start: 8000, end: null, bg: { monitor: 1 } },
  ]);
});

test('bgwait: tracker has no span for a pool role; subagent waits are the same with bg added', () => {
  const pool = { agentId: 'p', agentType: 'implementer', pool: true };
  assert.deepEqual(bgSpansOf([{ type: 'subagent_start', ts: 1000, ...pool }, { type: 'subagent_stop', ts: 3000, ...pool }]), []);
  // A role that moves into the pool closes its span at that event.
  assert.deepEqual(bgSpansOf([...bgTurn, { type: 'subagent_start', ts: 4000, ...pool }]), [{ start: 3000, end: 4000, bg: BG }]);
  const withBg = (/** @type {any[]} */ list) => list.map((e) => (e.type === 'turn_end' ? { ...e, bg: { shell: 1 } } : e));
  for (const list of [waiting, overlap, steady]) assert.deepEqual(spansOf(withBg(list)), spansOf(list));
});

test('bgwait: replay of the same events gives the same state and the same spans', () => {
  const events = [...overlap, ...bgTurn.map((e) => ({ ...e, ts: e.ts + 10000 })), { type: 'turn_end', ts: 15000, durationMs: 1, bg: { shell: 2 } }].map(ev);
  const once = () => {
    const s = createState({ roles });
    const t = createWaitTracker();
    for (const e of events) {
      reduce(s, e);
      t.push(e);
    }
    return { s, spans: t.bgSpans('implementer') };
  };
  const [x, y] = [once(), once()];
  assert.deepEqual(x.s, y.s);
  assert.deepEqual(x.spans, y.spans);
  assert.equal(x.spans.length, 2);
});
