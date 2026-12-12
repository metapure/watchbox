---
id: WB-019
aliases:
  - WB-019
title: What happens to the Russian markers once status is frontmatter?
type: grilling
status: canceled
domain: WB
assignee: ''
sprint: ''
parent: '[[WB-E001-koji-as-the-harness-state-layer|WB-E001]]'
points: 0
blocked_by:
  - '[[WB-015-how-are-spec-check-fix-rounds-and-accepted-vs-comm|WB-015]]'
  - '[[WB-018-how-can-watchbox-see-koji-writes-cli-commands-in-b|WB-018]]'
tags:
  - domain/WB
  - status/canceled
  - type/grilling
created: '2026-12-12'
updated: '2026-12-12'
---

## Question

Markers in `watchbox.config.json` (`Статус:`, `Вердикт:`, `## Правки, раунд N`, `## Приёмка`) drive the step phases of SPEC 6.6. If step status moves to koji frontmatter, some markers lose their source. Decide which stay (review verdict and finding labels live in review.md, which stays in notes), which are replaced by frontmatter, and whether both protocols must be supported at once (another project still runs the notes protocol). Touches WB-009 (marker language in config presets).

## Canceled

Not needed: status markers stay in spec.md. Marker language is WB-009.
