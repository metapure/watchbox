// @ts-check
// Pool mode (SPEC 2.7): one orchestrator session runs implementer and reviewer as subagents.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Demo, PRIVACY_MARKER } from '../src/demo.js';
import { parseAgentMessages } from '../src/handoffs.js';
import { Pipeline } from '../src/pipeline.js';
import { shownRoles } from '../src/state.js';
import { Store } from '../src/store.js';
import { memStore, testConfig, tmpDir } from './helpers.js';

test('agent-message parsing drops the hand-back preamble and the report indent', () => {
  const [m] = parseAgentMessages('Another Claude session sent a message:\n<agent-message from="a1b2">\n'
    + '[Subagent hand-back] The text below is the final report. The report follows:\n  line one\n    nested\n</agent-message>');
  assert.equal(m.agentId, 'a1b2');
  assert.equal(m.body, 'line one\n  nested\n');
});

test('pool demo: roles from subagent types, handoffs, phases, privacy, restart', async () => {
  const cfg = testConfig();
  const dir = tmpDir();
  const origin = Date.now();
  /** @type {Demo | undefined} */
  let demo;
  const clock = () => origin + (demo?.elapsedMs ?? 0);
  const p = new Pipeline({ config: cfg, store: new Store(dir), clock, speed: Infinity });
  /** @type {number[]} */
  const parallel = [];
  p.listeners.add(() => parallel.push(Object.keys(p.state.agents.reviewer?.active ?? {}).length));
  demo = new Demo({ pipeline: p, clock, speed: Infinity, instant: true, scenario: 'pool' });
  await demo.run();
  demo.cleanup();

  const text = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  assert.ok(!text.includes(PRIVACY_MARKER));
  const events = text.trim().split('\n').map((l) => JSON.parse(l));
  // Everything came from one session.
  assert.equal(new Set(events.map((e) => e.session).filter(Boolean)).size, 1);

  // A report handed back is not the human: one prompt by "me", the rest are hand-backs.
  const origins = events.filter((e) => e.type === 'turn_start').map((e) => e.origin);
  assert.equal(origins.filter((o) => o === 'me').length, 1);
  assert.equal(origins.filter((o) => o === 'agent').length, 8);

  const st = p.state;
  assert.deepEqual(st.edges, {
    'me>orchestrator': 1, 'orchestrator>reviewer': 4, 'reviewer>orchestrator': 4,
    'orchestrator>implementer': 3, 'implementer>orchestrator': 3, 'orchestrator>qa': 1, 'qa>orchestrator': 1,
  });
  assert.ok(st.handoffs.every((/** @type {any} */ h) => h.status === 'delivered'));

  // Notes written inside a subagent belong to its role, so the file routes and phase rules apply as with sessions.
  const writes = events.filter((e) => e.type === 'note_write').map((e) => `${e.role}:${e.file}`);
  assert.ok(writes.includes('reviewer:review.md'));
  assert.ok(writes.includes('implementer:report.md'));
  assert.ok(!writes.includes('orchestrator:review.md'));
  const step = st.tickets['TICKET-123'].steps['03-endpoint-y'];
  assert.deepEqual(step.phases.map((/** @type {any} */ x) => x.phase + (x.round ?? '')),
    ['spec', 'spec-check', 'implement1', 'review1', 'fix2', 'review2', 'qa1', 'accept', 'done']);
  assert.deepEqual([step.reportRound, step.reviewRound, step.reviewHandoffs, step.specCheck, step.qaHandoffs], [2, 2, 2, true, 1]);

  // Pool roles: runs are their turns, tokens are their own; two reviewers ran at once.
  const { orchestrator: o, implementer: i, reviewer: r } = st.agents;
  assert.deepEqual([o.pool, i.pool, r.pool], [false, true, true]);
  assert.deepEqual([i.turns.count, r.turns.count], [3, 4]);
  assert.deepEqual([i.calls.length, r.calls.length], [3, 4]);
  assert.ok(i.calls.every((/** @type {any} */ c) => c.end !== null));
  assert.ok(i.tokens.total > 0 && r.tokens.total > 0);
  assert.equal(Math.max(...parallel), 2);
  assert.deepEqual([i.status, r.status], ['idle', 'idle']);
  // QA is an optional role: drawn only once it ran.
  assert.deepEqual([st.agents.qa.pool, st.agents.qa.calls.length], [true, 1]);
  assert.deepEqual(shownRoles(st), ['orchestrator', 'implementer', 'reviewer', 'qa']);
  // Explore is not a role: it stays a subagent line of the orchestrator.
  assert.equal(o.subagents.count, 1);
  // A pool subagent's compaction does not give its model to the orchestrator.
  assert.equal(o.model, 'claude-opus-5-5');
  assert.equal(r.model, 'claude-sonnet-5-5');

  const p2 = new Pipeline({ config: cfg, store: new Store(dir) });
  p2.restore(new Store(dir).readAll());
  assert.deepEqual(p2.state, p.state);
});

test('SendMessage to a pool subagent: by id to its role; delivered at once if it is running', () => {
  const cfg = testConfig();
  const store = memStore();
  const p = new Pipeline({ config: cfg, store });
  const base = { session_id: 'o1', cwd: tmpDir(), agent_type: 'orchestrator' };
  p.hook({ ...base, hook_event_name: 'SessionStart', source: 'startup' });
  p.hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'aimpl', agent_type: 'implementer' });
  p.hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_use_id: 't1', tool_input: { to: 'aimpl', message: 'ещё одно' } });
  const h = p.state.handoffs.at(-1);
  assert.deepEqual([h.from, h.to, h.status], ['orchestrator', 'implementer', 'delivered']);
  // A tool call inside the subagent counts for the implementer, not for the orchestrator.
  p.hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 't2', tool_input: { file_path: 'x' }, agent_id: 'aimpl', agent_type: 'implementer' });
  assert.equal(p.state.agents.implementer.toolCount, 1);
  assert.equal(p.state.agents.orchestrator.toolCount, 1);
});

test('an optional role (QA) is not drawn before it shows up: the three-session triangle stays', () => {
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  assert.ok(p.state.roles.find((/** @type {any} */ r) => r.id === 'qa').optional);
  assert.deepEqual(shownRoles(p.state), ['orchestrator', 'implementer', 'reviewer']);
});

test('self-orchestrator is an alias of orchestrator: same node, and its subagents still form the pool', () => {
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  const base = { session_id: 's1', cwd: tmpDir(), agent_type: 'self-orchestrator' };
  p.hook({ ...base, hook_event_name: 'SessionStart', source: 'startup' });
  p.hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'arev', agent_type: 'reviewer' });
  assert.equal(p.state.sessions.s1.role, 'orchestrator');
  assert.deepEqual(Object.keys(p.state.agents).sort(), ['orchestrator', 'reviewer']);
  assert.equal(p.state.agents.reviewer.pool, true);
});

test('a subagent of a pool run belongs to that run\'s role, not to the session that hosts the pool', () => {
  const store = memStore();
  const p = new Pipeline({ config: testConfig(), store });
  const base = { session_id: 's1', cwd: tmpDir(), agent_type: 'orchestrator' };
  const impl = { agent_id: 'aimpl', agent_type: 'implementer' };
  p.hook({ ...base, hook_event_name: 'SessionStart', source: 'startup' });
  p.hook({ ...base, hook_event_name: 'SubagentStart', ...impl });
  p.hook({ ...base, ...impl, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't1', tool_input: { subagent_type: 'general-purpose', prompt: 'проверь в браузере' } });
  p.hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'agp', agent_type: 'general-purpose' });
  // The orchestrator's own Explore, with no Agent call of a pool run before it, stays the orchestrator's.
  p.hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'aexp', agent_type: 'Explore' });
  p.hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 't2', tool_input: { file_path: 'x' }, agent_id: 'agp', agent_type: 'general-purpose' });
  const ag = p.state.agents;
  assert.deepEqual(ag.implementer.subs.map((/** @type {any} */ x) => x.type), ['general-purpose']);
  assert.deepEqual(ag.orchestrator.subs.map((/** @type {any} */ x) => x.type), ['Explore']);
  assert.equal(store.events.find((e) => e.type === 'tool_start' && e.tool === 'Read')?.role, 'implementer');

  const p2 = new Pipeline({ config: testConfig(), store: memStore() });
  p2.restore(store.events);
  assert.equal(p2.sessions.get('s1')?.role, 'orchestrator');
  p2.hook({ ...base, hook_event_name: 'SubagentStop', agent_id: 'agp', agent_type: 'general-purpose' });
  assert.deepEqual(p2.state.agents.implementer.subs, []);
  assert.equal(p2.state.agents.orchestrator.subs.length, 1);
});
