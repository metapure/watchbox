---
id: WB-002
aliases:
  - WB-002
title: Role shown idle while its background subagent works
type: bug
status: in-progress
domain: WB
assignee: ''
sprint: ''
parent: ''
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/in-progress
  - type/bug
created: '2026-12-12'
updated: '2026-12-12'
---

## Goal

A session whose main agent ended its turn while a subagent it started is still running ("Waiting for 1 background
agent to finish") is shown as busy, not idle: on the graph node (the chip, for a session without a role) and on the timeline, until the
subagent stops. Today it looks idle and the timeline has no bar for that stretch.

## Constraints

- SPEC 6.1 defines `working` as "between `turn_start` and `turn_end`"; the code follows it. SPEC changes first.
- The reducer (`src/state.js`) is shared with the browser and depends only on events: replay of `events.jsonl`
  must give the same state. No Node imports, no wall clock inside `reduce`.
- No new hook, no new persisted field with content (SPEC 8). Existing `subagent_start` / `subagent_stop` and the
  `sub.id` on subagent events are enough.
- Pool mode (SPEC 2.7) already treats a pool run as the role's turn: not touched.
- Zero dependencies, UI text in `public/strings.js`, `npm test` before every report, demo looked at in a browser.

## Evidence

Live log `~/.watchbox/projects/watchbox/events.jsonl`, reviewer session, 2026-12-12: `turn_start` 22:42:43,
`subagent_start` `general-purpose` 22:42:50, `turn_end` 22:43:13, `subagent_stop` 22:45:38, `turn_start`
(origin `task`) 22:45:39. Between 22:43:13 and 22:45:38 the reviewer is drawn idle.

Measured on the same log (2026-12-13), non-pool subagents: 3 starts, all three outlived their turn, all three got a
stop; 47 of 50 stops have no start (harmless: a stop for an unknown id is a no-op). While the parent waits, the subagent's
own `tool_start` / `tool_end` / `tokens` keep arriving with `sub.id`; the longest pause between its events was 47 s. Its `tokens` arrive only after the stop (23 of 23).

## Steps

| # | Step | One line | QA | State |
|---|---|---|---|---|
| 01 | `01-spec-bg-subagent` | SPEC 6.1, new 6.1.1, 6.2, 6.3, 9 (M6), 10 q8: the "waiting for a subagent" state and its acceptance criteria. Docs only. | no | committed ee1b8dd |
| 02 | `02-reducer` | `src/state.js`: turn end with running subagents keeps the role busy; ends on last stop, session end or silence. Tests. Spec check: yes (state machine). | no | committed bd0fdc7 |
| 03 | `03-ui-demo` | Node, chip and timeline show the wait; demo gets a background subagent that outlives its turn; demo test. Spec check: yes (wait tracker). | yes | accepted |

## Decisions

- 2026-12-13: the wait has its own look, status `subwait` ("ждёт сабагента", ring on, lighter timeline bar), and is
  not a turn. Why: it must not inflate turn count, durations or step time. Approved by the human.
- 2026-12-13: a lost `subagent_stop` expires after 10 min of the subagent's silence; `session_end` clears at once;
  the next `turn_start` does not. Why: two background subagents can overlap a new turn. Approved by the human.
- 2026-12-13: the silence rule is evaluated at read time, not in `reduce`: pure helpers in `src/state.js` take
  `now` (`agentStatus`, `aliveSubs`), called by the UI and by any server code that reports a status. The stored
  state stays a function of events only, so replay is deterministic. Asked for by the human.
- 2026-12-13: no `subwait` for a role that runs in the pool, even with a nested subagent outliving its pool run.
  Why: a pool role has no `turn_end`; pool mode stays untouched. The silence rule still trims `Agent: <type>`
  lines for every role.
- 2026-12-13: the agent card gets no status. Why: it shows none today; the bug is the node, the chip and the
  timeline. A status line on cards would be a new feature.
- 2026-12-13: `reduce` drops silent subagents only on the role's `turn_start`. A pool role has none; its stale
  nested entries stay stored and are hidden by `aliveSubs`. Why: SPEC 6.1.1 as committed; no second cleanup path.
- 2026-12-13: the start of the wait is stored by `reduce` (`subWaitTs`), set when the role enters the wait and
  fixed until it ends; SPEC 6.1.1 start rule rewritten in step 02. Why: the derived start jumped forward when an
  earlier subagent stopped, with no lost hook needed. Chosen by the human.

- 2026-12-13: timeline wait bars come from a tracker in `src/state.js` that runs `reduce` on a private, stripped
  state and watches `subWaitTs`. Why: one copy of the 6.1.1 rules; the server serves only `src/state.js` to the
  browser; testable in Node.
- 2026-12-13: the wait bar has a pale fill (.25) and an outline as strong as a turn bar's; the legend swatch is
  stronger (50 %) than the bar. Why: QA found the first look too weak. Chosen by the human.

## To continue

- Step 02: the wait is not a turn. `turns.count`, `totalMs`, `lastMs` and step time (`addToStep`) do not change.
  Foreground subagents (stop before `turn_end`) must give the same state as today apart from the new `turnEndTs`.
- Step 02: `reduce` stores `subs[]` as `{ id, type, startTs, lastTs }` and `turnEndTs`; stored `status` after `turn_end` stays `idle`. The
  effective status comes from `agentStatus(agent, now)`. The server has no status reader today: add no call site
  there without one.
- Step 03: `public/timeline.js` keeps its own spans, outside the shared state; it needs the same rule, so the rule
  should live in one exported helper of `src/state.js`.
- Step 03: the start of a wait is the stored `subWaitTs`; `public/timeline.js` builds its own spans from events
  and must apply the same rule (SPEC 6.1.1, "Отрезок ожидания") for finished waits.
- Step 03: `agentStatus` can be `subwait` while `subWaitStart` is null (a role leaves the pool with a nested
  subagent alive). The timer and the bar must accept null.
- Known and left as is (SPEC 6.1.1 as written, bounded by the silence rule or rare): `session_end` clears the
  subagents of the whole role, not of one session; `session_start` keeps them; a subagent silent for over 10 min
  across a `turn_start` is not waited for again; a `subagent_stop` arriving before its start is ignored; a
  `turn_end` with no `turn_start` before it moves the start of a running wait; a session that gets its role during
  a wait leaves its subagent under the old `other:<id>` until the silence limit.
- Step 03: `renderOthers` in `public/app.js` runs only on an event; chips need a timer tick, or a chip never
  leaves `subwait` after 10 min of silence. Nodes and the timeline already tick.
- Step 03: the end of a finished wait is not in the state, and `public/timeline.js` cannot be imported in Node.
  M6 wants wait intervals under `node --test`: put that logic in a DOM-free module, as `public/tlview.js` is.
- Step 03: `subWaitStart` returns the start even when `now` equals it; the drawing skips the empty interval.
- Step 03, to triage: a `skill` event of a plain subagent sets the role's own `skill` (`reduce` has no `ev.sub`
  check there). During a wait the node would show `Skill: <name>` as the role's. Older than this task; read from
  the code, not reproduced.
- Leftover, older than this task: a `needs_input` raised during a wait stays stored after `subagent_stop` until
  the next resolving event; if that `turn_start` hook is lost the role asks for input with no time limit.
- Leftover for WB-001 step 06 (minimap): the wait is not drawn on the minimap; SPEC 6.3.1 was not changed.
- `.claude/notes/WB-002/WB-002.md` is the pre-koji task note; its content is in this ticket now.

## Outcome
