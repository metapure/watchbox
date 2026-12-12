// @ts-check
// Timeline (SPEC 6.3) and ticket view (SPEC 6.5). The timeline keeps its own event history (from /api/events, then
// SSE): turns and tool marks are not part of the shared state, so the snapshot does not grow with them.
import S from './strings.js';
import { agentKey, shownOthers, shownRoles } from '/src/state.js';

const NS = 'http://www.w3.org/2000/svg';
const LANE_H = 44;
const LABEL_W = 160;
const SCALES = /** @type {const} */ ([['5m', 5 * 60_000], ['30m', 30 * 60_000], ['2h', 2 * 3600_000], ['all', 0]]);

/** Tool category by name; colors in style.css (`.tk-<cat>`). @param {string} tool */
export function toolCategory(tool) {
  if (/^(Read|Grep|Glob|LS|NotebookRead)$/.test(tool)) return 'read';
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) return 'write';
  if (/^(Bash|BashOutput|KillShell|KillBash)$/.test(tool)) return 'bash';
  if (/chrome|browser|playwright|^WebFetch$|^WebSearch$/i.test(tool)) return 'browser';
  if (tool === 'Skill') return 'skill';
  return 'other';
}

export const PHASE_COLORS = /** @type {Record<string, string>} */ ({
  spec: '#8ab4ff', 'spec-check': '#c4b5fd', implement: '#6ee7a0', review: '#fde68a', qa: '#f9a8d4', fix: '#fca5a5', accept: '#99f6e4', done: '#d4d4d8',
});

/** @typedef {{ start: number, end: number | null, track?: number, run?: string }} Span track: line of a pool run */

// Parallel pool runs of one role get their own lines inside its lane (SPEC 6.3); more than 7 at once share the last.
const MAX_TRACKS = 7;
const TRACK_H = 12;

const tl = {
  /** @type {Record<string, Span[]>} role -> turns */
  turns: {},
  /** @type {Record<string, Span[]>} role -> waiting for the human */
  waits: {},
  /** @type {Record<string, { start: number, end: number | null, tool: string, target?: string, track?: number, run?: string }[]>} */
  tools: {},
  /** @type {Map<string, { role: string, i: number }>} toolUseId -> open mark */
  open: new Map(),
  /** @type {Record<string, Map<string, number>>} role -> running pool subagent -> its line */
  poolRuns: {},
  /** @type {{ ts: number, r: string, input: number, output: number, cacheRead: number, cacheCreation: number }[]} */
  tokens: [],
  /** token chart metric (SPEC 6.3) */
  metric: /** @type {'weighted' | 'output' | 'all'} */ ('weighted'),
  /** @type {number | null} time under the pointer on the token chart */
  hover: null,
  /** last drawn x mapping, for the pointer */
  view: { from: 0, span: 1, W: 600 },
  first: 0,
  scale: '30m',
  live: true,
  /** right edge when not live */
  viewEnd: 0,
};

export function timelineReset() {
  Object.assign(tl, { turns: {}, waits: {}, tools: {}, open: new Map(), poolRuns: {}, tokens: [], first: 0 });
}

/** @param {any} ev */
export function timelinePush(ev) {
  const r = agentKey(ev);
  if (!r) return;
  // Tokens of an in-session subagent count to its parent role, as in the cards.
  if (ev.type === 'tokens') {
    tl.tokens.push({ ts: ev.ts, r, input: ev.input ?? 0, output: ev.output ?? 0, cacheRead: ev.cacheRead ?? 0, cacheCreation: ev.cacheCreation ?? 0 });
    return;
  }
  if (ev.sub && !ev.pool) return;
  if (!tl.first || ev.ts < tl.first) tl.first = ev.ts;
  const last = (/** @type {Span[] | undefined} */ a) => a?.at(-1);
  switch (ev.type) {
    case 'turn_start': {
      const t = (tl.turns[r] ??= []);
      if (ev.continued && last(t)?.end === null) break;
      // A new prompt over an unfinished turn (permission refused, interrupted): the old turn ends here.
      closeAll(r, ev.ts);
      t.push({ start: ev.ts, end: null });
      break;
    }
    case 'turn_end':
      closeAll(r, ev.ts);
      break;
    case 'subagent_start': {
      if (!ev.pool) break;
      // Each run is its own bar on the lowest free line, kept until it stops.
      const runs = (tl.poolRuns[r] ??= new Map());
      if (runs.has(ev.agentId)) break;
      const used = new Set(runs.values());
      let k = 0;
      while (used.has(k) && k < MAX_TRACKS - 1) k++;
      runs.set(ev.agentId, k);
      (tl.turns[r] ??= []).push({ start: ev.ts, end: null, track: k, run: ev.agentId });
      break;
    }
    case 'subagent_stop': {
      const runs = ev.pool ? tl.poolRuns[r] : null;
      if (!runs?.delete(ev.agentId)) break;
      for (const x of [...(tl.turns[r] ?? []), ...(tl.tools[r] ?? [])]) if (x.run === ev.agentId) x.end ??= ev.ts;
      break;
    }
    case 'needs_input':
      if (ev.kind !== 'idle' && ev.kind !== 'info' && last(tl.waits[r])?.end !== null) (tl.waits[r] ??= []).push({ start: ev.ts, end: null });
      break;
    case 'input_resolved': {
      const w = last(tl.waits[r]);
      if (w && w.end == null) w.end = ev.ts;
      break;
    }
    case 'tool_start': {
      if (ev.late) break;
      const a = (tl.tools[r] ??= []);
      const run = ev.pool ? ev.sub?.id : undefined;
      a.push({ start: ev.ts, end: null, tool: ev.tool, target: ev.target, track: run ? tl.poolRuns[r]?.get(run) : undefined, run });
      if (ev.toolUseId) tl.open.set(ev.toolUseId, { role: r, i: a.length - 1 });
      break;
    }
    case 'tool_end': {
      const o = tl.open.get(ev.toolUseId);
      if (o) {
        tl.tools[o.role][o.i].end = ev.ts;
        tl.open.delete(ev.toolUseId);
      }
      break;
    }
  }
}

/** Ends the open turn, wait and tools of a role: a refused tool gets no PostToolUse. @param {string} r @param {number} ts */
function closeAll(r, ts) {
  for (const a of [tl.turns[r], tl.waits[r], tl.tools[r]]) {
    const x = a?.at(-1);
    if (x && x.end == null) x.end = ts;
  }
  for (const [id, o] of tl.open) {
    if (o.role !== r) continue;
    tl.tools[r][o.i].end ??= ts;
    tl.open.delete(id);
  }
}

/** @param {string} tag @param {Record<string, any>} attrs @param {string} [title] */
function el(tag, attrs, title) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (title) {
    const t = document.createElementNS(NS, 'title');
    t.textContent = title;
    e.appendChild(t);
  }
  return e;
}

/**
 * @param {{ root: HTMLElement, getNow: () => number, rerender: () => void, color: (role: string) => string,
 *   name: (role: string) => string, fmtDur: (ms: number) => string, fmtTime: (ts: number) => string,
 *   fmtTok: (n: number) => string, esc: (s: any) => string }} deps
 */
export function initTimeline(deps) {
  const bar = /** @type {HTMLElement} */ (deps.root.querySelector('.tl-bar'));
  bar.innerHTML = SCALES.map(([k]) => `<button data-scale="${k}">${S.timeline.scales[k]}</button>`).join('')
    + `<button class="tl-now" data-now="1">${S.timeline.now}</button>`;
  bar.addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button');
    if (!b) return;
    if (b.dataset.scale) tl.scale = b.dataset.scale;
    if (b.dataset.now) tl.live = true;
    deps.rerender();
  });
  const svg = /** @type {SVGSVGElement} */ (deps.root.querySelector('svg.timeline'));
  const chart = /** @type {SVGSVGElement} */ (deps.root.querySelector('svg.tokchart'));
  const mbar = /** @type {HTMLElement} */ (deps.root.querySelector('.tok-bar'));
  mbar.innerHTML = Object.entries(S.tokens.metrics).map(([k, l]) => `<button data-metric="${k}">${l}</button>`).join('');
  mbar.addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('button');
    if (!b?.dataset.metric) return;
    tl.metric = /** @type {any} */ (b.dataset.metric);
    deps.rerender();
  });
  // Hover redraws only the timeline and the chart, not the whole page.
  let raf = 0;
  const redraw = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; if (lastState) renderTimeline(deps, lastState); });
  };
  chart.addEventListener('pointermove', (e) => {
    const r = chart.getBoundingClientRect();
    const px = ((e.clientX - r.left) * tl.view.W) / r.width;
    const ts = px < LABEL_W ? null : tl.view.from + ((px - LABEL_W) / (tl.view.W - LABEL_W - 8)) * tl.view.span;
    if (ts === tl.hover) return;
    tl.hover = ts;
    redraw();
  });
  chart.addEventListener('pointerleave', () => { tl.hover = null; redraw(); });
  // Scrolling or dragging back stops the live follow; "now" resumes it.
  const pan = (/** @type {number} */ px) => {
    const { from, to } = windowOf(deps.getNow());
    const w = svg.clientWidth - LABEL_W;
    const end = Math.min(deps.getNow(), to + (px / w) * (to - from));
    tl.live = false;
    tl.viewEnd = Math.max(end, tl.first + 1000);
    if (end >= deps.getNow()) tl.live = true;
    deps.rerender();
  };
  // Both share one time axis: scrolling or dragging either moves both.
  for (const s of [svg, chart]) {
    s.addEventListener('wheel', (e) => {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      pan(d);
    }, { passive: false });
    let dragX = /** @type {number | null} */ (null);
    s.addEventListener('pointerdown', (e) => { dragX = e.clientX; s.setPointerCapture(e.pointerId); });
    s.addEventListener('pointermove', (e) => {
      if (dragX === null) return;
      const dx = e.clientX - dragX;
      if (Math.abs(dx) < 3) return;
      dragX = e.clientX;
      pan(-dx);
    });
    s.addEventListener('pointerup', () => { dragX = null; });
  }
  return deps;
}

/** @type {any} the state of the last render, for hover redraws */
let lastState = null;

/** @param {number} now */
function windowOf(now) {
  const span = SCALES.find(([k]) => k === tl.scale)?.[1] ?? 0;
  const to = tl.live ? now : tl.viewEnd;
  if (!span) return { from: tl.first || now - 60_000, to: tl.live ? now : Math.max(tl.viewEnd, now) };
  return { from: to - span, to };
}

/**
 * @param {ReturnType<typeof initTimeline>} deps
 * @param {any} state
 */
export function renderTimeline(deps, state) {
  lastState = state;
  const now = deps.getNow();
  const svg = /** @type {SVGSVGElement} */ (deps.root.querySelector('svg.timeline'));
  for (const b of Array.from(deps.root.querySelectorAll('.tl-bar button'))) {
    const btn = /** @type {HTMLElement} */ (b);
    btn.classList.toggle('on', btn.dataset.scale === tl.scale || (btn.dataset.now === '1' && tl.live));
  }
  const lanes = [...shownRoles(state), ...shownOthers(state), 'me'];
  const W = Math.max(svg.clientWidth, 600);
  const { from, to } = windowOf(now);
  const inView = (/** @type {{ start: number, end: number | null }} */ s) => (s.end ?? now) >= from && s.start <= to;
  // Lines only for runs in view, packed: one run in view is a plain bar, lines used long ago leave no gap.
  /** @type {Record<string, Map<number, number>>} role -> run line -> drawn line */
  const lines = {};
  for (const r of lanes) {
    const used = new Set([...(tl.turns[r] ?? []), ...(tl.tools[r] ?? [])].filter((s) => s.track !== undefined && inView(s)).map((s) => s.track));
    lines[r] = new Map([...used].sort((a, b) => a - b).map((k, i) => [k, i]));
  }
  const split = (/** @type {string} */ r) => lines[r].size > 1;
  const laneH = (/** @type {string} */ r) => (split(r) ? Math.max(LANE_H, 14 + lines[r].size * TRACK_H) : LANE_H);
  /** @type {Record<string, number>} */
  const tops = {};
  let acc = 0;
  for (const r of lanes) {
    tops[r] = acc;
    acc += laneH(r);
  }
  const H = acc + 30;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('height', String(H));
  svg.replaceChildren();
  const span = Math.max(to - from, 1000);
  const x = (/** @type {number} */ ts) => LABEL_W + ((ts - from) / span) * (W - LABEL_W - 8);
  const clip = (/** @type {number} */ a, /** @type {number} */ b) => [Math.max(x(a), LABEL_W), Math.min(x(b), W - 8)];
  const laneY = (/** @type {string} */ r) => tops[r];
  const mid = (/** @type {string} */ r) => tops[r] + laneH(r) / 2;
  /** top of a pool run's line, or null for a bar over the whole lane @param {string} r @param {number | undefined} k */
  const lineY = (r, k) => (split(r) && k !== undefined ? tops[r] + 7 + (lines[r].get(k) ?? 0) * TRACK_H : null);
  /** A handoff end sits on the line of the run busy at that moment (a report goes out as its run stops). @param {string} r @param {number} ts */
  const yAt = (r, ts) => {
    if (!split(r)) return mid(r);
    const run = (tl.turns[r] ?? []).filter((t) => t.track !== undefined && t.start <= ts + 1000 && (t.end ?? now) >= ts - 1000)
      .sort((a, b) => b.start - a.start)[0];
    const ly = run ? lineY(r, run.track) : null;
    return ly === null ? mid(r) : ly + (TRACK_H - 3) / 2;
  };

  // Layers bottom up: lane stripes, time grid through every lane, connectors, activity, handoff marks (SPEC 6.3).
  for (const r of lanes) {
    const y = laneY(r);
    const LH = laneH(r);
    svg.append(el('rect', { x: 0, y: y + 4, width: W, height: LH - 8, class: 'tl-lane' }));
    svg.append(el('rect', { x: 12, y: y + LH / 2 - 13, width: 12, height: 26, rx: 4, style: `fill:${deps.color(r)}`, stroke: '#111', 'stroke-width': 1.5 }));
    const name = el('text', { x: 34, y: y + LH / 2 + 5.5, class: 'tl-name' });
    name.textContent = deps.name(r);
    svg.append(name);
  }
  const step = niceStep(span);
  for (let t = Math.ceil(from / step) * step; t <= to; t += step) {
    svg.append(el('line', { x1: x(t), x2: x(t), y1: 0, y2: H - 24, class: 'tl-grid' }));
    const lbl = el('text', { x: x(t), y: H - 8, class: 'tl-tick' });
    lbl.textContent = deps.fmtTime(t).slice(0, step >= 60_000 ? 5 : 8);
    svg.append(lbl);
  }
  // Handoffs: a quiet elbow under the activity. Dashed along the sender while in flight, then straight across to
  // the recipient, where an arrowhead shows the direction; the diamond on the sender marks the send.
  const marks = /** @type {Element[]} */ ([]);
  for (const h of state.handoffs) {
    const sent = h.sentTs ?? h.ts;
    if (!sent || !lanes.includes(h.from)) continue;
    const got = h.deliveredTs ?? null;
    if ((got ?? sent) < from || sent > to) continue;
    const y1 = yAt(h.from, sent);
    const tip = `${h.from === 'me' ? S.me : deps.name(h.from)} → ${h.to === 'me' ? S.me : h.to ? deps.name(h.to) : '?'} · ${S.log.channels[h.channel] ?? h.channel}`
      + `${h.path ? ` · ${h.path.split('/').pop()}` : ''}${got ? ` · ${deps.fmtDur(got - sent)}` : ''}${h.snippet ? `\n${h.snippet.split('\n')[0]}` : ''}`;
    if (h.to && lanes.includes(h.to) && got) {
      const y2 = yAt(h.to, got);
      const [xs, xg] = [x(sent), x(got)];
      if (xg - xs > 2) svg.append(el('path', { d: `M${xs},${y1} H${xg}`, class: 'tl-hand tl-flight' }));
      svg.append(el('path', { d: `M${xg},${y1} V${y2}`, class: 'tl-hand' }));
      const dir = y2 >= y1 ? 1 : -1;
      if (xg >= LABEL_W) marks.push(el('path', { d: `M${xg},${y2} l-4,${-7 * dir} h8 z`, class: 'tl-arrow' }, tip));
    }
    const cx = x(sent);
    if (cx < LABEL_W) continue;
    marks.push(el('path', { d: `M${cx},${y1 - 5.5} l5.5,5.5 l-5.5,5.5 l-5.5,-5.5 z`, class: `tl-diamond ch-${h.channel}` }, tip));
  }
  for (const r of lanes) {
    const y = laneY(r);
    const LH = laneH(r);
    for (const t of tl.turns[r] ?? []) {
      const end = t.end ?? now;
      if (end < from || t.start > to) continue;
      const [a, b] = clip(t.start, end);
      const ly = lineY(r, t.track);
      svg.append(el('rect', { x: a, y: ly ?? y + 9, width: Math.max(b - a, 2), height: ly === null ? LH - 18 : TRACK_H - 3, rx: ly === null ? 5 : 3, style: `fill:${deps.color(r)}`, class: 'tl-turn' },
        `${r}: ${S.timeline.turn} ${deps.fmtTime(t.start)}–${t.end ? deps.fmtTime(t.end) : S.timeline.running} · ${deps.fmtDur(end - t.start)}`));
    }
    for (const w of tl.waits[r] ?? []) {
      const end = w.end ?? now;
      if (end < from || w.start > to) continue;
      const [a, b] = clip(w.start, end);
      svg.append(el('rect', { x: a, y: y + 9, width: Math.max(b - a, 2), height: LH - 18, rx: 5, class: 'tl-wait' },
        `${r}: ${S.timeline.waiting} · ${deps.fmtDur(end - w.start)}`));
    }
    // Calls of one kind on one line closer than a few pixels merge into one block: a burst, not a barcode.
    /** @type {Map<string, { a: number, b: number, start: number, end: number, n: number, tools: Set<string>, ly: number | null, target?: string }>} */
    const runs = new Map();
    const flush = (/** @type {string} */ key) => {
      const g = runs.get(key);
      if (!g) return;
      const cat = key.split('|')[1];
      const tools = [...g.tools].join(', ');
      svg.append(el('rect', { x: g.a, y: g.ly === null ? y + LH / 2 - 5 : g.ly + 1.5, width: Math.max(g.b - g.a, 3), height: g.ly === null ? 10 : 6, rx: 2, class: `tl-tool tk-${cat}` },
        g.n > 1 ? `${tools} ×${g.n} · ${deps.fmtTime(g.start)}–${deps.fmtTime(g.end)}` : `${tools}${g.target ? ` · ${g.target}` : ''} · ${deps.fmtDur(g.end - g.start)}`));
      runs.delete(key);
    };
    // Bash is most of an agent's calls: its marks would fill the bar black and hide the reads and writes (SPEC 6.3).
    const visible = (tl.tools[r] ?? []).filter((m) => toolCategory(m.tool) !== 'bash' && (m.end ?? now) >= from && m.start <= to)
      .sort((p, q) => p.start - q.start);
    for (const m of visible) {
      const end = m.end ?? now;
      const [a, b] = clip(m.start, end);
      const key = `${m.track ?? '-'}|${toolCategory(m.tool)}`;
      const g = runs.get(key);
      if (g && a - Math.max(g.b, g.a + 3) < 4) {
        Object.assign(g, { b: Math.max(g.b, b), end: Math.max(g.end, end), n: g.n + 1 });
        g.tools.add(m.tool);
        continue;
      }
      flush(key);
      runs.set(key, { a, b, start: m.start, end, n: 1, tools: new Set([m.tool]), ly: lineY(r, m.track), target: m.target });
    }
    for (const key of [...runs.keys()]) flush(key);
  }
  svg.append(...marks);
  // now marker
  if (now >= from && now <= to) svg.append(el('line', { x1: x(now), x2: x(now), y1: 0, y2: H - 24, class: 'tl-nowline' }));
  if (tl.hover !== null && tl.hover >= from && tl.hover <= to) svg.append(el('line', { x1: x(tl.hover), x2: x(tl.hover), y1: 0, y2: H - 24, class: 'tl-cross' }));
  tl.view = { from, span, W };
  renderTokens(deps, state, { lanes: lanes.filter((r) => r !== 'me'), now, from, to, W, x, step });
}

/** Bucket of the token chart: fixed per scale, about 80 columns for "all". @param {number} span */
function bucketOf(span) {
  const fixed = /** @type {Record<string, number>} */ ({ '5m': 10_000, '30m': 30_000, '2h': 2 * 60_000 })[tl.scale];
  if (fixed) return fixed;
  for (const b of [10_000, 30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000, 30 * 60_000]) if (span / b <= 90) return b;
  return 3600_000;
}

/** 1, 2, 2.5, 5 × 10^k at or above n. @param {number} n */
function niceCeil(n) {
  const p = 10 ** Math.floor(Math.log10(n));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= n) ?? 10) * p;
}

/**
 * Tokens per minute (SPEC 6.3): stacked columns by role on the timeline's time axis; the stack top is the system.
 * @param {any} deps @param {any} state
 * @param {{ lanes: string[], now: number, from: number, to: number, W: number, x: (ts: number) => number, step: number }} v
 */
function renderTokens(deps, state, v) {
  const svg = /** @type {SVGSVGElement} */ (deps.root.querySelector('svg.tokchart'));
  const tip = /** @type {HTMLElement} */ (deps.root.querySelector('.tok-tip'));
  for (const b of Array.from(deps.root.querySelectorAll('.tok-bar button'))) {
    const btn = /** @type {HTMLElement} */ (b);
    btn.classList.toggle('on', btn.dataset.metric === tl.metric);
  }
  const { lanes, now, from, to, W, x } = v;
  const H = 170;
  const top = 12;
  const base = H - 26;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('height', String(H));
  svg.replaceChildren();
  const size = bucketOf(to - from);
  const w = state.weights;
  const val = (/** @type {typeof tl.tokens[number]} */ t) => (tl.metric === 'output' ? t.output
    : tl.metric === 'all' ? t.input + t.output + t.cacheRead + t.cacheCreation
      : t.input * w.input + t.output * w.output + t.cacheRead * w.cacheRead + t.cacheCreation * w.cacheCreation);
  const b0 = Math.floor(from / size) * size;
  /** @type {Map<number, Record<string, number>>} bucket start -> role -> tokens */
  const buckets = new Map();
  for (const t of tl.tokens) {
    if (t.ts < b0 || t.ts > to || !lanes.includes(t.r)) continue;
    const b = Math.floor(t.ts / size) * size;
    const m = buckets.get(b) ?? {};
    m[t.r] = (m[t.r] ?? 0) + val(t);
    buckets.set(b, m);
  }
  const perMin = 60_000 / size;
  const total = (/** @type {Record<string, number>} */ m) => Object.values(m).reduce((a, n) => a + n, 0) * perMin;
  const max = niceCeil(Math.max(1, ...[...buckets.values()].map(total)));
  const y = (/** @type {number} */ n) => base - (n / max) * (base - top);
  for (const n of [0, max / 2, max]) {
    svg.append(el('line', { x1: LABEL_W, x2: W - 8, y1: y(n), y2: y(n), class: n ? 'tk-grid' : 'tk-axis' }));
    const l = el('text', { x: LABEL_W - 8, y: y(n) + 4, class: 'tk-y' });
    l.textContent = n ? `${deps.fmtTok(Math.round(n))}${S.tokens.perMin}` : '0';
    svg.append(l);
  }
  for (let t = Math.ceil(from / v.step) * v.step; t <= to; t += v.step) {
    svg.append(el('line', { x1: x(t), x2: x(t), y1: top, y2: base, class: 'tl-grid' }));
    const lbl = el('text', { x: x(t), y: H - 8, class: 'tl-tick' });
    lbl.textContent = deps.fmtTime(t).slice(0, v.step >= 60_000 ? 5 : 8);
    svg.append(lbl);
  }
  if (!buckets.size) {
    const e = el('text', { x: (LABEL_W + W) / 2, y: (top + base) / 2, class: 'tk-empty' });
    e.textContent = S.tokens.empty;
    svg.append(e);
  }
  const hb = tl.hover === null ? null : Math.floor(tl.hover / size) * size;
  for (const [b, m] of buckets) {
    const a = Math.max(x(b), LABEL_W);
    const z = Math.min(x(b + size), W - 8);
    if (z <= a) continue;
    const gap = z - a > 4 ? 1 : 0;
    const partial = b + size > now;
    let acc = 0;
    for (const r of lanes) {
      const n = (m[r] ?? 0) * perMin;
      if (!n) continue;
      svg.append(el('rect', { x: a + gap / 2, y: y(acc + n), width: z - a - gap, height: y(acc) - y(acc + n),
        style: `fill:${deps.color(r)}`, class: `tk-col${partial ? ' tk-partial' : ''}${b === hb ? ' tk-hot' : ''}` }));
      acc += n;
    }
  }
  if (tl.hover !== null && tl.hover >= from && tl.hover <= to) svg.append(el('line', { x1: x(tl.hover), x2: x(tl.hover), y1: top, y2: base, class: 'tl-cross' }));
  if (now >= from && now <= to) svg.append(el('line', { x1: x(now), x2: x(now), y1: top, y2: base, class: 'tl-nowline' }));
  // Tooltip of the column under the pointer: every role and the system, per minute.
  if (hb === null || hb + size < from || hb > to) {
    tip.hidden = true;
    return;
  }
  const m = buckets.get(hb) ?? {};
  const rows = lanes.filter((r) => m[r]).sort((p, q) => m[q] - m[p])
    .map((r) => `<span><i class="sw" style="background:${deps.color(r)}"></i>${deps.esc(deps.name(r))}<b>${deps.fmtTok(Math.round(m[r] * perMin))}</b></span>`);
  tip.innerHTML = `<div class="tok-tip-h">${deps.fmtTime(hb).slice(0, 8)}–${deps.fmtTime(Math.min(hb + size, now)).slice(0, 8)}`
    + `${hb + size > now ? ` · ${S.tokens.running}` : ''}</div>${rows.join('')}`
    + `<span class="tok-tip-total">${S.tokens.total}<b>${deps.fmtTok(Math.round(total(m)))}${S.tokens.perMin}</b></span>`;
  tip.hidden = false;
  const px = (x(tl.hover) / W) * svg.clientWidth;
  const right = px > svg.clientWidth / 2;
  tip.style.left = right ? '' : `${px + 14}px`;
  tip.style.right = right ? `${svg.clientWidth - px + 14}px` : '';
}

/** @param {number} span */
function niceStep(span) {
  for (const s of [10_000, 30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000, 30 * 60_000, 3600_000, 2 * 3600_000, 6 * 3600_000]) {
    if (span / s <= 10) return s;
  }
  return 12 * 3600_000;
}

// ---------- ticket view ----------

let ticketSel = '';

/**
 * @param {HTMLElement} root
 * @param {any} state
 * @param {{ now: number, fmtDur: (ms: number) => string, fmtTok: (n: number) => string, color: (r: string) => string,
 *   esc: (s: any) => string, rerender: () => void }} d
 */
export function renderTicketView(root, state, d) {
  const tickets = Object.keys(state.tickets).filter((t) => Object.keys(state.tickets[t].steps).length);
  const sel = /** @type {HTMLSelectElement} */ (root.querySelector('select'));
  if (!ticketSel || !tickets.includes(ticketSel)) ticketSel = state.current?.ticket && tickets.includes(state.current.ticket) ? state.current.ticket : tickets.at(-1) ?? '';
  const opts = tickets.map((t) => `<option ${t === ticketSel ? 'selected' : ''}>${d.esc(t)}</option>`).join('');
  if (sel.dataset.opts !== opts) {
    sel.innerHTML = opts;
    sel.dataset.opts = opts;
    sel.onchange = () => { ticketSel = sel.value; d.rerender(); };
  }
  const body = /** @type {HTMLElement} */ (root.querySelector('.tk-steps'));
  if (!ticketSel) {
    body.innerHTML = `<p class="empty">${d.esc(S.ticket.empty)}</p>`;
    return;
  }
  const steps = Object.entries(state.tickets[ticketSel].steps).filter(([, s]) => s.phases.length || Object.keys(s.files).length)
    .sort(([a], [b]) => a.localeCompare(b));
  body.innerHTML = steps.map(([name, s]) => stepRow(name, s, d)).join('') || `<p class="empty">${d.esc(S.ticket.empty)}</p>`;
}

/** @param {string} name @param {any} s @param {Parameters<typeof renderTicketView>[2]} d */
function stepRow(name, s, d) {
  const T = S.ticket;
  const ph = s.phases;
  const start = ph[0]?.ts;
  const doneAt = ph.at(-1)?.phase === 'done' ? ph.at(-1).ts : null;
  // Accepted without a "закоммичен" status: the step ends with its last activity, not at "now".
  const acceptedOpen = !doneAt && ph.at(-1)?.phase === 'accept';
  const end = doneAt ?? (acceptedOpen ? Math.max(s.lastTs, ph.at(-1).ts) : d.now);
  const total = start ? Math.max(end - start, 1) : 1;
  const segs = ph.map((/** @type {any} */ p, /** @type {number} */ i) => {
    const pend = i + 1 < ph.length ? ph[i + 1].ts : end;
    const dur = pend - p.ts;
    const label = `${T.phases[p.phase] ?? p.phase}${p.round ? ` ${p.round}` : ''}`;
    // done is a point in time: a thin closing mark, not a stretch of work
    const w = p.phase === 'done' ? 0 : (dur / total) * 100;
    return p.phase === 'done'
      ? `<span class="ph-done" title="${d.esc(label)}">✓</span>`
      : `<span class="ph" style="width:${w}%;background:${PHASE_COLORS[p.phase] ?? '#eee'}" title="${d.esc(`${label} · ${d.fmtDur(dur)}`)}">`
        + `<b>${d.esc(label)}</b><small>${d.fmtDur(dur)}</small></span>`;
  }).join('');
  const fileRounds = Math.max(s.reportRound, s.reviewRound);
  const rounds = s.reviewHandoffs === fileRounds || !fileRounds
    ? `${s.reviewHandoffs || fileRounds}`
    : `${T.byFiles} ${s.reportRound}/${s.reviewRound} · ${T.byHandoffs} ${s.reviewHandoffs}`;
  const fnd = (/** @type {any} */ f) => f
    ? Object.entries(f).filter(([, n]) => n).map(([k, n]) => `${T.findings[k] ?? k} ${n}`).join(', ') || T.noFindings
    : '';
  const verdicts = Object.entries(s.rounds).sort(([a], [b]) => Number(a) - Number(b))
    .map(([r, v]) => `<li><b>${T.round} ${d.esc(r)}:</b> <span class="pill long ${v.verdict?.startsWith('можно') ? 'ok' : 'bad'}" title="${d.esc(v.verdict ?? '')}"><span>${d.esc((v.verdict ?? '—').split(':')[0].trim())}</span></span> ${d.esc(fnd(v.findings))}</li>`).join('');
  const roles = Object.entries(s.roles).map(([r, v]) =>
    `<tr><td><i class="sw" style="background:${d.color(r)}"></i>${d.esc(r)}</td><td>${d.fmtTok(Math.round(v.weighted))}</td><td>${d.fmtDur(v.ms)}</td></tr>`).join('');
  return `<div class="step">
    <div class="step-head"><h3>${d.esc(name)}</h3>
      ${s.status ? `<span class="pill long" title="${d.esc(s.status)}"><span>${d.esc(T.status)}: ${d.esc(s.status)}</span></span>` : ''}
      <span class="step-total">${start ? `${T.total} ${d.fmtDur(end - start)}${doneAt ? '' : acceptedOpen ? ` · ${T.noCommit}` : ` · ${T.ongoing}`}` : ''}</span></div>
    <div class="phase-bar">${segs || `<span class="empty">${d.esc(T.noPhases)}</span>`}</div>
    <div class="step-facts">
      <div><small>${d.esc(T.rounds)}</small><b>${d.esc(rounds)}</b></div>
      <div><small>${d.esc(T.specCheck)}</small><b>${s.specCheck ? T.yes : T.no}</b>${s.specCheckFindings ? `<em>${d.esc(fnd(s.specCheckFindings))}</em>` : ''}</div>
      <div class="grow"><small>${d.esc(T.verdicts)}</small>${verdicts ? `<ul>${verdicts}</ul>` : `<b>—</b>`}</div>
      <table class="step-roles"><thead><tr><th>${d.esc(T.role)}</th><th>${d.esc(T.tokens)}</th><th>${d.esc(T.time)}</th></tr></thead><tbody>${roles}</tbody></table>
    </div>
  </div>`;
}
