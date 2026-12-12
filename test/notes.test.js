// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { NotesTracker, extractMarkers, extractNotesPaths, lastSectionSnippet, matchRoute } from '../src/notes.js';
import { testConfig, tmpDir } from './helpers.js';

const cfg = testConfig();
const cwd = '/work/proj';
const root = '/work/proj/.claude/notes';
const STEP = '.claude/notes/TICKET-123/steps/02-endpoint-x';

test('paths from Bash: relative, absolute, cd, NAME=path, python heredoc', () => {
  assert.deepEqual(extractNotesPaths(`cat >> ${STEP}/report.md <<'EOF'\nx\nEOF`, cwd, root), [`${cwd}/${STEP}/report.md`]);
  assert.deepEqual(extractNotesPaths(`sed -i '' '1s/.*/Статус: принят/' ${cwd}/${STEP}/spec.md`, cwd, root), [`${cwd}/${STEP}/spec.md`]);
  assert.deepEqual(extractNotesPaths(`cd ${STEP} && cat >> review.md <<'EOF'\nEOF`, cwd, root), [`${cwd}/${STEP}/review.md`]);
  assert.deepEqual(extractNotesPaths(`R=${STEP}/report.md && cat >> $R`, cwd, root), [`${cwd}/${STEP}/report.md`]);
  assert.deepEqual(extractNotesPaths(`python3 - <<'EOF'\np = Path('${STEP}/spec.md')\nEOF`, cwd, root), [`${cwd}/${STEP}/spec.md`]);
  assert.deepEqual(extractNotesPaths('npm test && cat src/x.js', cwd, root), []);
  // Seen live: cd to the repo root through a command substitution.
  assert.deepEqual(extractNotesPaths(`cd "$(git rev-parse --show-toplevel)" && cat >> ${STEP}/review.md <<'EOF'\nx\nEOF`, cwd, root), [`${cwd}/${STEP}/review.md`]);
  assert.deepEqual(extractNotesPaths(`cd '${cwd}/${STEP}' && sed -i '' '1s/.*/x/' spec.md`, '/elsewhere', root), [`${cwd}/${STEP}/spec.md`]);
});

test('routes: first match wins, unrelated files ignored', () => {
  assert.equal(matchRoute('TICKET-123/steps/02-x/spec.md', cfg.routes)?.from, 'orchestrator');
  assert.equal(matchRoute('TICKET-123/steps/02-x/report.md', cfg.routes)?.to[0], 'orchestrator');
  assert.equal(matchRoute('TICKET-123/TICKET-123.md', cfg.routes)?.bookkeeping, true);
  assert.equal(matchRoute('INDEX.md', cfg.routes)?.bookkeeping, true);
  assert.equal(matchRoute('TICKET-123/mockup.sql', cfg.routes), null);
});

test('markers: status, verdict (case, ё/е), rounds, findings of the last section', () => {
  const spec = 'Статус: правки, раунд 1\n\n## Правки, раунд 1\n- x\n## Приемка\nok';
  assert.deepEqual(extractMarkers(spec, 'spec.md', cfg.markers), { specStatus: 'правки, раунд 1', fixRound: 1, accepted: true });
  const review = '## ТЗ\n**Вопрос.** a\n## Раунд 1\nВердикт: Нужны правки\n**Исправить.** x\n**Вопрос.** y\n**Блокер** z\n';
  assert.deepEqual(extractMarkers(review, 'review.md', cfg.markers), {
    reviewVerdict: 'нужны правки', lastRound: 1, specReviewSection: true,
    findings: { blocker: 1, fix: 1, question: 1, nit: 0 },
  });
  assert.equal(extractMarkers('Можно коммитить\n## Раунд 2\n', 'review.md', cfg.markers).reviewVerdict, 'можно коммитить');
  assert.equal(extractMarkers('## Раунд 1\nСтатус: стоп, вопросы\n## Раунд 2\nСтатус: готово', 'report.md', cfg.markers).reportStatus, 'готово');
  // Markers bound to another file do not apply.
  assert.equal(extractMarkers('Статус: x', 'report.md', cfg.markers).specStatus, undefined);
});

test('snippet is the start of the last section', () => {
  assert.equal(lastSectionSnippet('Статус: x\n## A\na\n## Раунд 2\nготово\n', 300), '## Раунд 2\nготово');
  assert.equal(lastSectionSnippet('## A\nabcdef', 6), '## A\na');
  assert.equal(lastSectionSnippet('x', 0), undefined);
});

test('Bash write is detected by file change, read when unchanged, foreign when mtime predates the tool', () => {
  const proj = tmpDir();
  const file = path.join(proj, STEP, 'report.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '## Раунд 1\nСтатус: готово\n');
  const t = new NotesTracker(cfg);
  t.ensureProject(proj);

  const now = Date.now();
  let [r] = t.touch(proj, [file], { toolStartReal: now, forceWrite: false });
  assert.equal(r.kind, 'read');

  fs.appendFileSync(file, '## Раунд 2\nСтатус: готово\n');
  [r] = t.touch(proj, [file], { toolStartReal: now - 10, forceWrite: false });
  assert.equal(r.kind, 'write');
  assert.equal(r.markers?.lastRound, 2);
  assert.equal(r.rel, 'TICKET-123/steps/02-endpoint-x/report.md');

  // Changed by a human an hour before this tool started.
  fs.appendFileSync(file, 'правка руками\n');
  const old = new Date(now - 3600_000);
  fs.utimesSync(file, old, old);
  [r] = t.touch(proj, [file], { toolStartReal: now, forceWrite: false });
  assert.equal(r.kind, 'foreign');

  // A file created by the tool (unknown before) counts as a write.
  const review = path.join(proj, STEP, 'review.md');
  fs.writeFileSync(review, '## Раунд 1\nВердикт: можно коммитить\n');
  [r] = t.touch(proj, [review], { toolStartReal: Date.now() - 5, forceWrite: false });
  assert.equal(r.kind, 'write');
  assert.equal(r.markers?.reviewVerdict, 'можно коммитить');
});
