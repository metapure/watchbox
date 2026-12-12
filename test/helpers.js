// @ts-check
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'watchbox-test-'));
export const testConfig = () => loadConfig({ dataDir: tmpDir() });
/** In-memory store for pipeline tests. */
export function memStore() {
  /** @type {any[]} */
  const events = [];
  return { events, append: (/** @type {any} */ e) => events.push(e), readAll: () => events };
}
