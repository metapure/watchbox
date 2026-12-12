// @ts-check
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const HOOK_EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Notification',
  'PermissionRequest', 'SubagentStart', 'SubagentStop', 'Stop', 'StopFailure', 'SessionEnd',
];
const MARKER = 'src=watchbox';

/** @param {number} port */
export function hookCommand(port) {
  // Async, 1 s cap, all output and errors swallowed: an agent must never notice watchbox (SPEC 3.5).
  return `curl -s -m 1 -H 'content-type: application/json' --data-binary @- 'http://127.0.0.1:${port}/hook?${MARKER}' >/dev/null 2>&1 || true`;
}

/** @param {any} h */
const isOurs = (h) => typeof h?.command === 'string' && h.command.includes(MARKER);

/** @param {string} dir */
const settingsPath = (dir) => path.join(dir, '.claude', 'settings.local.json');

/** @param {string} file @returns {any} */
function readSettings(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    throw new Error(`${file}: invalid JSON, nothing written (${/** @type {Error} */ (e).message})`);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(`${file}: not a JSON object, nothing written`);
  return obj;
}

/** @param {string} file @param {Date} now */
function backup(file, now) {
  if (!fs.existsSync(file)) return null;
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  let target = `${file}.watchbox-bak-${stamp}`;
  for (let i = 1; fs.existsSync(target); i++) target = `${file}.watchbox-bak-${stamp}-${i}`;
  fs.copyFileSync(file, target);
  return target;
}

/**
 * Pure part of install: adds one group per event unless our hook is already there. Foreign hooks and keys stay.
 * @param {any} settings @param {number} port
 * @returns {{ settings: any, added: string[] }}
 */
export function addHooks(settings, port) {
  const out = structuredClone(settings);
  if (!out.hooks || typeof out.hooks !== 'object') out.hooks = {};
  const added = [];
  for (const ev of HOOK_EVENTS) {
    const groups = Array.isArray(out.hooks[ev]) ? out.hooks[ev] : (out.hooks[ev] = []);
    if (groups.some((/** @type {any} */ g) => (g?.hooks ?? []).some(isOurs))) continue;
    groups.push({ hooks: [{ type: 'command', async: true, timeout: 5, command: hookCommand(port) }] });
    added.push(ev);
  }
  return { settings: out, added };
}

/**
 * Pure part of uninstall: removes our hooks, then groups, event arrays and `hooks` left empty by that.
 * @param {any} settings
 * @returns {{ settings: any, removed: number }}
 */
export function removeHooks(settings) {
  const out = structuredClone(settings);
  let removed = 0;
  if (!out.hooks || typeof out.hooks !== 'object') return { settings: out, removed };
  for (const ev of Object.keys(out.hooks)) {
    if (!Array.isArray(out.hooks[ev])) continue;
    out.hooks[ev] = out.hooks[ev].flatMap((/** @type {any} */ g) => {
      if (!Array.isArray(g?.hooks) || !g.hooks.some(isOurs)) return [g];
      const rest = g.hooks.filter((/** @type {any} */ h) => !isOurs(h));
      removed += g.hooks.length - rest.length;
      return rest.length ? [{ ...g, hooks: rest }] : [];
    });
    if (!out.hooks[ev].length) delete out.hooks[ev];
  }
  if (!Object.keys(out.hooks).length) delete out.hooks;
  return { settings: out, removed };
}

/** @param {string} dir @param {string} file */
function gitIgnored(dir, file) {
  try {
    execFileSync('git', ['-C', dir, 'check-ignore', '-q', file], { stdio: 'ignore' });
    return true;
  } catch (e) {
    // Exit 1: not ignored. Anything else (no git, not a repo): unknown.
    return /** @type {any} */ (e).status === 1 ? false : null;
  }
}

/** @param {string} file @param {any} obj */
function write(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
}

/** @param {string} dir @param {{ port: number, now?: Date }} opts */
export function install(dir, { port, now = new Date() }) {
  const file = settingsPath(path.resolve(dir));
  const current = readSettings(file);
  const { settings, added } = addHooks(current, port);
  if (!added.length) return { file, added, backup: null, ignored: gitIgnored(path.resolve(dir), file) };
  const bak = backup(file, now);
  write(file, settings);
  return { file, added, backup: bak, ignored: gitIgnored(path.resolve(dir), file) };
}

/** @param {string} dir @param {{ now?: Date }} [opts] */
export function uninstall(dir, { now = new Date() } = {}) {
  const file = settingsPath(path.resolve(dir));
  const current = readSettings(file);
  const { settings, removed } = removeHooks(current);
  if (!removed) return { file, removed, backup: null };
  const bak = backup(file, now);
  write(file, settings);
  return { file, removed, backup: bak };
}
