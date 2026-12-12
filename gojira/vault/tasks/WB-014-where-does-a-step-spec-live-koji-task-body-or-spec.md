---
id: WB-014
aliases:
  - WB-014
title: 'Where does a step spec live: koji task body or spec.md?'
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

Today the orchestrator writes `.claude/notes/<ID>/steps/<NN-name>/spec.md` and appends sections to it (answers, review triage, fix lists, acceptance). Options: (a) step = koji child task, whole spec in its body; (b) child task holds status, order and claim only, spec.md stays; (c) spec in the body, appended sections stay in notes.

Constraints: one writer per file (koji has no per-file locking beyond id allocation); the vault is committed, notes are not; watchbox detects handoffs by paths under `notesRoot`.

Lean: (a), since the orchestrator is the only writer of spec.md today.


