// @ts-check
import path from 'node:path';
import { parseAgentMessages, parseCrossSession } from './handoffs.js';

/**
 * Per-session bookkeeping the normalizer needs (turn and tool start times, pending input).
 * @typedef {{ turnStartTs: number | null, tools: Map<string, { startTs: number, startReal: number }>,
 *   ended: Set<string>, pendingInput: boolean, cwd?: string }} SessCtx
 */

/** @returns {SessCtx} */
export function newSessCtx() {
  return { turnStartTs: null, tools: new Map(), ended: new Set(), pendingInput: false };
}

// Documented notification_type values (code.claude.com/docs/en/hooks). `idle` and `info` do not mean the agent
// is blocked on the human, so they do not switch the node to "needs input".
const NOTIFICATION_KIND = /** @type {Record<string, string>} */ ({
  permission_prompt: 'permission',
  idle_prompt: 'idle',
  elicitation_dialog: 'question',
  elicitation_url_dialog: 'question',
  agent_needs_input: 'question',
  agent_completed: 'idle',
  elicitation_complete: 'info',
  elicitation_response: 'info',
  auth_success: 'info',
  auth_storage_failure: 'info',
  quota_auto_resume_fired: 'info',
  quota_auto_resume_stale: 'info',
  quota_auto_resume_disabled: 'info',
  plugin_notification: 'info',
});

/** @param {unknown} v */
const str = (v) => (typeof v === 'string' ? v : undefined);

/**
 * Background tasks still running at a turn end, counted by type (SPEC 6.1.2). Only the two literal types become
 * keys: ids, descriptions and commands never leave here (SPEC 8).
 * @param {unknown} tasks @returns {{ shell?: number, monitor?: number } | undefined}
 */
function bgOf(tasks) {
  if (!Array.isArray(tasks)) return undefined;
  let shell = 0;
  let monitor = 0;
  for (const t of tasks) {
    if (!t || typeof t !== 'object' || t.status !== 'running') continue;
    if (t.type === 'shell') shell++;
    else if (t.type === 'monitor') monitor++;
  }
  if (!shell && !monitor) return undefined;
  /** @type {{ shell?: number, monitor?: number }} */
  const bg = {};
  if (shell) bg.shell = shell;
  if (monitor) bg.monitor = monitor;
  return bg;
}

/** @param {string | undefined} s @param {number} n */
export const cut = (s, n) => (s && n > 0 ? s.slice(0, n) : undefined);

/**
 * What the UI shows as the tool's target. Never content: a path, a skill name, an addressee, a subagent type.
 * @param {string} tool @param {any} input @param {string | undefined} cwd
 */
export function targetOf(tool, input, cwd) {
  if (!input || typeof input !== 'object') return undefined;
  if (tool === 'Skill') return str(input.skill);
  if (tool === 'Agent' || tool === 'Task') return str(input.subagent_type);
  if (tool === 'SendMessage') return str(input.to) ?? str(input.recipient);
  const p = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
  if (!p) return undefined;
  return cwd && path.isAbsolute(p) && p.startsWith(cwd + path.sep) ? path.relative(cwd, p) : p;
}

/**
 * Raw hook payload -> normalized events (SPEC 4). Only whitelisted fields leave this function (SPEC 8); the payload
 * itself is never stored. Notes touches and handoffs are derived by the pipeline from the returned extras.
 * @param {any} raw
 * @param {SessCtx} sess
 * @param {{ now: number, real: number, cfg: any }} ctx
 * @returns {{ events: any[], deliveries: { fromName?: string, body: string }[],
 *   handbacks?: { agentId: string, body: string }[],
 *   sent?: { toolUseId?: string, toRaw?: string, text: string }, spawn?: { toolUseId?: string, type: string, text: string },
 *   postTool?: { tool: string, input: any, durationMs?: number, startReal?: number } }}
 */
export function normalizeHook(raw, sess, { now, real, cfg }) {
  /** @type {any[]} */
  const events = [];
  /** @type {{ fromName?: string, body: string }[]} */
  const deliveries = [];
  /** @type {ReturnType<typeof normalizeHook>} */
  const out = { events, deliveries };
  const sub = raw.agent_id ? { id: String(raw.agent_id), type: String(raw.agent_type ?? '') } : undefined;
  const ev = (/** @type {any} */ e) => events.push(sub ? { ...e, sub } : e);
  const resolveInput = () => {
    if (!sess.pendingInput) return;
    sess.pendingInput = false;
    // Tagged like the hook that resolved it: in pool mode the waiting subagent is the one that goes on.
    ev({ type: 'input_resolved' });
  };
  const tool = str(raw.tool_name) ?? '';
  const toolUseId = str(raw.tool_use_id);
  const input = raw.tool_input;

  switch (raw.hook_event_name) {
    case 'SessionStart':
      ev({
        type: 'session_start', source: str(raw.source), cwd: str(raw.cwd), agentType: str(raw.agent_type),
        // session_title is set only for a custom name (--name, /rename); otherwise the transcript has it.
        name: str(raw.session_title), model: str(raw.model), transcript: str(raw.transcript_path),
      });
      break;
    case 'SessionEnd':
      ev({ type: 'session_end', reason: str(raw.reason) });
      break;
    case 'UserPromptSubmit': {
      resolveInput();
      const prompt = str(raw.prompt) ?? '';
      const msgs = parseCrossSession(prompt);
      const backs = parseAgentMessages(prompt);
      // A message queued while the session is busy is mixed into the running turn and still fires
      // UserPromptSubmit, without a Stop before it (observed, SPEC 10 q1): that is not a new turn.
      const continued = sess.turnStartTs != null || undefined;
      if (!continued) sess.turnStartTs = now;
      if (/^\s*<task-notification>/.test(prompt)) {
        // A background task (Bash in background, subagent) finished: Claude Code injects its report as a prompt.
        // Observed live; it is not the human typing.
        ev({ type: 'turn_start', origin: 'task', continued });
      } else if (backs.length) {
        // A subagent's final report, delivered with the same "Another Claude session" prefix (observed live).
        out.handbacks = backs;
        ev({ type: 'turn_start', origin: 'agent', fromAgent: backs[0].agentId, continued });
      } else if (msgs.length) {
        deliveries.push(...msgs);
        const m = msgs[0];
        ev({ type: 'turn_start', origin: 'message', fromName: m.fromName, snippet: cut(m.body.trim(), cfg.snippetChars), continued });
      } else {
        const slash = /^\s*\/([\w:.-]+)/.exec(prompt)?.[1];
        ev({
          type: 'turn_start', origin: 'me', promptChars: prompt.length, slashCommand: slash,
          snippet: cfg.storePromptSnippet ? cut(prompt, cfg.snippetChars) : undefined, continued,
        });
      }
      break;
    }
    case 'Stop':
    case 'StopFailure': {
      resolveInput();
      const durationMs = sess.turnStartTs != null ? now - sess.turnStartTs : undefined;
      sess.turnStartTs = null;
      ev({
        type: 'turn_end', durationMs, failed: raw.hook_event_name === 'StopFailure' || undefined,
        bg: sub ? undefined : bgOf(raw.background_tasks),
      });
      break;
    }
    case 'PreToolUse': {
      resolveInput();
      const late = toolUseId ? sess.ended.has(toolUseId) : false;
      if (toolUseId && !late) sess.tools.set(toolUseId, { startTs: now, startReal: real });
      const command = tool === 'Bash' && cfg.storeBashCommand ? cut(str(input?.command), 120) : undefined;
      ev({ type: 'tool_start', toolUseId, tool, target: targetOf(tool, input, sess.cwd), command, late: late || undefined });
      if (tool === 'Skill' && str(input?.skill)) ev({ type: 'skill', name: input.skill });
      if (tool === 'SendMessage') {
        const text = str(input?.message) ?? str(input?.content) ?? '';
        out.sent = { toolUseId, toRaw: str(input?.to) ?? str(input?.recipient), text };
      }
      if ((tool === 'Agent' || tool === 'Task') && !sub && str(input?.subagent_type)) {
        out.spawn = { toolUseId, type: input.subagent_type, text: str(input?.prompt) ?? '' };
      }
      if (tool === 'AskUserQuestion') {
        sess.pendingInput = true;
        ev({ type: 'needs_input', kind: 'question' });
      }
      break;
    }
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      // A permission prompt is answered once the tool has run.
      resolveInput();
      const t = toolUseId ? sess.tools.get(toolUseId) : undefined;
      const payloadMs = Number.isFinite(raw.duration_ms) ? Number(raw.duration_ms) : undefined;
      const durationMs = payloadMs ?? (t ? now - t.startTs : undefined);
      if (toolUseId) {
        sess.tools.delete(toolUseId);
        sess.ended.add(toolUseId);
        if (sess.ended.size > 500) sess.ended.delete(sess.ended.values().next().value ?? '');
      }
      const ok = raw.hook_event_name === 'PostToolUse';
      ev({ type: 'tool_end', toolUseId, tool, durationMs, ok });
      if (ok) out.postTool = { tool, input, durationMs: payloadMs, startReal: t?.startReal };
      break;
    }
    case 'Notification': {
      const nt = str(raw.notification_type);
      const kind = (nt && NOTIFICATION_KIND[nt]) ?? 'other';
      if (kind !== 'idle' && kind !== 'info') sess.pendingInput = true;
      ev({ type: 'needs_input', kind, notificationType: nt });
      break;
    }
    case 'PermissionRequest':
      sess.pendingInput = true;
      ev({ type: 'needs_input', kind: 'permission' });
      break;
    case 'SubagentStart':
    case 'SubagentStop':
      events.push({
        type: raw.hook_event_name === 'SubagentStart' ? 'subagent_start' : 'subagent_stop',
        agentId: str(raw.agent_id), agentType: str(raw.agent_type),
      });
      break;
  }
  return out;
}

