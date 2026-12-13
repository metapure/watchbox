// @ts-check
// When an agent waits for the human, decide whether to raise a macOS notification and with what text (SPEC 6.7).
// Pure rules over the event stream: no process runs here, so restore and tests drive it the same way.
import S from '../public/strings.js';
import { agentKey, SUB_SILENCE_MS } from './state.js';

const REASONS = ['input', 'turnEnd', 'idle'];
const INPUT_KINDS = new Set(['permission', 'question', 'other']);

/**
 * `waits`: open waits by opener, '' for the session itself, sub.id for its subagent; the value is the reason.
 * @typedef {{ lastTs: number, stopped: boolean }} Sub
 * @typedef {{ sent: boolean, waits: Map<string, string>, subs: Map<string, Sub> }} Memory
 * @typedef {{ title: string, body: string, reason: string, session: string }} Alert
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
    if (!m) sessions.set(id, (m = { sent: false, waits: new Map(), subs: new Map() }));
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
    return text(ev, reason, state, project);
  }

  return { feed };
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
    // A lost SubagentStop must not silence the role for good: the same silence rule as SPEC 6.1.1.
    const running = [...m.subs.values()].some((s) => !s.stopped && ev.ts - s.lastTs < SUB_SILENCE_MS);
    return m.sent || running ? null : 'turnEnd';
  }
  return null;
}

/**
 * Only project, role or role-less label, ticket, step and the case string: nothing from prompts, messages or
 * commands (SPEC 8).
 * @param {any} ev @param {string} reason @param {any} state @param {string} [project]
 * @returns {Alert}
 */
function text(ev, reason, state, project) {
  // The session's own project, never state.project: with two projects on one server that may be the other one.
  const p = state.sessions?.[ev.session]?.project || project;
  const who = ev.role !== 'other' ? ev.role : state.agents?.[agentKey(ev)]?.label || S.others.unnamed;
  const what = reason === 'input' ? S.alerts.what[/** @type {'permission' | 'question' | 'other'} */ (ev.kind)]
    : reason === 'turnEnd' ? S.alerts.what[ev.failed ? 'failed' : 'turnEnd'] : S.alerts.what.idle;
  const where = ev.ticket ? ` · ${ev.ticket}${ev.step ? ` / ${ev.step}` : ''}` : '';
  return { title: p ? S.titleProject(p) : S.title, body: `${who}: ${what}${where}`, reason, session: ev.session };
}
