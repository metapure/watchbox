---
id: WB-021
aliases:
  - WB-021
title: Pilot run of one small ticket on the koji-backed orchestrator
type: errand
status: backlog
domain: WB
assignee: ''
sprint: ''
parent: '[[WB-E001-koji-as-the-harness-state-layer|WB-E001]]'
points: 0
blocked_by:
  - '[[WB-020-pilot-orchestrator-prompt-steps-as-koji-child-task|WB-020]]'
tags:
  - domain/WB
  - status/backlog
  - type/errand
created: '2026-12-12'
updated: '2026-12-12'
---

## Question

Run one small ticket end to end with the pilot orchestrator; implementer, reviewer and qa on their current prompts. Acceptance: watchbox shows the same phases as on a notes-only run, and after a `/clear` mid-ticket a fresh orchestrator continues from koji plus the open step folder without help. Candidate: WB-002.


