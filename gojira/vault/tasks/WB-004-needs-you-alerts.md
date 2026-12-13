---
id: WB-004
aliases:
  - WB-004
title: '"Needs you" alerts'
type: story
status: done
domain: WB
assignee: ''
sprint: ''
parent: ''
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/done
  - type/story
created: '2026-12-12'
updated: '2026-12-13'
---

## Description

Browser or macOS notification when a session waits on a permission prompt or a question, and when a step hits
the two-fix-round limit. With several projects running, this is the thing missed most.

Potential feature, not planned: recorded on 2026-12-12 so the idea is not lost. No notes folder yet.

## Acceptance Criteria
- [ ] 

## Notes

## Constraints

- SPEC first: the feature is a new milestone M7. SPEC 3.1 and CLAUDE.md list the allowed Node modules;
  `node:child_process` is added to both, still zero npm dependencies.
- Privacy (SPEC 8): notification text holds only role, ticket, step and the kind of wait. No prompt, message or
  command text. Nothing new is written to `events.jsonl`.
- Alerts add no event type. The project name is the only change to the reducer and the page.
- One server is meant for one project (a port and a data dir per project; the shared UI is WB-003). The header
  shows the project of the session that started last; a notification names its own session's project. The name
  is the last segment of the project directory, never the full path.
- Live mode only: no notifications in `--demo` and `replay`, none while events are restored on start, none on a
  platform other than macOS (silent no-op).
- Text reaches `osascript` as arguments, never spliced into the script and never through a shell.
- A failed or missing `osascript` must not break event handling.

## Steps

| # | Step | One line | QA | State |
|---|---|---|---|---|
| 01 | `01-spec-m7` | SPEC 2.6, 3.1, 6.1 (project name), new 6.7, 8, M7 criteria; module list in CLAUDE.md. Docs only. | no | committed 446cd09 |
| 02 | `02-project-name` | Project name in the page header and the tab title, live, demo and replay. | yes | committed f7495a9 |
| 03 | `03-alert-rules` | `src/alerts.js`: which events start and end a wait, one alert per wait; `alerts` config; tests. No process spawn. | no | committed 5a7683c |
| 04 | `04-osascript-wiring` | Notifier through `osascript` with the project name in the title, wired into `serve` in live mode; tests with an injected runner; README. | no | committed ef6ba18 |

## Decisions

- 2026-12-13: delivery is the server calling `osascript`, not the browser Notification API. Why: works with no
  watchbox tab open; the human chose it knowing `node:child_process` joins the module list.
- 2026-12-13: three triggers: permission or question (`needs_input` except `idle` and `info`); a role ends its
  turn without sending a message to another role; Claude Code's `idle_prompt`. Why: the human's choice.
- 2026-12-13: the two-fix-round trigger from the description is left out of this task. Why: not chosen by the
  human.
- 2026-12-13: the page and the notification title show the project name. Why: the human runs several projects
  at once, each with its own watchbox tab, and cannot tell them apart. Done here, not in WB-003, because a
  notification without the project is useless in that setup.
- 2026-12-13: each step of this task is committed as soon as it is accepted, not once at the end of the
  milestone. Why: the human's word; no push.
- 2026-12-13: step 02 is checked in the browser by the human, no qa session. Why: the human's word; no
  `watchbox-qa` session was running.

## To continue

Nothing is in flight. Leftovers, none of them part of this task:

- Not verified live: whether `PermissionRequest` and `Notification` of a subagent carry `agent_id`, and whether
  `idle_prompt` fires while a background subagent runs. If a subagent's `PermissionRequest` has no `agent_id`,
  its prompt is lost while the parent session's idle wait is open. One raw payload dump (`serve --debug-raw`) of
  a background subagent asking permission settles it; then drop the **[не проверено]** mark in SPEC 6.7 or change
  the rule.
- A subagent's wait whose `SubagentStop` is lost also mutes the session's unattributed notifications
  (`idle_prompt` included) until the next `turn_start`. Known, not fixed.
- `Pipeline.restore` does not rebuild `turnStartTs` and `pendingInput`. After a restart mid-turn a queued message
  loses `continued` (turn timing on the page; a possible false turn-end alert), and the page's "needs input"
  state is not cleared by the answer. Older than this task.
- The page header shows a project only after a `session_start` reaches the server; a notification falls back to
  the folder of the session's `cwd`.
- The `security-review` skill cannot start in this repo: it needs `origin/HEAD`.

## Outcome

Built, as milestone M7 (SPEC 6, 6.7, 2.6, 8):

- Project name in the page header («watchbox · <проект>») and the tab title («<проект> · watchbox»), from
  `session_start` events, the same live, in the demo and in `replay`.
- macOS notifications from the server in live `serve`: a permission prompt or a question; a role ending its turn
  without a message to another role, or with an error; Claude Code's `idle_prompt`. One notification per wait,
  waits kept per opener (the session or a subagent). Text: project, role, ticket, step, kind of wait.
- `src/alerts.js` (rules, `osascript` notifier, wiring), `alerts` in `watchbox.config.json`, README section
  «Notifications». 127 tests.

Left out: the two-fix-round trigger from the description; a click that opens watchbox; any platform but macOS.

Seen by the human: the header with a long name in the demo; one test notification in Notification Center with the
Script Editor icon.

Checked live by the human on 2026-12-13, after a restart of the harness sessions: notifications raised by real
hooks through the live server (a question from qa, turn ends of roles). Sound was missing and came with WB-026.

Verified by nobody: `replay` and live mode of the header in a browser; the live facts listed under "To continue"
(a subagent's `agent_id`, the **[не проверено]** mark in SPEC 6.7). Closed by the human with these left open.
