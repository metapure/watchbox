---
id: "{{ID}}"
aliases:
  - "{{ID}}"
title: "{{TITLE}}"
domain: "{{DOMAIN}}"
status: active
created: "{{DATE}}"
---

## Overview


## Tasks

```dataview
TABLE status, assignee, sprint, points, title
FROM "tasks"
WHERE parent = this.file.link
SORT status ASC
```
