// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newSessCtx, normalizeHook } from '../src/normalize.js';
import { testConfig } from './helpers.js';

const cfg = testConfig();
const MARK = 'SECRET_CODE_MARKER_42';
const run = (/** @type {any} */ raw, sess = newSessCtx(), now = 1000) => normalizeHook(raw, sess, { now, real: now, cfg });

test('human prompt: only length and slash command, no text', () => {
  const { events } = run({ hook_event_name: 'UserPromptSubmit', prompt: `/review-domain please ${MARK}` });
  assert.deepEqual(events, [{ type: 'turn_start', origin: 'me', promptChars: `/review-domain please ${MARK}`.length, slashCommand: 'review-domain', snippet: undefined, continued: undefined }]);
});

test('a background task report injected as a prompt is not the human', () => {
  const sess = newSessCtx();
  sess.turnStartTs = 500;
  const { events } = run({ hook_event_name: 'UserPromptSubmit', prompt: `<task-notification>\n<task-id>b1</task-id>\n${MARK}</task-notification>` }, sess);
  assert.deepEqual(events, [{ type: 'turn_start', origin: 'task', continued: true }]);
});

test('cross-session prompt: turn from a message, delivery extracted', () => {
  const out = run({ hook_event_name: 'UserPromptSubmit', prompt: 'Another Claude session sent a message: <cross-session-message from="uds:/tmp/1.sock" from-name="orchestrator">\nTICKET-1: go\n</cross-session-message>' });
  assert.equal(out.events[0].origin, 'message');
  assert.equal(out.events[0].fromName, 'orchestrator');
  assert.equal(out.deliveries[0].fromName, 'orchestrator');
});

test('turn and tool durations, needs input resolved by the next tool event', () => {
  const s = newSessCtx();
  run({ hook_event_name: 'UserPromptSubmit', prompt: 'x' }, s, 1000);
  const pre = run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'ls' } }, s, 2000);
  assert.deepEqual(pre.events, [{ type: 'tool_start', toolUseId: 't1', tool: 'Bash', target: undefined, command: undefined, late: undefined }]);
  const perm = run({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' }, s, 2500);
  assert.deepEqual(perm.events, [{ type: 'needs_input', kind: 'permission' }]);
  const post = run({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'ls' } }, s, 5000);
  assert.deepEqual(post.events.map((e) => e.type), ['input_resolved', 'tool_end']);
  assert.equal(post.events[1].durationMs, 3000);
  const stop = run({ hook_event_name: 'Stop' }, s, 9000);
  assert.equal(stop.events[0].durationMs, 8000);
});

test('payload duration_ms wins over hook timing; a late Pre does not reopen the tool', () => {
  const s = newSessCtx();
  const post = run({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 't9', tool_input: { file_path: '/p/a.md' }, duration_ms: 42 }, s);
  assert.equal(post.events[0].durationMs, 42);
  const pre = run({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 't9', tool_input: { file_path: '/p/a.md' } }, s);
  assert.equal(pre.events[0].late, true);
});

test('targets: skill, subagent type, addressee, relative path', () => {
  const s = { ...newSessCtx(), cwd: '/p' };
  const t = (/** @type {string} */ tool, /** @type {any} */ input) => run({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: tool, tool_input: input }, s).events;
  assert.deepEqual(t('Skill', { skill: 'security-review' }).map((e) => e.target ?? e.name), ['security-review', 'security-review']);
  assert.equal(t('Agent', { subagent_type: 'Explore', prompt: MARK }).at(0).target, 'Explore');
  assert.equal(t('Write', { file_path: '/p/src/x.js', content: MARK })[0].target, 'src/x.js');
  assert.equal(t('SendMessage', { to: 'implementer', message: 'hi' })[0].target, 'implementer');
});

test('subagent events carry sub; notification types map to kinds', () => {
  const ev = run({ hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_use_id: 'g', agent_id: 'a1', agent_type: 'Explore', tool_input: {} }).events[0];
  assert.deepEqual(ev.sub, { id: 'a1', type: 'Explore' });
  const kinds = ['permission_prompt', 'idle_prompt', 'elicitation_dialog', 'agent_needs_input', 'auth_success', 'something_new']
    .map((nt) => run({ hook_event_name: 'Notification', notification_type: nt }).events[0].kind);
  assert.deepEqual(kinds, ['permission', 'idle', 'question', 'question', 'info', 'other']);
});

test('privacy: content, new_string, Bash command, tool_response and prompts never leave normalize', () => {
  const s = newSessCtx();
  const raws = [
    { hook_event_name: 'UserPromptSubmit', prompt: MARK },
    { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_use_id: '1', tool_input: { file_path: '/p/x', content: MARK } },
    { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_use_id: '1', tool_input: { file_path: '/p/x', content: MARK }, tool_response: { content: MARK } },
    { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: '2', tool_input: { file_path: '/p/x', old_string: MARK, new_string: MARK } },
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: '3', tool_input: { command: `echo ${MARK}` } },
    { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: '3', tool_input: { command: `echo ${MARK}` }, tool_response: { stdout: MARK } },
    { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: MARK },
  ];
  for (const raw of raws) assert.ok(!JSON.stringify(run(raw, s).events).includes(MARK), raw.hook_event_name);
});

test('a message mixed into a running turn continues it: duration counts from the first prompt', () => {
  const s = newSessCtx();
  const msg = (/** @type {string} */ b) => `Another Claude session sent a message: <cross-session-message from-name="orchestrator">${b}</cross-session-message>`;
  run({ hook_event_name: 'UserPromptSubmit', prompt: msg('a') }, s, 1000);
  const second = run({ hook_event_name: 'UserPromptSubmit', prompt: msg('b') }, s, 3000);
  assert.equal(second.events[0].continued, true);
  assert.equal(second.deliveries.length, 1);
  assert.equal(run({ hook_event_name: 'Stop' }, s, 9000).events[0].durationMs, 8000);
});

// Background tasks at a turn end (SPEC 6.1.2): only counts by the two literal types leave normalize.
const task = (/** @type {any} */ o) => ({ id: 'b0000001', description: 'd', command: 'c', status: 'running', ...o });
const stopBg = (/** @type {any} */ tasks, name = 'Stop', o = {}) => run({ hook_event_name: name, background_tasks: tasks, ...o }).events[0];

test('bg: running shells and monitors counted by type; other types, other statuses and non-objects skipped', () => {
  const tasks = [
    task({ type: 'shell' }), task({ type: 'shell' }), task({ type: 'monitor' }), task({ type: 'subagent' }),
    task({ type: 'shell', status: 'done' }), 'b0000002', null,
  ];
  assert.deepEqual(stopBg(tasks).bg, { shell: 2, monitor: 1 });
  assert.deepEqual(stopBg([task({ type: 'monitor' })]).bg, { monitor: 1 });
});

test('bg: absent for an empty list, a missing field and a non-array', () => {
  assert.equal(stopBg([]).bg, undefined);
  assert.equal(run({ hook_event_name: 'Stop' }).events[0].bg, undefined);
  assert.equal(stopBg({ shell: 1 }).bg, undefined);
  assert.equal(stopBg('shell').bg, undefined);
});

test('bg: StopFailure reads the same and stays failed', () => {
  const e = stopBg([task({ type: 'shell' })], 'StopFailure');
  assert.deepEqual(e.bg, { shell: 1 });
  assert.equal(e.failed, true);
});

test('bg: not read for a subagent Stop nor from SubagentStop', () => {
  const tasks = [task({ type: 'shell' })];
  assert.equal(stopBg(tasks, 'Stop', { agent_id: 'a1', agent_type: 'Explore' }).bg, undefined);
  const { events } = run({ hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'Explore', background_tasks: tasks });
  assert.ok(events.length > 0);
  for (const e of events) assert.ok(!('bg' in e), JSON.stringify(e));
});

test('privacy: ids, descriptions, commands and unknown types of background tasks and the last reply never leave normalize', () => {
  const tasks = [
    task({ type: 'shell', id: MARK, description: MARK, command: `sleep 1 # ${MARK}` }),
    task({ type: MARK }),
  ];
  for (const name of ['Stop', 'StopFailure']) {
    const { events } = run({ hook_event_name: name, background_tasks: tasks, last_assistant_message: MARK });
    assert.ok(!JSON.stringify(events).includes(MARK), name);
    assert.deepEqual(events[0].bg, { shell: 1 });
  }
});
