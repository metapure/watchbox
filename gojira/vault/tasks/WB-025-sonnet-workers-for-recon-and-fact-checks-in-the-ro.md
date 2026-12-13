---
id: WB-025
aliases:
  - WB-025
title: Sonnet workers for recon and fact checks in the role prompts
type: chore
status: in-progress
domain: WB
assignee: ''
sprint: ''
parent: ''
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/in-progress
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
| 01 | `01-sonnet-workers` | A "Workers" section in the four role prompts, `qa` moved to Sonnet, a line in `harness/README.md`. | no | accepted |

## Decisions

- 2026-12-13: Sonnet goes where the work is collection, not judgement. Why: the human's request after WB-004,
  where four steps took long for a small change.
- 2026-12-13: left out of this task: step sizing by task size, prototype-first for state machines, a facts file
  before design. Why: the human asked for Sonnet use only; they are separate process changes.

## To continue

- Where it fits, per role. Orchestrator: recon before the plan (several workers at once: emitters and readers of
  a symbol, what stored logs and payloads contain, external docs), and fact questions while triaging findings.
  Reviewer: the fact questions of a spec check ("does event X carry field Y", "all callers of Z"); `code-review`
  already runs its own agents. Implementer: finding callers and usages before a change. QA: the whole role is a
  scripted walk, so the session model itself becomes Sonnet.
- Mechanism: the `Agent` tool with `subagent_type: "Explore"` and `model: "sonnet"`, several calls in one message.
- watchbox shows such workers as `Agent: Explore` under the role and as `subwait` when they outlive the turn; no
  change in watchbox is needed.
- Lesson from WB-004 for the wording: a worker's report reads as confident whether right or wrong. The prompt must
  say that a claim nobody re-checked is written down as not verified.
