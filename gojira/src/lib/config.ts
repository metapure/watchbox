import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GojiraConfig } from '../types.js';
import conf from '../gojira.conf.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const VAULT = process.env.KOJI_VAULT
  ? path.resolve(process.env.KOJI_VAULT)
  : path.join(ROOT, conf.vaultDir);

export function getConfig(): GojiraConfig {
  return conf;
}

export function vaultPath(...segments: string[]): string {
  return path.join(VAULT, ...segments);
}

export function rootPath(...segments: string[]): string {
  return path.join(ROOT, ...segments);
}

/** done or canceled: the ticket needs no more work. */
export function isClosed(status: string): boolean {
  return status === 'done' || status === 'canceled';
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function assigneeLabel(): string {
  return conf.assigneeAlias || 'Assignee';
}
