// @ts-check
// Alert rules (SPEC 6.7): which events raise a notification, one per wait, and its text. No process is run here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createAlerts } from '../src/alerts.js';
import { loadConfig } from '../src/config.js';
import { Pipeline } from '../src/pipeline.js';
import { SUB_SILENCE_MS } from '../src/state.js';
import { memStore, testConfig, tmpDir } from './helpers.js';

const ON = { enabled: true, on: ['input', 'turnEnd', 'idle'] };
const T = 1_000_000_000;
let n = 0;
const e = (/** @type {any} */ o) => ({ id: `e${n++}`, ts: T, session: 'sess0001-a', role: 'implementer', ...o });
const state = (/** @type {any} */ o = {}) => ({ project: null, sessions: { 'sess0001-a': { role: 'implementer', project: 'acme-shop' } }, agents: {}, ...o });
const perm = (/** @type {any} */ o = {}) => e({ type: 'needs_input', kind: 'permission', ...o });
const idle = (/** @type {any} */ o = {}) => e({ type: 'needs_input', kind: 'idle', notificationType: 'idle_prompt', ...o });
const turnStart = (/** @type {any} */ o = {}) => e({ type: 'turn_start', origin: 'me', ...o });
const turnEnd = (/** @type {any} */ o = {}) => e({ type: 'turn_end', durationMs: 1, ...o });

/** Feeds events with a state; returns the alerts raised. @param {ReturnType<typeof createAlerts>} a @param {any[]} evs */
function run(a, evs, st = state()) {
  return evs.map((ev) => a.feed(ev, st)).filter(Boolean);
}

test('text: every case of the SPEC 6.7 table; ticket and step, ticket only, none; no project is plain watchbox', () => {
  const cases = /** @type {[any, string][]} */ ([
    [perm(), 'ждёт разрешения'],
    [e({ type: 'needs_input', kind: 'question' }), 'задал вопрос'],
    [e({ type: 'needs_input', kind: 'other', notificationType: 'something_new' }), 'ждёт ответа'],
    [turnEnd(), 'закончил ход, ждёт вас'],
    [turnEnd({ failed: true }), 'ход оборвался ошибкой'],
    [idle(), 'простаивает'],
  ]);
  for (const [ev, what] of cases) {
    const got = createAlerts(ON).feed({ ...ev, ticket: 'TICKET-123', step: '01-endpoint-x' }, state());
    assert.deepEqual(got, {
      title: 'watchbox · acme-shop', body: `implementer: ${what} · TICKET-123 / 01-endpoint-x`,
      reason: ev.type === 'turn_end' ? 'turnEnd' : ev.kind === 'idle' ? 'idle' : 'input', session: 'sess0001-a',
    });
  }
  assert.equal(createAlerts(ON).feed(perm({ ticket: 'TICKET-123' }), state())?.body, 'implementer: ждёт разрешения · TICKET-123');
  assert.equal(createAlerts(ON).feed(perm(), state())?.body, 'implementer: ждёт разрешения');
  assert.equal(createAlerts(ON).feed(perm(), state({ sessions: {} }))?.title, 'watchbox');
});

test('one wait, one alert: the permission pair; idle after a reported turn end; idle after a handed-off turn once', () => {
  assert.equal(run(createAlerts(ON), [perm(), perm()]).length, 1);
  const a = createAlerts(ON);
  assert.deepEqual(run(a, [turnStart(), turnEnd(), idle()]).map((x) => x.reason), ['turnEnd']);
  const b = createAlerts(ON);
  const evs = [turnStart(), e({ type: 'message_sent', toRaw: 'reviewer' }), turnEnd(), idle(), idle()];
  assert.deepEqual(run(b, evs).map((x) => x.reason), ['idle']);
});

test('turn_start closes the wait, input_resolved changes nothing; continued neither closes it nor resets the count', () => {
  assert.equal(run(createAlerts(ON), [perm(), turnStart(), perm()]).length, 2);
  assert.equal(run(createAlerts(ON), [perm(), e({ type: 'input_resolved' }), perm()]).length, 1);
  assert.equal(run(createAlerts(ON), [perm(), turnStart({ continued: true }), perm()]).length, 1);
  const evs = [turnStart(), e({ type: 'message_sent' }), turnStart({ continued: true }), turnEnd()];
  assert.equal(run(createAlerts(ON), evs).length, 0);
});

test('a wait closes on the next tool_start of whoever opened it; tool_end closes nothing', () => {
  const X = { id: 'agX', type: 'Explore' };
  const Y = { id: 'agY', type: 'Explore' };
  const tool = (/** @type {string} */ type, /** @type {any} */ o = {}) => e({ type, toolUseId: 't', tool: 'Read', ...o });
  const stop = (/** @type {string} */ agentId) => e({ type: 'subagent_stop', agentId, agentType: 'Explore' });
  const count = (/** @type {any[]} */ evs) => run(createAlerts(ON), evs).length;
  // Opened by the session.
  assert.equal(count([perm(), tool('tool_end'), perm()]), 1);
  assert.equal(count([perm(), tool('tool_start'), perm()]), 2);
  assert.deepEqual(run(createAlerts(ON), [turnStart(), perm(), turnEnd()]).map((x) => x.reason), ['input', 'turnEnd']);
  assert.equal(count([perm(), tool('tool_start', { sub: X }), tool('tool_end', { sub: X }), perm()]), 1);
  // Opened by subagent X: only X's tool_start or stop closes it.
  const permX = perm({ sub: X, role: 'reviewer' });
  assert.equal(count([permX, tool('tool_start', { sub: X }), permX]), 2);
  assert.equal(count([permX, stop('agX'), permX]), 2);
  assert.equal(count([permX, tool('tool_end', { sub: X }), permX]), 1);
  assert.equal(count([permX, tool('tool_start'), turnEnd({ failed: true }), permX]), 2);
  assert.equal(count([permX, tool('tool_start', { sub: Y }), stop('agY'), permX]), 1);
  // With X's wait open the session's own reasons still alert.
  assert.deepEqual(run(createAlerts(ON), [turnStart(), permX, perm()]).map((x) => x.body), ['reviewer: ждёт разрешения', 'implementer: ждёт разрешения']);
  assert.deepEqual(run(createAlerts(ON), [turnStart(), permX, stop('agX'), turnEnd()]).map((x) => x.reason), ['input', 'turnEnd']);
  // turn_start clears the waits of the session and of its subagents.
  assert.equal(count([perm(), permX, turnStart(), perm(), permX]), 4);
});

test('an unattributed notification yields to any open wait; a subagent permission alerts beside the session wait', () => {
  const X = { id: 'agX', type: 'Explore' };
  const prompt = () => perm({ notificationType: 'permission_prompt' });
  const permX = perm({ sub: X, role: 'reviewer' });
  // The review's case: the handed-off turn ends silent, idle alerts, then the background subagent asks.
  const evs = [
    turnStart(), e({ type: 'message_sent' }), e({ type: 'subagent_start', agentId: 'agX', agentType: 'Explore' }),
    turnEnd({ ts: T + 1 }), idle({ ts: T + 2 }), { ...permX, ts: T + 3 }, prompt(),
  ];
  assert.deepEqual(run(createAlerts(ON), evs).map((x) => [x.reason, x.body]),
    [['idle', 'implementer: простаивает'], ['input', 'reviewer: ждёт разрешения']]);
  assert.equal(run(createAlerts(ON), [permX, prompt()]).length, 1);
  // The session asks, its subagent works on, the notification of the same prompt follows.
  assert.equal(run(createAlerts(ON), [perm(), e({ type: 'tool_start', toolUseId: 'r', tool: 'Read', sub: X }), prompt()]).length, 1);
});

test('a failed turn alerts although a message was sent and a subagent runs', () => {
  const evs = [
    turnStart(), e({ type: 'message_sent' }), e({ type: 'subagent_start', agentId: 'ag1', agentType: 'Explore' }),
    turnEnd({ failed: true }),
  ];
  assert.deepEqual(run(createAlerts(ON), evs).map((x) => x.body), ['implementer: ход оборвался ошибкой']);
});

test('subagents: running ones keep turn_end silent, stopped ones and the silence limit do not; tokens after stop do not revive', () => {
  const start = (ts = T, agentId = 'ag1', o = {}) => e({ type: 'subagent_start', ts, agentId, agentType: 'Explore', ...o });
  const stop = (ts = T, agentId = 'ag1') => e({ type: 'subagent_stop', ts, agentId, agentType: 'Explore' });
  const sub = { id: 'ag1', type: 'Explore' };
  const count = (/** @type {any[]} */ evs) => run(createAlerts(ON), [turnStart(), ...evs]).length;
  assert.equal(count([start(), turnEnd({ ts: T + 1 })]), 0);
  assert.equal(count([e({ type: 'tool_start', tool: 'Read', sub }), turnEnd({ ts: T + 1 })]), 0);
  assert.equal(count([start(), stop(T + 1), turnEnd({ ts: T + 2 })]), 1);
  // Tokens are emitted right after the stop, with the transcript time.
  assert.equal(count([start(), stop(T + 1), e({ type: 'tokens', ts: T + 2, sub }), turnEnd({ ts: T + 3 })]), 1);
  assert.equal(count([start(T), turnEnd({ ts: T + SUB_SILENCE_MS })]), 1);
  assert.equal(count([start(T), turnEnd({ ts: T + SUB_SILENCE_MS - 1 })]), 0);
  // An older transcript time does not move the last-seen time back.
  assert.equal(count([start(T), e({ type: 'tokens', ts: T + 5, sub }), e({ type: 'tokens', ts: T, sub }), turnEnd({ ts: T + 5 + SUB_SILENCE_MS - 1 })]), 0);
  // A pool run counts the same.
  assert.equal(count([start(T, 'pool1', { pool: true, role: 'reviewer' }), turnEnd({ ts: T + 1 })]), 0);
  // A new start of a stopped id runs again.
  assert.equal(count([start(), stop(T + 1), start(T + 2), turnEnd({ ts: T + 3 })]), 0);
  // A subagent's question is an input of the event's role.
  const got = run(createAlerts(ON), [e({ type: 'needs_input', kind: 'question', sub, role: 'reviewer', pool: true })]);
  assert.deepEqual(got.map((x) => [x.reason, x.body]), [['input', 'reviewer: задал вопрос']]);
});

test('sessions without a role: input alerts with the label or «без роли»; turn end and idle do not', () => {
  const o = { session: 'aaaa1111-x', role: 'other' };
  const st = state({ agents: { 'other:aaaa1111': { label: 'scratch' } } });
  assert.equal(run(createAlerts(ON), [perm(o)], st)[0].body, 'scratch: ждёт разрешения');
  assert.equal(run(createAlerts(ON), [perm(o)])[0].body, 'без роли: ждёт разрешения');
  assert.equal(run(createAlerts(ON), [turnStart(o), turnEnd(o), idle(o)], st).length, 0);
});

test('a hidden session without a role does not alert; showing all again brings it back', () => {
  const o = { session: 'aaaa1111-x', role: 'other' };
  const a = createAlerts(ON);
  assert.equal(run(a, [{ id: 'h', ts: T, type: 'role_hidden', target: 'other:aaaa1111', hidden: true }, perm(o)]).length, 0);
  assert.equal(run(a, [{ id: 'h2', ts: T, type: 'role_hidden', hidden: false }, perm(o)]).length, 1);
});

test('agent_completed and info notifications never alert', () => {
  const evs = [
    e({ type: 'needs_input', kind: 'idle', notificationType: 'agent_completed' }),
    e({ type: 'needs_input', kind: 'info', notificationType: 'auth_success' }),
  ];
  assert.equal(run(createAlerts(ON), evs).length, 0);
});

test('config: disabled is silent; a reason not in on is silent and opens no wait; no alerts or no on means all three', () => {
  assert.equal(run(createAlerts({ enabled: false }), [perm(), turnStart(), turnEnd()]).length, 0);
  const only = createAlerts({ enabled: true, on: ['input'] });
  assert.deepEqual(run(only, [turnStart(), turnEnd(), idle(), perm()]).map((x) => x.reason), ['input']);
  for (const cfg of [undefined, { enabled: true }]) {
    const evs = [perm(), turnStart(), turnEnd(), turnStart(), e({ type: 'message_sent' }), turnEnd(), idle()];
    assert.deepEqual(run(createAlerts(cfg), evs).map((x) => x.reason), ['input', 'turnEnd', 'idle']);
  }
});

test('restart: events fed without a state raise nothing and leave the same memory', () => {
  const lists = [
    [turnStart(), perm()],
    [turnStart(), e({ type: 'message_sent' })],
    [turnStart(), e({ type: 'subagent_start', agentId: 'ag1', agentType: 'Explore' })],
    [turnStart(), perm(), e({ type: 'input_resolved' })],
  ];
  for (const list of lists) {
    for (const next of [perm(), turnEnd({ ts: T + 1 }), idle()]) {
      const live = createAlerts(ON);
      const restored = createAlerts(ON);
      list.forEach((ev) => live.feed(ev, state()));
      assert.ok(list.every((ev) => restored.feed(ev) === null));
      assert.deepEqual(restored.feed(next, state()), live.feed(next, state()));
    }
  }
  // An open permission wait from the log: tool_end leaves it open, turn_end closes it; no input_resolved is needed.
  const restored = createAlerts(ON);
  [turnStart(), perm()].forEach((ev) => restored.feed(ev));
  const after = [
    e({ type: 'tool_end', toolUseId: 't', tool: 'Bash' }), perm({ notificationType: 'permission_prompt' }), turnEnd({ ts: T + 1 }),
  ];
  assert.deepEqual(run(restored, after).map((x) => x.reason), ['turnEnd']);
});

test('two projects: each session names its own; the argument stands in; never state.project', () => {
  const st = state({
    project: 'blog',
    sessions: { 'sess0001-a': { role: 'implementer', project: 'acme-shop' }, 'sess0002-b': { role: 'reviewer', project: 'blog' } },
  });
  const a = createAlerts(ON);
  assert.equal(a.feed(perm(), st)?.title, 'watchbox · acme-shop');
  assert.equal(a.feed(perm({ session: 'sess0002-b', role: 'reviewer' }), st)?.title, 'watchbox · blog');
  assert.equal(a.feed(perm({ session: 'sess0003-c' }), st, 'old-proj')?.title, 'watchbox · old-proj');
  assert.equal(a.feed(perm({ session: 'sess0004-d' }), st)?.title, 'watchbox');
});

test('a project name with quotes and a backslash reaches the title unchanged', () => {
  const name = 'acme "shop" it\'s \\ x';
  const got = createAlerts(ON).feed(perm(), state({ sessions: { 'sess0001-a': { role: 'implementer', project: name } } }));
  assert.equal(got?.title, `watchbox · ${name}`);
});

test('privacy: no field of an alerting event but role, kind, ticket and step reaches the text', () => {
  const M = 'PRIVACY-M-5a1b77';
  const leak = { snippet: M, toRaw: M, command: M, message: M, text: M, name: M, cwd: `/w/${M}` };
  const evs = [perm(leak), e({ type: 'needs_input', kind: 'question', ...leak }), turnEnd(leak), idle(leak)];
  for (const ev of evs) {
    const got = createAlerts(ON).feed(ev, state());
    assert.ok(got, ev.type);
    assert.ok(!got.title.includes(M) && !got.body.includes(M), JSON.stringify(got));
  }
});

test('through the Pipeline: a subagent tool call inside a permission wait does not raise a second alert', () => {
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  const alerts = createAlerts(ON);
  /** @type {any[]} */
  const got = [];
  p.listeners.add((ev) => {
    const x = alerts.feed(ev, p.state);
    if (x) got.push(x);
  });
  const root = path.join(tmpDir(), 'acme-shop');
  fs.mkdirSync(path.join(root, '.claude', 'notes'), { recursive: true });
  const base = { session_id: 'sess0001-a', cwd: root, agent_type: 'implementer' };
  const hook = (/** @type {string} */ name, /** @type {any} */ o = {}) => p.hook({ ...base, hook_event_name: name, ...o });
  const sub = { agent_id: 'agX', agent_type: 'Explore' };
  hook('SessionStart', { source: 'startup' });
  hook('UserPromptSubmit', { prompt: 'implement endpoint X' });
  const agent = { subagent_type: 'Explore', run_in_background: true, prompt: 'look around', description: 'look' };
  hook('PreToolUse', { tool_name: 'Agent', tool_input: agent, tool_use_id: 'a1' });
  hook('SubagentStart', sub);
  hook('PostToolUse', { tool_name: 'Agent', tool_input: agent, tool_use_id: 'a1', tool_response: {} });
  hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  hook('PreToolUse', { ...sub, tool_name: 'Read', tool_input: { file_path: path.join(root, 'x.js') }, tool_use_id: 'r1' });
  hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  assert.deepEqual(got.map((x) => x.reason), ['input']);
});

test('through the Pipeline: a parallel tool result inside a permission wait does not raise a second alert', () => {
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  const alerts = createAlerts(ON);
  /** @type {any[]} */
  const got = [];
  p.listeners.add((ev) => {
    const x = alerts.feed(ev, p.state);
    if (x) got.push(x);
  });
  const root = path.join(tmpDir(), 'acme-shop');
  fs.mkdirSync(path.join(root, '.claude', 'notes'), { recursive: true });
  const base = { session_id: 'sess0001-a', cwd: root, agent_type: 'implementer' };
  const hook = (/** @type {string} */ name, /** @type {any} */ o = {}) => p.hook({ ...base, hook_event_name: name, ...o });
  const read = (/** @type {string} */ f) => ({ tool_name: 'Read', tool_input: { file_path: path.join(root, f) } });
  hook('SessionStart', { source: 'startup' });
  hook('UserPromptSubmit', { prompt: 'implement endpoint X' });
  hook('PreToolUse', { ...read('a.js'), tool_use_id: 'r1' });
  hook('PreToolUse', { ...read('b.js'), tool_use_id: 'r2' });
  hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  hook('PostToolUse', { ...read('a.js'), tool_use_id: 'r1', tool_response: {} });
  hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  assert.deepEqual(got.map((x) => x.reason), ['input']);
});

test('privacy: prompt, Bash, file content and message text never reach an alert; the first marker is not stored', () => {
  const A = 'PRIVACY-A-7f3e91';
  const B = 'PRIVACY-B-2c8d40';
  const store = memStore();
  const p = new Pipeline({ config: testConfig(), store });
  const alerts = createAlerts(ON);
  /** @type {any[]} */
  const got = [];
  p.listeners.add((ev) => {
    const x = alerts.feed(ev, p.state);
    if (x) got.push(x);
  });
  const root = path.join(tmpDir(), 'acme-shop');
  fs.mkdirSync(path.join(root, '.claude', 'notes'), { recursive: true });
  const base = { session_id: 'sess0001-a', cwd: root, agent_type: 'implementer' };
  const hook = (/** @type {string} */ name, /** @type {any} */ o = {}) => p.hook({ ...base, hook_event_name: name, ...o });
  const tool = (/** @type {string} */ name, /** @type {any} */ input, /** @type {string} */ id) => {
    hook('PreToolUse', { tool_name: name, tool_input: input, tool_use_id: id });
    hook('PostToolUse', { tool_name: name, tool_input: input, tool_use_id: id, tool_response: { output: A } });
  };
  hook('SessionStart', { source: 'startup' });
  hook('UserPromptSubmit', { prompt: `implement endpoint X ${A}` });
  tool('Bash', { command: `echo ${A}` }, 't1');
  tool('Write', { file_path: path.join(root, 'src', 'x.js'), content: A }, 't2');
  tool('Edit', { file_path: path.join(root, 'src', 'x.js'), old_string: 'a', new_string: A }, 't3');
  tool('SendMessage', { to: 'reviewer', message: `see ${B}`, summary: 'see' }, 't4');
  hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: `rm ${A}` } });
  hook('Notification', { notification_type: 'permission_prompt', message: `allow rm ${A}?` });
  hook('Stop', { stop_hook_active: false });
  hook('UserPromptSubmit', { prompt: `again ${A}` });
  hook('Stop', { stop_hook_active: false });

  // The first turn sent a message, so its end is silent; the second one alerts.
  assert.ok(store.events.some((ev) => ev.type === 'message_sent'));
  assert.deepEqual(got.map((x) => x.reason), ['input', 'turnEnd']);
  assert.equal(got[0].title, 'watchbox · acme-shop');
  for (const x of got) for (const m of [A, B]) assert.ok(!x.title.includes(m) && !x.body.includes(m), JSON.stringify(x));
  assert.ok(!JSON.stringify(store.events).includes(A));
});

test('the default config turns all three reasons on', () => {
  const cfg = loadConfig({ dataDir: tmpDir() });
  assert.equal(cfg.alerts.enabled, true);
  assert.deepEqual(cfg.alerts.on, ['input', 'turnEnd', 'idle']);
});
