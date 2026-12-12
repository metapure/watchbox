---
id: WB-015
aliases:
  - WB-015
title: >-
  How are spec-check, fix rounds and accepted vs committed expressed over six
  koji statuses?
type: grilling
status: backlog
domain: WB
assignee: ''
sprint: ''
parent: '[[WB-E001-koji-as-the-harness-state-layer|WB-E001]]'
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/backlog
  - type/grilling
created: '2026-12-12'
updated: '2026-12-12'
---

## Question

Notes protocol states: `ТЗ готово`, `в работе`, `на ревью`, `правки, раунд N`, `принят`, `закоммичен <sha>`, plus an optional spec check before work. koji has backlog, todo, in-progress, review, done, canceled.

Options: (a) map coarsely (todo = spec ready, in-progress = work or fixes, review, done = committed) and keep the round and the commit sha in the body or in a tag such as `round/2`; (b) add statuses to this vault's config; (c) add frontmatter fields upstream in metakoji.

Tags outside koji's own namespaces survive every write (tags.ts), so (a) with tags needs no engine change.


