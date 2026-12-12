// @ts-check
// Timeline window math (SPEC 6.3.1).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bucketOf, DEFAULT_VIEW, fit, goLive, MAX_SPAN, MIN_SPAN, niceStep, panBy, pickRange, resolve, select, wheelFactor, zoomAt,
} from '../public/tlview.js';

/** @typedef {import('../public/tlview.js').View} View */

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const now = 1_800_000_000_000;
const first = now - 2 * HOUR;
const clock = { now, first };
/** @param {number | 'all'} span @returns {View} */
const live = (span) => ({ live: true, span });
/** @param {number} from @param {number} to @returns {View} */
const fixed = (from, to) => ({ live: false, from, to });

test('resolve: live, all and fixed windows', () => {
  assert.deepEqual(resolve(live(30 * MIN), clock), { from: now - 30 * MIN, to: now });
  assert.deepEqual(resolve(live('all'), clock), { from: first, to: now });
  assert.deepEqual(resolve(live('all'), { now, first: now - 3000 }), { from: now - 10_000, to: now });
  assert.deepEqual(resolve(live('all'), { now, first: 0 }), { from: now - 60_000, to: now });
  assert.deepEqual(resolve(fixed(now - HOUR, now - MIN), clock), { from: now - HOUR, to: now - MIN });
});

test('zoomAt in: the moment under the cursor stays in place', () => {
  assert.deepEqual(zoomAt(fixed(now - 90 * MIN, now - 60 * MIN), clock, now - 80 * MIN, 0.5), fixed(now - 85 * MIN, now - 70 * MIN));
});

test('zoomAt out on a live window keeps it live and wider', () => {
  assert.deepEqual(zoomAt(live(30 * MIN), clock, now - 15 * MIN, 2), live(60 * MIN));
});

test('zoomAt stops at the width limits', () => {
  assert.deepEqual(zoomAt(live(15 * SEC), clock, now, 0.5), live(MIN_SPAN));
  assert.deepEqual(zoomAt(fixed(now - 8 * DAY, now - 3 * DAY), { now, first: now - 20 * DAY }, now - 5.5 * DAY, 2),
    fixed(now - 9 * DAY, now - 2 * DAY));
});

test('zoomAt on "all": wider does nothing, narrower makes a fixed window', () => {
  const all = live('all');
  assert.equal(zoomAt(all, clock, now - HOUR, 2), all);
  assert.deepEqual(zoomAt(all, clock, now - HOUR, 0.5), fixed(now - 90 * MIN, now - 30 * MIN));
});

test('panBy: back freezes the window, forward to the edge makes it live again', () => {
  const back = panBy(live(30 * MIN), clock, -10 * MIN);
  assert.deepEqual(back, fixed(now - 40 * MIN, now - 10 * MIN));
  const again = panBy(back, clock, 10 * MIN);
  assert.deepEqual(again, live(30 * MIN));
  assert.equal(panBy(again, clock, HOUR), again);
  const all = live('all');
  assert.equal(panBy(all, clock, MIN), all);
});

test('panBy stops at the first event', () => {
  assert.deepEqual(panBy(live(30 * MIN), clock, -10 * HOUR), fixed(first + 1000 - 30 * MIN, first + 1000));
});

test('select: any direction, short ranges widen, the right edge is capped by now', () => {
  const [a, b] = [now - 50 * MIN, now - 20 * MIN];
  assert.deepEqual(select(clock, a, b), fixed(a, b));
  assert.deepEqual(select(clock, b, a), select(clock, a, b));
  assert.deepEqual(select(clock, a, a + 3000), fixed(a - 3500, a + 6500));
  assert.deepEqual(select(clock, now - 10 * MIN, now + 5 * MIN), live(15 * MIN));
});

test('select wider than 7 days keeps the right edge', () => {
  assert.deepEqual(select({ now, first: now - 30 * DAY }, now - 14 * DAY, now), live(MAX_SPAN));
});

test('pickRange: a typed range is checked, not adjusted', () => {
  assert.deepEqual(pickRange(NaN, now, clock), { error: 'empty' });
  assert.deepEqual(pickRange(now - HOUR, NaN, clock), { error: 'empty' });
  assert.deepEqual(pickRange(now - 30 * MIN, now - 30 * MIN, clock), { error: 'order' });
  assert.deepEqual(pickRange(now - 30 * MIN, now - HOUR, clock), { error: 'order' });
  assert.deepEqual(pickRange(now - HOUR, now - HOUR + 5 * SEC, clock), { error: 'span' });
  assert.deepEqual(pickRange(now - 9 * DAY, now - DAY, { now, first: now - 20 * DAY }), { error: 'span' });
  assert.deepEqual(pickRange(first - 2 * HOUR, first - HOUR, clock), { error: 'before' });
  assert.deepEqual(pickRange(now - HOUR, now - 30 * MIN, clock), { view: fixed(now - HOUR, now - 30 * MIN) });
});

test('pickRange: an end in the future is cut to now', () => {
  assert.deepEqual(pickRange(now - HOUR, now + HOUR, clock), { view: live(HOUR) });
  assert.deepEqual(pickRange(now + HOUR, now + 2 * HOUR, clock), { error: 'order' });
});

test('goLive keeps the width', () => {
  assert.deepEqual(goLive(fixed(now - 50 * MIN, now - 30 * MIN), clock), live(20 * MIN));
  const v = live(5 * MIN);
  assert.equal(goLive(v, clock), v);
});

test('wheelFactor: 1.25 per 100 px, at most twice per event', () => {
  assert.deepEqual([0, 100, -100, 10_000, -10_000].map(wheelFactor), [1, 1.25, 0.8, 2, 0.5]);
});

test('bucketOf: at most 60 columns', () => {
  assert.deepEqual([5 * MIN, 30 * MIN, 2 * HOUR, 10 * SEC, 7 * DAY, 30 * DAY].map(bucketOf),
    [10 * SEC, 30 * SEC, 2 * MIN, SEC, 6 * HOUR, 6 * HOUR]);
});

test('niceStep: at most 10 grid steps', () => {
  assert.deepEqual([10 * SEC, 30 * MIN, 2 * HOUR, 10 * DAY, 400 * DAY].map(niceStep),
    [SEC, 5 * MIN, 15 * MIN, DAY, 30 * DAY]);
});

test('panBy from "all" on a run longer than 7 days keeps the right edge', () => {
  assert.deepEqual(panBy(live('all'), { now, first: now - 15 * DAY }, -1000), fixed(now - MAX_SPAN - 1000, now - 1000));
});

test('a fractional clock still ends up live', () => {
  const c = { now: now + 0.25, first };
  assert.deepEqual(zoomAt(live(30 * MIN), c, c.now - 15 * MIN, 2), live(60 * MIN));
  assert.deepEqual(panBy(panBy(live(30 * MIN), c, -10 * MIN), c, 11 * MIN), live(30 * MIN));
});

test('views and clocks are never mutated', () => {
  const c = Object.freeze({ now, first });
  const v = Object.freeze(fixed(now - 40 * MIN, now - 10 * MIN));
  // Modules are strict: a write to a frozen object throws.
  resolve(v, c);
  fit(now - HOUR, now + MIN, c);
  zoomAt(v, c, now - 20 * MIN, 2);
  panBy(v, c, -MIN);
  select(c, now - HOUR, now);
  goLive(v, c);
  zoomAt(Object.freeze({ ...DEFAULT_VIEW }), c, now, 0.5);
});
