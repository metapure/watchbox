// @ts-check
// When an agent waits for the human, decide whether to raise a macOS notification and with what text (SPEC 6.7).
// The rules are pure over the event stream, so restore and tests drive them the same way; only notify() runs a
// process.
import { execFile } from 'node:child_process';
import path from 'node:path';
import S from '../public/strings.js';
import { agentKey, SUB_SILENCE_MS } from './state.js';

const REASONS = ['input', 'turnEnd', 'idle'];
const INPUT_KINDS = new Set(['permission', 'question', 'other']);

/**
 * `waits`: open waits by opener, '' for the session itself, sub.id for its subagent; the value is the reason.
 * `role`, `inTurn`, `lastTs` and `project` tell whether this session's role is working, for the loudness of another
 * session's turn end (SPEC 6.7).
 * @typedef {{ lastTs: number, stopped: boolean }} Sub
 * @typedef {{ sent: boolean, waits: Map<string, string>, subs: Map<string, Sub>, role?: string, inTurn: boolean,
 *   lastTs: number, project?: string }} Memory
 * `loud`: the alert plays `alerts.sound`; a quiet one is the same notification without sound.
 * @typedef {{ title: string, body: string, reason: string, session: string, loud: boolean }} Alert
 */

/**
 * @param {{ enabled?: boolean, on?: string[] } | undefined} cfg  config.alerts
 * @returns {{ feed(ev: any, state?: any, project?: string): Alert | null }}
 */
export function createAlerts(cfg) {
  const on = Array.isArray(cfg?.on) ? cfg.on : REASONS;
  /** @type {Map<string, Memory>} */
  const sessions = new Map();
  /** @type {Set<string>} */
  const hidden = new Set();

  /** @param {string} id */
  const memory = (id) => {
    let m = sessions.get(id);
    if (!m) {
      m = { sent: false, waits: new Map(), subs: new Map(), inTurn: false, lastTs: -Infinity };
      sessions.set(id, m);
    }
    return m;
  };

  /** @param {any} ev @param {any} [state] @param {string} [project] */
  function feed(ev, state, project) {
    if (ev.type === 'role_hidden') {
      if (ev.target) {
        if (ev.hidden) hidden.add(ev.target);
        else hidden.delete(ev.target);
      } else if (!ev.hidden) hidden.clear();
      return null;
    }
    if (!ev.session) return null;
    const m = memory(ev.session);
    track(m, ev, state, project);

    if (ev.type === 'subagent_start') m.subs.set(ev.agentId, { lastTs: ev.ts, stopped: false });
    else if (ev.type === 'subagent_stop') {
      const sub = m.subs.get(ev.agentId);
      if (sub) sub.stopped = true;
      else m.subs.set(ev.agentId, { lastTs: ev.ts, stopped: true });
    } else if (ev.sub) {
      const sub = m.subs.get(ev.sub.id);
      // Tokens of a stopped subagent arrive after its stop and must not bring it back (SPEC 6.7).
      if (!sub) m.subs.set(ev.sub.id, { lastTs: ev.ts, stopped: false });
      // Tokens carry the transcript time, which can be older than a hook already seen.
      else if (!sub.stopped) sub.lastTs = Math.max(sub.lastTs, ev.ts);
    }

    if (ev.type === 'session_end') {
      sessions.delete(ev.session);
      return null;
    }
    // A wait ends with the next action of whoever opened it: the session ('') or its subagent (sub.id).
    // input_resolved is not read: one flag per session, cleared by any subagent's PreToolUse and not restored after
    // a restart (SPEC 6.7).
    // A queued message joins the running turn: it neither resets the count nor ends the wait.
    if (ev.type === 'turn_start' && !ev.sub && !ev.continued) {
      m.sent = false;
      m.waits.clear();
    }
    // tool_end closes nothing: with parallel tools a neighbour's result comes before the human's answer.
    if (ev.type === 'tool_start') m.waits.delete(ev.sub?.id ?? '');
    if (ev.type === 'turn_end' && !ev.sub) m.waits.delete('');
    if (ev.type === 'subagent_stop') m.waits.delete(ev.agentId);
    if (ev.type === 'message_sent') m.sent = true;

    const reason = reasonOf(ev, m);
    if (!reason || cfg?.enabled === false || !on.includes(reason)) return null;
    if (hidden.has(agentKey(ev))) return null;
    const opener = ev.sub?.id ?? '';
    // A Notification does not say whether the session or its subagent asked: it yields to any open wait.
    const unattributed = ev.type === 'needs_input' && ev.notificationType && !ev.sub;
    if (unattributed ? m.waits.size > 0 : m.waits.has(opener)) return null;
    m.waits.set(opener, reason);
    if (!state) return null;
    return { ...text(ev, reason, state, project), loud: loudOf(ev, reason, sessions) };
  }

  return { feed };
}

/**
 * Updated on every event, with or without a state, so a restore rebuilds it.
 * @param {Memory} m @param {any} ev @param {any} [state] @param {string} [project]
 */
function track(m, ev, state, project) {
  // The pipeline's filter for a session's own role (pipeline.js): a pool, nested or subagent event carries another
  // role, and a human's notes edit arrives on the agent's session as 'me'.
  if (ev.role && ev.role !== 'other' && ev.role !== 'me' && !ev.pool && !ev.sub && !ev.nested) m.role = ev.role;
  if (ev.type === 'turn_start' && !ev.sub) m.inTurn = true;
  if (ev.type === 'turn_end' && !ev.sub) m.inTurn = false;
  if (typeof ev.ts === 'number') m.lastTs = Math.max(m.lastTs, ev.ts);
  if (ev.type === 'session_start') {
    // The same fallback as the reducer: a log written before M7 has no project, only cwd.
    const p = ev.project || String(ev.cwd ?? '').split('/').filter(Boolean).pop();
    if (p) m.project = p;
  } else if (!m.project) {
    const p = state?.sessions?.[ev.session]?.project || project;
    if (p) m.project = p;
  }
}

/** A lost SubagentStop must not keep a role busy for good: the same silence rule as SPEC 6.1.1. */
const subRunning = (/** @type {Memory} */ m, /** @type {number} */ ts) =>
  [...m.subs.values()].some((s) => !s.stopped && ts - s.lastTs < SUB_SILENCE_MS);

/**
 * Another role of the same project is in a live turn or has a running subagent. Unknown project or role on either
 * side never counts, nor does a second session of the same role (a stale one): a missed loud alert is worse than an
 * extra one.
 * @param {any} ev turn_end of the session @param {Map<string, Memory>} sessions
 */
function otherRoleWorking(ev, sessions) {
  const project = sessions.get(ev.session)?.project;
  if (!project) return false;
  for (const [id, x] of sessions) {
    if (id === ev.session || !x.role || x.role === ev.role || x.project !== project) continue;
    if ((x.inTurn && ev.ts - x.lastTs < SUB_SILENCE_MS) || subRunning(x, ev.ts)) return true;
  }
  return false;
}

/**
 * Loud means the flow cannot go on without the human (SPEC 6.7). A turn that ended with a background command still
 * running is quiet: the command's report wakes the session.
 * @param {any} ev @param {string} reason @param {Map<string, Memory>} sessions
 */
function loudOf(ev, reason, sessions) {
  if (reason === 'input') return true;
  if (reason === 'idle') return false;
  if (ev.failed) return true;
  return ev.bg ? false : !otherRoleWorking(ev, sessions);
}

/** @param {any} ev @param {Memory} m */
function reasonOf(ev, m) {
  if (ev.type === 'needs_input') {
    if (INPUT_KINDS.has(ev.kind)) return 'input';
    if (ev.notificationType === 'idle_prompt' && ev.role !== 'other') return 'idle';
    return null;
  }
  if (ev.type === 'turn_end' && !ev.sub && ev.role !== 'other') {
    if (ev.failed) return 'turnEnd';
    return m.sent || subRunning(m, ev.ts) ? null : 'turnEnd';
  }
  return null;
}

/**
 * Only project, role or role-less label, ticket, step and the case string: nothing from prompts, messages or
 * commands (SPEC 8).
 * @param {any} ev @param {string} reason @param {any} state @param {string} [project]
 * @returns {Omit<Alert, 'loud'>}
 */
function text(ev, reason, state, project) {
  // The session's own project, never state.project: with two projects on one server that may be the other one.
  const p = state.sessions?.[ev.session]?.project || project;
  const who = ev.role !== 'other' ? ev.role : state.agents?.[agentKey(ev)]?.label || S.others.unnamed;
  const what = reason === 'input' ? S.alerts.what[/** @type {'permission' | 'question' | 'other'} */ (ev.kind)]
    : reason === 'turnEnd' ? S.alerts.what[ev.failed ? 'failed' : ev.bg ? 'turnEndBg' : 'turnEnd'] : S.alerts.what.idle;
  const where = ev.ticket ? ` · ${ev.ticket}${ev.step ? ` / ${ev.step}` : ''}` : '';
  return { title: p ? S.titleProject(p) : S.title, body: `${who}: ${what}${where}`, reason, session: ev.session };
}

// The scripts are constants: title, body and sound name arrive as argv, so quotes in a folder or session name, or in
// a configured sound name, never become code. No sound keeps the script without `sound name`.
const SCRIPT = [
  '-e', 'on run argv',
  '-e', 'display notification (item 2 of argv) with title (item 1 of argv)',
  '-e', 'end run',
];
const SOUND_SCRIPT = [
  '-e', 'on run argv',
  '-e', 'display notification (item 2 of argv) with title (item 1 of argv) sound name (item 3 of argv)',
  '-e', 'end run',
];
const DEFAULT_SOUND = 'Glass';

/**
 * Fire and forget: a missing binary, a non-zero exit or a timeout must never reach hook handling (SPEC 6.7).
 * @param {{ title: string, body: string }} alert
 * @param {typeof import('node:child_process').execFile} [run]
 * @param {string} [sound] macOS system sound name; empty means silent
 */
export function notify(alert, run = execFile, sound = '') {
  try {
    // '--' ends option parsing: a title or body starting with "-" is never read as an option, whatever the UI strings.
    const args = sound ? [...SOUND_SCRIPT, '--', alert.title, alert.body, sound] : [...SCRIPT, '--', alert.title, alert.body];
    run('/usr/bin/osascript', args, { timeout: 5000 }, () => {});
  } catch {
    // A synchronous spawn failure is swallowed like an asynchronous one.
  }
}

/**
 * Notifications only in live serve on macOS: the demo, a replay and events read on start raise none (SPEC 6.7).
 * @param {{ pipeline: import('./pipeline.js').Pipeline, config: any, events: any[], mode: string,
 *   platform?: string, run?: typeof import('node:child_process').execFile }} opts
 * @returns {boolean} whether notifications are on
 */
export function attachAlerts({ pipeline, config, events, mode, platform = process.platform, run }) {
  if (mode !== 'live' || platform !== 'darwin' || config.alerts?.enabled === false) return false;
  const alerts = createAlerts(config.alerts);
  // A user config replaces `alerts` whole: one without `sound` still gets the default; "" or false means silent.
  const raw = config.alerts?.sound;
  const sound = raw === undefined ? DEFAULT_SOUND : typeof raw === 'string' ? raw : '';
  for (const ev of events) alerts.feed(ev);
  pipeline.listeners.add((ev) => {
    // Pipeline.emit runs listeners in a bare loop: a throw here would cut SSE and the rest of the hook.
    try {
      // A session whose SessionStart the server never saw still has its project root from any hook's cwd.
      const fallback = path.basename(pipeline.sessions.get(ev.session)?.cwd ?? '') || undefined;
      const alert = alerts.feed(ev, pipeline.state, fallback);
      if (alert) notify(alert, run, alert.loud ? sound : '');
    } catch {
      // Notifications are best effort.
    }
  });
  return true;
}
