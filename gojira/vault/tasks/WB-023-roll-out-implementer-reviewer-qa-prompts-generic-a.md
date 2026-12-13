---
id: WB-023
aliases:
  - WB-023
title: 'Roll out: implementer, reviewer, qa prompts, generic agent files, project copies'
type: errand
status: done
domain: WB
assignee: ''
sprint: ''
parent: '[[WB-E001-koji-as-the-harness-state-layer|WB-E001]]'
points: 0
blocked_by:
  - '[[WB-021-pilot-run-of-one-small-ticket-on-the-koji-backed-o|WB-021]]'
tags:
  - domain/WB
  - status/done
  - type/errand
created: '2026-12-12'
updated: '2026-12-13'
---

## Question

After a clean pilot: implementer, reviewer and qa prompts need no change (the step protocol is untouched); promote the pilot orchestrator to `~/.claude/agents/`; update project-local copies (a project may have its own vendored koji and different commit rules). The `harness` launcher needs no change unless the decisions say otherwise.

## Resolution

Done 2026-12-13. Generic orchestrator prompt replaced with the piloted one, generalized: koji when the project has gojira/, the INDEX.md and <ID>.md flow otherwise, same ticket sections in both; lessons from WB-002 added (mechanics are not decisions, findings for another ticket go to that ticket, foreign vault changes need the human's word, Outcome lists what nobody verified, a human-written description is kept). another project's own orchestrator got the same change adapted to its rules (tickets pre-exist and keep their description, branch off master, commit subject '<TICKET> - what', knowledge entries as ADRs). Implementer, reviewer and qa prompts unchanged. The harness now lives in harness/ (WB-024).
