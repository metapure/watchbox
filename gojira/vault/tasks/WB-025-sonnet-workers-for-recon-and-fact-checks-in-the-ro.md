---
id: WB-025
aliases:
  - WB-025
title: Sonnet workers for recon and fact checks in the role prompts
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

The role prompts in `harness/agents/` tell each role to hand breadth work (finding code, collecting facts, reading
docs and logs) to Sonnet workers run in parallel, and to keep judgement and writing for itself. Less wall time per
step, the same care in what gets decided.

## Constraints

- `harness/agents/*.md` are linked into `~/.claude/agents`: an edit changes every new session of every project on
  this machine. Sessions already running keep the old prompt.
- Prompts and `watchbox.config.json` share a contract (paths, markers, session names). This task touches none of
  it: a worker is an ordinary subagent of the role's session (SPEC 6.1.1), not a role.
- A worker locates and collects; it never judges, never edits, never writes a notes file. What a worker reports is
  a lead: the role opens the place itself before it goes into a spec, a finding or a diff.
- One writer in the checkout stays: workers are read-only (`Explore`).
- Not for a lookup whose target is known, or one or two files: a spawn costs more than it saves there.
- The implementer's session may refuse to edit agent files on a request from another session, as it did for
  `CLAUDE.md` in WB-004. Then the human approves the edit in that session.

## Steps

| # | Step | One line | QA | State |
|---|---|---|---|---|
| 01 | `01-sonnet-workers` | A "Workers" section in the four role prompts, `qa` moved to Sonnet, a line in `harness/README.md`. | no | committed e21fb21 |

## Decisions

- 2026-12-13: Sonnet goes where the work is collection, not judgement. Why: the human's request after WB-004,
  where four steps took long for a small change.
- 2026-12-13: left out of this task: step sizing by task size, prototype-first for state machines, a facts file
  before design. Why: the human asked for Sonnet use only; they are separate process changes.

## To continue

Nothing is in flight. Open after this task:

- A project with its own `<project>/.claude/agents/<role>.md` does not get the change.
- "Read-only" is a brief, not a tool limit: `Explore` workers have Bash. The prompts tell the role to say "read
  and search only" to each worker.
- Ideas from WB-004 left out here: step sizing by task size, a prototype before the SPEC text for state machines,
  a facts file before design.

## Outcome

`harness/agents/orchestrator.md`, `reviewer.md` and `implementer.md` have a `## Workers` section: breadth work
(finding code, collecting facts) goes to parallel Sonnet `Explore` workers; their answer is a lead the role
re-opens itself; what was not re-checked is written as not verified; workers are told to read and search only.
`qa.md` runs on Sonnet. `harness/README.md` has a line on models. Commit `e21fb21`.

Left out: the frontmatter models of the other three roles; the launcher; watchbox code and config.

Checked on 2026-12-13 in fresh sessions after a harness restart, on read-only recon questions: the reviewer (3),
the implementer (2) and the orchestrator (1) started `Explore` workers on `claude-sonnet-5-5` (watchbox event log);
the reviewer and the orchestrator re-opened the cited places and marked the rest as not verified. qa runs on
Sonnet with effort medium (the human's word; the session itself sees the effort only as a number).

Not seen: whether the implementer re-opened its workers' leads; a role over-spawning on a large task.
