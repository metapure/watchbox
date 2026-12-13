---
id: WB-004
aliases:
  - WB-004
title: '"Needs you" alerts'
type: story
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
| 02 | `02-project-name` | Project name in the page header and the tab title, live, demo and replay. | yes | accepted |
| 03 | `03-alert-rules` | `src/alerts.js`: which events start and end a wait, one alert per wait; `alerts` config; tests. No process spawn. | no | planned |
| 04 | `04-osascript-wiring` | Notifier through `osascript` with the project name in the title, wired into `serve` in live mode; tests with an injected runner; README. | no | planned |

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

- Seams: `Pipeline.listeners` (`src/pipeline.js`) already feeds SSE in `src/server.js`; alerts subscribe the
  same way. `restore()` does not call listeners, so a restart raises nothing. Wiring goes in `bin/watchbox.js`
  next to `createServer`, under `meta.mode === 'live'`.
- One hook can raise two `needs_input` in a row (`PermissionRequest`, then `Notification permission_prompt`),
  and `idle_prompt` follows a turn end by about a minute: a wait is one episode per session, closed by
  `turn_start`, `input_resolved` or `session_end`.
- The alert module counts a session's running subagents itself (plain and pool, 10 min silence rule) and rebuilds
  its memory from `events.jsonl` on start without firing. `Pipeline.poolRunning` and a pool role's `active` are
  global and never expire: do not use them.
- A `turn_start` with `continued: true` neither starts a turn nor closes a wait.
- Project name source: `session_start` carries `cwd`; `Pipeline.projectRoot()` walks up to the directory that
  holds `notesRoot`, and the reducer has no `node:path` or `node:fs`. The name must also be known after a
  restart (rebuilt from `events.jsonl`) and when the server starts before any session. The page title is set in
  `public/app.js` (`document.title = S.title`), the header is `#title` in `public/index.html`.
- Step 04 wiring: restore feeds `createAlerts().feed(ev)` for every stored event; the live listener calls
  `feed(ev, pipeline.state, <name of the session's cwd from pipeline.sessions>)`. README: `alerts` config, the
  one-project-per-server rule, old logs naming the project after the session's start folder.
- Sessions without a role alert on permission and question only, never on turn end or idle.
- Nobody but the human can confirm that a real notification appears: the last step ends with that manual check.

