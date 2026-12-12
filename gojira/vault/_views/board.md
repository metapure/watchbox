---
title: Sprint Board
---

## Backlog

```dataview
TABLE assignee, points, title
FROM "tasks"
WHERE status = "backlog"
SORT domain ASC, id ASC
```

## Todo

```dataview
TABLE assignee, points, title
FROM "tasks"
WHERE status = "todo"
SORT domain ASC, id ASC
```

## In Progress

```dataview
TABLE assignee, points, title
FROM "tasks"
WHERE status = "in-progress"
SORT domain ASC, id ASC
```

## Review

```dataview
TABLE assignee, points, title
FROM "tasks"
WHERE status = "review"
SORT domain ASC, id ASC
```

## Done

```dataview
TABLE assignee, points, title
FROM "tasks"
WHERE status = "done"
SORT domain ASC, id ASC
```

## Canceled

```dataview
TABLE assignee, points, title
FROM "tasks"
WHERE status = "canceled"
SORT domain ASC, id ASC
```
