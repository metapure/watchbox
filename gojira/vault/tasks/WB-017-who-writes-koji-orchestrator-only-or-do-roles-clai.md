---
id: WB-017
aliases:
  - WB-017
title: 'Who writes koji: orchestrator only, or do roles claim and move their own step?'
type: grilling
status: backlog
domain: WB
assignee: ''
sprint: ''
parent: '[[WB-E001-koji-as-the-harness-state-layer|WB-E001]]'
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/backlog
  - type/grilling
created: '2026-12-12'
updated: '2026-12-12'
---

## Question

Single writer per file is what keeps three sessions from clobbering each other. If only the orchestrator runs koji, the rule holds trivially but assignee carries no information. If the implementer claims and moves its own step, status changes come from the role that knows, but two sessions can write one task file.

Also covers: does `koji task assign` mean anything when there is exactly one implementer.


