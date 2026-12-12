import test from 'node:test';
import assert from 'node:assert/strict';
import { spliceDecision, isIndexed } from '../dist/lib/task.js';

const TASKS_SECTION = '## Tasks\n\n```dataview\nTABLE status\nFROM "tasks"\n```\n';
const LINE = '- [[PAY-081-slug|A question?]] (PAY-081) — the gist';

test('creates the index above ## Tasks, leaving Overview untouched', () => {
  const body = `\n## Overview\n\nHand-written prose.\n\n${TASKS_SECTION}`;
  const out = spliceDecision(body, LINE);

  assert.match(out, /## Overview\n\nHand-written prose\./);
  assert.ok(out.indexOf('## Decisions') < out.indexOf('## Tasks'), 'index must precede the dataview');
  assert.ok(out.includes(LINE));
});

test('appends to an existing ## Decisions without creating a second one', () => {
  const body = `\n## Decisions\n\n- [[a|first]] (PAY-001) — one\n\n${TASKS_SECTION}`;
  const out = spliceDecision(body, LINE);

  assert.equal(out.match(/^## Decisions/gm).length, 1);
  assert.ok(out.indexOf('(PAY-001)') < out.indexOf('(PAY-081)'), 'order is preserved');
});

test("recognises the skill's '## Decisions so far' wording", () => {
  // koji writes "## Decisions", but a map hand-copied from the wayfinder SKILL.md
  // says "## Decisions so far" — matching only the former silently forked the index.
  const body = `\n## Decisions so far\n\n- [[a|first]] (PAY-001) — one\n\n${TASKS_SECTION}`;
  const out = spliceDecision(body, LINE);

  assert.equal(out.match(/^## Decisions/gm).length, 1);
  assert.match(out, /## Decisions so far/);
  assert.ok(out.includes(LINE));
});

test('appends at EOF when neither heading exists', () => {
  const out = spliceDecision('\n## Overview\n\nJust prose.\n', LINE);
  assert.match(out, /## Decisions\n\n- \[\[PAY-081/);
});

test('inserts into an empty ## Decisions section', () => {
  const body = `\n## Decisions\n\n<!-- comment -->\n\n${TASKS_SECTION}`;
  const out = spliceDecision(body, LINE);
  assert.ok(out.indexOf('<!-- comment -->') < out.indexOf(LINE));
  assert.ok(out.indexOf(LINE) < out.indexOf('## Tasks'));
});

test('isIndexed detects a ticket already in the index', () => {
  const body = `## Decisions\n\n${LINE}\n`;
  assert.equal(isIndexed(body, 'PAY-081'), true);
  assert.equal(isIndexed(body, 'PAY-082'), false);
});

test('isIndexed does not confuse a prefix id', () => {
  // PAY-08 must not match the line for PAY-081.
  assert.equal(isIndexed(`## Decisions\n\n${LINE}\n`, 'PAY-08'), false);
});
