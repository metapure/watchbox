---
id: "{{ID}}"
sprint: "[[{{SPRINT}}]]"
date: "{{DATE}}"
---
# Retrospective -- {{SPRINT}}

## Velocity
- Committed: X points
- Delivered: Y points
- Carry-over: Z points

## What Shipped

```dataview
LIST title
FROM "tasks"
WHERE sprint = link("{{SPRINT}}") AND status = "done"
```

## What Carried Over

```dataview
LIST title
FROM "tasks"
WHERE sprint = link("{{SPRINT}}") AND status != "done" AND status != "canceled"
```

## What Went Well

- 

## What Didn't

- 

## Action Items

- 
