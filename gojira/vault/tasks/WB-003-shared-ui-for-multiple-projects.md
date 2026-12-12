---
id: WB-003
aliases:
  - WB-003
title: Shared UI for multiple projects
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

## Description

Today: one server per project, state keyed by role, no project dimension.
Change: add a project key (from session cwd) to every event, give the reducer per-project state, add a project
switcher plus an "all projects" overview row (who is working, who waits for a human).
Result: one port, one install, one tab; the harness no longer needs a port per project.
Biggest change on the list: touches the event model, reducer, store and UI.

Potential feature, not planned: recorded on 2026-12-12 so the idea is not lost. No notes folder yet.

## Acceptance Criteria
- [ ] 

## Notes

