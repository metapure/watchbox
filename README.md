# watchbox

Local visualizer for three parallel Claude Code sessions (orchestrator, implementer, reviewer): who handed what to
whom, what each agent is doing, tokens and turn durations. Spec: `SPEC.md`.

![The graph: who handed what to whom, and what each session is doing right now](docs/screenshot-graph.png)

<details>
<summary>Agent cards, timeline with tokens per minute, and a ticket broken down by step phases</summary>

![Agent cards, the timeline and the ticket view](docs/screenshot-panels.png)

</details>

Both pictures are the built-in demo (`serve --demo`): synthetic data, no real project.

Node.js 22+, no dependencies, no build step.

The launcher and role prompts for the sessions it watches are in `harness/` (`harness/README.md`).

```
node bin/watchbox.js serve                      # http://127.0.0.1:7777, data in ~/.watchbox
node bin/watchbox.js serve --demo --speed 20    # demo scenario through the same pipeline, data in ~/.watchbox/demo
node bin/watchbox.js serve --demo --scenario pool --speed 20   # the same, one orchestrator with subagents (SPEC 2.7)
node bin/watchbox.js install <project-dir>      # hooks into <project-dir>/.claude/settings.local.json, with a backup
node bin/watchbox.js uninstall <project-dir>    # removes only watchbox hooks, with a backup
node bin/watchbox.js replay <events.jsonl>      # a recording: read-only, hooks get 404, clock stopped at the last event
npm test
```

Flags: `--port N`, `--data-dir DIR`, `--config FILE`, `--debug-raw` (writes raw hook payloads, code included, to
`<dataDir>/raw-<ts>.jsonl`, mode 0600; for debugging only, delete afterwards). `scripts/inspect-raw.js <file>` prints
the structure of such a capture without content.
`scripts/count-tokens.js <transcript | dir> ... [--events events.jsonl]` counts tokens straight from transcripts
(own parser, one count per `message.id`) and compares them per session with watchbox events.

Tokens: the card shows weighted tokens (`tokenWeights` in the config: input ×1, output ×5, cache read ×0.1, cache
creation ×1.25, the relative prices of the token types) and the share of each role by them. Not dollars, not a share
of the subscription limit (SPEC 7). Raw counts per type stay on the card.

Running sessions: start them after `install` (open question 5 is not verified).

Step phases (SPEC 6.6) are derived in the reducer from `note_write` and `handoff` events, not stored as `step_phase`
events (SPEC 4): a replay of an old file re-derives them with the current rules. `git commit` in Bash is not used
(command text is not stored); the `закоммичен` status covers it. When acceptance and the commit status land in one
write, `accept` is recorded with zero length right before `done`.

## Notifications

`serve` raises a macOS notification when an agent waits for you (SPEC 6.7):

- a permission prompt or a question;
- a role ends its turn without a message to another role and with no subagent running, or its turn fails;
- Claude Code's `idle_prompt`.

One notification per wait: a permission request and the notification that follows it give one. Sessions without a
role notify only for a permission or a question.

Sound only when the flow waits for you: a permission or a question, a failed turn, or a turn end when no other role of
the project is working. A turn end while another role works, and `idle_prompt`, are silent notifications. A turn that
ends while a background command of the session is still running is a silent notification too, with its own text: the
command's report wakes the session.

Only `serve` in live mode on macOS; nothing in `--demo`, `replay`, or for events read from `events.jsonl` on start.

Config: `"alerts": { "enabled": true, "on": ["input", "turnEnd", "idle"], "sound": "Glass" }`. `"enabled": false`
turns them off; `on` keeps only some reasons. `sound` names a macOS system sound; `""` makes notifications silent.
A user config replaces the `alerts` object whole.

Text: project, role, ticket, step and the kind of wait, for example `watchbox · acme-shop` /
`implementer: ждёт разрешения · TICKET-123 / 01-endpoint-x`. Nothing from prompts, messages or commands.

Limits:

- a click does not open watchbox (`display notification` cannot do that);
- macOS attributes them to the app that runs `osascript` (Script Editor), and they appear only if that is allowed in
  System Settings → Notifications. Observed on this machine (2026-12-13): `osascript` exits 0 with empty stderr, the
  notification shows in Notification Center with the Script Editor icon, and no permission prompt appeared;
- a background subagent's permission request notifies beside the session's own wait only if its `PermissionRequest`
  carries `agent_id` (not verified live);
- a session that started before the server, in a project without a notes folder, is named after the folder of its
  first hook, which follows the shell after `cd`;
- one server, one project: give each project its own `--port` and `--data-dir`. The page header and the tab title
  show the project of the session that started last; a notification names its own session's project. A log written
  before M7 names the project after the folder the session started in.

## Answers to open questions (SPEC 10)

Checked on 2026-12-05 with Claude Code hooks docs (code.claude.com/docs/en/hooks) and a live run of three sessions
in a sandbox project (`--debug-raw` capture plus transcripts).

1. **UserPromptSubmit for a busy recipient: yes.** The message is enqueued in the recipient's transcript
   (`queue-operation`/`enqueue`, then an `attachment` of type `queued_command`, no `dequeue`), and about 2 s later
   `UserPromptSubmit` fires with the `<cross-session-message>` prompt, inside the running turn: there is no `Stop`
   between the two prompts. watchbox treats such a prompt as a continuation of the open turn (`continued: true`).
2. **`to` before delivery.** In the live run `tool_input.to` was always the session name (`"implementer"`), so the
   arrow is drawn at send time; `uds:` sockets were not seen. `tool_input` keys: `to, summary, message, type,
   recipient, recipient_kind, content`. The body inside `<cross-session-message>` equals `SendMessage.message`
   after trimming (not byte for byte: surrounding newlines are added). Pairing by the hash of the
   whitespace-normalized body matched all 12 messages.
3. **Session name in the payload: yes.** `session_title` is in `SessionStart` and `UserPromptSubmit` when the
   session has a custom name (`--name`, `/rename`). Generated titles are not sent. The transcript `agent-name` record
   is the fallback. `SessionStart` also carries `model` (optional per docs).
4. **`notification_type` values (docs):** `permission_prompt`, `idle_prompt`, `auth_success`,
   `auth_storage_failure`, `elicitation_dialog`, `elicitation_url_dialog`, `elicitation_complete`,
   `elicitation_response`, `agent_needs_input`, `agent_completed`, `quota_auto_resume_fired`,
   `quota_auto_resume_stale`, `quota_auto_resume_disabled`, `plugin_notification`. "Needs input" =
   `permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input` and `PermissionRequest`;
   `idle_prompt` and `agent_completed` mean idle; the rest is informational. Seen live (second run, `default`
   permission mode): `PermissionRequest` followed by `Notification` with `permission_prompt`, and `idle_prompt`.
   `auto` mode raises no prompts at all.

Also observed live: the hook `cwd` follows the Bash shell, which keeps `cd` between calls. `PreToolUse` carries the
directory before the command, `PostToolUse` the one after. watchbox takes the project root from the first `cwd` of
a session (nearest ancestor with the notes root) and resolves a Bash command against the `cwd` of its `PreToolUse`.

Starting watchbox with an empty data dir while sessions run: the first hook of a session reads its transcript from
the start, so earlier tokens and message deliveries are imported (deliveries without a known send).

8. **Subagents (answered 2026-12-06).** Ordinary subagents (`Explore`, `general-purpose`) stay a line under their
   parent. A subagent whose type is another role is that role working in pool mode (SPEC 2.7): it gets one node per
   role inside a pool box under the orchestrator, not one node per `agent_id`, since the id changes from run to run.
   Checked on a live run of the pool flow (one orchestrator session, implementer and reviewer as background
   subagents, resumed with `SendMessage` to their id).
