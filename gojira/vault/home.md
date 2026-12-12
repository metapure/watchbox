---
title: Gojira Home
---

# Gojira

Sprint board for this project. Use the CLI (`koji`) to create and manage work, or open this vault in Obsidian.

---

## Current Sprint

```dataview
TABLE goal, start, end, status
FROM "sprints"
WHERE status = "active"
SORT start DESC
LIMIT 1
```

## In Progress

```dataview
TABLE assignee, points, domain, title
FROM "tasks"
WHERE status = "in-progress"
SORT domain ASC, id ASC
```

## In Review

```dataview
TABLE assignee, points, domain, title
FROM "tasks"
WHERE status = "review"
SORT domain ASC, id ASC
```

## Blocked

```dataview
TABLE assignee, points, title, blocked_by
FROM "tasks"
WHERE length(blocked_by) > 0 AND status != "done"
SORT id ASC
```
