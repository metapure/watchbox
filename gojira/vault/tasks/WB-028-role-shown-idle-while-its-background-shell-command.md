---
id: WB-028
aliases:
  - WB-028
title: Role shown idle while its background shell command runs
type: bug
status: review
domain: WB
assignee: ''
sprint: ''
parent: ''
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/review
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
| 03 | `03-ui-demo` | Node, chip, timeline bar and legend show the wait; demo gets a background shell that outlives its turn. | yes | committed aa1f88e |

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

All three steps are committed. Nothing is in flight. What a later task should know:

- Live servers load `src/` and `public/` at start: a running watchbox server shows the wait only after a restart.
- Known and left as is (SPEC 6.1.2): no time limit, a dev server left in the background keeps the role in
  "ждёт команду"; a task stopped by the human through `/tasks` while the role waits, and a session that died
  without `SessionEnd`, stay in the wait until the role's next `turn_start`; after `/clear` the role is shown idle
  until its next `turn_end` even if the task lives on; a task started and ended inside one turn is never shown.
- Known leftover, tracker: a role that ended a turn with `bg`, then ran in the pool, then got its own
  `session_start` with no `session_end` before it, gets a second timeline span from the old `bgWaitTs`,
  overlapping the first.
- The task list under the node and in the timeline tooltip is built in two places (`public/app.js` `bgActs`,
  `public/timeline.js`): a new task type must be added to both.
- Leftover for WB-001 step 06 (minimap): the wait for a command is not drawn on the minimap, like the subagent
  wait.

## Outcome

Built (M8, SPEC 6.1.2), commits `220851e`, `8896ff0`, `aa1f88e`:

- `turn_end` carries `bg`, the number of running background tasks by type (`shell`, `monitor`), read from
  `Stop.background_tasks`; ids, descriptions and commands never leave the normalizer.
- The reducer keeps `bg` and `bgWaitTs`; `agentStatus` returns `bgwait` after `subwait`. Node and chip show
  "ждёт команду" with the ring, a timer from the turn end and `Bash: фон ×N` / `Monitor ×N`; the timeline draws
  the wait as the same pale bar as a subagent wait; one legend swatch for both.
- A turn that ends with a background task still notifies, but quietly and with the text "закончил ход, ждёт
  команду"; a failed turn stays loud.
- The demo has a background command that outlives its turn. `npm test`: 156 green.

Left out: task ids and their matching to `<task-notification>` / `TaskStop`; tasks during a turn; the minimap;
a status on agent cards.

Not verified by anyone:

- An interactive session. The capture was a `claude -p` stream-json session (Claude Code 2.1.348); the bug was
  reported on an interactive one. First live check is the human's, after restarting a watchbox server.
- `StopFailure` with background tasks, a task that ends mid-turn, two tasks at once, a command moved to the
  background by its timeout: covered by tests on synthetic payloads only.
- On the page: `Monitor ×N`, a role-less chip in the wait, a role waiting for a subagent and a command at once
  (not in the demo; read in code). QA did not see with its eyes the «работает» text right after the wait (API
  only), frame-level absence of a «свободен» flash at the turn end, the reviewer's ring during a subagent wait.
- A real macOS notification for a turn end with `bg`: rules are tested with a fake process runner.
