// @ts-check
// Timeline window math (SPEC 6.3, 6.3.1). No DOM, no imports, the clock is passed in: `node --test` covers it.

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const MIN_SPAN = 10_000;
export const MAX_SPAN = 7 * 86_400_000;

/** @typedef {{ live: true, span: number | 'all' } | { live: false, from: number, to: number }} View */
/** @typedef {{ now: number, first: number }} Clock  first: ts of the first event, 0 when there is none */

export const DEFAULT_VIEW = /** @type {View} */ ({ live: true, span: 30 * 60_000 });

/** @param {View} view @param {Clock} clock @returns {{ from: number, to: number }} */
export function resolve(view, { now, first }) {
  if (view.live === false) return { from: view.from, to: view.to };
  if (view.span !== 'all') return { from: now - view.span, to: now };
  return { from: first ? Math.min(first, now - MIN_SPAN) : now - 60_000, to: now };
}

/** The only place with the limits of 6.3.1: a window past a limit is adjusted, not refused.
 * @param {number} from @param {number} to @param {Clock} clock @returns {View} */
export function fit(from, to, { now, first }) {
  const width = Math.min(Math.max(to - from, MIN_SPAN), MAX_SPAN);
  if (width !== to - from) {
    const mid = (from + to) / 2;
    from = mid - width / 2;
    to = mid + width / 2;
  }
  const edge = to > now ? now : first && to < first + 1000 ? first + 1000 : to;
  from += edge - to;
  to = edge;
  // Before rounding: the demo clock is fractional, a rounded edge could miss "now" and freeze the window.
  if (to >= now) return { live: true, span: Math.round(to - from) };
  return { live: false, from: Math.round(from), to: Math.round(to) };
}

/** @param {View} view @param {Clock} clock @param {number} ts stays in place @param {number} factor > 1 is wider
 * @returns {View} */
export function zoomAt(view, clock, ts, factor) {
  if (view.live && view.span === 'all' && factor >= 1) return view;
  const { from, to } = resolve(view, clock);
  const span = to - from;
  const next = Math.min(Math.max(span * factor, MIN_SPAN), MAX_SPAN);
  if (next === span) return view;
  const from2 = ts - (ts - from) * (next / span);
  return fit(from2, from2 + next, clock);
}

/** Zoom factor of one wheel event; a fast flick changes the width at most twice. @param {number} deltaY px, down is wider */
export function wheelFactor(deltaY) {
  return Math.min(Math.max(1.25 ** (deltaY / 100), 0.5), 2);
}

/** @param {View} view @param {Clock} clock @param {number} dt ms, positive is later @returns {View} */
export function panBy(view, clock, dt) {
  if (view.live && dt >= 0) return view;
  const { from, to } = resolve(view, clock);
  // "All" of a long run: keep the right edge, fit() would narrow around the centre and jump days back.
  return fit(Math.max(from, to - MAX_SPAN) + dt, to + dt, clock);
}

/** @param {Clock} clock @param {number} a @param {number} b @returns {View} */
export function select(clock, a, b) {
  const hi = Math.max(a, b);
  // Too wide: keep the right edge, so that a selection up to "now" stays live instead of narrowing around its centre.
  return fit(Math.max(Math.min(a, b), hi - MAX_SPAN), hi, clock);
}

/** A typed range (SPEC 6.3.1): unlike a gesture, one past the limits is an error, not adjusted. Only a right edge in the
 * future is cut to now.
 * @param {number} from @param {number} to ms, NaN when not typed @param {Clock} clock
 * @returns {{ view: View, error?: undefined } | { view?: undefined, error: 'empty' | 'order' | 'span' | 'before' }} */
export function pickRange(from, to, clock) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return { error: 'empty' };
  to = Math.min(to, clock.now);
  if (from >= to) return { error: 'order' };
  if (to - from < MIN_SPAN || to - from > MAX_SPAN) return { error: 'span' };
  if (clock.first && to < clock.first + 1000) return { error: 'before' };
  return { view: fit(from, to, clock) };
}

/** @param {View} view @param {Clock} clock @returns {View} */
export function goLive(view, clock) {
  if (view.live) return view;
  const { from, to } = resolve(view, clock);
  return { live: true, span: to - from };
}

const BUCKETS = [SEC, 2 * SEC, 10 * SEC, 30 * SEC, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 6 * HOUR];

/** Token chart column, at most 60 in the window. @param {number} span */
export function bucketOf(span) {
  return BUCKETS.find((b) => span / b <= 60) ?? 6 * HOUR;
}

const STEPS = [SEC, 2 * SEC, 5 * SEC, 10 * SEC, 30 * SEC, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN,
  HOUR, 2 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY];

/** Time grid step, at most 10 in the window. @param {number} span */
export function niceStep(span) {
  return STEPS.find((s) => span / s <= 10) ?? 30 * DAY;
}
