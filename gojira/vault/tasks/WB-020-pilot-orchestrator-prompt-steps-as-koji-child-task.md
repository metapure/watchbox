---
id: WB-020
aliases:
  - WB-020
title: 'Pilot orchestrator prompt: steps as koji child tasks'
type: errand
status: done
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
  - status/done
  - type/errand
created: '2026-12-12'
updated: '2026-12-12'
---

## Question

A project-local copy at `.claude/agents/orchestrator.md` in this repo, changed per the decisions on this map: task ids come from koji; the ticket body (goal, constraints, step list, decisions, outcome) replaces `.claude/notes/<ID>/<ID>.md` and `INDEX.md`; coarse ticket status via koji; durable choices recorded with `koji know new`; on a clean start the orchestrator reads `koji task show <ID>` and then the open step's folder. Everything under `steps/` is unchanged. The generic `~/.claude/agents/orchestrator.md` stays as is until rollout, so other projects are unaffected. No watchbox or koji code changes.

## Resolution

Written as a project-local file, .claude/agents/orchestrator.md (not committed: .claude is ignored). Differences from the generic prompt: ids from koji; the ticket body (Goal, Constraints, Steps, Decisions, To continue, Outcome) replaces the task note and INDEX.md; frontmatter only through the CLI; a section on starting from a clean session; a rule for pause and defer; vault changes ride with the implementer's step commit. The step cycle and everything under steps/ are unchanged.
