// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Handoffs, bodyHash, parseAgentMessages, parseCrossSession } from './handoffs.js';
import { cut, newSessCtx, normalizeHook } from './normalize.js';
import { NotesTracker, extractNotesPaths, ticketStepFromRel } from './notes.js';
import { resolveRole, roleByAgentType, roleBySessionName } from './roles.js';
import { createState, reduce } from './state.js';
import { Tailer, classifyRecord, usageToTokens } from './transcripts.js';

const DELIVERY_DEDUPE_MS = 10 * 60 * 1000;
export const POLL_MS = 2000; // SPEC 3.8; M3: a transcript written after its hook is caught within 3 s
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const PATH_TOOLS = new Set([...WRITE_TOOLS, 'Read']);

/**
 * cwd is the project root (notes root is under it). The hook `cwd` follows the shell: Bash keeps `cd` between
 * calls, PreToolUse carries the directory before the command and PostToolUse the one after (observed in M2), so
 * the shell directory is tracked separately, per tool call.
 * @typedef {import('./normalize.js').SessCtx & { id: string, role: string, roleFixed: boolean, name?: string,
 *   agentType?: string, ticket?: string, step?: string, shellCwd?: string, preCwd: Map<string, string>,
 *   transcript?: string }} Session
 */

/**
 * Hook payloads and transcript records in, normalized events out: append to the store, apply to the state,
 * notify listeners (SSE). The demo drives this same class.
 */
export class Pipeline {
  /**
   * @param {{ config: any, store: { append(ev: any): void, readAll(): any[] }, clock?: () => number,
   *   realClock?: () => number, speed?: number }} opts
   * clock gives event time (virtual in the demo); realClock is wall time, comparable with file mtimes.
   */
  constructor({ config, store, clock = Date.now, realClock = Date.now, speed = 1 }) {
    this.cfg = config;
    this.store = store;
    this.clock = clock;
    this.realClock = realClock;
    this.speed = speed;
    this.state = createState(config);
    /** @type {Map<string, Session>} */
    this.sessions = new Map();
    /** @type {Set<(ev: any) => void>} */
    this.listeners = new Set();
    /** @type {Set<string>} */
    this.seenMessageIds = new Set();
    /** @type {Map<string, number>} session|hash|consumed -> ts */
    this.seenDeliveries = new Map();
    /** @type {Map<string, string>} session name -> role, for SendMessage `to` hints */
    this.nameToRole = new Map();
    // Pool mode (SPEC 2.7): a session runs subagents whose type is another role. Ids are kept for SendMessage `to`.
    /** @type {Map<string, string>} agentId -> role */
    this.poolAgents = new Map();
    /** @type {Set<string>} pool agents running now */
    this.poolRunning = new Set();
    // A pool subagent's own subagent fires its hooks in the parent session too, naming no parent (SPEC 2.7). The
    // Agent call of the pool run just before SubagentStart tells whose it is.
    /** @type {{ session: string, type: string, role: string, ts: number }[]} Agent calls of pool runs not yet started */
    this.nestedSpawns = [];
    /** @type {Map<string, string>} nested agentId -> role of the pool run that spawned it */
    this.nestedAgents = new Map();
    /** @type {Map<string, number>} agentId|hash -> ts of a report already handed back */
    this.seenHandbacks = new Map();
    this.notes = new NotesTracker(config);
    this.tailer = new Tailer();
    this.handoffs = new Handoffs((h) => this.emitHandoff(h), () => this.newId());
    this.boot = crypto.randomBytes(3).toString('hex');
    this.seq = 0;
    this.ticketRx = new RegExp(config.ticketPattern);
  }

  newId() {
    return `${this.clock().toString(36)}-${this.boot}-${(this.seq++).toString(36)}`;
  }

  /** Rebuild state and pairing memory from stored events (SPEC 3.7). @param {any[]} events */
  restore(events) {
    for (const ev of events) {
      reduce(this.state, ev);
      // Handoff events carry no session: restore them before the session-only part.
      if (ev.type === 'handoff') this.handoffs.restore(ev);
      if (!ev.session) continue;
      const s = this.session(ev.session);
      // A pool event carries the subagent's role, not the session's.
      if (ev.role && ev.role !== 'other' && ev.role !== 'me' && !ev.pool && !ev.sub && !ev.nested && !s.roleFixed) Object.assign(s, { role: ev.role, roleFixed: true });
      if (ev.type === 'session_start') {
        if (ev.cwd) s.cwd = this.projectRoot(ev.cwd);
        if (ev.name) this.setName(s, ev.name);
        // Follow known transcripts right away after a restart; seen message ids are skipped (SPEC 3.8).
        if (ev.transcript) this.tailer.track(ev.transcript, s.id);
        if (ev.transcript && !ev.pool) s.transcript = ev.transcript;
      }
      if (ev.pool && ev.type === 'subagent_start') {
        this.poolAgents.set(ev.agentId, ev.role);
        this.poolRunning.add(ev.agentId);
      }
      if (ev.pool && ev.type === 'subagent_stop') this.poolRunning.delete(ev.agentId);
      if (ev.pool && ev.sub) this.poolAgents.set(ev.sub.id, ev.role);
      if (ev.nested && ev.type === 'subagent_start') this.nestedAgents.set(ev.agentId, ev.role);
      if (ev.type === 'message_delivered' && ev.fromAgent) this.seenHandbacks.set(`${ev.fromAgent}|${ev.bodyHash}`, ev.ts);
      if (ev.ticket) Object.assign(s, { ticket: ev.ticket, step: ev.step });
      if (ev.type === 'tokens') this.seenMessageIds.add(ev.messageId);
      if (ev.type === 'message_delivered') this.seenDeliveries.set(`${ev.session}|${ev.bodyHash}|${ev.consumed}`, ev.ts);
    }
    for (const s of this.sessions.values()) if (s.cwd) this.notes.ensureProject(s.cwd);
    // Logs written before the step-done rule still hold parcels of committed steps as sent (SPEC 5.3).
    for (const [ticket, t] of Object.entries(this.state.tickets)) {
      for (const [step, st] of Object.entries(t.steps)) if (st.phases.at(-1)?.phase === 'done') this.handoffs.stepDone({ ticket, step });
    }
  }

  /** @param {string} id @returns {Session} */
  session(id) {
    let s = this.sessions.get(id);
    if (!s) {
      s = { ...newSessCtx(), id, role: 'other', roleFixed: false, preCwd: new Map() };
      this.sessions.set(id, s);
    }
    return s;
  }

  /** @param {Session} s @param {string} name */
  setName(s, name) {
    s.name = name;
    this.fixRole(s, {});
  }

  /** @param {Session} s @param {{ agentType?: string, agentId?: string }} hints */
  fixRole(s, hints) {
    if (!s.roleFixed) {
      const r = resolveRole(this.cfg.roles, { ...hints, name: s.name });
      if (r) Object.assign(s, { role: r, roleFixed: true });
    }
    if (s.name && s.roleFixed) this.nameToRole.set(s.name, s.role);
  }

  /**
   * Role of a subagent of this session when it runs in pool mode: its type is a configured role other than the
   * session's own. Explore, general-purpose and the like stay a line under the parent.
   * @param {Session} s @param {string | undefined} type
   */
  poolRole(s, type) {
    if (!s.roleFixed) return null;
    const r = roleByAgentType(this.cfg.roles, type);
    return r && r !== s.role ? r : null;
  }

  /** @param {any} partial @param {Session | null} s @param {{ role?: string }} [over] */
  emit(partial, s, over = {}) {
    const ev = {
      id: this.newId(),
      ts: partial.ts ?? this.clock(),
      session: s?.id,
      role: over.role ?? s?.role ?? 'other',
      ticket: partial.ticket ?? s?.ticket,
      step: partial.step ?? (partial.ticket && partial.ticket !== s?.ticket ? undefined : s?.step),
      ...partial,
    };
    for (const k of Object.keys(ev)) if (ev[k] === undefined) delete ev[k];
    this.store.append(ev);
    reduce(this.state, ev);
    for (const l of this.listeners) l(ev);
    return ev;
  }

  /**
   * The human hides a session without a role from the main view, or shows it again (no target: all of them).
   * An event like any other, so the choice survives a restart (SPEC 6.1).
   * @param {string | null} target @param {boolean} hidden
   */
  hide(target, hidden) {
    const ev = { id: this.newId(), ts: this.clock(), type: 'role_hidden', ...(target ? { target } : {}), hidden };
    this.store.append(ev);
    reduce(this.state, ev);
    for (const l of this.listeners) l(ev);
    return ev;
  }

  /** @param {import('./handoffs.js').Handoff} h */
  emitHandoff(h) {
    const { lastWriteTs, ...rest } = h;
    this.emit({ type: 'handoff', ...rest, ts: this.clock() }, null, { role: h.from });
  }

  /** Raw hook stdin JSON. @param {any} raw */
  hook(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.session_id !== 'string') return;
    const s = this.session(raw.session_id);
    const now = this.clock();
    const real = this.realClock();
    const prevShell = s.shellCwd;
    if (typeof raw.cwd === 'string') {
      if (!s.cwd) s.cwd = this.projectRoot(raw.cwd);
      s.shellCwd = raw.cwd;
      this.notes.ensureProject(s.cwd);
      if (raw.hook_event_name === 'PreToolUse' && typeof raw.tool_use_id === 'string') s.preCwd.set(raw.tool_use_id, raw.cwd);
    }
    // session_title comes with SessionStart and UserPromptSubmit when the session has a custom name.
    if (typeof raw.session_title === 'string' && raw.session_title !== s.name) s.name = raw.session_title;
    this.fixRole(s, { agentType: raw.agent_type, agentId: raw.agent_id });
    if (typeof raw.transcript_path === 'string') {
      s.transcript = raw.transcript_path;
      this.tailer.track(raw.transcript_path, s.id);
      this.pullTranscript(raw.transcript_path);
    }
    const out = normalizeHook(raw, s, { now, real, cfg: this.cfg });
    const subRole = raw.agent_id ? this.poolRole(s, raw.agent_type) : null;
    // A pool subagent's compaction fires SessionStart in the parent session with the subagent's type and no
    // agent_id (observed live).
    const compactRole = raw.hook_event_name === 'SessionStart' && !raw.agent_id ? this.poolRole(s, raw.agent_type) : null;
    // Any hook of a pool subagent names its id: a subagent started before watchbox still gets SendMessage arrows.
    if (subRole) this.poolAgents.set(String(raw.agent_id), subRole);
    // The page names the project by one folder name; the full path never goes into this field (SPEC 4, 6).
    const project = s.cwd ? path.basename(s.cwd) : '';
    if (project) for (const e of out.events) if (e.type === 'session_start') e.project = project;
    for (const e of out.events) {
      const lifecycle = e.type === 'subagent_start' || e.type === 'subagent_stop';
      const r = lifecycle ? this.poolRole(s, e.agentType) : e.sub ? subRole : compactRole;
      const nested = !r && this.nestedRole(s, e, now);
      if (nested) {
        // A plain subagent of that role, as an Explore of a role session is (SPEC 3.8): no pool flag.
        this.emit({ ...e, nested: e.type === 'subagent_start' || undefined }, s, { role: nested });
        continue;
      }
      if (!r) {
        this.emit(e, s);
        continue;
      }
      if (e.type === 'tool_start' && e.tool === 'Agent' && e.target && !this.poolRole(s, e.target)) {
        this.nestedSpawns.push({ session: s.id, type: e.target, role: r, ts: now });
      }
      this.emit({ ...e, pool: true }, s, { role: r });
      if (e.type === 'subagent_start') this.poolStarted(s, e.agentId, r, now);
      if (e.type === 'subagent_stop') this.poolRunning.delete(e.agentId);
    }
    // Subagents write their own transcript; its path comes with SubagentStop (SPEC 3.8).
    if (raw.hook_event_name === 'SubagentStop' && typeof raw.agent_transcript_path === 'string') {
      const sub = { id: String(raw.agent_id ?? ''), type: String(raw.agent_type ?? '') };
      this.tailer.track(raw.agent_transcript_path, s.id, sub);
      this.pullTranscript(raw.agent_transcript_path);
    }
    for (const d of out.deliveries) this.delivered(s, d.fromName, d.body, true, now);
    for (const b of out.handbacks ?? []) this.handBack(s, b.agentId, b.body, now);
    if (out.sent) this.sent(s, out.sent, now);
    if (out.spawn && this.poolRole(s, out.spawn.type)) {
      this.sent(s, { toolUseId: out.spawn.toolUseId, toRaw: out.spawn.type, text: out.spawn.text }, now);
    }
    if (out.postTool) {
      const id = String(raw.tool_use_id ?? '');
      const nestedRole = raw.agent_id ? this.nestedAgents.get(String(raw.agent_id)) : undefined;
      this.touchedNotes(s, out.postTool, real, s.preCwd.get(id) ?? prevShell ?? s.cwd, subRole ?? nestedRole);
      s.preCwd.delete(id);
    }
  }

  /**
   * Role of the pool run whose subagent this event belongs to, if any. Its SubagentStart is matched to the run's
   * Agent call of the same type within 30 s, oldest first.
   * @param {Session} s @param {any} e @param {number} now
   */
  nestedRole(s, e, now) {
    const id = e.type === 'subagent_start' || e.type === 'subagent_stop' ? e.agentId : e.sub?.id;
    if (!id) return null;
    const known = this.nestedAgents.get(id);
    if (known) return known;
    if (e.type !== 'subagent_start') return null;
    this.nestedSpawns = this.nestedSpawns.filter((x) => now - x.ts <= 30_000);
    const i = this.nestedSpawns.findIndex((x) => x.session === s.id && x.type === e.agentType);
    if (i < 0) return null;
    const [spawn] = this.nestedSpawns.splice(i, 1);
    this.nestedAgents.set(id, spawn.role);
    return spawn.role;
  }

  /**
   * A pool subagent started or was resumed: the message waiting for its role is delivered, and its transcript is
   * followed from now on. SubagentStart has no transcript path; it sits next to the parent's (observed live).
   * @param {Session} s @param {string} agentId @param {string} role @param {number} ts
   */
  poolStarted(s, agentId, role, ts) {
    this.poolAgents.set(agentId, role);
    this.poolRunning.add(agentId);
    if (s.transcript) {
      const dir = path.join(path.dirname(s.transcript), path.basename(s.transcript, '.jsonl'), 'subagents');
      const t = this.cfg.roles.find((/** @type {any} */ r) => r.id === role)?.match?.agentType;
      const type = (Array.isArray(t) ? t[0] : t) ?? role;
      this.tailer.track(path.join(dir, `agent-${agentId}.jsonl`), s.id, { id: agentId, type });
    }
    this.handoffs.agentStarted({ ts, from: s.role, to: role });
  }

  /**
   * A pool subagent's final report reached the parent: a handoff from its role, delivered on arrival. It also
   * points to the file the subagent just wrote, so that file parcel becomes this message.
   * @param {Session} s @param {string} agentId @param {string} body @param {number} ts
   */
  handBack(s, agentId, body, ts) {
    const role = this.poolAgents.get(agentId);
    if (!role) return;
    const hash = bodyHash(body);
    const key = `${agentId}|${hash}`;
    const prev = this.seenHandbacks.get(key);
    if (prev !== undefined && Math.abs(ts - prev) <= DELIVERY_DEDUPE_MS) return;
    this.seenHandbacks.set(key, ts);
    const loc = this.locate(s, body);
    const snippet = cut(body.trim(), this.cfg.snippetChars);
    this.emit({ type: 'message_delivered', ts, fromAgent: agentId, fromRole: role, bodyHash: hash, consumed: true }, s);
    this.handoffs.messageSent({
      ts, from: role, toRole: s.role, paths: loc.rels, hash, snippet, anyFile: true,
      ticket: loc.ticket ?? s.ticket, step: loc.ticket ? loc.step : s.step,
    });
    this.handoffs.messageDelivered({ ts, to: s.role, fromRole: role, hash, snippet });
  }

  /**
   * Nearest ancestor of `dir` that has the notes root; a session first seen while its shell is in a subdirectory
   * (watchbox restarted mid-session) still gets the right project.
   * @param {string} dir
   */
  projectRoot(dir) {
    for (let d = dir; ; d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, this.cfg.notesRoot))) return d;
      if (path.dirname(d) === d) return dir;
    }
  }

  /** Transcripts grow without hooks too (SPEC 3.8). */
  poll() {
    for (const f of this.tailer.files.keys()) this.pullTranscript(f);
    this.handoffs.tick(this.clock());
  }

  /** Starts polling; returns a stop function. */
  start() {
    const t = setInterval(() => this.poll(), POLL_MS);
    t.unref();
    return () => clearInterval(t);
  }

  /** @param {string} file */
  pullTranscript(file) {
    const meta = this.tailer.files.get(file);
    if (!meta) return;
    const s = this.session(meta.session);
    for (const rec of this.tailer.read(file)) {
      const c = classifyRecord(rec);
      if (!c) continue;
      const ts = Date.parse(rec.timestamp) || this.clock();
      if (c.kind === 'tokens') {
        if (this.seenMessageIds.has(c.messageId)) continue;
        this.seenMessageIds.add(c.messageId);
        const pr = meta.sub ? this.poolRole(s, meta.sub.type) : null;
        const nr = meta.sub ? this.nestedAgents.get(meta.sub.id) : undefined;
        const tok = { type: 'tokens', ts, messageId: c.messageId, model: c.model, ...usageToTokens(c.usage), sub: meta.sub };
        if (pr) this.emit({ ...tok, pool: true }, s, { role: pr });
        else this.emit(tok, s, nr ? { role: nr } : {});
      } else if (meta.sub) {
        // A subagent transcript counts for tokens only: its names and messages are not the session's.
        continue;
      } else if (c.kind === 'enqueue' || c.kind === 'consumed') {
        for (const m of parseCrossSession(c.text)) this.delivered(s, m.fromName, m.body, c.kind === 'consumed', ts);
        for (const b of parseAgentMessages(c.text)) this.handBack(s, b.agentId, b.body, ts);
      } else if (c.kind === 'name') {
        this.setName(s, c.name);
      } else if (c.kind === 'agentType') {
        s.agentType = c.agentType;
        this.fixRole(s, { agentType: c.agentType });
      }
    }
  }

  /** Ticket and step of a text: from notes paths first, else the ticket pattern. @param {Session} s @param {string} text */
  locate(s, text) {
    const rels = s.cwd
      ? extractNotesPaths(text, s.cwd, this.notes.root(s.cwd)).map((p) => this.notes.rel(/** @type {string} */ (s.cwd), p))
      : [];
    for (const rel of rels) {
      const ts = ticketStepFromRel(rel, this.cfg);
      if (ts.ticket) return { rels, ...ts };
    }
    return { rels, ticket: this.ticketRx.exec(text)?.[0], step: undefined };
  }

  /** @param {Session} s @param {string | undefined} fromName @param {string} body @param {boolean} consumed @param {number} ts */
  delivered(s, fromName, body, consumed, ts) {
    const hash = bodyHash(body);
    const key = `${s.id}|${hash}|${consumed}`;
    const prev = this.seenDeliveries.get(key);
    if (prev !== undefined && Math.abs(ts - prev) <= DELIVERY_DEDUPE_MS) return;
    this.seenDeliveries.set(key, ts);
    const fromRole = (fromName && (this.nameToRole.get(fromName) ?? roleBySessionName(this.cfg.roles, fromName))) || 'other';
    const loc = this.locate(s, body);
    if (loc.ticket) Object.assign(s, { ticket: loc.ticket, step: loc.step ?? (loc.ticket === s.ticket ? s.step : undefined) });
    this.emit({ type: 'message_delivered', ts, fromName, fromRole, bodyHash: hash, consumed }, s);
    this.handoffs.messageDelivered({ ts, to: s.role, fromRole, hash, snippet: cut(body.trim(), this.cfg.snippetChars) });
  }

  /** @param {Session} s @param {{ toolUseId?: string, toRaw?: string, text: string }} m @param {number} now */
  sent(s, m, now) {
    const hash = bodyHash(m.text);
    const loc = this.locate(s, m.text);
    if (loc.ticket) Object.assign(s, { ticket: loc.ticket, step: loc.step ?? (loc.ticket === s.ticket ? s.step : undefined) });
    const roleIds = this.cfg.roles.map((/** @type {any} */ r) => r.id);
    const toRole = m.toRaw && (roleIds.includes(m.toRaw) ? m.toRaw : this.nameToRole.get(m.toRaw) ?? this.poolAgents.get(m.toRaw));
    const snippet = cut(m.text.trim(), this.cfg.snippetChars);
    this.emit({ type: 'message_sent', toolUseId: m.toolUseId, toRaw: m.toRaw, snippet, paths: loc.rels, bodyHash: hash }, s);
    this.handoffs.messageSent({
      ts: now, from: s.role, toRole: toRole ?? null, paths: loc.rels, hash, snippet, ticket: s.ticket, step: s.step,
    });
    // A running pool subagent takes the message into its current run: no SubagentStart will follow.
    if (toRole && m.toRaw && this.poolRunning.has(m.toRaw)) this.handoffs.agentStarted({ ts: now, from: s.role, to: toRole });
  }

  /**
   * @param {Session} s
   * @param {{ tool: string, input: any, durationMs?: number, startReal?: number }} t
   * @param {number} real
   * @param {string | undefined} startDir shell directory the command started in
   * @param {string} [poolRole] the tool ran in a pool subagent of this role
   */
  touchedNotes(s, t, real, startDir, poolRole) {
    if (!s.cwd || !t.input || typeof t.input !== 'object') return;
    const root = this.notes.root(s.cwd);
    /** @type {string[]} */
    let paths = [];
    if (PATH_TOOLS.has(t.tool) && typeof t.input.file_path === 'string') {
      const abs = path.resolve(startDir ?? s.cwd, t.input.file_path);
      if (abs.startsWith(root + path.sep)) paths = [abs];
    } else if (t.tool === 'Bash' && typeof t.input.command === 'string') {
      paths = extractNotesPaths(t.input.command, startDir ?? s.cwd, root);
    }
    if (!paths.length) return;
    // Hooks are async: Pre may arrive late, so the start is also estimated from Post minus the tool duration.
    const fromPost = real - (t.durationMs ?? 0) / this.speed;
    const toolStartReal = Math.min(t.startReal ?? Infinity, fromPost);
    const now = this.clock();
    const role = poolRole ?? s.role;
    const over = poolRole ? { role: poolRole } : {};
    const pool = poolRole ? true : undefined;
    for (const r of this.notes.touch(s.cwd, paths, { toolStartReal, forceWrite: WRITE_TOOLS.has(t.tool) })) {
      const { ticket, step } = ticketStepFromRel(r.rel, this.cfg);
      const loc = { ticket, step };
      if (r.kind === 'foreign') {
        this.emit({ type: 'note_write', ...loc, path: r.rel, file: r.file, via: 'unknown', markers: r.markers, snippet: r.snippet }, s, { role: 'me' });
      }
      if (ticket) Object.assign(s, { ticket, step });
      if (r.kind === 'write') {
        this.emit({ type: 'note_write', ...loc, path: r.rel, file: r.file, via: t.tool, markers: r.markers, snippet: r.snippet, pool }, s, over);
        this.handoffs.noteWritten({ ts: now, role, rel: r.rel, route: r.route, snippet: r.snippet, ...loc });
        // The step is committed: what nobody read of it will not be read now (SPEC 5.3).
        if (ticket && step && this.state.tickets[ticket]?.steps[step]?.phases.at(-1)?.phase === 'done') {
          this.handoffs.stepDone({ ticket, step });
        }
      } else {
        this.emit({ type: 'note_read', ...loc, path: r.rel, file: r.file, via: t.tool, pool }, s, over);
        this.handoffs.noteRead({ ts: now, role, rel: r.rel });
      }
    }
  }
}
