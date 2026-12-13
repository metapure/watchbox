---
id: WB-027
aliases:
  - WB-027
title: Loud alerts only when the flow waits for the human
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
created: '2026-12-13'
updated: '2026-12-13'
---

## Goal

A sound from watchbox means one thing: the flow cannot go on without the human. Notifications that only inform
(a role posted a status while another role still works, an agent sits idle) still appear, but silent.

## Constraints

- SPEC 6.7 is the contract; SPEC text and code change together, SPEC 2.6 and the M7 criteria in section 9 too.
- The alert rules stay pure over the event stream (`createAlerts().feed`), so restore after a restart gives the
  same answers; no new event type, nothing new in `events.jsonl` (SPEC 8).
- Zero dependencies, `osascript` only, constant scripts, values through argv (WB-026).
- Which reasons notify at all stays with `alerts.on`; this task only decides which of them sound.

## Evidence

2026-12-13, live run with four sessions: the orchestrator ended several turns with a status line while the
implementer was still working, and each raised the same notification and sound as a real question. The human:
idle is not important; the signal with sound must mean "needs me" with certainty.

## Steps

| # | Step | One line | QA | State |
|---|---|---|---|---|
| 01 | `01-loud-quiet` | Each alert is loud or quiet; loud = `input`, a failed turn, or a `turnEnd` when no other role of the project is working; quiet = other `turnEnd` and `idle`; only loud ones get `alerts.sound`. SPEC 2.6, 6.7, 9, README, tests. Spec check: yes (rules over the event stream). | no | committed 58792d5 |

## Decisions

- 2026-12-13 (the human): loud signal = input, plus a turn end when the whole flow has stopped; `idle_prompt`
  stays as a silent banner. Why: a sound must mean "needs you" with certainty.

## To continue

Nothing is in flight. A running watchbox server keeps the old rule until `harness restart`. Leftovers:

- Hook order is not guaranteed: if another role's turn-end hook arrives just after this role's, the alert comes
  out quiet though nobody works. Sub-second window, not fixed.
- A role that handed work off in mid-turn and asked the human at the end of the turn is reported only by `idle`,
  which is now quiet (SPEC 6.7, older than this task).
- Not traced: whether events of a nested subagent after its `subagent_start` always carry `sub`; one without it
  would set the session's role to the nested role.

## Outcome

Built, as part of M7 (SPEC 2.6, 6.7, 9), commit `58792d5`: every alert is loud or quiet. Loud (plays
`alerts.sound`): a permission prompt or a question, a failed turn, a turn end when no other role of the same
project is working. Quiet (same notification, no sound): a turn end while another role works, `idle_prompt`.
"Working" = another session with a different known role and the same known project, in a turn with an event in the
last 10 minutes, or with a running subagent; anything unknown leans to loud. The alert memory keeps role, turn,
last event time and project per session and rebuilds them on restore. SPEC, README, tests; 135 tests.

Left out: a sound per reason, a second sound for quiet alerts, which reasons notify at all (`alerts.on`).

Verified by nobody: the real sound and silence on screen through live hooks; the leftovers above.


Closed by the human on 2026-12-13 after a restart of the live server; what was heard was not reported.
