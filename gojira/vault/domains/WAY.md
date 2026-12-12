---
title: "WAY -- Wayfinding & Provisional"
aliases:
  - WAY
---
# WAY -- Wayfinding & Provisional

The provisional bucket. Work lands here when its real domain is still in the air —
during planning, grilling, or a `/wayfinder` map — and the honest answer to "which
domain?" is "not yet known".

WAY ids are permanent. A `WAY-007` that gets answered stays `WAY-007`, done, forever;
its answer spawns *new* tickets in the real domain rather than being renamed. The WAY
ticket is the audit trail for how the decision was reached.

Most WAY tickets are created with `--no-sprint`, so they carry `sprint: ''` and never
appear on the sprint board. See them with `koji list --all WAY`.

## Maps

```dataview
TABLE status, title
FROM "epics"
WHERE domain = "WAY"
SORT status ASC
```

## Open Tickets

```dataview
TABLE type, status, assignee, blocked_by, title
FROM "tasks"
WHERE domain = "WAY" AND status != "done"
SORT id ASC
```

## Resolved

```dataview
TABLE type, updated, title
FROM "tasks"
WHERE domain = "WAY" AND status = "done"
SORT updated DESC
```
