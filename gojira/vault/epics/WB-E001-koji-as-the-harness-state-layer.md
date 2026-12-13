---
id: WB-E001
aliases:
  - WB-E001
title: Koji as the harness state layer
domain: WB
status: done
created: '2026-12-12'
---

## Destination

koji holds the signal of harness work: ticket descriptions, the step list, choices made and enough state to continue a ticket from a clean orchestrator session. The notes protocol under .claude/notes (spec, report, review, qa, status markers) is unchanged, so watchbox shows exactly what it shows today and needs no change. SendMessage stays the transport.

## Notes

- Protocol today: `~/.claude/agents/{orchestrator,implementer,reviewer,qa}.md`, files under `.claude/notes/<ID>/steps/<NN-name>/`, markers in `watchbox.config.json`, SPEC 2 and 5.
- koji reference: `koji --help`, `koji way --help`. The engine is vendored from `metapure/koji`; engine changes go upstream and are re-vendored, never edited in `gojira/`.
- Standing rule: one writer per file. koji stores state and does not deliver messages.
- This map itself runs on the current notes protocol; the new protocol is first used in the pilot run.

## Decisions

<!-- one line per resolved ticket — written by `koji task resolve` -->
- [[WB-017-who-writes-koji-orchestrator-only-or-do-roles-clai|Who writes koji: orchestrator only, or do roles claim and move their own step?]] (WB-017) — Orchestrator only. It is the single writer of every koji ticket and step task, as it is the single writer of spec.md tod…
- [[WB-014-where-does-a-step-spec-live-koji-task-body-or-spec|Where does a step spec live: koji task body or spec.md?]] (WB-014) — spec.md stays in .claude/notes with all its appended sections; the notes protocol is unchanged so watchbox loses nothing…
- [[WB-015-how-are-spec-check-fix-rounds-and-accepted-vs-comm|How are spec-check, fix rounds and accepted vs committed expressed over six koji statuses?]] (WB-015) — They are not expressed in koji. Spec check, fix rounds, accepted and committed stay in the spec.md status line and secti…
- [[WB-016-what-gets-committed-to-the-vault-specs-and-outcome|What gets committed to the vault: specs and outcome only, or reports and reviews too?]] (WB-016) — Only signal: the ticket body (description, step list with shas, decisions, outcome) and knowledge entries for choices wo…
- [[WB-020-pilot-orchestrator-prompt-steps-as-koji-child-task|Pilot orchestrator prompt: steps as koji child tasks]] (WB-020) — Written as a project-local file, .claude/agents/orchestrator.md (not committed: .claude is ignored). Differences from th…
- [[WB-021-pilot-run-of-one-small-ticket-on-the-koji-backed-o|Pilot run of one small ticket on the koji-backed orchestrator]] (WB-021) — Passed on WB-002, step 01 (commit 427e4f5), 2026-12-13. The plan went into the koji ticket and INDEX.md was never touche…
- [[WB-023-roll-out-implementer-reviewer-qa-prompts-generic-a|Roll out: implementer, reviewer, qa prompts, generic agent files, project copies]] (WB-023) — Done 2026-12-13. Generic orchestrator prompt replaced with the piloted one, generalized: koji when the project has gojir…

## Not yet specified

<!-- in-scope fog you cannot ticket yet; graduates as the frontier advances -->

- Use of `koji search` and knowledge entries by the orchestrator when planning a new ticket.
- Pool mode (SPEC 2.7: one orchestrator with subagents) on koji.

## Out of scope

<!-- work ruled beyond the destination; closed, never graduates -->

- Replacing SendMessage as the wake-up channel.
- Migrating WB-001 mid-flight: it finishes on the notes protocol.
- Sprints and points in this vault.
- Specs, reports, reviews, rounds and other per-step working material in koji.
- Any watchbox code or SPEC change for koji. Marker language is its own ticket, WB-009.

## Tasks

```dataview
TABLE status, assignee, sprint, points, title
FROM "tasks"
WHERE parent = this.file.link
SORT status ASC
```
