// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createState, reduce } from '../src/state.js';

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
