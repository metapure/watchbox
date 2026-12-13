---
id: WB-027
aliases:
  - WB-027
title: Loud alerts only when the flow waits for the human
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
| 01 | `01-loud-quiet` | Each alert is loud or quiet; loud = `input`, a failed turn, or a `turnEnd` when no other role of the project is working; quiet = other `turnEnd` and `idle`; only loud ones get `alerts.sound`. SPEC 2.6, 6.7, 9, README, tests. Spec check: yes (rules over the event stream). | no | accepted |

## Decisions

- 2026-12-13 (the human): loud signal = input, plus a turn end when the whole flow has stopped; `idle_prompt`
  stays as a silent banner. Why: a sound must mean "needs you" with certainty.

## To continue

Outline of step 01: `createAlerts` already keeps per-session memory (messages in the turn, subagents). It gains
"is this session in a turn"; "another role is working" = another session with a role, of the same project, in a
turn or with a running subagent by the existing 10-minute silence rule. The alert carries the loud/quiet flag;
`attachAlerts` passes the sound to `notify` only for loud ones. Open for the spec: how a session's project is
known inside `feed` during restore, when no reducer state is passed.

## Outcome

