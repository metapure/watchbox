---
id: WB-026
aliases:
  - WB-026
title: Sound on macOS notifications
type: story
status: review
domain: WB
assignee: ''
sprint: ''
parent: ''
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/review
  - type/story
created: '2026-12-13'
updated: '2026-12-13'
---

## Goal

A macOS notification from watchbox plays a sound, so an agent waiting for the human is heard and not only seen in
Notification Center. Today `display notification` runs without `sound name` and is silent.

## Constraints

- SPEC 6.7 is the contract: the SPEC text changes in the same step as the code.
- Zero dependencies; `osascript` only. The script stays a constant, every value goes through argv.
- Privacy (SPEC 8): the sound name comes from the config, never from an event.
- A user config replaces the `alerts` object whole, so a missing `sound` must still give the default.

## Evidence

Seen on 2026-12-13 in a live run: notifications for a question and for a silent turn end appeared without sound;
system output was not muted (alert volume 100). `src/alerts.js` `SCRIPT` has no `sound name`.

## Steps

| # | Step | One line | QA | State |
|---|---|---|---|---|
| 01 | `01-sound` | `alerts.sound` in the config (default `Glass`, empty = silent), passed to `osascript` as argv; SPEC 2.6, 6.7, 9, README, tests. | no | committed 79ad5f3 |

## Decisions

- 2026-12-13: one sound for all three reasons, named by `alerts.sound`; default `Glass`; `""` or `false` keeps the
  old silent behaviour. Why: the human asked for a quick fix; one key is the smallest way to keep silence possible.

## To continue

Nothing is in flight. A running watchbox server keeps the old silent script until it is restarted.

## Outcome

Built, as part of M7 (SPEC 2.6, 6.7, 9), commit `79ad5f3`: config key `alerts.sound`, default `Glass`. The name
reaches `osascript` as a third argument of a second constant script with `sound name`; `""`, `false` or another
non-string keeps the old script and silence; a user config without the key still gets `Glass`. SPEC, README and
tests updated; 129 tests.

Left out: a sound per reason, volume, a check that the sound name exists.

Heard by the human on 2026-12-13: after a restart of the live server, a question from the orchestrator raised a
notification with the `Glass` sound, through real hooks. Not checked on screen: `sound: ""` staying silent.

