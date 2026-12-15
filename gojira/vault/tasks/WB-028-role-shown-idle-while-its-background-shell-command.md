---
id: WB-028
aliases:
  - WB-028
title: Role shown idle while its background shell command runs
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
created: '2026-12-15'
updated: '2026-12-15'
---

## Goal

A role whose turn ended while a shell command it started is still running in the background ("1 shell still
running") is shown as waiting for that command, not idle: on the graph node (the chip, for a session without a
role) and on the timeline, until the command ends. Today it looks idle and the timeline has no bar for that stretch.

## Constraints

- Same family as WB-002 / SPEC 6.1.1 (wait for a background subagent). SPEC changes first; the wait is not a turn.
- A background shell has no start/stop hook and emits no events while it runs: the 6.1.1 silence rule cannot be
  reused as is.
- SPEC 8: `background_tasks[].command` and `.description`, `tool_response` and Bash command text are never
  persisted. Only a task id, its type and a count may leave the normalizer.
- The reducer (`src/state.js`) is shared with the browser, depends only on events, no wall clock inside `reduce`;
  replay of `events.jsonl` gives the same state.
- Zero dependencies, UI text in `public/strings.js`, `npm test` before every report, demo looked at in a browser.

## Evidence

- Live log `~/.watchbox/projects/magicboys-ledger/events.jsonl`, implementer, 2026-12-15: `turn_start` 20:09:08,
  last `tool_end` Bash 20:11:30, `turn_end` 20:11:31; the terminal shows "1 shell still running". Drawn idle.
- Transcripts of that project (structure only; checked by a worker, spot-checked by the orchestrator on 6 files):
  the Bash result of a backgrounded command carries `toolUseResult.backgroundTaskId` (`b` + 8 chars); the end
  arrives as a `<task-notification>` prompt with `<task-id>` equal to it, `<tool-use-id>`, `<status>`
  (`completed` / `failed`). Subagent notifications use a 17-char `a…` id.
- Worker only, not re-checked: 11 of 53 background shells were not asked for with `run_in_background` (moved to
  the background on timeout); about 8 of 53 shells have no notification found; a notification that lands mid-turn
  is an attachment, not a prompt; `TaskStop` (`task_id`) stops a shell.
- Live capture, 2026-12-15, Claude Code 2.1.348, `claude -p` stream-json in a sandbox with `--debug-raw`
  (`.claude/notes/WB-028/steps/01-evidence-spec/report.md`): every `Stop` carries `background_tasks[]`
  (`id, type, status, description, command`), also when empty; `shell` for background Bash, `monitor` for Monitor;
  only `status: running` seen; an ended or `TaskStop`-ped task is gone from the next `Stop`; no notification after
  `TaskStop`. Not observed: an interactive session, `StopFailure`, a task ending mid-turn, two tasks at once.

## Steps

| # | Step | One line | QA | State |
|---|---|---|---|---|
| 01 | `01-evidence-spec` | Capture a live `Stop` payload (`--debug-raw`) to confirm `background_tasks`; then SPEC 4, new 6.1.2, 6.3, 8, 9 (M8). Docs only. | no | committed 220851e |
| 02 | `02-normalize-reducer` | Normalizer whitelists id and type of background shells; reducer keeps the list and the wait; read-time status. Tests incl. privacy marker. Spec check: yes. | no | committed 8896ff0 |
| 03 | `03-ui-demo` | Node, chip, timeline bar and legend show the wait; demo gets a background shell that outlives its turn. | yes | accepted |

## Decisions

- 2026-12-15: background tasks of type `shell` and `monitor` both count; a background subagent stays on SPEC
  6.1.1. Chosen by the human.
- 2026-12-15: the wait has its own status, "ждёт команду", with the ring and the pale timeline bar of `subwait`;
  under the node `Bash: фон ×N`. It is not a turn. Approved by the human.
- 2026-12-15: no time limit on the wait. It ends when a later `turn_end` no longer lists the task or on
  `session_end`; a dev server keeps the role in "ждёт команду" for hours. Why: a background shell emits no
  events, so there is no silence to measure, and the state is true. Approved by the human.
- 2026-12-15: source is `Stop.background_tasks` (plan A), confirmed on a live payload; plan B dropped.
- 2026-12-16: a turn that ends with a background command notifies by `turnEnd` as before, but quietly (no
  sound), text "закончил ход, ждёт команду"; a failed turn stays loud; a role in the wait does not make another
  role's alert quiet. Why: the report of the command wakes the session, the flow does not need the human; full
  silence would hide a question asked next to a dev server. Chosen by the human.

## To continue

- Design (SPEC 6.1.2 once step 01 is committed): `turn_end` carries `bg`, counts by type
  (`{ shell?, monitor? }`), from `Stop.background_tasks`; the reducer keeps `bg` and `bgWaitTs`, rewritten on every
  `turn_end`, cleared on `turn_start` without `continued` and on `session_end`; `agentStatus` returns `bgwait`
  after `subwait`. No ids are stored. One legend swatch for both waits.
- Step 02 outline: `src/normalize.js` (`Stop` / `StopFailure`), `src/state.js` (`newAgent`, `reduce`,
  `agentStatus`, a start helper, the wait tracker must pass `bg` through and yield bg spans), tests with the
  privacy marker. Step 03: `public/app.js`, `public/timeline.js`, `public/strings.js`, `public/style.css`,
  `src/demo.js`, README if it lists statuses.
- Step 01 has two parts in one spec: A, the capture (the implementer stops and reports shapes); B, the SPEC text,
  which the orchestrator adds to `spec.md` once A confirms plan A or B.
- Step 02 also touches `src/alerts.js` (`reasonOf` / loudness: `ev.bg` on `turn_end` makes the alert quiet) and
  the alert text in `public/strings.js`.
- Known leftover (step 02 spec check): a role that ended a turn with `bg`, then ran in the pool, then got its own
  `session_start` with no `session_end` before it, gets a second timeline span from the old `bgWaitTs`,
  overlapping the first. Accepted as rare.
