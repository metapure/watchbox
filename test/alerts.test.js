// @ts-check
// Alert rules (SPEC 6.7): which events raise a notification, one per wait, and its text; the osascript call and its
// wiring into serve. No real process runs: every test injects the process launcher.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import S from '../public/strings.js';
import { attachAlerts, createAlerts, notify } from '../src/alerts.js';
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
      loud: ev.kind !== 'idle',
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

// Loud and quiet (SPEC 6.7): session A is the implementer whose turn ends, B is another session of the project.
const B = 'sess0002-b';
// Session and role go last: the event builders above fill in session A.
const b = (/** @type {any} */ o = {}, role = 'reviewer') => ({ ...e(o), session: B, role });
const two = (/** @type {any} */ bSession = { role: 'reviewer', project: 'acme-shop' }) =>
  state({ sessions: { 'sess0001-a': { role: 'implementer', project: 'acme-shop' }, [B]: bSession } });
/** Loudness of A's turn end after the given events. @param {any[]} before @param {any} [st] */
function loudAfter(before, st = two()) {
  const a = createAlerts(ON);
  run(a, before, st);
  const got = run(a, [turnStart(), turnEnd({ ts: T + 1 })], st);
  assert.equal(got.length, 1);
  return got[0].loud;
}

test('loud per reason: input always, a failed turn even while another role works, idle never', () => {
  const st = two();
  const a = createAlerts(ON);
  run(a, [b(turnStart())], st);
  assert.equal(a.feed(perm(), st)?.loud, true);
  assert.equal(createAlerts(ON).feed(idle(), st)?.loud, false);
  assert.equal(a.feed(turnEnd({ failed: true }), st)?.loud, true);
});

test('turn end: loud alone; quiet while another role of the project is in a turn; loud again after its turn end', () => {
  assert.equal(loudAfter([]), true);
  assert.equal(loudAfter([b(turnStart())]), false);
  assert.equal(loudAfter([b(turnStart()), b(e({ type: 'message_sent' })), b(turnEnd())]), true);
});

test('turn end: quiet while another role runs a subagent outside a turn; loud after its subagent_stop', () => {
  const start = b({ type: 'subagent_start', agentId: 'ag1' });
  assert.equal(loudAfter([start]), false);
  assert.equal(loudAfter([start, b({ type: 'subagent_stop', agentId: 'ag1' })]), true);
});

test('turn end stays loud: other project, role-less, silent role, unknown project, ended session, same role, me', () => {
  assert.equal(loudAfter([b(turnStart())], two({ role: 'reviewer', project: 'other-shop' })), true, 'other project');
  assert.equal(loudAfter([b(turnStart(), 'other')], two({ role: 'other', project: 'acme-shop' })), true, 'role-less');
  // A's turn end is at T + 1: B's last event must be exactly the silence limit old.
  assert.equal(loudAfter([b(turnStart({ ts: T + 1 - SUB_SILENCE_MS }))]), true, 'silent role');
  assert.equal(loudAfter([b(turnStart())], state({ sessions: { 'sess0001-a': { role: 'implementer', project: 'acme-shop' } } })), true, 'unknown project');
  assert.equal(loudAfter([b(turnStart())], state({ sessions: {} })), true, 'unknown project on both sides');
  assert.equal(loudAfter([b(turnStart()), b({ type: 'session_end' })]), true, 'ended session');
  assert.equal(loudAfter([b(turnStart(), 'implementer')], two({ role: 'implementer', project: 'acme-shop' })), true, 'same role');
  const me = [b(turnStart(), 'other'), b({ type: 'note_write', path: 'TICKET-123/steps/01-x/spec.md' }, 'me')];
  assert.equal(loudAfter(me, two({ role: 'other', project: 'acme-shop' })), true, 'me');
});

test('project from session_start alone: a restore without state, then live events', () => {
  const a = createAlerts(ON);
  const restore = [
    e({ type: 'session_start', project: 'acme-shop', cwd: '/x/acme-shop' }),
    b({ type: 'session_start', cwd: '/x/acme-shop' }),
    b(turnStart()),
  ];
  for (const ev of restore) assert.equal(a.feed(ev), null);
  const st = state({ sessions: {} });
  assert.equal(run(a, [turnStart(), turnEnd({ ts: T + 1 })], st)[0].loud, false);
  run(a, [b(turnEnd({ ts: T + 2 }))], st);
  assert.equal(run(a, [turnStart({ ts: T + 3 }), turnEnd({ ts: T + 4 })], st)[0].loud, true);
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
  assert.equal(cfg.alerts.sound, 'Glass');
});

/** A process launcher that records its calls instead of running osascript. */
function fakeRun(/** @type {(cb: Function) => void} */ behave = (cb) => cb(null, '', '')) {
  /** @type {{ file: string, args: string[], opts: any }[]} */
  const calls = [];
  const run = /** @type {any} */ ((/** @type {string} */ file, /** @type {string[]} */ args, /** @type {any} */ opts, /** @type {Function} */ cb) => {
    calls.push({ file, args, opts });
    behave(cb);
  });
  return { calls, run };
}

/** A temp project with a notes root, and a hook sender for one session of it. */
function project(/** @type {Pipeline} */ p, name = 'acme-shop', session = 'sess0001-a') {
  const root = path.join(tmpDir(), name);
  fs.mkdirSync(path.join(root, '.claude', 'notes'), { recursive: true });
  const base = { session_id: session, cwd: root, agent_type: 'implementer' };
  return { root, hook: (/** @type {string} */ hook, /** @type {any} */ o = {}) => p.hook({ ...base, hook_event_name: hook, ...o }) };
}

const PERMISSION = { tool_name: 'Bash', tool_input: { command: 'npm test' } };
const PROMPT = { notification_type: 'permission_prompt', message: 'Claude needs your permission' };

test('notify: osascript with a constant script, then --, title and body; 5 s timeout, no shell', () => {
  const body = '-e do shell script "x"\nimplementer: ждёт разрешения';
  for (const title of ['watchbox · acme "shop" \\ it\'s', '-e beep "acme"']) {
    const { calls, run } = fakeRun();
    notify({ title, body }, run);
    assert.equal(calls.length, 1);
    const [{ file, args, opts }] = calls;
    assert.equal(file, '/usr/bin/osascript');
    assert.deepEqual(args.slice(-3), ['--', title, body]);
    const script = ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run'];
    assert.deepEqual(args.slice(0, -3), script);
    assert.equal(opts.timeout, 5000);
    assert.ok(!('shell' in opts));
  }
});

test('notify with a sound: the sound script is a constant, the name arrives as the last argument unchanged', () => {
  const title = 'watchbox · acme-shop';
  const body = 'implementer: ждёт разрешения';
  const script = ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv) sound name (item 3 of argv)', '-e', 'end run'];
  for (const sound of ['Glass', 'Gl"ass']) {
    const { calls, run } = fakeRun();
    notify({ title, body }, run, sound);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args.slice(0, -4), script);
    assert.deepEqual(calls[0].args.slice(-4), ['--', title, body, sound]);
  }
});

test('attachAlerts: alerts.sound picks the sound; no key gives Glass; "" or false is silent', () => {
  const silent = ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run'];
  const variants = [
    { alerts: { enabled: true, sound: 'Ping' }, last: 'Ping' },
    { alerts: { enabled: true }, last: 'Glass' },
    { alerts: { enabled: true, sound: '' }, last: null },
    { alerts: { enabled: true, sound: false }, last: null },
  ];
  for (const v of variants) {
    const config = { ...testConfig(), alerts: v.alerts };
    const p = new Pipeline({ config, store: memStore() });
    const { calls, run } = fakeRun();
    attachAlerts({ pipeline: p, config, events: [], mode: 'live', platform: 'darwin', run });
    const { hook } = project(p);
    hook('SessionStart', { source: 'startup' });
    hook('PermissionRequest', PERMISSION);
    assert.equal(calls.length, 1, JSON.stringify(v.alerts));
    const { args } = calls[0];
    if (v.last) {
      assert.equal(args.at(-1), v.last);
      assert.ok(args.slice(0, -4).includes('display notification (item 2 of argv) with title (item 1 of argv) sound name (item 3 of argv)'));
      assert.equal(args.at(-4), '--');
    } else {
      assert.deepEqual(args.slice(0, -3), silent, JSON.stringify(v.alerts));
      assert.equal(args.at(-3), '--');
    }
  }
});

test('attachAlerts: a loud alert plays the sound, a quiet one is the silent script', () => {
  const script = (/** @type {string} */ tail) => ['-e', 'on run argv', '-e', `display notification (item 2 of argv) with title (item 1 of argv)${tail}`, '-e', 'end run'];
  const cases = [
    { o: PERMISSION, hookName: 'PermissionRequest', args: [...script(' sound name (item 3 of argv)'), '--', 'watchbox · acme-shop', 'implementer: ждёт разрешения', 'Glass'] },
    { o: { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }, hookName: 'Notification', args: [...script(''), '--', 'watchbox · acme-shop', 'implementer: простаивает'] },
  ];
  for (const c of cases) {
    const p = new Pipeline({ config: testConfig(), store: memStore() });
    const { calls, run } = fakeRun();
    attachAlerts({ pipeline: p, config: testConfig(), events: [], mode: 'live', platform: 'darwin', run });
    const { hook } = project(p);
    hook('SessionStart', { source: 'startup' });
    hook(c.hookName, c.o);
    assert.equal(calls.length, 1, c.hookName);
    assert.deepEqual(calls[0].args, c.args);
  }
});

test('attachAlerts in live serve on macOS: one call per wait, titled with the project folder', () => {
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  const { calls, run } = fakeRun();
  assert.equal(attachAlerts({ pipeline: p, config: testConfig(), events: [], mode: 'live', platform: 'darwin', run }), true);
  const { hook } = project(p);
  hook('SessionStart', { source: 'startup' });
  hook('UserPromptSubmit', { prompt: 'implement endpoint X' });
  hook('PermissionRequest', PERMISSION);
  hook('Notification', PROMPT);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.at(-3), 'watchbox · acme-shop');
});

test('attachAlerts: a session started before the server is named after its project folder', () => {
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  const { calls, run } = fakeRun();
  attachAlerts({ pipeline: p, config: testConfig(), events: [], mode: 'live', platform: 'darwin', run });
  const { root } = project(p, 'old-shop');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  p.hook({ session_id: 'sess0009-z', cwd: path.join(root, 'src'), agent_type: 'implementer', hook_event_name: 'PermissionRequest', ...PERMISSION });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.at(-3), 'watchbox · old-shop');
});

test('attachAlerts runs nothing in the demo, in replay, off macOS and when disabled', () => {
  const variants = [
    { mode: 'demo', platform: 'darwin', config: testConfig() },
    { mode: 'replay', platform: 'darwin', config: testConfig() },
    { mode: 'live', platform: 'linux', config: testConfig() },
    { mode: 'live', platform: 'darwin', config: { ...testConfig(), alerts: { enabled: false } } },
  ];
  for (const v of variants) {
    const p = new Pipeline({ config: testConfig(), store: memStore() });
    const { calls, run } = fakeRun();
    const before = p.listeners.size;
    assert.equal(attachAlerts({ pipeline: p, events: [], run, ...v }), false, JSON.stringify(v.mode + v.platform));
    assert.equal(p.listeners.size, before);
    const { hook } = project(p);
    hook('SessionStart', { source: 'startup' });
    hook('PermissionRequest', PERMISSION);
    hook('Stop', {});
    assert.equal(calls.length, 0);
  }
});

test('attachAlerts: a reason left out of alerts.on runs nothing', () => {
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  const { calls, run } = fakeRun();
  attachAlerts({ pipeline: p, config: { ...testConfig(), alerts: { enabled: true, on: ['input'] } }, events: [], mode: 'live', platform: 'darwin', run });
  const { hook } = project(p);
  hook('SessionStart', { source: 'startup' });
  hook('UserPromptSubmit', { prompt: 'implement endpoint X' });
  hook('Stop', {});
  assert.equal(calls.length, 0);
  hook('UserPromptSubmit', { prompt: 'again' });
  hook('PermissionRequest', PERMISSION);
  assert.equal(calls.length, 1);
});

test('attachAlerts: stored events rebuild the memory without a call; an open wait stays open after the restart', () => {
  const store = memStore();
  const p1 = new Pipeline({ config: testConfig(), store });
  const first = project(p1);
  first.hook('SessionStart', { source: 'startup' });
  first.hook('UserPromptSubmit', { prompt: 'implement endpoint X' });
  first.hook('PermissionRequest', PERMISSION);

  const p2 = new Pipeline({ config: testConfig(), store: memStore() });
  p2.restore(store.events);
  const { calls, run } = fakeRun();
  attachAlerts({ pipeline: p2, config: testConfig(), events: store.events, mode: 'live', platform: 'darwin', run });
  assert.equal(calls.length, 0);
  const hook = (/** @type {string} */ name, /** @type {any} */ o = {}) =>
    p2.hook({ session_id: 'sess0001-a', cwd: first.root, agent_type: 'implementer', hook_event_name: name, ...o });
  hook('Notification', PROMPT);
  assert.equal(calls.length, 0);
  hook('UserPromptSubmit', { prompt: 'go on' });
  hook('PermissionRequest', PERMISSION);
  assert.equal(calls.length, 1);
});

test('attachAlerts: a failing osascript never disturbs the hook, the store or the next listener', () => {
  const err = (/** @type {any} */ o) => Object.assign(new Error('fail'), o);
  const behaviours = /** @type {[string, (cb: Function) => void][]} */ ([
    ['throws', () => { throw new Error('spawn failed'); }],
    ['ENOENT', (cb) => cb(err({ code: 'ENOENT' }), '', '')],
    ['exit 1', (cb) => cb(err({ code: 1 }), '', 'execution error')],
    ['timeout', (cb) => cb(err({ killed: true, signal: 'SIGTERM' }), '', '')],
  ]);
  for (const [name, behave] of behaviours) {
    const store = memStore();
    const p = new Pipeline({ config: testConfig(), store });
    const { calls, run } = fakeRun(behave);
    attachAlerts({ pipeline: p, config: testConfig(), events: [], mode: 'live', platform: 'darwin', run });
    /** @type {any[]} */
    const seen = [];
    p.listeners.add((ev) => seen.push(ev));
    const { hook } = project(p);
    hook('SessionStart', { source: 'startup' });
    assert.doesNotThrow(() => hook('PermissionRequest', PERMISSION), name);
    assert.equal(calls.length, 1, name);
    const stored = store.events.find((ev) => ev.type === 'needs_input');
    assert.ok(stored, name);
    assert.ok(seen.includes(stored), name);
  }
});

test('privacy at the process boundary: no prompt, command, file content, tool output or message text in osascript arguments', () => {
  const A = 'PRIVACY-A-91c0de';
  const B = 'PRIVACY-B-4e7f22';
  const p = new Pipeline({ config: testConfig(), store: memStore() });
  const { calls, run } = fakeRun();
  attachAlerts({ pipeline: p, config: testConfig(), events: [], mode: 'live', platform: 'darwin', run });
  const { root, hook } = project(p);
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
  hook('Stop', {});
  hook('UserPromptSubmit', { prompt: `again ${A}` });
  hook('Stop', {});
  assert.equal(calls.length, 2);
  for (const c of calls) for (const a of c.args) assert.ok(!a.includes(A) && !a.includes(B), a);
});

// A turn end with background commands still running (SPEC 6.1.2, 6.7): quiet, its own text.
const BG = { shell: 1 };
const bgText = `implementer: ${S.alerts.what.turnEndBg}`;

test('bg: a turn end with bg alerts once, quiet, with its own text, even with no other role working', () => {
  const got = run(createAlerts(ON), [turnStart(), turnEnd({ bg: BG })], two());
  assert.equal(got.length, 1);
  assert.equal(got[0].loud, false);
  assert.ok(got[0].body.endsWith(S.alerts.what.turnEndBg), got[0].body);
  assert.equal(got[0].body, bgText);
});

test('bg: a failed turn with bg is loud with the failed text', () => {
  const got = run(createAlerts(ON), [turnStart(), turnEnd({ bg: BG, failed: true })], two());
  assert.deepEqual(got.map((x) => [x.loud, x.body]), [[true, `implementer: ${S.alerts.what.failed}`]]);
});

test('bg: a turn with a message sent or a running subagent stays silent, as without bg', () => {
  assert.equal(run(createAlerts(ON), [turnStart(), e({ type: 'message_sent' }), turnEnd({ bg: BG })]).length, 0);
  const start = e({ type: 'subagent_start', agentId: 'ag1', agentType: 'Explore' });
  assert.equal(run(createAlerts(ON), [turnStart(), start, turnEnd({ ts: T + 1, bg: BG })]).length, 0);
});

test('bg: a role waiting for its command does not make another role quiet', () => {
  const st = two();
  const a = createAlerts(ON);
  run(a, [b(turnStart()), b(turnEnd({ bg: BG }))], st);
  const got = run(a, [turnStart({ ts: T + 1 }), turnEnd({ ts: T + 2 })], st);
  assert.deepEqual(got.map((x) => x.loud), [true]);
});

test('bg: after a restart the turn end with bg gives the same alert', () => {
  const live = run(createAlerts(ON), [turnStart(), turnEnd({ bg: BG })], two());
  const restored = createAlerts(ON);
  assert.equal(restored.feed(turnStart()), null);
  const got = restored.feed(turnEnd({ bg: BG }), two());
  assert.deepEqual([got?.loud, got?.body], [live[0].loud, live[0].body]);
});
