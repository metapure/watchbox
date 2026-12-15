// @ts-check
import { agentStatus, aliveSubs, bgWaitStart, isOther, reduce, shownOthers, shownRoles, subWaitStart, tokensWithin } from '/src/state.js';
import S from './strings.js';
import { initTimeline, PHASE_COLORS, renderTicketView, renderTimeline, timelinePush, timelineReset } from './timeline.js';

const NS = 'http://www.w3.org/2000/svg';
const W = 1200;
const H = 600;
const NODE = { w: 270, h: 166 };
const POOL_NODE = { w: 300, h: 206 };
const POOL_BOX = { x: 150, y: 318, w: 900, h: 276 };
const STACK = { max: 3, dx: 7, dy: -9 }; // cards behind a pool role per extra parallel run, like an auto-scaling group
const CALL_SLOTS = 6; // recent pool runs on a node: one row of equal cells
const ME = { w: 150, h: 96 };
const FLY_MS = 1200;
const LAND_MS = 650;
const WAIT_AT = 0.84;
const MAX_SLOTS = 3; // resting parcels shown per spot

/** @type {any} */
let state = null;
/** @type {{ mode: string, speed: number, clockOrigin: number, frozenAt?: number }} */
let meta = { mode: 'live', speed: 1, clockOrigin: Date.now() };

// Demo time runs `speed` times faster from `clockOrigin`; the turn timers follow it.
const vnow = () => meta.mode === 'replay' ? meta.frozenAt ?? Date.now()
  : meta.mode === 'demo' ? meta.clockOrigin + (Date.now() - meta.clockOrigin) * meta.speed : Date.now();

/** @param {any} s */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

// ---------- formatting ----------

/** @param {number} n */
function fmtTok(n) {
  if (!n) return '0';
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(2)}M`;
}
/** @param {number | null | undefined} ms */
function fmtDur(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}с`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}м ${String(s % 60).padStart(2, '0')}с`;
  return `${Math.floor(m / 60)}ч ${String(m % 60).padStart(2, '0')}м`;
}
/** @param {number} ms */
function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/** @param {number} ts */
const fmtTime = (ts) => new Date(ts).toLocaleTimeString('ru-RU', { hour12: false });
/** "нужно решение оркестратора: <reason>" -> the label; the full text goes to the tooltip. @param {string} v */
const verdictShort = (v) => v.split(':')[0].trim();
/** @param {string} p */
const base = (p) => p.split('/').pop() ?? p;

// ---------- icons (flat, black outline, like the reference diagrams) ----------

const ICONS = /** @type {Record<string, string>} */ ({
  orchestrator: `<rect x="9" y="7" width="30" height="37" rx="4" fill="#fff" stroke="#111" stroke-width="2.5"/>
    <rect x="16" y="3.5" width="16" height="8" rx="2.5" fill="#3b6fd8" stroke="#111" stroke-width="2.5"/>
    <path d="M15 21l3 3 5-6M15 32l3 3 5-6" fill="none" stroke="#16a34a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M27 21h7M27 32h7" stroke="#111" stroke-width="2.5" stroke-linecap="round"/>`,
  implementer: `<rect x="4" y="8" width="40" height="32" rx="4" fill="#fff" stroke="#111" stroke-width="2.5"/>
    <path d="M4 16h40" stroke="#111" stroke-width="2.5"/>
    <circle cx="9.5" cy="12" r="1.8" fill="#ef4444"/><circle cx="15" cy="12" r="1.8" fill="#facc15"/><circle cx="20.5" cy="12" r="1.8" fill="#22c55e"/>
    <path d="M17 23l-6 5 6 5M31 23l6 5-6 5" fill="none" stroke="#111" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M26 21l-4 14" stroke="#16a34a" stroke-width="2.8" stroke-linecap="round"/>`,
  reviewer: `<path d="M8 5h18l8 8v28H8z" fill="#fff" stroke="#111" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="M26 5v8h8" fill="none" stroke="#111" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="M13 18h12M13 24h8" stroke="#111" stroke-width="2.5" stroke-linecap="round"/>
    <circle cx="29" cy="30" r="8" fill="#bfdbfe" stroke="#111" stroke-width="2.5"/>
    <path d="M35 36l7 7" stroke="#111" stroke-width="4" stroke-linecap="round"/>`,
  // A browser window with a pointer and a check: QA clicks through the step's scenarios, it does not read code.
  qa: `<rect x="4" y="7" width="40" height="30" rx="4" fill="#fff" stroke="#111" stroke-width="2.5"/>
    <path d="M4 14h40" stroke="#111" stroke-width="2.5"/>
    <circle cx="9.5" cy="10.5" r="1.6" fill="#ef4444"/><circle cx="14.5" cy="10.5" r="1.6" fill="#facc15"/><circle cx="19.5" cy="10.5" r="1.6" fill="#22c55e"/>
    <path d="M11 24l4 4 8-9" fill="none" stroke="#16a34a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M27 21l13 5-5.5 2.2 4.5 5.8-3 2.3-4.5-5.8-2.8 5.2z" fill="#f9a8d4" stroke="#111" stroke-width="2.2" stroke-linejoin="round"/>`,
  me: `<circle cx="24" cy="16" r="8.5" fill="#fcd9b6" stroke="#111" stroke-width="2.5"/>
    <path d="M8 43c0-9 7-15 16-15s16 6 16 15z" fill="#7c3aed" stroke="#111" stroke-width="2.5" stroke-linejoin="round"/>`,
  other: `<rect x="9" y="13" width="30" height="24" rx="6" fill="#fff" stroke="#111" stroke-width="2.5"/>
    <circle cx="18" cy="25" r="3" fill="#111"/><circle cx="30" cy="25" r="3" fill="#111"/>
    <path d="M24 13V7" stroke="#111" stroke-width="2.5"/><circle cx="24" cy="6" r="2.6" fill="#ef4444" stroke="#111" stroke-width="2"/>`,
});
/** @param {string} role @param {number} size */
const icon = (role, size) =>
  `<svg viewBox="0 0 48 48" width="${size}" height="${size}" aria-hidden="true">${ICONS[role] ?? ICONS.other}</svg>`;

const ENVELOPE = `<rect x="-15" y="-10" width="30" height="20" rx="3" fill="#fde047" stroke="#111" stroke-width="2.2"/>
  <path d="M-15 -9L0 2L15 -9" fill="none" stroke="#111" stroke-width="2.2" stroke-linejoin="round"/>`;
const DOC = `<path d="M-11 -14h13l9 9v19h-22z" fill="#fff" stroke="#111" stroke-width="2.2" stroke-linejoin="round"/>
  <path d="M2 -14v9h9" fill="none" stroke="#111" stroke-width="2.2" stroke-linejoin="round"/>
  <path d="M-6 0h11M-6 6h8" stroke="#111" stroke-width="2" stroke-linecap="round"/>`;
const BUBBLE = `<path d="M-12 -11h24a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3h-13l-6 5v-5h-5a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3z"
  fill="#c4b5fd" stroke="#111" stroke-width="2.2" stroke-linejoin="round"/>
  <circle cx="-6" cy="-2.5" r="1.8" fill="#111"/><circle cx="0" cy="-2.5" r="1.8" fill="#111"/><circle cx="6" cy="-2.5" r="1.8" fill="#111"/>`;

// ---------- layout ----------

/** @type {Record<string, { x: number, y: number, w: number, h: number, color: string, pool?: boolean }>} */
let pos = {};
/** Layout the graph was built for; a role switching between its own session and the pool rebuilds it. */
let layoutKey = '';

function roleColor(/** @type {string} */ id) {
  if (id === 'me') return 'var(--me)';
  return state.roles.find((/** @type {any} */ r) => r.id === id)?.color ?? 'var(--other)';
}

/** Roles that run as subagents of another session (SPEC 2.7). */
const poolIds = () => shownRoles(state).filter((/** @type {string} */ id) => state.agents[id]?.pool);
const currentLayoutKey = () => `${shownRoles(state).join(',')}|${poolIds().join(',')}`;

/**
 * Three roles sit in a triangle; any other count goes on an ellipse. In pool mode the parent sits on top and the
 * pool roles in a box below it, one node per role: a subagent's id changes with every run and means nothing.
 */
function computeLayout() {
  // Sessions without a role stay out of the graph: they are chips above it (SPEC 6.1).
  const ids = shownRoles(state);
  pos = {};
  layoutKey = currentLayoutKey();
  const pool = poolIds();
  if (pool.length) {
    const top = ids.filter((/** @type {string} */ id) => !pool.includes(id));
    top.forEach((/** @type {string} */ id, /** @type {number} */ i) => {
      pos[id] = { x: 600 + (i - (top.length - 1) / 2) * 340, y: 112, ...NODE, color: roleColor(id) };
    });
    pool.forEach((/** @type {string} */ id, /** @type {number} */ i) => {
      const x = POOL_BOX.x + (POOL_BOX.w * (i + 0.5)) / pool.length;
      // Three roles (with QA) share the box: nodes narrow so neighbours keep a gap.
      const w = Math.min(POOL_NODE.w, POOL_BOX.w / pool.length - 24);
      pos[id] = { x, y: POOL_BOX.y + POOL_BOX.h / 2 + 10, ...POOL_NODE, w, color: roleColor(id), pool: true };
    });
    pos.me = { x: 110, y: 112, ...ME, color: roleColor('me') };
    return;
  }
  const tri = [{ x: 600, y: 105 }, { x: 270, y: 482 }, { x: 930, y: 482 }];
  ids.forEach((/** @type {string} */ id, /** @type {number} */ i) => {
    const p = ids.length === 3 ? tri[i] : {
      x: 640 + 400 * Math.cos(-Math.PI / 2 + (2 * Math.PI * i) / ids.length),
      y: 300 + 200 * Math.sin(-Math.PI / 2 + (2 * Math.PI * i) / ids.length),
    };
    pos[id] = { ...p, ...NODE, color: roleColor(id) };
  });
  pos.me = { x: 110, y: 105, ...ME, color: roleColor('me') };
}

/** Point where a ray from the box center leaves the box. */
function exitDist(/** @type {{ w: number, h: number }} */ b, /** @type {number} */ dx, /** @type {number} */ dy) {
  const tx = dx ? b.w / 2 / Math.abs(dx) : Infinity;
  const ty = dy ? b.h / 2 / Math.abs(dy) : Infinity;
  return Math.min(tx, ty);
}

/**
 * Directed lane a->b as a quadratic curve bowed to its own side: the two directions form a lens, and both ends
 * leave the boxes exactly at their border (outside the working ring).
 */
function lane(/** @type {string} */ a, /** @type {string} */ b, bow = 34) {
  const A = pos[a];
  const B = pos[b];
  if (!A || !B) return null;
  const len = Math.hypot(B.x - A.x, B.y - A.y);
  const nx = -(B.y - A.y) / len;
  const ny = (B.x - A.x) / len;
  const cx = (A.x + B.x) / 2 + nx * bow;
  const cy = (A.y + B.y) / 2 + ny * bow;
  /** @param {{ x: number, y: number, w: number, h: number }} P @param {number} gap */
  const edge = (P, gap) => {
    const vx = cx - P.x;
    const vy = cy - P.y;
    const l = Math.hypot(vx, vy);
    const d = exitDist(P, vx / l, vy / l) + gap;
    return [P.x + (vx / l) * d, P.y + (vy / l) * d];
  };
  const [x1, y1] = edge(A, 12);
  const [x2, y2] = edge(B, 16);
  return { x1, y1, cx, cy, x2, y2, nx, ny };
}

/** Point at k (0..1) along a lane. @param {NonNullable<ReturnType<typeof lane>>} L @param {number} k */
function along(L, k) {
  const u = 1 - k;
  return [u * u * L.x1 + 2 * u * k * L.cx + k * k * L.x2, u * u * L.y1 + 2 * u * k * L.cy + k * k * L.y2];
}
/** @param {NonNullable<ReturnType<typeof lane>>} L */
const lanePath = (L) => `M${L.x1.toFixed(1)} ${L.y1.toFixed(1)}Q${L.cx.toFixed(1)} ${L.cy.toFixed(1)} ${L.x2.toFixed(1)} ${L.y2.toFixed(1)}`;

// ---------- svg scaffolding ----------

const svg = /** @type {SVGSVGElement} */ (/** @type {unknown} */ ($('graph')));
/** @param {string} tag @param {Record<string, any>} [attrs] @param {Element} [parent] */
function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (parent) parent.appendChild(e);
  return e;
}
let gLanes, gBadges, gRings, gNodes, gParcels;
/** @type {Record<string, number>} */
let shownEdges = {};
/** Arrow counters count handoffs sent from this moment on; null = all time. Kept per mode, in this browser only. */
let edgesSince = /** @type {number | null} */ (null);
const sinceKey = () => `watchbox.edgesSince.${meta.mode}`;

/** Handoffs per directed edge "from>to", counted from `edgesSince`. */
function edgeCounts() {
  if (edgesSince === null) return state.edges;
  /** @type {Record<string, number>} */
  const out = {};
  for (const h of state.handoffs) {
    if (!h.counted || (h.sentTs ?? h.ts) < edgesSince) continue;
    const k = `${h.from}>${h.to}`;
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

function renderEdgeSince() {
  const box = $('edge-since');
  const since = edgesSince === null ? S.edgeSince.all : fmtTime(edgesSince).slice(0, 5);
  box.innerHTML = `<span>${esc(S.edgeSince.label)}: ${esc(since)}</span><button type="button" data-act="reset">${esc(S.edgeSince.reset)}</button>`
    + (edgesSince === null ? '' : `<button type="button" data-act="all">${esc(S.edgeSince.showAll)}</button>`);
}

/** @param {number | null} ts */
function setEdgesSince(ts) {
  edgesSince = ts;
  if (ts === null) localStorage.removeItem(sinceKey()); else localStorage.setItem(sinceKey(), String(ts));
  shownEdges = {};
  renderEdgeSince();
  renderGraph();
}

function buildGraph() {
  svg.innerHTML = '';
  const defs = el('defs', {}, svg);
  for (const [id, color] of [['arr', '#111'], ['arr-o', '#f97316']]) {
    const m = el('marker', { id, viewBox: '0 0 10 10', refX: 7, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0 0L10 5L0 10z', fill: color }, m);
  }
  if (Object.values(pos).some((p) => p.pool)) {
    const g = el('g', { class: 'pool-box' }, svg);
    el('rect', { x: POOL_BOX.x, y: POOL_BOX.y, width: POOL_BOX.w, height: POOL_BOX.h, rx: 26 }, g);
    const t = el('text', { x: POOL_BOX.x + 22, y: POOL_BOX.y + 26 }, g);
    t.textContent = S.pool.title;
  }
  gLanes = el('g', {}, svg);
  gRings = el('g', {}, svg);
  gNodes = el('g', {}, svg);
  gBadges = el('g', {}, svg);
  gParcels = el('g', {}, svg);
  shownEdges = {};
  for (const [id, p] of Object.entries(pos)) {
    el('rect', { id: `ring-${id}`, class: 'ring', x: p.x - p.w / 2 - 8, y: p.y - p.h / 2 - 8, width: p.w + 16, height: p.h + 16, rx: 18 }, gRings);
    if (p.pool) el('g', { id: `stack-${id}`, class: 'stack' }, gNodes);
    const fo = el('foreignObject', { x: p.x - p.w / 2, y: p.y - p.h / 2, width: p.w, height: p.h }, gNodes);
    const div = document.createElement('div');
    div.className = `node${id === 'me' ? ' me' : ''}`;
    div.id = `node-${id}`;
    div.style.background = p.color;
    fo.appendChild(div);
  }
  if (pos.me) $('node-me').innerHTML = `${icon('me', 46)}<div class="node-name">${esc(S.me)}</div>`;
}

// ---------- render ----------

function renderGraph() {
  const roleIds = Object.keys(pos).filter((id) => id !== 'me');
  const edges = edgeCounts();
  gLanes.innerHTML = '';
  gBadges.innerHTML = '';
  /** @type {[number, number][]} badge centers placed so far */
  const placed = [];
  /** @type {{ L: NonNullable<ReturnType<typeof lane>>, a: string, b: string, n: number }[]} */
  const counted = [];
  /** @param {string} a @param {string} b @param {boolean} always */
  const drawLane = (a, b, always) => {
    const n = edges[`${a}>${b}`] ?? 0;
    if (!n && !always) return;
    const L = lane(a, b);
    if (!L) return;
    el('path', { class: `lane${n ? ' active' : ''}`, d: lanePath(L), 'marker-end': n ? 'url(#arr)' : '' }, gLanes);
    if (n) counted.push({ L, a, b, n });
  };
  // In pool mode the pool roles talk only to their parent: no empty lanes between them.
  for (const a of roleIds) for (const b of roleIds) if (a !== b) drawLane(a, b, !pos[a].pool || !pos[b].pool);
  for (const r of roleIds) drawLane('me', r, false);
  // Counters go after all lanes are known: clear of other counters and of other lanes.
  const samples = counted.map(({ L }) => Array.from({ length: 21 }, (_, i) => along(L, i / 20)));
  counted.forEach(({ L, a, b, n }, idx) => {
    // Beside the curve on its outer side, so the counter does not sit on the line. Lanes cross (me -> far role),
    // so the first spot along the curve that is clear of other counters wins.
    let bx = 0;
    let by = 0;
    for (const k of [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78]) {
      const [mx, my] = along(L, k);
      [bx, by] = [mx + L.nx * 27, my + L.ny * 27];
      const freeOfBadges = placed.every(([px, py]) => Math.hypot(px - bx, py - by) >= 36);
      const freeOfLanes = samples.every((pts, j) => j === idx || pts.every(([px, py]) => Math.hypot(px - bx, py - by) >= 20));
      if (freeOfBadges && freeOfLanes) break;
    }
    placed.push([bx, by]);
    const g = el('g', { class: 'badge' }, gBadges);
    el('circle', { cx: bx, cy: by, r: 15, fill: pos[a].color }, g);
    const t = el('text', { x: bx, y: by + 1 }, g);
    t.textContent = String(n);
    const k = `${a}>${b}`;
    if (shownEdges[k] !== undefined && shownEdges[k] < n) g.classList.add('pop');
    shownEdges[k] = n;
  });
  // A role waiting for the human: dashed line role -> me.
  for (const r of roleIds) {
    if (state.agents[r]?.status !== 'needs_input') continue;
    const L = lane(r, 'me');
    if (!L) continue;
    el('path', { class: 'lane needs', d: lanePath(L), 'marker-end': 'url(#arr-o)' }, gLanes);
    const [mx, my] = along(L, 0.5);
    const t = el('text', { class: 'needs-label', x: mx + L.nx * 20, y: my + L.ny * 20, 'text-anchor': 'middle' }, gLanes);
    t.textContent = S.needsKind[/** @type {keyof typeof S.needsKind} */ (state.agents[r].needsKind)] ?? S.status.needs_input;
  }
  renderNodes();
}

/** Mark before the status, on a node and on a chip. @param {string} status */
function statusLead(status) {
  if (status === 'working') return '<span class="spin"></span>';
  if (status === 'subwait' || status === 'bgwait') return '<span class="spin sub"></span>';
  return status === 'idle' ? '<span class="dot"></span>' : '⚠';
}

/** Background tasks of a turn end, shell first (SPEC 6.1.2). @param {{ shell?: number, monitor?: number } | null} bg */
function bgActs(bg) {
  if (!bg) return [];
  return [bg.shell ? S.bg.shell(bg.shell) : '', bg.monitor ? S.bg.monitor(bg.monitor) : ''].filter(Boolean);
}

function renderNodes() {
  const now = vnow();
  for (const id of Object.keys(pos)) {
    if (id === 'me') continue;
    const a = state.agents[id];
    const status = agentStatus(a, now);
    const subs = aliveSubs(a, now);
    const ring = document.getElementById(`ring-${id}`);
    ring?.setAttribute('class', `ring${status === 'working' || status === 'subwait' || status === 'bgwait' ? ' on' : ''}${status === 'needs_input' ? ' needs' : ''}`);
    const acts = [];
    // The Agent tool itself is shown as its subagent below.
    if (a?.tool && !((a.tool.name === 'Agent' || a.tool.name === 'Task') && subs.length)) acts.push(`${a.tool.name}${a.tool.target && a.tool.name !== 'Skill' && a.tool.name !== 'Agent' ? `: ${base(a.tool.target)}` : ''}`);
    if (a?.skill) acts.push(`Skill: ${a.skill}`);
    for (const s of subs) acts.push(`Agent: ${s.type}`);
    if (status === 'bgwait' || status === 'subwait') acts.push(...bgActs(a.bg));
    const lead = statusLead(status);
    const label = status === 'needs_input' ? (S.needsKind[/** @type {keyof typeof S.needsKind} */ (a.needsKind)] ?? S.status.needs_input) : S.status[/** @type {keyof typeof S.status} */ (status)];
    const node = $(`node-${id}`);
    const parallel = pos[id].pool ? Object.keys(a?.active ?? {}).length : 0;
    if (pos[id].pool) renderStack(id, parallel);
    const html = `
      <div class="node-head">${icon(id, 44)}<div><div class="node-name">${esc(id)}</div><div class="node-sub">${esc(a?.model ?? '')}</div></div></div>
      <div class="node-row"><span class="pill st-${status}">${lead} ${esc(label)}<span class="timer"></span></span>${parallel > 1 ? `<span class="pill par" title="${esc(S.pool.parallel)}">×${parallel}</span>` : ''}</div>
      <div class="node-row">${acts.length ? `<span class="act">${esc(acts.join(' · '))}</span>` : ''}</div>
      ${pos[id].pool ? callsStrip(a) : ''}
      <div class="tk">${a?.ticket ? esc(`${a.ticket}${a.step ? ` / ${a.step}` : ''}`) : '&nbsp;'}</div>`;
    // Rewrite only on change, so the spinner animation is not restarted by the timer tick.
    if (node.dataset.html !== html) {
      node.innerHTML = html;
      node.dataset.html = html;
    }
    const timer = /** @type {HTMLElement} */ (node.querySelector('.timer'));
    const since = status === 'subwait' ? subWaitStart(a, now) : status === 'bgwait' ? bgWaitStart(a, now)
      : status !== 'idle' ? a?.turnStartTs : null;
    timer.textContent = since ? ` · ${fmtClock(now - since)}` : '';
  }
}

/**
 * Recent runs of a pool role, oldest first and faded by age. The running one has no duration here: it ticks in
 * the status timer, so the node HTML stays stable and its spinner is not restarted.
 * @param {any} a
 */
function callsStrip(a) {
  const calls = (a?.calls ?? []).slice(-CALL_SLOTS);
  if (!calls.length) return `<div class="calls"><span class="empty">${esc(S.pool.noCalls)}</span></div>`;
  // Equal cells, newest on the right; the bar under the number compares durations at a glance.
  // Finished runs only: the node's HTML must not change every tick while one runs.
  const longest = Math.max(...calls.filter((/** @type {any} */ c) => c.end !== null).map((/** @type {any} */ c) => c.end - c.start), 1);
  const cells = calls.map((/** @type {any} */ c, /** @type {number} */ i) => {
    const age = calls.length - 1 - i;
    const op = c.end === null ? 1 : Math.max(0.35, 1 - age * 0.13);
    const text = c.end === null ? S.pool.running : fmtShort(c.end - c.start);
    const tip = `${fmtTime(c.start)}${c.end ? `–${fmtTime(c.end)} · ${fmtDur(c.end - c.start)}` : ''} · ${c.id}`;
    const bar = c.end === null ? '' : `<i style="width:${Math.max(8, ((c.end - c.start) / longest) * 100)}%"></i>`;
    return `<span class="call${c.end === null ? ' on' : ''}" style="opacity:${op}" title="${esc(tip)}">${esc(text)}${bar}</span>`;
  });
  const pad = Array.from({ length: CALL_SLOTS - calls.length }, () => '<span class="call slot"></span>');
  return `<div class="calls" title="${esc(S.pool.calls)}">${[...pad, ...cells].join('')}</div>`;
}

/**
 * Parallel runs of a pool role as a stack of cards behind its node, farthest first. Drawn in SVG under the node's
 * foreignObject; same box as the node (minus its shadow room), each card with the node's hard shadow.
 * @param {string} id @param {number} parallel
 */
function renderStack(id, parallel) {
  const g = document.getElementById(`stack-${id}`);
  if (!g) return;
  const n = Math.min(Math.max(parallel - 1, 0), STACK.max);
  if (g.dataset.n === String(n)) return;
  g.dataset.n = String(n);
  const p = pos[id];
  const w = p.w - 6;
  const h = p.h - 6;
  let html = '';
  for (let i = n; i >= 1; i--) {
    const x = p.x - p.w / 2 + STACK.dx * i;
    const y = p.y - p.h / 2 + STACK.dy * i;
    html += `<rect class="card-shadow" x="${x + 4}" y="${y + 4}" width="${w}" height="${h}" rx="12"/>`
      + `<rect class="card" x="${x}" y="${y}" width="${w}" height="${h}" rx="12" style="fill:${p.color};filter:brightness(${1 - 0.06 * i})"/>`;
  }
  g.innerHTML = html;
  // The working ring wraps the whole stack, not only the front card.
  document.getElementById(`ring-${id}`)?.setAttribute('y', String(p.y - p.h / 2 - 8 + STACK.dy * n));
  document.getElementById(`ring-${id}`)?.setAttribute('width', String(p.w + 16 + STACK.dx * n));
  document.getElementById(`ring-${id}`)?.setAttribute('height', String(p.h + 16 - STACK.dy * n));
}

/** One unit only, so every cell of the calls strip fits the same width. @param {number} ms */
function fmtShort(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}с`;
  if (s < 3600) return `${Math.round(s / 60)}м`;
  return `${Math.round(s / 3600)}ч`;
}

/** Display name: a session without a role is its name or folder plus a short id, so two of them differ. @param {string} id */
function roleName(id) {
  if (id === 'me') return S.me;
  if (!isOther(id)) return id;
  const short = id.slice(6, 10);
  return [state.agents[id]?.label ?? S.others.unnamed, short].filter(Boolean).join(' · ');
}

/** Sessions without a role: one chip each, with a button to hide it from the whole page (SPEC 6.1). */
function renderOthers() {
  const now = vnow();
  const ids = shownOthers(state);
  const hidden = Object.keys(state.hidden).length;
  const chips = ids.map((id) => {
    const a = state.agents[id];
    const status = agentStatus(a, now);
    const tip = `${id}${a.model ? ` · ${a.model}` : ''}${status === 'subwait' || status === 'bgwait' ? ` · ${S.status[status]}` : ''}`;
    return `<span class="other-chip st-${status}" title="${esc(tip)}">${statusLead(status)}`
      + `<b>${esc(roleName(id))}</b>${a.model ? `<small>${esc(a.model)}</small>` : ''}`
      + `<button data-hide="${esc(id)}" title="${esc(S.others.hide)}" aria-label="${esc(S.others.hide)}">×</button></span>`;
  });
  const back = hidden ? `<button class="link" data-unhide="1">${esc(S.others.hidden(hidden))}</button>` : '';
  const html = ids.length || hidden ? `<span class="muted">${esc(S.others.title)}</span>${chips.join('')}${back}` : '';
  const box = $('others');
  if (box.dataset.html !== html) {
    box.innerHTML = html;
    box.dataset.html = html;
  }
}

/** @param {string | null} target @param {boolean} hidden */
function postHide(target, hidden) {
  fetch('/api/hide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target, hidden }) })
    .catch(() => {});
}

function renderTicket() {
  const { ticket, step } = state.current ?? {};
  const strip = $('ticket-strip');
  if (!ticket) {
    strip.innerHTML = `<span class="muted">${esc(S.noTicket)}</span>`;
    return;
  }
  const st = step ? state.tickets[ticket]?.steps?.[step] : null;
  const parts = [`<span class="pill ticket">${esc(ticket)}</span>`];
  if (step) parts.push(`<span class="pill step">${esc(step)}</span>`);
  if (st?.status) {
    const ok = /принят|закоммичен/i.test(st.status);
    parts.push(`<span class="pill long ${ok ? 'st-ok' : ''}" title="${esc(st.status)}"><span>${esc(S.stepStatus)}: ${esc(st.status)}</span></span>`);
  }
  if (st?.verdict) {
    const ok = /можно/i.test(st.verdict);
    parts.push(`<span class="pill long ${ok ? 'st-ok' : 'st-warn'}" title="${esc(st.verdict)}"><span>${esc(st.reviewRound ? S.verdictRound(st.reviewRound) : S.verdict)}: ${esc(verdictShort(st.verdict))}</span></span>`);
  }
  strip.innerHTML = parts.join('');
}

const TOKEN_KINDS = /** @type {const} */ ([
  ['input', '#111'],
  ['output', '#f97316'],
  ['cacheRead', '#93c5fd'],
  ['cacheCreation', '#a78bfa'],
]);

const FIVE_MIN = 5 * 60_000;

function renderCards() {
  $('share-note').textContent = S.card.shareNote(state.weights);
  const ids = [...shownRoles(state), ...shownOthers(state)];
  const w = state.weights;
  const all = ids.reduce((/** @type {number} */ s, /** @type {string} */ id) => s + (state.agents[id]?.weightedAll ?? 0), 0);
  const now = vnow();
  $('cards').innerHTML = ids.map((/** @type {string} */ id) => {
    const a = state.agents[id];
    const t = a?.tokens ?? { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, thinking: 0, total: 0, weighted: 0 };
    const sub = a?.subagents.tokens ?? { total: 0, weighted: 0 };
    const share = all ? Math.round(((a?.weightedAll ?? 0) / all) * 100) : 0;
    const turns = a?.turns ?? { count: 0, totalMs: 0, lastMs: null };
    const avg = turns.count ? turns.totalMs / turns.count : null;
    // The bar shows where the weighted cost goes; the legend keeps the raw counts next to it.
    const part = (/** @type {string} */ k) => (t.weighted ? (t[k] * w[k]) / t.weighted : 0);
    const bar = TOKEN_KINDS.map(([k, c]) => `<i style="width:${part(k) * 100}%;background:${c}"></i>`).join('');
    const legend = TOKEN_KINDS.map(([k, c]) =>
      `<span><i class="sw" style="background:${c}"></i>${esc(S.card[k])}<b>${fmtTok(t[k])}</b><em>${Math.round(part(k) * 100)}%</em></span>`).join('');
    const tools = Object.entries(a?.tools ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 5)
      .map(([n, c]) => `<span class="chip">${esc(n)}<em>×${c}</em></span>`).join('');
    const skills = Object.entries(a?.skills ?? {}).map(([n, c]) => `<span class="chip">${esc(n)}<em>×${c}</em></span>`).join('');
    // Open question 11: a working role with no tokens for 5 min likely means the transcript format changed.
    const silent = a?.status !== 'idle' && a?.turnStartTs && now - a.turnStartTs > FIVE_MIN && now - (a.lastTokensTs ?? 0) > FIVE_MIN;
    const windows = [[S.card.last5m, tokensWithin(a, now, FIVE_MIN)], [S.card.last1h, tokensWithin(a, now, 12 * FIVE_MIN)], [S.card.session, a?.weightedAll ?? 0]]
      .map(([l, v]) => `<span>${esc(l)} <b>${fmtTok(Math.round(Number(v)))}</b></span>`).join('');
    return `<article class="card">
      <div class="card-head" style="background:${roleColor(id)}">${icon(id, 38)}
        <div><h3>${esc(roleName(id))}</h3><div class="sub">${a?.model ? esc(`${S.card.model}: ${a.model}`) : '&nbsp;'}</div></div>
        <div class="share"><b>${share}%</b><small>${esc(S.card.share)}</small></div>
      </div>
      <div class="card-body">
        ${silent ? `<div class="warn">${esc(S.card.silent)}</div>` : ''}
        <div class="kpis">
          <div class="kpi"><b>${fmtTok(Math.round(t.weighted))}</b><small>${esc(S.card.weighted)}</small></div>
          <div class="kpi"><b>${turns.count}</b><small>${esc(a?.pool ? S.card.calls : S.card.turns)}</small></div>
          <div class="kpi"><b>${fmtDur(avg)}</b><small>${esc(S.card.avg)}</small></div>
          <div class="kpi"><b>${fmtDur(turns.lastMs)}</b><small>${esc(S.card.last)}</small></div>
        </div>
        <div class="windows">${windows}</div>
        <div><div class="row-label">${esc(S.card.raw)} · ${fmtTok(t.total)}</div><div class="bar">${bar}</div><div class="tok-legend">${legend}
          ${t.thinking ? `<span><i class="sw" style="background:#fdba74"></i>${esc(S.card.thinking)}<b>${fmtTok(t.thinking)}</b></span>` : ''}</div></div>
        <div><div class="row-label">${esc(S.card.tools)} · ${a?.toolCount ?? 0}</div><div class="chips">${tools || `<span class="empty">${esc(S.card.none)}</span>`}</div></div>
        <div><div class="row-label">${esc(S.card.skills)}</div><div class="chips">${skills || `<span class="empty">${esc(S.card.none)}</span>`}</div></div>
        <div><div class="row-label">${esc(S.card.subagents)} · ${a?.subagents.count ?? 0}</div>
          ${sub.total ? `<div class="sub-tokens">${esc(S.card.subTokens)} <b>${fmtTok(Math.round(sub.weighted))}</b> <span>(${esc(S.card.rawShort)} ${fmtTok(sub.total)})</span></div>` : ''}</div>
      </div>
    </article>`;
  }).join('');
}

// ---------- log ----------

/** @type {Set<string>} */
let seenRows = new Set();
let firstLog = true;

function rolePill(/** @type {string | null} */ id) {
  if (!id) return `<span class="rp" style="background:#fff">${esc(S.unknownTo)}</span>`;
  return `<span class="rp" style="background:${roleColor(id)}">${esc(roleName(id))}</span>`;
}
function channelIcon(/** @type {string} */ ch, size = 22) {
  const body = ch === 'file' ? DOC : ch === 'prompt' ? BUBBLE : ENVELOPE;
  return `<svg width="${size}" height="${size}" viewBox="-17 -17 34 34" aria-hidden="true">${body}</svg>`;
}

function fillFilters() {
  const ft = /** @type {HTMLSelectElement} */ ($('f-ticket'));
  const fr = /** @type {HTMLSelectElement} */ ($('f-role'));
  const tickets = [...new Set([...Object.keys(state.tickets), ...state.handoffs.map((/** @type {any} */ h) => h.ticket).filter(Boolean)])];
  const roles = [...shownRoles(state), ...shownOthers(state), 'me'];
  const opts = (/** @type {string} */ all, /** @type {string[]} */ vals, /** @type {string} */ cur) =>
    `<option value="">${esc(all)}</option>` + vals.map((v) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(roleName(v))}</option>`).join('');
  const t = ft.value;
  const r = fr.value;
  ft.innerHTML = opts(S.log.allTickets, tickets, t);
  fr.innerHTML = opts(S.log.allRoles, roles, r);
}

function renderLog() {
  fillFilters();
  const ft = /** @type {HTMLSelectElement} */ ($('f-ticket')).value;
  const fr = /** @type {HTMLSelectElement} */ ($('f-role')).value;
  const rows = state.handoffs
    .filter((/** @type {any} */ h) => !state.hidden[h.from] && !state.hidden[h.to] && (!ft || h.ticket === ft) && (!fr || h.from === fr || h.to === fr))
    .slice().reverse();
  const tb = /** @type {HTMLElement} */ ($('log').querySelector('tbody'));
  if (!rows.length) {
    tb.innerHTML = `<tr><td colspan="7" class="empty">${esc(S.log.empty)}</td></tr>`;
    return;
  }
  tb.innerHTML = rows.map((/** @type {any} */ h) => {
    const fresh = !firstLog && !seenRows.has(h.handoffId);
    seenRows.add(h.handoffId);
    const where = [h.ticket && `<b>${esc(h.ticket)}</b>`, h.step && esc(h.step), h.path && esc(base(h.path))].filter(Boolean).join(' / ');
    const msg = h.msgSnippet ?? (h.channel === 'prompt' ? h.snippet : null);
    const file = h.channel !== 'prompt' ? h.snippet : null;
    const latency = h.channel === 'prompt' ? '—' : h.status === 'delivered' ? fmtDur(h.latencyMs) : '…';
    return `<tr class="${fresh ? 'fresh' : ''}">
      <td class="time">${fmtTime(h.sentTs)}</td>
      <td class="route">${rolePill(h.from)}<span class="arrow">→</span>${rolePill(h.to)}</td>
      <td><span class="ch">${channelIcon(h.channel)}${esc(S.log.channels[/** @type {keyof typeof S.log.channels} */ (h.channel)] ?? h.channel)}</span></td>
      <td class="where">${where || '—'}</td>
      <td class="snip">${msg ? `<div class="m">${esc(msg)}</div>` : ''}${file ? `<div class="f">${esc(file)}</div>` : ''}${!msg && !file ? '—' : ''}</td>
      <td class="lat">${latency}</td>
      <td><span class="rp s-${h.status}">${esc(S.log.statuses[/** @type {keyof typeof S.log.statuses} */ (h.status)] ?? h.status)}</span></td>
    </tr>`;
  }).join('');
  firstLog = false;
}

// ---------- parcels ----------

/** @typedef {{ id: string, rec: any, phase: 'flying' | 'waiting' | 'pending' | 'landing' | 'fading', t0: number, g: SVGGElement, from: number }} Parcel */
/** @type {Map<string, Parcel>} */
const parcels = new Map();
let raf = 0;

/** @param {any} rec */
function parcelInner(rec) {
  const label = rec.path ? base(rec.path) : rec.channel === 'prompt' ? S.parcel.prompt : S.parcel.msg;
  return `${rec.channel === 'file' ? DOC : rec.channel === 'prompt' ? BUBBLE : ENVELOPE}
    <text class="parcel-label" y="30">${esc(label)}</text>
    <g class="q" transform="translate(17,-15)" style="display:none"><circle r="10" fill="#111"/><text class="parcel-q">?</text></g>`;
}

/** @param {any} rec */
function makeParcel(rec) {
  const g = /** @type {SVGGElement} */ (el('g', { class: 'parcel' }, gParcels));
  g.innerHTML = parcelInner(rec);
  return g;
}

/** Create or advance the parcel of one handoff record. @param {any} rec @param {boolean} animate */
function syncParcel(rec, animate) {
  if (!pos[rec.from] || (rec.to && !pos[rec.to])) return;
  const now = performance.now();
  let p = parcels.get(rec.handoffId);
  if (!p) {
    if (!animate && rec.status !== 'sent') return;
    p = { id: rec.handoffId, rec, phase: rec.to ? 'flying' : 'pending', t0: animate ? now : now - FLY_MS, g: makeParcel(rec), from: 0 };
    parcels.set(rec.handoffId, p);
  } else {
    const wasTo = p.rec.to;
    // A file parcel becomes a message parcel when its pointer message is sent.
    if (p.rec.channel !== rec.channel) p.g.innerHTML = parcelInner(rec);
    p.rec = rec;
    if ((rec.status === 'orphan' || rec.status === 'unread') && !rec.to) {
      // No lane to fade along: an unaddressed parcel just goes.
      p.g.remove();
      parcels.delete(p.id);
      return;
    } else if (rec.status === 'orphan' || rec.status === 'unread') Object.assign(p, { phase: 'fading', t0: now });
    else if (p.phase === 'pending' && rec.to) Object.assign(p, { phase: 'flying', t0: now, from: 0 });
    else if (p.phase === 'waiting' && rec.status === 'delivered') Object.assign(p, { phase: 'landing', t0: now, from: WAIT_AT });
    else if (wasTo && rec.to && wasTo !== rec.to) Object.assign(p, { phase: 'flying', t0: now, from: 0 });
  }
  if (!raf) raf = requestAnimationFrame(frame);
}

const ease = (/** @type {number} */ k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);

/** @param {number} t */
function frame(t) {
  raf = 0;
  // Parcels resting at the same spot get their own slots, so they do not pile into one blot: unaddressed ones of a
  // sender in a row, waiting ones of a lane back along it. Past MAX_SLOTS only the newest stay.
  /** @type {Map<string, Parcel[]>} */
  const groups = new Map();
  for (const p of parcels.values()) {
    const k = p.phase === 'pending' ? `p:${p.rec.from}` : p.phase === 'waiting' ? `w:${p.rec.from}>${p.rec.to}` : null;
    if (k) groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  /** @type {Map<Parcel, number>} slot from the newest: 0 is the usual spot */
  const slot = new Map();
  for (const g of groups.values()) g.forEach((p, i) => slot.set(p, g.length - 1 - i));
  for (const p of parcels.values()) {
    const r = p.rec;
    let x = 0;
    let y = 0;
    let scale = 1;
    let opacity = 1;
    const i = slot.get(p) ?? 0;
    p.g.style.display = i < MAX_SLOTS ? '' : 'none';
    const q = /** @type {SVGGElement} */ (p.g.querySelector('.q'));
    q.style.display = p.phase === 'pending' ? '' : 'none';
    p.g.classList.toggle('waiting', p.phase === 'waiting' || p.phase === 'pending');
    if (p.phase === 'pending') {
      // Addressee unknown: wait next to the sender, on the side facing the middle of the graph. A pool parent has
      // all its lanes below it, so its unaddressed parcels wait to its right, clear of them.
      const A = pos[r.from];
      const poolParent = !A.pool && Object.values(pos).some((q) => q.pool);
      const dx = poolParent ? 1 : W / 2 - A.x;
      const dy = poolParent ? 0 : H / 2 - A.y;
      const len = Math.hypot(dx, dy) || 1;
      const d = exitDist(A, dx / len, dy / len) + 46 + i * 64;
      x = A.x + (dx / len) * d;
      y = A.y + (dy / len) * d;
    } else {
      const L = lane(r.from, r.to);
      if (!L) continue;
      const at = (/** @type {number} */ k) => along(L, k);
      if (p.phase === 'flying') {
        const k = Math.min(1, (t - p.t0) / FLY_MS);
        const target = r.status === 'delivered' ? 1 : WAIT_AT;
        [x, y] = at(p.from + (target - p.from) * ease(k));
        if (k >= 1) Object.assign(p, r.status === 'delivered' ? { phase: 'landing', t0: t, from: 1 } : { phase: 'waiting', t0: t });
      } else if (p.phase === 'waiting') {
        [x, y] = at(WAIT_AT - i * 0.12);
      } else if (p.phase === 'landing') {
        const k = Math.min(1, (t - p.t0) / LAND_MS);
        const move = Math.min(1, k / 0.4);
        [x, y] = at(p.from + (1 - p.from) * ease(move));
        if (k > 0.4) {
          scale = 1 + (k - 0.4) * 1.2;
          opacity = 1 - (k - 0.4) / 0.6;
        }
        if (k >= 1) {
          p.g.remove();
          parcels.delete(p.id);
          bump(r.to);
          continue;
        }
      } else if (p.phase === 'fading') {
        const k = Math.min(1, (t - p.t0) / 2000);
        [x, y] = at(WAIT_AT);
        opacity = 1 - k;
        p.g.style.filter = 'grayscale(1)';
        if (k >= 1) {
          p.g.remove();
          parcels.delete(p.id);
          continue;
        }
      }
    }
    p.g.setAttribute('transform', `translate(${x.toFixed(1)},${y.toFixed(1)}) scale(${scale.toFixed(3)})`);
    p.g.style.opacity = String(opacity);
  }
  if (parcels.size) raf = requestAnimationFrame(frame);
}

/** @param {string} id */
function bump(id) {
  const n = document.getElementById(`node-${id}`);
  if (!n) return;
  n.classList.remove('bump');
  void n.offsetWidth;
  n.classList.add('bump');
}

// ---------- wiring ----------

let dirty = false;
let logDirty = false;
function schedule(/** @type {boolean} */ log) {
  logDirty ||= log;
  if (dirty) return;
  dirty = true;
  requestAnimationFrame(() => {
    dirty = false;
    if (currentLayoutKey() !== layoutKey) {
      computeLayout();
      buildGraph();
      for (const p of parcels.values()) p.g.remove();
      parcels.clear();
    }
    renderGraph();
    renderTicket();
    renderOthers();
    renderCards();
    renderTimeline(tlDeps, state);
    renderTicketView($('ticket-panel'), state, { now: vnow(), fmtDur, fmtTok, color: roleColor, esc, rerender: () => schedule(false) });
    if (logDirty) renderLog();
    logDirty = false;
  });
}

// Header and tab name the project the page watches (SPEC 6); the tab puts it first so narrow tabs differ.
function renderProject() {
  const p = state?.project;
  document.title = p ? S.tabProject(p) : S.title;
  $('title').textContent = p ? S.titleProject(p) : S.title;
}

function renderStatic() {
  document.title = S.title;
  $('title').textContent = S.title;
  $('subtitle').textContent = S.subtitle;
  for (const [id, key] of [['graph-panel', 'graph'], ['agents-panel', 'agents'], ['timeline-panel', 'timeline'], ['ticket-panel', 'ticket'], ['log-panel', 'log']]) {
    /** @type {HTMLElement} */ ($(id).querySelector('.panel-title')).textContent = S.sections[/** @type {keyof typeof S.sections} */ (key)];
  }
  /** @type {HTMLElement} */ ($('log').querySelector('thead')).innerHTML = `<tr>${[S.log.time, S.log.route, S.log.channel, S.log.where, S.log.snippet, S.log.latency, S.log.status].map((h) => `<th>${esc(h)}</th>`).join('')}</tr>`;
  const ic = (/** @type {string} */ body) => `<svg width="30" height="30" viewBox="-17 -17 34 34">${body}</svg>`;
  $('legend').innerHTML = [
    `<span>${ic(ENVELOPE)}${esc(S.legend.message)}</span>`,
    `<span>${ic(DOC)}${esc(S.legend.file)}</span>`,
    `<span>${ic(BUBBLE)}${esc(S.legend.prompt)}</span>`,
    `<span><svg width="22" height="22" viewBox="-11 -11 22 22"><circle r="10" fill="#111"/><text class="parcel-q">?</text></svg>${esc(S.legend.pending)}</span>`,
    `<span><svg width="26" height="26" viewBox="-13 -13 26 26"><circle r="11" fill="#fff" stroke="#111" stroke-width="2.5"/><text text-anchor="middle" dominant-baseline="central" font-weight="800" font-size="12">3</text></svg>${esc(S.legend.count)}</span>`,
  ].join('');
  for (const id of ['f-ticket', 'f-role']) $(id).addEventListener('change', () => renderLog());
  $('others').addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button');
    if (b?.dataset.hide) postHide(b.dataset.hide, true);
    else if (b?.dataset.unhide) postHide(null, false);
  });
  $('edge-since').addEventListener('click', (e) => {
    const act = /** @type {HTMLElement} */ (e.target).closest('button')?.dataset.act;
    if (act) setEdgesSince(act === 'reset' ? vnow() : null);
  });
  const sw = (/** @type {string} */ cls, /** @type {string} */ label) => `<span><i class="sw ${cls}"></i>${esc(label)}</span>`;
  /** @type {HTMLElement} */ ($('timeline-panel').querySelector('.tok-title')).textContent = S.tokens.title;
  $('tl-legend').innerHTML = [sw('tl-sw-turn', S.timeline.turnLegend), sw('tl-subwait', S.timeline.subwaitLegend), sw('tl-wait', S.timeline.waitLegend),
    ...Object.entries(S.timeline.tools).filter(([k]) => k !== 'bash').map(([k, l]) => sw(`tk-${k}`, l)),
    `<span><svg width="44" height="22" viewBox="-6 -8 44 22"><path d="M0,0 H30 V10" class="tl-hand"/><path d="M30,13 l-4,-7 h8 z" class="tl-arrow"/><path d="M0,-5.5 l5.5,5.5 l-5.5,5.5 l-5.5,-5.5 z" class="tl-diamond ch-message"/></svg>${esc(S.timeline.handLegend)}</span>`].join('');
  const phases = Object.entries(S.ticket.phases).map(([k, l]) => `<span><i class="sw" style="background:${PHASE_COLORS[k]}"></i>${esc(l)}</span>`).join('');
  $('ticket-panel').insertAdjacentHTML('beforeend', `<div class="legend">${phases}</div>`);
}

function setConn(/** @type {boolean} */ on) {
  const c = $('conn');
  c.classList.toggle('on', on);
  /** @type {HTMLElement} */ (c.querySelector('span')).textContent = on ? S.online : S.offline;
}

function connect() {
  const es = new EventSource('/events');
  es.onopen = () => setConn(true);
  es.onerror = () => setConn(false);
  es.addEventListener('snapshot', (e) => {
    const data = JSON.parse(/** @type {MessageEvent} */ (e).data);
    state = data.state;
    meta = data.meta;
    renderProject();
    const saved = Number(localStorage.getItem(sinceKey()));
    edgesSince = saved > 0 ? saved : null;
    renderEdgeSince();
    $('mode').textContent = `${S.mode[/** @type {keyof typeof S.mode} */ (meta.mode)] ?? meta.mode}${meta.speed !== 1 ? ` ×${meta.speed}` : ''}`;
    for (const p of parcels.values()) p.g.remove();
    parcels.clear();
    seenRows = new Set();
    firstLog = true;
    computeLayout();
    buildGraph();
    for (const h of state.handoffs) syncParcel(h, false);
    schedule(true);
    loadHistory();
  });
  es.onmessage = (e) => {
    if (!state) return;
    const ev = JSON.parse(e.data);
    reduce(state, ev);
    if (ev.type === 'session_start') renderProject();
    if (historyReady) timelinePush(ev);
    else pending.push(ev);
    const id = ev.type === 'handoff' ? ev.handoffId : ev.type === 'turn_start' && ev.origin === 'me' ? ev.id : null;
    if (id !== null) {
      const rec = state.handoffs[state.handoffIndex[id]];
      if (rec) syncParcel(rec, true);
    }
    schedule(id !== null);
  };
}

// The timeline needs past turns and tools, which the state snapshot does not keep.
let historyReady = false;
/** @type {any[]} */
let pending = [];
async function loadHistory() {
  historyReady = false;
  pending = [];
  timelineReset();
  try {
    const evs = await (await fetch('/api/events')).json();
    const seen = new Set();
    for (const ev of evs) { seen.add(ev.id); timelinePush(ev); }
    for (const ev of pending) if (!seen.has(ev.id)) timelinePush(ev);
  } catch {}
  historyReady = true;
  pending = [];
  schedule(false);
}

const tlDeps = initTimeline({ root: $('timeline-panel'), getNow: vnow, rerender: () => schedule(false), color: roleColor, name: roleName, fmtDur, fmtTime, fmtTok, esc });

renderStatic();
connect();
// Chips too: a wait whose subagent stop was lost runs out with no event (SPEC 6.1.1).
setInterval(() => { if (state) { renderNodes(); renderOthers(); } }, 500);
setInterval(() => state && renderTimeline(tlDeps, state), 1000);
// Token windows and the silence warning depend on time, not only on events.
setInterval(() => state && renderCards(), 5000);
