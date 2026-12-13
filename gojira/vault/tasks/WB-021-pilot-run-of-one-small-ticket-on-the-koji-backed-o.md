---
id: WB-021
aliases:
  - WB-021
title: Pilot run of one small ticket on the koji-backed orchestrator
type: errand
status: done
domain: WB
assignee: ''
sprint: ''
parent: '[[WB-E001-koji-as-the-harness-state-layer|WB-E001]]'
points: 0
blocked_by:
  - '[[WB-020-pilot-orchestrator-prompt-steps-as-koji-child-task|WB-020]]'
tags:
  - domain/WB
  - status/done
  - type/errand
created: '2026-12-12'
updated: '2026-12-12'
---

## Question

Run one small ticket end to end with the pilot orchestrator; implementer, reviewer and qa on their current prompts. Acceptance: watchbox shows the same phases as on a notes-only run, and after a `/clear` mid-ticket a fresh orchestrator continues from koji plus the open step folder without help. Candidate: WB-002.

## Resolution

Passed on WB-002, step 01 (commit 427e4f5), 2026-12-13. The plan went into the koji ticket and INDEX.md was never touched. watchbox recorded the same events as on notes-only runs (spec.md write with specStatus, handoff, message, read); only the bookkeeping writes are gone. The step commit carried the vault files. After /clear and a bare 'continue' the orchestrator found the ticket in koji and went on to step 02 with a spec check, unaided. To carry into rollout: an Evidence section is useful on bug tickets; watch that Decisions stays at ticket level and does not collect spec detail.
