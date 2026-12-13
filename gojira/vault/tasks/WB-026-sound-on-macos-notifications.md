---
id: WB-026
aliases:
  - WB-026
title: Sound on macOS notifications
type: story
status: in-progress
domain: WB
assignee: ''
sprint: ''
parent: ''
points: 0
blocked_by: []
tags:
  - domain/WB
  - status/in-progress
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
| 01 | `01-sound` | `alerts.sound` in the config (default `Glass`, empty = silent), passed to `osascript` as argv; SPEC 2.6, 6.7, 9, README, tests. | no | accepted |

## Decisions

- 2026-12-13: one sound for all three reasons, named by `alerts.sound`; default `Glass`; `""` or `false` keeps the
  old silent behaviour. Why: the human asked for a quick fix; one key is the smallest way to keep silence possible.

## To continue

The human hears the sound only after the watchbox server on port 7778 is restarted with the new code.

## Outcome

