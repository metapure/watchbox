// @ts-check
// End to end: the demo scenario through Pipeline and a real Store, then a restart from events.jsonl.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Demo, PRIVACY_MARKER } from '../src/demo.js';
import { Pipeline } from '../src/pipeline.js';
import { agentStatus, createWaitTracker, waitEnd } from '../src/state.js';
import { Store } from '../src/store.js';
import { testConfig, tmpDir } from './helpers.js';

test('demo scenario: handoffs, statuses, privacy, restart', async () => {
  const cfg = testConfig();
  const dir = tmpDir();
  // Scenario time only (no real timers), so timing windows are deterministic under any machine load.
  const origin = Date.now();
  /** @type {Demo | undefined} */
  let demo;
  const clock = () => origin + (demo?.elapsedMs ?? 0);
  const store = new Store(dir);
  const p = new Pipeline({ config: cfg, store, clock, speed: Infinity });
  /** @type {string[]} */
  const statuses = [];
  /** @type {string[]} */
  const reviewer = [];
  /** @type {string[]} */
  const implementer = [];
  p.listeners.add(() => {
    const s = p.state.agents.implementer?.status;
    if (s && statuses.at(-1) !== s) statuses.push(s);
    const r = agentStatus(p.state.agents.reviewer, clock());
    if (reviewer.at(-1) !== r) reviewer.push(r);
    const i = agentStatus(p.state.agents.implementer, clock());
    if (implementer.at(-1) !== i) implementer.push(i);
  });
  demo = new Demo({ pipeline: p, clock, speed: Infinity, instant: true });
  await demo.run();
  demo.cleanup();
  const file = path.join(dir, 'events.jsonl');

  // Privacy: the marker planted in tool_input.content, new_string, Bash command and tool_response is not stored.
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes(PRIVACY_MARKER));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const events = text.trim().split('\n').map((l) => JSON.parse(l));
  for (const e of events) assert.ok(e.id && e.ts && e.type && e.role, JSON.stringify(e));

  // Every handoff of the scenario: 1 prompt + 13 messages (file writes folded into their pointer messages).
  const hs = p.state.handoffs;
  assert.equal(hs.length, 14, JSON.stringify(hs.map((/** @type {any} */ h) => [h.from, h.to, h.channel, h.path, h.status])));
  assert.ok(hs.every((/** @type {any} */ h) => h.status === 'delivered' && Number.isFinite(h.latencyMs)));
  assert.deepEqual(p.state.edges, {
    'me>orchestrator': 1, 'orchestrator>reviewer': 4, 'reviewer>orchestrator': 3,
    'orchestrator>implementer': 3, 'implementer>orchestrator': 3,
  });
  // The busy reviewer got one message by queue only (no new turn).
  const queuedOnly = events.filter((e) => e.type === 'message_delivered' && !e.consumed).length -
    events.filter((e) => e.type === 'message_delivered' && e.consumed).length;
  assert.equal(queuedOnly, 1);
  assert.deepEqual(statuses, ['idle', 'working', 'idle', 'working', 'needs_input', 'working', 'idle', 'working', 'idle', 'working', 'idle']);

  const step = p.state.tickets['TICKET-123'].steps['02-endpoint-x'];
  assert.equal(step.status, 'закоммичен abc1234');
  assert.equal(step.files['report.md'].lastRound, 2);
  assert.equal(p.state.agents.reviewer.skills['security-review'], 1);
  assert.equal(p.state.agents.reviewer.subagents.count, 2);
  // Step phases (SPEC 6.6) and rounds (SPEC 6.5) of the scenario.
  const ph = step;
  assert.deepEqual(ph.phases.map((/** @type {any} */ x) => x.phase + (x.round ?? '')),
    ['spec', 'spec-check', 'implement1', 'review1', 'fix2', 'review2', 'accept', 'done']);
  assert.deepEqual([ph.reportRound, ph.reviewRound, ph.reviewHandoffs, ph.specCheck], [2, 2, 2, true]);
  assert.deepEqual(Object.values(ph.rounds).map((/** @type {any} */ r) => r.verdict), ['нужны правки', 'можно коммитить']);
  assert.ok(['orchestrator', 'implementer', 'reviewer'].every((r) => ph.roles[r]?.weighted > 0 && ph.roles[r]?.ms > 0));
  // 3 subagent replies, each written twice: counted once, on the reviewer's subagents line.
  assert.equal(p.state.agents.reviewer.subagents.tokens.total, 3 * 12 + (550 + 700 + 850) + 9000 * 6 + 3 * 2500);
  assert.equal(events.filter((e) => e.type === 'tokens' && e.sub).length, 3);
  for (const r of ['orchestrator', 'implementer', 'reviewer']) {
    assert.ok(p.state.agents[r].tokens.total > 0);
    assert.ok(p.state.agents[r].turns.count > 0);
  }
  // The second subagent outlives its turn: the reviewer waits, then its report starts a turn (SPEC 6.1.1). The stop
  // and the new turn are two events at one moment, hence the idle in between.
  const wait = reviewer.indexOf('subwait');
  assert.deepEqual(reviewer.slice(wait, wait + 3), ['subwait', 'idle', 'working']);
  assert.equal(reviewer.lastIndexOf('subwait'), wait);
  const tracker = createWaitTracker();
  for (const e of events) tracker.push(e);
  const { lastTs } = p.state;
  const spans = tracker.spans('reviewer').filter((s) => waitEnd(s, lastTs) > s.start);
  assert.equal(spans.length, 1);
  const own = events.filter((e) => e.role === 'reviewer');
  const stop = own.find((e) => e.type === 'subagent_stop' && e.agentType === 'general-purpose');
  assert.ok(own.some((e) => e.type === 'turn_end' && e.ts === spans[0].start));
  assert.equal(waitEnd(spans[0], lastTs), stop.ts);
  assert.equal(own.slice(own.indexOf(stop)).find((e) => e.type === 'turn_start').origin, 'task');
  // The implementer's background command outlives its turn; its report starts the next one (SPEC 6.1.2).
  const bgAt = implementer.indexOf('bgwait');
  assert.deepEqual(implementer.slice(bgAt, bgAt + 2), ['bgwait', 'working']);
  assert.equal(implementer.lastIndexOf('bgwait'), bgAt);
  const bgSpans = tracker.bgSpans('implementer');
  assert.equal(bgSpans.length, 1);
  const impl = events.filter((e) => e.role === 'implementer');
  assert.deepEqual(impl.find((e) => e.type === 'turn_end' && e.ts === bgSpans[0].start)?.bg, { shell: 1 });
  assert.ok(impl.some((e) => e.type === 'turn_start' && e.origin === 'task' && e.ts === bgSpans[0].end));
  assert.deepEqual([tracker.bgSpans('reviewer'), tracker.bgSpans('orchestrator')], [[], []]);
  // Bash writes found by file change, with the right role.
  const bashWrites = events.filter((e) => e.type === 'note_write' && e.via === 'Bash').map((e) => `${e.role}:${e.file}`);
  assert.ok(bashWrites.includes('implementer:report.md'));
  assert.ok(bashWrites.includes('reviewer:review.md'));
  assert.ok(bashWrites.includes('orchestrator:spec.md'));

  // Restart: the same state from events.jsonl alone.
  const p2 = new Pipeline({ config: cfg, store: new Store(dir) });
  p2.restore(new Store(dir).readAll());
  assert.deepEqual(p2.state, p.state);
  // The page header names the demo project (SPEC 6).
  assert.equal(p.state.project, 'demo');
});

test('privacy through the Pipeline: background task fields and the last reply never reach events.jsonl', () => {
  const marker = 'BG_TASK_MARKER_7';
  const dir = tmpDir();
  const p = new Pipeline({ config: testConfig(), store: new Store(dir), speed: Infinity });
  const base = { session_id: 'sess-bg-1', cwd: dir };
  p.hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'implement endpoint X' });
  p.hook({
    ...base, hook_event_name: 'Stop', last_assistant_message: marker,
    background_tasks: [
      { id: marker, type: 'shell', status: 'running', description: marker, command: `sleep 1 # ${marker}` },
      { id: 'b0000002', type: marker, status: 'running', description: 'd', command: 'c' },
    ],
  });
  const text = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  assert.ok(text.includes('"bg":{"shell":1}'), text);
  assert.ok(!text.includes(marker));
});
