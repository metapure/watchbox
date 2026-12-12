// @ts-check
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_CONFIG = path.join(ROOT, 'watchbox.config.json');

/** @param {string} p */
export function expandHome(p) {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}

/**
 * Defaults from the repo, overlaid by `--config <file>` or `<dataDir>/watchbox.config.json` if present.
 * @param {{ configPath?: string, dataDir?: string, port?: number }} [opts]
 */
export function loadConfig(opts = {}) {
  const base = JSON.parse(fs.readFileSync(DEFAULT_CONFIG, 'utf8'));
  const dataDir = opts.dataDir ?? base.dataDir;
  const candidate = opts.configPath ?? path.join(expandHome(dataDir), 'watchbox.config.json');
  let user = {};
  if (fs.existsSync(candidate)) user = JSON.parse(fs.readFileSync(candidate, 'utf8'));
  else if (opts.configPath) throw new Error(`config not found: ${opts.configPath}`);
  const cfg = { ...base, ...user, markers: { ...base.markers, ...(user.markers ?? {}) } };
  if (opts.port) cfg.port = opts.port;
  cfg.dataDir = path.resolve(expandHome(opts.dataDir ?? cfg.dataDir));
  return cfg;
}
