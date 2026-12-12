---
date: "{{DATE}}"
---
# Standup -- {{DATE}}

## Yesterday

- 

## Today

- 

## Blockers

- 

## Active Tasks

```dataview
LIST title
FROM "tasks"
WHERE status = "in-progress"
SORT assignee ASC
```
