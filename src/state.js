// @ts-check
// Shared by server and browser: no Node imports here. The state is plain JSON (it is sent as the SSE snapshot)
// and depends only on the events, so replaying events.jsonl rebuilds it exactly.

const DEFAULT_WEIGHTS = { input: 1, output: 5, cacheRead: 0.1, cacheCreation: 1.25 };
const MINUTE = 60_000;
const BUCKET_SPAN = 60; // minutes kept for the 5 min / 1 h windows (SPEC 7)
const CALLS_KEPT = 8; // recent pool runs shown on the node (SPEC 2.7)
/** Hooks get lost: without a limit a lost SubagentStop would keep the role busy forever (SPEC 6.1.1). */
export const SUB_SILENCE_MS = 10 * MINUTE;

/**
 * @param {{ roles: { id: string, color?: string, optional?: boolean }[], tokenWeights?: Record<string, number> }} cfg
 */
export function createState(cfg) {
  return {
    roles: cfg.roles.map((r) => ({ id: r.id, color: r.color ?? '#d4d4d8', ...(r.optional ? { optional: true } : {}) })),
    // Relative price of token types, so a share is not dominated by cheap cache reads. Not dollars, not a limit.
    weights: { ...DEFAULT_WEIGHTS, ...cfg.tokenWeights },
    /** @type {Record<string, any>} */
    agents: {},
    /** @type {Record<string, true>} sessions without a role hidden from the main view by the human (SPEC 6.1) */
    hidden: {},
    /** @type {Record<string, { role: string, name?: string, model?: string, project?: string }>} */
    sessions: {},
    /** @type {string | null} project of the latest session_start, named in the page header (SPEC 6) */
    project: null,
    /** @type {Record<string, number>} directed edge "from>to" -> handoffs */
    edges: {},
    /** @type {any[]} handoffs and human prompts, in order of first appearance */
    handoffs: [],
    /** @type {Record<string, number>} */
    handoffIndex: {},
    /** @type {Record<string, { steps: Record<string, any> }>} */
    tickets: {},
    /** @type {{ ticket?: string, step?: string }} */
    current: {},
    tokensTotal: 0,
    weightedTotal: 0,
    lastTs: 0,
    events: 0,
  };
}

/** @param {string} role */
function newAgent(role) {
  return {
    role,
    status: 'idle',
    needsKind: null,
    turnStartTs: null,
    /** @type {number | null} ts of the role's last turn_end */
    turnEndTs: null,
    /** @type {number | null} start of the running wait for a subagent (SPEC 6.1.1) */
    subWaitTs: null,
    /** @type {{ shell?: number, monitor?: number } | null} background tasks running at the last turn end (SPEC 6.1.2) */
    bg: null,
    /** @type {number | null} start of the running wait for background tasks (SPEC 6.1.2) */
    bgWaitTs: null,
    tool: null,
    skill: null,
    /** @type {{ id: string, type: string, startTs: number, lastTs: number }[]} running subagents, outside the pool */
    subs: [],
    ticket: null,
    step: null,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, thinking: 0, total: 0, weighted: 0 },
    /** own + subagents, weighted: the basis of the share */
    weightedAll: 0,
    /** @type {Record<string, number>} minute start ts -> weighted tokens, last hour */
    minutes: {},
    lastTokensTs: 0,
    model: null,
    turns: { count: 0, totalMs: 0, lastMs: null },
    /** @type {Record<string, number>} */
    tools: {},
    toolCount: 0,
    /** @type {Record<string, number>} */
    skills: {},
    subagents: { count: 0, tokens: { total: 0, weighted: 0 } },
    lastTs: 0,
    /** the role runs as subagents of another session (SPEC 2.7) */
    pool: false,
    /** @type {Record<string, number>} running pool subagent id -> start ts */
    active: {},
    /** @type {{ id: string, start: number, end: number | null }[]} recent pool runs, oldest first */
    calls: [],
  };
}

/**
 * Agent key of an event. Sessions without a role are told apart: each is its own `other:<id>`, so one stray
 * session can be recognised and hidden without the others (SPEC 6.1).
 * @param {any} ev
 */
export function agentKey(ev) {
  return ev.role === 'other' && ev.session ? `other:${String(ev.session).slice(0, 8)}` : ev.role;
}

/** @param {string} id */
export const isOther = (id) => id === 'other' || id.startsWith('other:');

/**
 * Sessions without a role worth showing: not hidden, and past a bare start (an opened, untouched terminal is noise).
 * @param {any} state @returns {string[]}
 */
export function shownOthers(state) {
  return Object.keys(state.agents).filter((id) => {
    const a = state.agents[id];
    return isOther(id) && !state.hidden[id] && (a.turns.count || a.status !== 'idle' || a.tokens.total);
  });
}

/** Roles to draw: an optional one (SPEC 2.6) only once it has shown up. @param {any} state @returns {string[]} */
export function shownRoles(state) {
  return state.roles.filter((/** @type {any} */ r) => !r.optional || state.agents[r.id]).map((/** @type {any} */ r) => r.id);
}

/** @param {any} state @param {string} role */
export function agentOf(state, role) {
  if (!state.agents[role]) state.agents[role] = newAgent(role);
  return state.agents[role];
}

/**
 * Running subagents that still show signs of life, for any role, in a pool or not (SPEC 6.1.1).
 * @param {any} agent @param {number} now @returns {{ id: string, type: string, startTs: number, lastTs: number }[]}
 */
export function aliveSubs(agent, now) {
  return (agent?.subs ?? []).filter((/** @type {any} */ s) => now - s.lastTs < SUB_SILENCE_MS);
}

/**
 * Status to show at `now` (SPEC 6.1.1, 6.1.2). The stored one knows nothing of the silence rule: `reduce` has no
 * clock. A background command has no silence rule: it sends no events while it runs.
 * @param {any} agent @param {number} now @returns {'working' | 'needs_input' | 'subwait' | 'bgwait' | 'idle'}
 */
export function agentStatus(agent, now) {
  if (!agent) return 'idle';
  if (agent.status !== 'idle') return agent.status;
  // A pool role has no turn_end: its turn is the pool run, so there is nothing to wait after.
  if (agent.pool) return 'idle';
  if (aliveSubs(agent, now).length) return 'subwait';
  return agent.bg ? 'bgwait' : 'idle';
}

/**
 * Start of the running wait for a subagent, null when the role is not waiting (SPEC 6.1.1).
 * Stored by `reduce`, not derived from the subagents alive now: it must not move while the wait lasts.
 * @param {any} agent @param {number} now @returns {number | null}
 */
export function subWaitStart(agent, now) {
  if (agentStatus(agent, now) !== 'subwait') return null;
  return agent.subWaitTs ?? null;
}

/**
 * Start of the running wait for background tasks, null when the role is not in it (SPEC 6.1.2).
 * @param {any} agent @param {number} now @returns {number | null}
 */
export function bgWaitStart(agent, now) {
  if (agentStatus(agent, now) !== 'bgwait') return null;
  return agent.bgWaitTs ?? null;
}

/**
 * One wait of a role, running or finished (SPEC 6.1.1). `cap`: when the role left the wait, null while it lasts.
 * @typedef {{ start: number, cap: number | null, subs: Record<string, { type: string, lastTs: number, stopTs: number | null }> }} WaitSpan
 */

/**
 * One wait of a role for its background tasks (SPEC 6.1.2). `end`: null while it lasts, the caller uses now.
 * @typedef {{ start: number, end: number | null, bg: { shell?: number, monitor?: number } }} BgSpan
 */

const WAIT_EVENTS = new Set(['session_start', 'session_end', 'turn_start', 'turn_end', 'subagent_start', 'subagent_stop']);

/**
 * Collects the waits of every role from the event stream, for the timeline (SPEC 6.1.1, 6.3). The rules stay in
 * `reduce`: it runs on a private state here and the tracker only watches `subWaitTs`.
 */
export function createWaitTracker() {
  const shadow = createState({ roles: [] });
  /** @type {Map<string, WaitSpan[]>} */
  const all = new Map();
  /** @type {Map<string, WaitSpan>} */
  const open = new Map();
  /** @type {Map<string, BgSpan[]>} */
  const bgAll = new Map();
  /** @type {Map<string, BgSpan>} */
  const bgOpen = new Map();

  /** @param {any} ev */
  function push(ev) {
    const key = agentKey(ev);
    if (!key || key === 'me') return;
    const structural = WAIT_EVENTS.has(ev.type);
    if (!structural && !ev.sub) return;
    // Ids, types and times only: the private state must stay small and hold no content (SPEC 8).
    reduce(shadow, {
      type: structural ? ev.type : 'sub', ts: ev.ts, role: ev.role, session: ev.session, pool: ev.pool, sub: ev.sub,
      agentId: ev.agentId, agentType: ev.agentType, continued: ev.continued, bg: ev.bg,
    });
    // Finished spans too: a subagent that outlives the cap must not make its bar shrink later.
    for (const span of all.get(key) ?? []) {
      const sub = ev.pool ? undefined : span.subs[ev.type === 'subagent_stop' ? ev.agentId : ev.sub?.id];
      if (!sub || sub.stopTs !== null) continue;
      if (ev.type === 'subagent_stop') sub.stopTs = ev.ts;
      else sub.lastTs = Math.max(sub.lastTs, ev.ts);
    }
    const a = shadow.agents[key];
    const start = a.pool ? null : a.subWaitTs;
    let span = open.get(key);
    if (span && start !== span.start) {
      span.cap = ev.ts;
      open.delete(key);
      span = undefined;
    }
    if (!span && start !== null) {
      span = { start, cap: null, subs: {} };
      open.set(key, span);
      if (!all.has(key)) all.set(key, []);
      all.get(key)?.push(span);
    }
    // What is in the list is running: a subagent started again loses its old stop.
    if (span) for (const s of a.subs) span.subs[s.id] = { type: s.type, lastTs: s.lastTs, stopTs: null };

    // A new bgWaitTs is a new wait: a turn_end with tasks during a wait closes the old span at its ts.
    const bgStart = a.pool ? null : a.bgWaitTs;
    let bgSpan = bgOpen.get(key);
    if (bgSpan && bgStart !== bgSpan.start) {
      bgSpan.end = ev.ts;
      bgOpen.delete(key);
      bgSpan = undefined;
    }
    if (!bgSpan && bgStart !== null) {
      bgSpan = { start: bgStart, end: null, bg: { ...a.bg } };
      bgOpen.set(key, bgSpan);
      if (!bgAll.has(key)) bgAll.set(key, []);
      bgAll.get(key)?.push(bgSpan);
    }
  }

  return {
    push,
    spans: (/** @type {string} */ role) => all.get(role) ?? [],
    bgSpans: (/** @type {string} */ role) => bgAll.get(role) ?? [],
  };
}

/**
 * End of one subagent of a wait (SPEC 6.1.1): its stop, else now while it is alive, else its last sign of life.
 * @param {{ lastTs: number, stopTs: number | null }} sub @param {number} now
 */
export function subEnd(sub, now) {
  return sub.stopTs ?? (now - sub.lastTs < SUB_SILENCE_MS ? now : sub.lastTs);
}

/**
 * End of a wait at `now` (SPEC 6.1.1). Not later than its start: there is nothing to draw.
 * @param {WaitSpan} span @param {number} now
 */
export function waitEnd(span, now) {
  const subs = Object.values(span.subs);
  const end = subs.length ? Math.max(...subs.map((s) => subEnd(s, now))) : span.start;
  return span.cap === null ? end : Math.min(end, span.cap);
}

/** @param {any} state @param {any} h */
function upsertHandoff(state, h) {
  const i = state.handoffIndex[h.handoffId];
  if (i === undefined) {
    state.handoffIndex[h.handoffId] = state.handoffs.length;
    state.handoffs.push({ ...h });
  } else {
    state.handoffs[i] = { ...state.handoffs[i], ...h, counted: state.handoffs[i].counted };
  }
  const rec = state.handoffs[state.handoffIndex[h.handoffId]];
  if (!rec.counted && rec.from && rec.to) {
    rec.counted = true;
    const k = `${rec.from}>${rec.to}`;
    state.edges[k] = (state.edges[k] ?? 0) + 1;
    return rec;
  }
  return null;
}

/** @param {any} state @param {string} ticket @param {string} step */
function stepOf(state, ticket, step) {
  const t = (state.tickets[ticket] ??= { steps: {} });
  return (t.steps[step] ??= {
    files: {}, status: null, verdict: null,
    /** last note write or handoff of the step */
    lastTs: 0,
    /** @type {{ phase: string, ts: number, round?: number }[]} SPEC 6.6, derived here so replay re-derives them */
    phases: [],
    specCheck: false,
    hasReport: false,
    fixRound: 0,
    /** handoffs orchestrator -> reviewer after a report */
    reviewHandoffs: 0,
    /** handoffs orchestrator -> qa after a report */
    qaHandoffs: 0,
    /** max `## Раунд N` in report.md / review.md */
    reportRound: 0,
    reviewRound: 0,
    /** @type {Record<string, { verdict?: string, findings?: Record<string, number> }>} by review round */
    rounds: {},
    /** @type {Record<string, number> | null} */
    specCheckFindings: null,
    /** @type {Record<string, { weighted: number, ms: number }>} role -> attributed tokens and turn time */
    roles: {},
  });
}

/** @param {any} step @param {string} phase @param {number} ts @param {number} [round] */
function setPhase(step, phase, ts, round) {
  const cur = step.phases.at(-1);
  if (cur?.phase === phase) return;
  step.phases.push(round ? { phase, ts, round } : { phase, ts });
}

const PHASE_ORDER = ['spec', 'spec-check', 'implement', 'review', 'qa', 'fix', 'accept', 'done'];
/** @param {any} step */
const phaseOf = (step) => step.phases.at(-1)?.phase ?? null;

/** Phase rules for a note write (SPEC 6.6). Markers describe the whole file, so only changes count. @param {any} step @param {any} ev */
function phaseOnWrite(step, ev) {
  const m = ev.markers ?? {};
  const late = (/** @type {string} */ p) => PHASE_ORDER.indexOf(phaseOf(step)) >= PHASE_ORDER.indexOf(p);
  if (ev.file === 'spec.md') {
    if (!step.phases.length && ev.role === 'orchestrator') setPhase(step, 'spec', ev.ts);
    if ((m.fixRound ?? 0) > step.fixRound) {
      step.fixRound = m.fixRound;
      if (!late('accept')) setPhase(step, 'fix', ev.ts, step.reviewHandoffs + 1);
    }
    const st = (m.specStatus ?? '').toLowerCase();
    // Acceptance and commit often land in one write: the accept phase is still recorded, with zero length.
    if ((m.accepted || /^прин[яе]т/.test(st)) && !late('accept')) setPhase(step, 'accept', ev.ts);
    if (st.startsWith('закоммичен')) setPhase(step, 'done', ev.ts);
  } else if (ev.file === 'report.md') {
    step.hasReport = true;
    step.reportRound = Math.max(step.reportRound, m.lastRound ?? 0);
  } else if (ev.file === 'review.md') {
    if (m.specReviewSection && !step.hasReport) {
      step.specCheck = true;
      if (m.findings) step.specCheckFindings = m.findings;
    }
    step.reviewRound = Math.max(step.reviewRound, m.lastRound ?? 0);
    if (step.hasReport && m.reviewVerdict) {
      const r = String(m.lastRound ?? step.reviewHandoffs);
      step.rounds[r] = { verdict: m.reviewVerdict, findings: m.findings };
      if (m.reviewVerdict.startsWith('нужны правки') && ['review', 'qa'].includes(phaseOf(step))) setPhase(step, 'fix', ev.ts, step.reviewHandoffs + 1);
    }
  }
}

/** Phase rules for a handoff that just got both ends. @param {any} step @param {any} h @param {number} ts */
function phaseOnHandoff(step, h, ts) {
  // In pool mode the implementer often reports only in its hand-back, without report.md (SPEC 2.7).
  if (h.from === 'implementer' && h.to === 'orchestrator') step.hasReport = true;
  if (h.from !== 'orchestrator') return;
  const p = phaseOf(step);
  if (h.to === 'reviewer') {
    if (!step.hasReport) {
      step.specCheck = true;
      setPhase(step, 'spec-check', ts);
    } else if (p !== 'review' && p !== 'accept' && p !== 'done') {
      step.reviewHandoffs++;
      setPhase(step, 'review', ts, step.reviewHandoffs);
    }
  } else if (h.to === 'qa') {
    // QA runs on a built step: before a report there is nothing to click through. Parallel with review it takes
    // over the bar, as the later of the two.
    if (step.hasReport && p !== 'qa' && p !== 'accept' && p !== 'done') {
      step.qaHandoffs++;
      setPhase(step, 'qa', ts, step.qaHandoffs);
    }
  } else if (h.to === 'implementer' && (p === null || p === 'spec' || p === 'spec-check')) {
    // A handoff during fix keeps the fix phase: it is the same round of rework.
    setPhase(step, 'implement', ts, 1);
  }
}

/** Per-step attribution of tokens and turn time (SPEC 6.5). @param {any} state @param {any} ev @param {'weighted' | 'ms'} k @param {number} v */
function addToStep(state, ev, k, v) {
  if (!ev.ticket || !ev.step || !ev.role || !v) return;
  const r = (stepOf(state, ev.ticket, ev.step).roles[ev.role] ??= { weighted: 0, ms: 0 });
  r[k] += v;
}

/**
 * Applies one normalized event (SPEC 4). Mutates and returns state.
 * @param {any} state @param {any} ev
 */
export function reduce(state, ev) {
  state.events++;
  if (ev.ts > state.lastTs) state.lastTs = ev.ts;
  const key = agentKey(ev);
  const isAgent = key && key !== 'me';
  const a = isAgent ? agentOf(state, key) : null;
  if (a) {
    // The last word on how a role runs: its own session, or subagents of another one.
    if (ev.pool) a.pool = true;
    else if (ev.type === 'session_start' || ev.type === 'turn_start') a.pool = false;
    a.lastTs = Math.max(a.lastTs, ev.ts);
    if (ev.ticket) a.ticket = ev.ticket;
    if (ev.step) a.step = ev.step;
    if (ev.sub && !ev.pool) {
      const sub = a.subs.find((/** @type {any} */ s) => s.id === ev.sub.id);
      // Tokens of a stopped subagent come late: an unknown id must not bring it back (SPEC 6.1.1).
      if (sub) sub.lastTs = Math.max(sub.lastTs, ev.ts);
    }
  }
  if (ev.ticket) state.current = { ticket: ev.ticket, step: ev.step ?? state.current.step };

  switch (ev.type) {
    case 'session_start': {
      const folder = String(ev.cwd ?? '').split('/').filter(Boolean).pop();
      // Logs written before M7 have no project: the folder of cwd stands in for it (SPEC 6).
      const project = ev.project || folder;
      // A pool subagent's compaction restarts nothing of the parent session.
      if (!ev.pool) state.sessions[ev.session] = { role: ev.role, name: ev.name, model: ev.model, ...(project ? { project } : {}) };
      if (project) state.project = project;
      if (a && ev.model) a.model = ev.model;
      // What tells two sessions without a role apart: its name, else the folder it runs in.
      if (a && isOther(key)) a.label = ev.name || folder || null;
      break;
    }
    case 'role_hidden':
      if (ev.hidden) state.hidden[ev.target] = true;
      else if (ev.target) delete state.hidden[ev.target];
      else state.hidden = {};
      break;
    case 'session_end':
      if (a) Object.assign(a, { status: 'idle', turnStartTs: null, tool: null, needsKind: null, subs: [], subWaitTs: null, bg: null, bgWaitTs: null });
      break;
    case 'turn_start':
      if (!a) break;
      // Lost stops must not pile up in the state.
      a.subs = a.subs.filter((/** @type {any} */ s) => ev.ts - s.lastTs < SUB_SILENCE_MS);
      if (!ev.continued) Object.assign(a, { status: 'working', turnStartTs: ev.ts, subWaitTs: null, needsKind: null, bg: null, bgWaitTs: null });
      if (ev.origin === 'me') {
        upsertHandoff(state, {
          handoffId: ev.id, from: 'me', to: key, channel: 'prompt', sentTs: ev.ts, deliveredTs: ev.ts,
          latencyMs: 0, status: 'delivered', snippet: ev.slashCommand ? `/${ev.slashCommand}` : ev.snippet,
          ticket: ev.ticket, step: ev.step,
        });
      }
      break;
    case 'turn_end':
      if (!a) break;
      if (Number.isFinite(ev.durationMs)) {
        a.turns.count++;
        a.turns.totalMs += ev.durationMs;
        a.turns.lastMs = ev.durationMs;
        addToStep(state, ev, 'ms', ev.durationMs);
      }
      Object.assign(a, { status: 'idle', turnStartTs: null, turnEndTs: ev.ts, subWaitTs: a.subs.length ? ev.ts : null, tool: null, skill: null, needsKind: null });
      // A subagent's turn end says nothing about the session's own background tasks.
      if (!ev.sub) Object.assign(a, { bg: ev.bg ?? null, bgWaitTs: ev.bg ? ev.ts : null });
      break;
    case 'tool_start':
      if (!a || (ev.sub && !ev.pool)) break;
      a.toolCount++;
      a.tools[ev.tool] = (a.tools[ev.tool] ?? 0) + 1;
      if (!ev.late) a.tool = { id: ev.toolUseId, name: ev.tool, target: ev.target };
      break;
    case 'tool_end':
      if (a && a.tool?.id === ev.toolUseId) a.tool = null;
      break;
    case 'skill':
      if (!a) break;
      a.skills[ev.name] = (a.skills[ev.name] ?? 0) + 1;
      // A plain subagent's skill is counted but is not what the role itself is doing, as with tools.
      if (!(ev.sub && !ev.pool)) a.skill = ev.name;
      break;
    case 'subagent_start': {
      if (!a) break;
      if (ev.pool) {
        // A pool run is the role's turn: from start (spawn or resume) to stop (report handed back).
        a.active[ev.agentId] = ev.ts;
        a.calls.push({ id: ev.agentId, start: ev.ts, end: null });
        if (a.calls.length > CALLS_KEPT) a.calls.shift();
        if (a.status !== 'needs_input') a.status = 'working';
        a.turnStartTs = Math.min(...Object.values(a.active));
        break;
      }
      a.subagents.count++;
      const waiting = a.subs.some((/** @type {any} */ s) => ev.ts - s.lastTs < SUB_SILENCE_MS);
      const sub = { id: ev.agentId, type: ev.agentType, startTs: ev.ts, lastTs: ev.ts };
      const i = a.subs.findIndex((/** @type {any} */ s) => s.id === ev.agentId);
      if (i < 0) a.subs.push(sub);
      else a.subs[i] = sub;
      // No turn open (a lost hook, or a wait already running): the wait starts here unless one is under way.
      if (a.turnStartTs === null && (!waiting || a.subWaitTs === null)) a.subWaitTs = ev.ts;
      break;
    }
    case 'subagent_stop': {
      if (!a) break;
      if (!ev.pool) {
        a.subs = a.subs.filter((/** @type {any} */ s) => s.id !== ev.agentId);
        if (!a.subs.length) a.subWaitTs = null;
        break;
      }
      const start = a.active[ev.agentId];
      delete a.active[ev.agentId];
      const call = a.calls.findLast((/** @type {any} */ c) => c.id === ev.agentId && c.end === null);
      if (call) call.end = ev.ts;
      if (start !== undefined) {
        const ms = ev.ts - start;
        a.turns.count++;
        a.turns.totalMs += ms;
        a.turns.lastMs = ms;
        addToStep(state, ev, 'ms', ms);
      }
      const left = Object.values(a.active);
      if (left.length) a.turnStartTs = Math.min(...left);
      else Object.assign(a, { status: 'idle', turnStartTs: null, tool: null, skill: null, needsKind: null });
      break;
    }
    case 'needs_input':
      if (a && ev.kind !== 'idle' && ev.kind !== 'info') Object.assign(a, { status: 'needs_input', needsKind: ev.kind });
      break;
    case 'input_resolved':
      if (a) Object.assign(a, { status: a.turnStartTs ? 'working' : 'idle', needsKind: null });
      break;
    case 'tokens': {
      if (!a) break;
      const w = state.weights;
      const sum = (ev.input ?? 0) + (ev.output ?? 0) + (ev.cacheRead ?? 0) + (ev.cacheCreation ?? 0);
      const weighted = (ev.input ?? 0) * w.input + (ev.output ?? 0) * w.output +
        (ev.cacheRead ?? 0) * w.cacheRead + (ev.cacheCreation ?? 0) * w.cacheCreation;
      if (ev.sub && !ev.pool) {
        // Subagent tokens belong to the parent role, on their own line (SPEC 3.8).
        a.subagents.tokens.total += sum;
        a.subagents.tokens.weighted += weighted;
      } else {
        for (const k of ['input', 'output', 'cacheRead', 'cacheCreation', 'thinking']) a.tokens[k] += ev[k] ?? 0;
        a.tokens.total += sum;
        a.tokens.weighted += weighted;
        if (ev.model) a.model = ev.model;
      }
      a.weightedAll += weighted;
      addToStep(state, ev, 'weighted', weighted);
      state.tokensTotal += sum;
      state.weightedTotal += weighted;
      a.lastTokensTs = Math.max(a.lastTokensTs, ev.ts);
      const m = Math.floor(ev.ts / MINUTE) * MINUTE;
      a.minutes[m] = (a.minutes[m] ?? 0) + weighted;
      // Relative to the newest tokens, so late (imported) old records do not keep stale buckets.
      const cutoff = Math.floor(a.lastTokensTs / MINUTE) * MINUTE - BUCKET_SPAN * MINUTE;
      for (const k of Object.keys(a.minutes)) if (Number(k) < cutoff) delete a.minutes[k];
      break;
    }
    case 'note_write':
      if (ev.ticket && ev.step) {
        const s = stepOf(state, ev.ticket, ev.step);
        s.files[ev.file] = { ...s.files[ev.file], ...ev.markers, ts: ev.ts };
        if (ev.markers?.specStatus) s.status = ev.markers.specStatus;
        if (ev.markers?.reviewVerdict) s.verdict = ev.markers.reviewVerdict;
        phaseOnWrite(s, ev);
        s.lastTs = Math.max(s.lastTs, ev.ts);
      }
      break;
    case 'handoff': {
      const { id, ts, type, session, role, sub, ...h } = ev;
      const counted = upsertHandoff(state, h);
      if (counted?.ticket && counted.step) {
        const st = stepOf(state, counted.ticket, counted.step);
        phaseOnHandoff(st, counted, ts);
        st.lastTs = Math.max(st.lastTs, ts);
      }
      break;
    }
  }
  return state;
}

/**
 * Weighted tokens of a role in the last `ms` before `now` (minute buckets, so the edge is approximate).
 * @param {any} agent @param {number} now @param {number} ms
 */
export function tokensWithin(agent, now, ms) {
  let sum = 0;
  for (const [k, v] of Object.entries(agent?.minutes ?? {})) if (Number(k) + MINUTE > now - ms) sum += v;
  return sum;
}
