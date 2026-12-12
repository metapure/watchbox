---
id: WB-017
aliases:
  - WB-017
title: 'Who writes koji: orchestrator only, or do roles claim and move their own step?'
type: grilling
status: done
domain: WB
assignee: ''
sprint: ''
parent: '[[WB-E001-koji-as-the-harness-state-layer|WB-E001]]'
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/done
  - type/grilling
created: '2026-12-12'
updated: '2026-12-12'
---

## Question

Single writer per file is what keeps three sessions from clobbering each other. If only the orchestrator runs koji, the rule holds trivially but assignee carries no information. If the implementer claims and moves its own step, status changes come from the role that knows, but two sessions can write one task file.

Also covers: does `koji task assign` mean anything when there is exactly one implementer.

## Resolution

Orchestrator only. It is the single writer of every koji ticket and step task, as it is the single writer of spec.md today: it sets in-progress as it messages the implementer and review when the report message arrives. Implementer, reviewer and qa never run koji write commands (reads are fine). Reason: koji locks id allocation only, a status move rewrites the whole file, so two writers on one task lose writes. assignee stays unused in harness runs; revisit for pool mode or if koji gets per-file locking.
