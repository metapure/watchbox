---
id: WB-024
aliases:
  - WB-024
title: Harness launcher and role prompts live in the repo
type: chore
status: done
domain: WB
assignee: ''
sprint: ''
parent: ''
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/done
  - type/chore
created: '2026-12-13'
updated: '2026-12-13'
---

## Goal

The harness (launcher and role prompts) has a home in git, so it can be shared, reviewed and kept in step with
`watchbox.config.json`. Until now it existed only as files in one home directory.

## Steps

| # | Step | One line | QA | State |
|---|---|---|---|---|
| 01 | `harness-folder` | `harness/bin/harness`, `harness/agents/*.md`, `harness/install.sh` (links, with backup), `harness/README.md`; pointers in `README.md` and `CLAUDE.md`. | no | done, outside the step protocol |

## Decisions

- 2026-12-13: links, not copies. Why: one source of truth; a pull updates every machine that installed it.
- 2026-12-13: the launcher finds watchbox from its own location instead of a fixed path; `WATCHBOX_HOME` still
  overrides.
- 2026-12-13: project-specific prompts stay in their project's `.claude/agents`, not here.

## Outcome

Built as above. Not verified: `harness` opening Warp tabs through the link on a second machine; `install.sh` on
Linux. The human will not test Linux (2026-12-13); closed with both left unverified.
