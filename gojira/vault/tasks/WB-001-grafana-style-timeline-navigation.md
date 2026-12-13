---
id: WB-001
aliases:
  - WB-001
title: Grafana-style timeline navigation
type: story
status: backlog
domain: WB
assignee: ''
sprint: ''
parent: ''
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/backlog
  - type/story
created: '2026-12-12'
updated: '2026-12-12'
---

## Goal

The timeline (SPEC 6.3) gets free navigation instead of four fixed scales:

- wheel-zoom around the cursor;
- drag to select a range and zoom into it;
- double-click to zoom out;
- an absolute from/to picker with quick ranges;
- a minimap strip of the whole run with a draggable window;
- the range kept in the URL (share, reload);
- keyboard arrows and +/-.

The token chart shares the axis and follows.

## Constraints

- CLAUDE.md: zero dependencies, no build, no CDN, plain JS + JSDoc + `// @ts-check`; UI text in `public/strings.js`;
  surgical changes; `node --test` before every report; look at `serve --demo --speed 20` in a browser.
- SPEC.md is the source of truth and today says "Масштаб: 5м / 30м / 2ч / всё" (6.3) and bucket sizes per scale.
  The task is outside M1-M4, so SPEC has to change first (step 01).
- Privacy: the URL carries only timestamps / relative ranges. No server writes, no new endpoints.
- The view math goes into a DOM-free module so `node --test` can cover it.

## Steps

| # | Step | One line | QA | State |
|---|---|---|---|---|
| 01 | `01-spec-m5` | SPEC 6.3.1 navigation contract and M5 acceptance criteria. Docs only. | no | committed 355d2f1 |
| 02 | `02-view-model` | DOM-free `public/tlview.js` window model with tests; `timeline.js` moved onto it. | no | committed a53362e |
| 03 | `03-zoom-gestures` | Wheel zoom at the cursor, drag selects a range, double click zooms out, on both SVGs. | yes | committed d562af4 |
| 04 | `04-keyboard` | Focusable timeline; arrows pan, +/- zoom, Home = all, End = now. | yes | committed 05ac21f |
| 05 | `05-range-picker` | Picker in `.tl-bar`: quick windows and absolute from/to. | yes | committed 99d3594 |
| 06 | `06-minimap` | Strip of the whole run: activity per role, a frame to drag and resize, click to jump. | yes | planned |
| 07 | `07-url-range` | `?from=&to=` in the URL, restored on load; README line. Spec check: yes (public URL format). | yes | planned |

Deferred by the human on 2026-12-13 after step 05, in favour of the koji work (WB-E001). Base commit for step 06:
`99d3594`. Nothing is in flight: no open spec, no uncommitted code.

## Decisions

- View math in its own DOM-free file, tested with `node --test`; rendering stays in `timeline.js`.
- Token bucket by span: smallest of 1 s, 2 s, 10 s, 30 s, 1, 2, 5, 10, 15, 30 min, 1, 2, 6 h with at most 60
  columns. Gives today's 10 s for 5 min, 30 s for 30 min, 2 min for 2 h ("all" goes from ~90 to 60 columns).
- Human, 2026-12-12: baseline commit `0979bd5` made by the orchestrator on the human's word (`.DS_Store` and
  `.claude/` left untracked). No branch was named: work stays on `main`, nothing is pushed.
- Human, 2026-12-12: gestures A (Grafana): drag = select range, wheel = zoom at cursor, Shift+wheel or horizontal
  wheel = pan; arrows and the minimap also pan.
- Human, 2026-12-12: SPEC changes first (step 01: 6.3.1 + M5); commit subjects `feat(m5): ...`, one per step.
- Limits: span 10 s to 7 days; right edge never past "now"; right edge on "now" makes the window live.
- The four scale buttons stay (M4 criterion); the picker is an extra button next to them.
- URL: `?from=now-30m&to=now`, `?from=start&to=now`, or epoch ms; default window writes no params.
- Human, 2026-12-12: a third fix round was allowed once (step 03, one item). The limit of two stays the rule.
- 2026-12-13: deferred after step 05; steps 06-07 wait for the human's word.

## To continue

Each UI step goes spec -> implementer -> reviewer -> QA -> accept -> commit; commit subjects `feat(m5): ...`, one per
step. The human may want a hand check before a commit: ask. The contract is committed: `SPEC.md` 6.3.1 and M5.

Lessons from steps 02-05 that apply to the remaining steps:

- Window math only in `public/tlview.js` (pure, tested in `test/tlview.test.js`); `timeline.js` wires and draws.
- The SVGs are redrawn with `replaceChildren()` on every pointer move and once a second: never rely on `click` /
  `dblclick` or on the pressed child element; use pointer capture on the SVG and coordinates.
- Pointer -> plot through `getScreenCTM()` (`plotAt` / `tsAt` in `initTimeline`), not the bounding rect.
- A live window slides under a held pointer: keep gesture state in time, and require real pointer travel (5 px)
  before treating a release as an action. "Right edge of a live window" means "now" at release.
- The demo clock is fractional and runs ahead of `Date.now()`; always take "now" from `deps.getNow()`.

### Step 06 `06-minimap` (QA: yes; spec check: no)

- New SVG directly under `svg#timeline` (above `#tl-legend`), same left offset `LABEL_W` with the label «весь
  прогон». X axis: the whole run, first event (or now - 10 s) to now. One thin row per lane, turns as rects in the
  role colour, no tools, no handoffs.
- Frame = current window clipped to the run, drawn at least 8 px wide.
- Pointer (capture on the SVG, coordinates only): inside the frame = drag to pan (`panBy` by the time delta from
  the press, computed against the window at press time); within 5 px of a frame edge = resize that edge, the other
  edge stays (needs a new pure `tlview.js` function with tests: `fit` alone widens around the centre); outside the
  frame = window of the same width centred on the click. When the frame is under 16 px wide the whole frame moves
  and the edge zones sit outside it. Cursor: `ew-resize` on edges, `grab` inside.
- Follows every window change from the other controls; «всё» = frame over the whole strip.
- Files: `index.html`, `timeline.js`, `tlview.js`, `strings.js`, `style.css`, tests.

### Step 07 `07-url-range` (QA: yes; spec check: YES, public URL format)

- Pure functions in `tlview.js` with tests: serialise a `View` to `from` / `to` (default view -> nothing; live
  width -> `now-<n><s|m|h>` with the largest unit that divides evenly, `now`; «всё» -> `start`, `now`; fixed ->
  epoch ms); parse the two params; turn the parsed form into a `View` against a clock by SPEC 6.3.1 (fixed `to`
  after now is cut; garbage, one param only, `from >= to`, width outside the limits, wholly before the first
  event -> default view).
- Read `location.search` at init but apply it only after the history is loaded (`loadHistory()` in
  `public/app.js`): before that the demo clock and the first event are unknown and a fixed window would be cut or
  rejected. Needs one exported hook from `timeline.js` called by `app.js`. Do not write the URL before that
  moment, or the default view overwrites the incoming params.
- Write with `history.replaceState`, at most once per 300 ms, only when the serialised string changed; keep other
  query params and the hash. A live window does not rewrite the URL every second (its string is constant).
- README: one short paragraph on the URL format.
- QA: reload keeps the window; the URL opened in a new tab gives the same window; bad params give the default.

Carried over from WB-002 (2026-12-13): the `subwait` state (SPEC 6.1.1, a role waiting for a background subagent) is
drawn on the timeline but not planned for the minimap, and SPEC 6.3.1 does not mention it. Decide in the step 06
spec whether the minimap shows the wait.

### After step 07

- Report to the human against each M5 criterion in `SPEC.md` section 9 (done / not done / how checked).
- `CLAUDE.md` and SPEC section 11 still say "M1-M4".

Known leftovers, accepted: day ticks after the autumn clock change stand at 23:00 and repeat a date; grids of the
two charts differ by 2-3 px at the sides (SVG scaling); `Home` during a held drag scrolls the page; picker label
rounds at .5 s and shows «последние 168ч 00м»; exact 7 d before a fractional fixed «по» is rejected as out of range.

## Outcome

Not finished: 5 of 7 steps committed.

Step specs, reports, reviews and the full log (local, not committed): `.claude/notes/WB-001/`.
