import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTaskId, normalizeEpicId, TASK_ID_RE, EPIC_ID_RE, KNOWLEDGE_ID_RE } from '../dist/lib/id.js';

const DOMAINS = ['AUTH', 'CARDS', 'KYC', 'ADMIN', 'PAY', 'INFRA', 'DEVOPS', 'MOBILE', 'WAY'];

test('zero-pads and uppercases', () => {
  assert.equal(normalizeTaskId('pay-1', DOMAINS).id, 'PAY-001');
  assert.equal(normalizeTaskId('PAY-081', DOMAINS).id, 'PAY-081');
});

test('accepts the compact form when the fuzzer can recover the split', () => {
  // `ADMIN006` splits greedily into prefix "ADMIN00" + "6", and only resolves
  // because Levenshtein pulls "ADMIN00" back to ADMIN. This is the case the README
  // advertises.
  assert.equal(normalizeTaskId('admin006', DOMAINS).id, 'ADMIN-006');
});

test(
  'compact form mis-splits when the number is short',
  { todo: 'pre-existing: `koji pay81` silently opens PAY-001, not PAY-081' },
  () => {
    // The compact regex is `^([A-Z][A-Z0-9_-]*)(\d+)$` — the greedy prefix eats
    // digits, so "PAY81" becomes prefix "PAY8" + number "1", the fuzzer maps "PAY8"
    // back to PAY, and the id lands on PAY-001. Silent, and wrong.
    assert.equal(normalizeTaskId('pay81', DOMAINS).id, 'PAY-081');
  },
);

test('fuzzes a typo to the nearest domain', () => {
  assert.equal(normalizeTaskId('adimn-006', DOMAINS).id, 'ADMIN-006');
});

test('an exact domain short-circuits the fuzzer', () => {
  // Guards the WAY/PAY pair: adding WAY must never make exact ids ambiguous.
  assert.equal(normalizeTaskId('WAY-003', DOMAINS).id, 'WAY-003');
  assert.equal(normalizeTaskId('PAY-003', DOMAINS).id, 'PAY-003');
});

test('reports ambiguity rather than guessing', () => {
  // "AY" is distance 1 from both PAY and WAY — the known cost of the WAY domain.
  const result = normalizeTaskId('AY-001', DOMAINS);
  assert.equal(result.ambiguous, true);
  assert.deepEqual(result.candidates.sort(), ['PAY-001', 'WAY-001']);
});

test('rejects an unknown domain', () => {
  assert.ok(normalizeTaskId('ZZZZZZ-001', DOMAINS).error);
});

test('epic ids normalize on their own shape', () => {
  assert.equal(normalizeEpicId('pay-e8', DOMAINS).id, 'PAY-E008');
});

test('the detection regexes stay disjoint', () => {
  assert.ok(TASK_ID_RE.test('PAY-081'));
  assert.ok(!TASK_ID_RE.test('PAY-E008'));
  assert.ok(EPIC_ID_RE.test('PAY-E008'));
  assert.ok(KNOWLEDGE_ID_RE.test('K-007'));
  // K-007 also matches TASK_ID_RE, which is why cli.ts checks knowledge first.
  assert.ok(TASK_ID_RE.test('K-007'));
});
