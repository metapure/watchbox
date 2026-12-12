---
id: WB-020
aliases:
  - WB-020
title: 'Pilot orchestrator prompt: steps as koji child tasks'
type: errand
status: backlog
domain: WB
assignee: ''
sprint: ''
parent: '[[WB-E001-koji-as-the-harness-state-layer|WB-E001]]'
points: 0
blocked_by:
  - '[[WB-014-where-does-a-step-spec-live-koji-task-body-or-spec|WB-014]]'
  - '[[WB-015-how-are-spec-check-fix-rounds-and-accepted-vs-comm|WB-015]]'
  - '[[WB-016-what-gets-committed-to-the-vault-specs-and-outcome|WB-016]]'
  - '[[WB-017-who-writes-koji-orchestrator-only-or-do-roles-clai|WB-017]]'
tags:
  - domain/WB
  - status/backlog
  - type/errand
created: '2026-12-12'
updated: '2026-12-12'
---

## Question

A project-local copy at `.claude/agents/orchestrator.md` in this repo, changed so that steps are koji child tasks per the decisions above. The generic `~/.claude/agents/orchestrator.md` stays as is until rollout, so other projects are unaffected. No watchbox or koji code changes.


