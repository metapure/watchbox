---
id: "{{ID}}"
aliases:
  - "{{ID}}"
goal: "{{GOAL}}"
status: active
start: "{{START}}"
end: "{{END}}"
created: "{{DATE}}"
---

## Sprint Goal

{{GOAL}}

## Tasks

```dataview
TABLE status, assignee, points, title
FROM "tasks"
WHERE sprint = this.file.link
SORT status ASC
```

## Carry-over

Items not completed by sprint end.

```dataview
TABLE status, assignee, points, title
FROM "tasks"
WHERE sprint = this.file.link AND status != "done" AND status != "canceled"
SORT points DESC
```
