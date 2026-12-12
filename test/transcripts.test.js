// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Pipeline } from '../src/pipeline.js';
import { Tailer, classifyRecord, usageToTokens } from '../src/transcripts.js';
import { memStore, testConfig, tmpDir } from './helpers.js';

test('tailer: incomplete last line waits for its newline; broken lines are skipped', () => {
  const f = path.join(tmpDir(), 't.jsonl');
  fs.writeFileSync(f, '{"type":"a"}\nnot json\n{"type":"b"');
  const t = new Tailer();
  t.track(f, 's');
  assert.deepEqual(t.read(f).map((r) => r.type), ['a']);
  fs.appendFileSync(f, ',"x":1}\n');
  assert.deepEqual(t.read(f), [{ type: 'b', x: 1 }]);
  assert.deepEqual(t.read(f), []);
});

test('records: tokens, enqueue, consumed, names; unknown types ignored', () => {
  assert.equal(classifyRecord({ type: 'assistant', message: { id: 'm', usage: {} } })?.kind, 'tokens');
  assert.equal(classifyRecord({ type: 'queue-operation', operation: 'enqueue', content: 'x' })?.kind, 'enqueue');
  assert.equal(classifyRecord({ type: 'user', message: { content: 'Another Claude session sent a message: x' } })?.kind, 'consumed');
  assert.equal(classifyRecord({ type: 'user', message: { content: [{ type: 'tool_result' }] } }), null);
  assert.equal(classifyRecord({ type: 'agent-name', agentName: 'reviewer' })?.kind, 'name');
  assert.equal(classifyRecord({ type: 'future-record' }), null);
  assert.equal(classifyRecord(null), null);
  assert.deepEqual(usageToTokens({ input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens_details: { thinking_tokens: 4 } }),
    { input: 1, output: 10, cacheRead: 100, cacheCreation: 5, thinking: 4 });
});

test('usage is counted once per message.id across repeated lines', () => {
  const dir = tmpDir();
  const f = path.join(dir, 's.jsonl');
  const usage = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 };
  const line = (/** @type {string} */ id) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, model: 'm1', usage } }) + '\n';
  fs.writeFileSync(f, line('a') + line('a') + line('a') + line('b'));
  const store = memStore();
  const p = new Pipeline({ config: testConfig(), store });
  p.hook({ session_id: 's', hook_event_name: 'SessionStart', agent_type: 'implementer', transcript_path: f, cwd: dir });
  fs.appendFileSync(f, line('b') + line('c'));
  p.poll();
  const tokens = store.events.filter((e) => e.type === 'tokens');
  assert.deepEqual(tokens.map((e) => e.messageId), ['a', 'b', 'c']);
  assert.equal(p.state.agents.implementer.tokens.total, 3 * 1110);
  assert.equal(p.state.agents.implementer.model, 'm1');
});

test('Bash without cd runs in the shell directory left by an earlier cd (hook cwd follows the shell)', () => {
  const proj = tmpDir();
  const stepDir = path.join(proj, '.claude/notes/T-1/steps/01-a');
  fs.mkdirSync(stepDir, { recursive: true });
  fs.writeFileSync(path.join(stepDir, 'spec.md'), 'Статус: ТЗ готово\n');
  const store = memStore();
  const p = new Pipeline({ config: testConfig(), store });
  const base = { session_id: 's', agent_type: 'orchestrator' };
  p.hook({ ...base, hook_event_name: 'SessionStart', cwd: proj });
  // 1: cd into the step dir; Post reports the new directory.
  p.hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'a', cwd: proj, tool_input: { command: `cd ${stepDir}` } });
  p.hook({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'a', cwd: stepDir, tool_input: { command: `cd ${stepDir}` } });
  // 2: plain sed on spec.md, from the step dir.
  const cmd = "sed -i '' '1s/.*/Статус: на ревью/' spec.md";
  p.hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'b', cwd: stepDir, tool_input: { command: cmd } });
  fs.writeFileSync(path.join(stepDir, 'spec.md'), 'Статус: на ревью\n');
  p.hook({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'b', cwd: stepDir, tool_input: { command: cmd } });
  const w = store.events.filter((e) => e.type === 'note_write');
  assert.deepEqual(w.map((e) => [e.role, e.path, e.markers.specStatus]), [['orchestrator', 'T-1/steps/01-a/spec.md', 'на ревью']]);
});
