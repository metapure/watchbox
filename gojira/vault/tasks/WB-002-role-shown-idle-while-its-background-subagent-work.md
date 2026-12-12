---
id: WB-002
aliases:
  - WB-002
title: Role shown idle while its background subagent works
type: bug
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
  - type/bug
created: '2026-12-12'
updated: '2026-12-12'
---

## Description

A session whose main agent has yielded to a background subagent ("Waiting for 1 background agent to finish") is
shown idle on the graph, the card and the timeline until the subagent stops. It should be shown as working. The
reducer follows SPEC 6.1 (working = between turn_start and turn_end), so SPEC changes first.

Evidence and open points: `.claude/notes/WB-002/WB-002.md`.

## Acceptance Criteria
- [ ] 

## Notes

