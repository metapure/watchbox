import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTaskTags, buildKnowledgeTags } from '../dist/lib/tags.js';

const task = { domain: 'PAY', status: 'done', type: 'story', assignee: 'mark' };

test('derives tags in a stable order', () => {
  assert.deepEqual(buildTaskTags(task), ['domain/PAY', 'status/done', 'type/story', 'assignee/mark']);
});

test('omits assignee when unset', () => {
  assert.deepEqual(buildTaskTags({ ...task, assignee: '' }), ['domain/PAY', 'status/done', 'type/story']);
});

test('carries tags outside the derived namespaces', () => {
  assert.deepEqual(buildTaskTags(task, ['triage/ready-for-agent', 'epic/foo']), [
    'domain/PAY',
    'status/done',
    'type/story',
    'assignee/mark',
    'triage/ready-for-agent',
    'epic/foo',
  ]);
});

test('evicts stale tags inside the derived namespaces', () => {
  // The whole point of scoping by namespace rather than preserving unknowns: a
  // re-domained task must lose domain/OLD, or stale tags accumulate forever.
  const tags = buildTaskTags(task, ['domain/OLD', 'status/backlog', 'type/bug', 'assignee/ars']);
  assert.deepEqual(tags, ['domain/PAY', 'status/done', 'type/story', 'assignee/mark']);
});

test('drops a carried assignee tag when the assignee is cleared', () => {
  assert.deepEqual(buildTaskTags({ ...task, assignee: '' }, ['assignee/mark', 'wf/map']), [
    'domain/PAY',
    'status/done',
    'type/story',
    'wf/map',
  ]);
});

test('does not duplicate a carried tag', () => {
  const tags = buildTaskTags(task, ['triage/x', 'triage/x', 'domain/PAY']);
  assert.deepEqual(tags, ['domain/PAY', 'status/done', 'type/story', 'assignee/mark', 'triage/x']);
});

test('is idempotent, so task sync never rewrites a settled file', () => {
  const once = buildTaskTags(task, ['triage/x']);
  assert.deepEqual(buildTaskTags(task, once), once);
});

test('ignores non-string entries', () => {
  assert.deepEqual(buildTaskTags(task, [null, undefined, 42]), [
    'domain/PAY',
    'status/done',
    'type/story',
    'assignee/mark',
  ]);
});

test('knowledge tags carry and evict on their own namespaces', () => {
  const tags = buildKnowledgeTags({ category: 'decision', domain: 'PAY' }, ['knowledge/concept', 'src/adr']);
  assert.deepEqual(tags, ['knowledge/decision', 'domain/PAY', 'src/adr']);
});
