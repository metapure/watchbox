---
id: WB-016
aliases:
  - WB-016
title: >-
  What gets committed to the vault: specs and outcome only, or reports and
  reviews too?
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

Every file in the vault lands in commits and in feature diffs. Candidates: ticket and step tasks (spec, status, outcome) only; plus the acceptance summary; plus reports and reviews.

The plausibility review recommended: koji holds ticket, steps and final outcome; report.md, review.md, qa.md stay in `.claude/notes`, uncommitted. Also decide who commits vault changes and when (with the step commit, or separately).

## Resolution

Only signal: the ticket body (description, step list with shas, decisions, outcome) and knowledge entries for choices worth finding later. No specs, reports, reviews, QA notes or round material: those stay local under .claude/notes. Accepted cost: a step in flight cannot be resumed from another machine.
