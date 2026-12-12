---
title: Agile Guide
---

# Agile Guide

How we plan, track, and ship work. Read this if you're new to the project or to agile in general.

---

## What is Agile?

Agile is an iterative approach to building software. Instead of planning everything upfront and delivering once, you work in short cycles (sprints), deliver small increments, and adapt based on what you learn.

The core idea: **working software over comprehensive documentation, responding to change over following a plan.**

We use a lightweight version of Scrum — just the parts that help a small team stay aligned without drowning in process.

---

## Sprints

A **sprint** is a fixed time window (usually 1-2 weeks) where the team commits to completing a set of tasks.

**How sprints work:**

1. **Planning** — at the start, pick tasks from the backlog that fit the sprint's capacity
2. **Execution** — work through the tasks, moving them across statuses
3. **Review** — at the end, look at what got done vs. what didn't
4. **Retro** — quick reflection: what went well, what to improve

**Sprint goal** — every sprint has a one-sentence goal that describes the most important thing to achieve. Not every task needs to relate to the goal, but the goal tasks get priority.

**Time-boxing** — sprints have a hard end date. If something isn't done, it carries over to the next sprint. This forces honest scoping and prevents scope creep.

**Convention:**
- Sprint IDs use ISO week format: `2026-W11` (year-week)
- Sprint files live in `sprints/`
- The active sprint is set in `gojira.conf.ts` as `currentSprint`

---

## Epics

An **epic** is a large body of work that spans multiple tasks and potentially multiple sprints. Think of it as a theme or a feature area.

**When to create an epic:**
- The work has 3+ related tasks
- It spans more than one sprint
- You want to track progress on a feature as a whole

**Convention:**
- Epic IDs include an `E` prefix: `ENGINE-E001`, `PRESET-E002`
- Tasks link to their parent epic via the `parent` frontmatter field
- Epic files live in `epics/` and include a Dataview query showing child tasks

---

## Tasks

A **task** (also called a story or ticket) is a single unit of work that one person can complete, ideally within a sprint.

### Types

| Type | When to use |
|------|-------------|
| **story** | A feature or user-facing change. "As a user, I can..." |
| **bug** | Something is broken and needs fixing |
| **chore** | Technical work with no direct user impact (refactoring, infra, tooling) |

### Lifecycle (statuses)

Tasks flow through these statuses, always in order:

```
backlog → todo → in-progress → review → done
```

| Status | Meaning |
|--------|---------|
| **backlog** | Identified but not yet planned for a sprint. May lack detail. |
| **todo** | Committed to the current sprint. Ready to be picked up. |
| **in-progress** | Someone is actively working on it right now. |
| **review** | Work is done, awaiting code review or verification. |
| **done** | Shipped, merged, verified. No further action needed. |
| **canceled** | Dropped without being built: a superseded design or a product call. Reachable from any status. Like done, it does not carry over and does not block an epic close. |

**Rules:**
- Only move forward through statuses (no skipping, no going back unless something is genuinely reopened)
- Limit work-in-progress: try to have at most 1-2 tasks in `in-progress` per person
- If you're blocked, note it in the task body and add the blocker to `blocked_by`

---

## Story Points

Story points estimate the **relative effort** of a task — not hours, not days, just "how big is this compared to other tasks?"

### Sizing guide

| Points | Meaning | Example |
|--------|---------|---------|
| **1** | Trivial. A config change, a one-line fix. | Fix a typo in an error message |
| **2** | Small. Well-understood, minimal risk. | Add a new field to an existing type |
| **3** | Medium. Straightforward but some moving parts. | New CLI subcommand with validation |
| **5** | Large. Multiple files, some unknowns. | Integrate a new external API |
| **8** | Very large. Consider breaking it down. | New feature spanning multiple layers |

**If something feels like a 13+, break it into smaller tasks.** It means you don't understand it well enough yet.

Points are for planning, not performance measurement. They help predict how much work fits in a sprint (velocity).

### Velocity

**Velocity** = total story points completed per sprint. After a few sprints, you'll know roughly how many points the team can handle, which makes planning more accurate.

---

## Domains

Every task and epic belongs to a **domain** — a bounded area of the project. This keeps work organized and makes it easy to filter.

Domains are configured in `gojira.conf.ts`. Add new ones as the project evolves using `koji domain add <NAME>`.

---

## Ceremonies (adapted for a small team)

We don't do heavy Scrum. Here's what we actually do:

### Sprint Planning (start of sprint)
- Look at backlog, pick tasks for the sprint
- Set a sprint goal
- Assign owners where obvious, leave the rest for self-assignment
- Use `koji sprint new` and `koji task new` to formalize

### Backlog Grooming (mid-sprint)

Grooming is the act of keeping the backlog healthy so that sprint planning is smooth. Do it mid-sprint — don't wait until planning day to discover half the backlog is vague.

**What "groomed" means — a task is ready for a sprint when it has:**
- A clear title and description (someone else could pick it up)
- Acceptance criteria (how do we know it's done?)
- A story point estimate
- A domain assigned
- Dependencies identified (is anything blocking this?)

**What to do during grooming:**
- Walk through `backlog` tasks: `koji list --status backlog`
- For each task, ask: "Could someone start this tomorrow without asking questions?"
- If no — flesh out the description, add acceptance criteria, clarify scope
- If a task is too big (8+ points), break it into smaller tasks
- Remove or archive tasks that are no longer relevant
- Rough-prioritize: move the most important items to the top of the backlog

**Grooming is not planning.** You're not committing to anything — you're making sure the backlog is a menu of well-defined options for the next sprint.

### Daily Check-in
- No mandatory standup meeting. Instead, check the board:
  - `koji board` — what's the sprint looking like?
  - `koji list --status in-progress` — who's working on what?
- Flag blockers in task files (update `blocked_by` field)

### Sprint Close / Retro (end of sprint)
- Run `koji sprint close <ID>` to see carry-over
- Quick discussion: what went well, what didn't, what to change
- Move unfinished tasks to the next sprint or back to backlog

---

## Working with Koji

### CLI Quick Reference

```bash
# Tasks
koji task new -d ENGINE -t "Task title" -p 3 -a orsen
koji task move ENGINE-001 in-progress
koji task assign ENGINE-001 orsen
koji task show ENGINE-001

# Sprints
koji sprint new --id 2026-W14 --goal "Goal text" --start 2026-04-06
koji sprint close 2026-W13

# Epics
koji epic new -d ENGINE -t "Epic title"

# Views
koji list                          # all tasks
koji list --assignee orsen         # your tasks
koji list --domain ENGINE --status todo
koji board                         # kanban for current sprint
```

### In Obsidian

Open `vault/` as a vault and install the **Dataview** plugin. Then:
- **home** — your starting point, shows what's active
- **_views/board** — full Kanban board
- Click any task/epic/sprint note to see its full content and related items

### Editing Tasks Directly

You can always edit the markdown files directly — update frontmatter fields, add notes to the Description section, check off Acceptance Criteria. The CLI and Obsidian views read the same files.

---

## For LLMs

If you're an AI agent working in this repo:
- All structured data is in YAML frontmatter at the top of each `.md` file
- Use the CLI for mutations (creating tasks, changing status) — it handles ID generation and validation
- Use `koji list --ai` for a quick parseable overview of all tasks
- Task files are in `vault/tasks/`, sprints in `vault/sprints/`, epics in `vault/epics/`
- The frontmatter schema is defined in `src/types.ts`
