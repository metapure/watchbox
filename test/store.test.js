// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { tmpDir } from './helpers.js';

test('store: append, rotated files read first, broken lines skipped', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'events-20261201000000.jsonl'), '{"n":1}\nbroken\n');
  const s = new Store(dir);
  s.append({ n: 2 });
  s.append({ n: 3 });
  assert.deepEqual(s.readAll().map((e) => e.n), [1, 2, 3]);
});
