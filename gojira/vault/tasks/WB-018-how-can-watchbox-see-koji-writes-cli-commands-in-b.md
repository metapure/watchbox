---
id: WB-018
aliases:
  - WB-018
title: >-
  How can watchbox see koji writes: CLI commands in Bash, vault file stats, or
  frontmatter?
type: research
status: canceled
domain: WB
assignee: ''
sprint: ''
parent: '[[WB-E001-koji-as-the-harness-state-layer|WB-E001]]'
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/canceled
  - type/research
created: '2026-12-12'
updated: '2026-12-12'
---

## Question

SPEC 5.1 finds note touches by paths under one `notesRoot` in tool input, then decides read or write by file stat. `koji task move WB-020 review` names no path; vault paths (`gojira/vault/tasks/WB-020-slug.md`) do not fit `ticketFromPath` / `stepFromPath`.

Find out, against real hook payloads from a session that runs koji: what a `koji …` Bash call looks like in PreToolUse/PostToolUse; whether statting `gojira/vault/tasks/` after any Bash call containing `koji` is enough; whether status should then be read from frontmatter instead of markers. Output: the cheapest detection that keeps the privacy rules of SPEC 8 (no command text stored).

## Canceled

Not needed: koji carries no step state, so watchbox has nothing to detect.
