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
stop; 46 stops have no start (harmless: a stop for an unknown id is a no-op). While the parent waits, the subagent's
own `tool_start` / `tool_end` / `tokens` keep arriving with `sub.id`; the longest silence was 34 s.

## Steps

| # | Step | One line | QA | State |
|---|---|---|---|---|
| 01 | `01-spec-bg-subagent` | SPEC 6.1, new 6.1.1, 6.2, 6.3, 9 (M6), 10 q8: the "waiting for a subagent" state and its acceptance criteria. Docs only. | no | accepted |
| 02 | `02-reducer` | `src/state.js`: turn end with running subagents keeps the role busy; ends on last stop, session end or silence. Tests. Spec check: yes (state machine). | no | planned |
| 03 | `03-ui-demo` | Node, chip and timeline show the wait; demo gets a background subagent that outlives its turn; demo test. | yes | planned |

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

## To continue

- Step 02: the wait is not a turn. `turns.count`, `totalMs`, `lastMs` and step time (`addToStep`) do not change.
  Foreground subagents (stop before `turn_end`) must give the same state as today apart from the new `turnEndTs`.
- Step 02: `reduce` stores `subs[]` as `{ id, type, startTs, lastTs }` and `turnEndTs`; stored `status` after `turn_end` stays `idle`. The
  effective status comes from `agentStatus(agent, now)`. The server has no status reader today: add no call site
  there without one.
- Step 03: `public/timeline.js` keeps its own spans, outside the shared state; it needs the same rule, so the rule
  should live in one exported helper of `src/state.js`.
- Step 03: known edge, left as is: with no open turn and two overlapping subagents the start of the wait moves
  forward when the earlier one stops (SPEC 6.1.1 start rule). Needs a lost hook; do not special-case it.
- Step 03: `renderOthers` in `public/app.js` runs only on an event; chips need a timer tick, or a chip never
  leaves `subwait` after 10 min of silence. Nodes and the timeline already tick.
- Step 02: `reduce` cleanup of silent subagents runs on `turn_start`; a pool role has none, so decide there
  whether a pool `subagent_start` cleans too.
- Leftover for WB-001 step 06 (minimap): the wait is not drawn on the minimap; SPEC 6.3.1 was not changed.
- `.claude/notes/WB-002/WB-002.md` is the pre-koji task note; its content is in this ticket now.

## Outcome
