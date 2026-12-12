---
id: WB-E001
aliases:
  - WB-E001
title: Koji as the harness state layer
domain: WB
status: active
created: '2026-12-12'
---

## Destination

Harness roles keep ticket, step order, step status and claim in koji; reports, reviews and QA stay as working files under .claude/notes; SendMessage stays the transport; watchbox shows phases for a koji-driven run as well as it does for the notes protocol today.

## Notes

- Protocol today: `~/.claude/agents/{orchestrator,implementer,reviewer,qa}.md`, files under `.claude/notes/<ID>/steps/<NN-name>/`, markers in `watchbox.config.json`, SPEC 2 and 5.
- koji reference: `koji --help`, `koji way --help`. The engine is vendored from `metapure/koji`; engine changes go upstream and are re-vendored, never edited in `gojira/`.
- Standing rule: one writer per file. koji stores state and does not deliver messages.
- This map itself runs on the current notes protocol; the new protocol is first used in the pilot run.

## Decisions

<!-- one line per resolved ticket — written by `koji task resolve` -->

## Not yet specified

<!-- in-scope fog you cannot ticket yet; graduates as the frontier advances -->

- Whether watchbox should show koji state directly (ticket list, frontier) rather than only infer phases.
- Use of `koji search` and knowledge entries by the orchestrator when planning a new ticket.
- Pool mode (SPEC 2.7: one orchestrator with subagents) on koji.

## Out of scope

<!-- work ruled beyond the destination; closed, never graduates -->

- Replacing SendMessage as the wake-up channel.
- Migrating WB-001 mid-flight: it finishes on the notes protocol.
- Sprints and points in this vault.

## Tasks

```dataview
TABLE status, assignee, sprint, points, title
FROM "tasks"
WHERE parent = this.file.link
SORT status ASC
```
