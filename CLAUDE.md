# CLAUDE.md

Guidance for Claude Code in this repository.

## What this is

watchbox: a local, single-user visualizer for three parallel Claude Code sessions (orchestrator, implementer,
reviewer). Hooks in a target project POST events to a local server; the browser shows who handed what to whom,
what each agent is doing, tokens and durations. The full spec is `SPEC.md`. It is the source of truth: read it
before any work, and quote its section numbers in plans and reports.

## How we work

- Milestones M1-M4 from `SPEC.md` section 9, one at a time. Before a milestone: a short plan (files, order, how each
  acceptance criterion gets checked), then wait for the user's go-ahead. After it: run the checks, report each
  criterion as done / not done / how checked, then stop. Never start the next milestone without the user's word.
- Spec unclear or self-contradictory: ask, don't guess. Open questions in `SPEC.md` section 10 are not decided
  silently; when an answer is found (M2), write it into `README.md` and say so.
- Surgical changes: every changed line traces to the current milestone. No speculative helpers, no "for later" files.
- Commit at the end of a milestone when the user asks. Subject style: `feat(m1): what changed`. No Claude
  attribution trailers. Never push unless told.

## Stack and rules

- Node.js 22+, ESM, plain JavaScript with JSDoc and `// @ts-check`. No build step.
- Zero runtime dependencies: `node:http`, `node:fs`, `node:path`, `node:crypto`, `node:os`, `node:url`,
  `node:child_process` (`osascript` only, SPEC 6.7), `node:test`. Adding any npm package needs the user's approval
  first. No CDN, no frontend framework, no bundler.
- One command runs everything: `node bin/watchbox.js` (`serve`, `serve --demo`, `install`, `uninstall`, `replay`).
- The reducer (`src/state.js`) is shared by server and browser: keep it free of Node-only imports.
- No database. State is rebuilt from `events.jsonl` on start.

Proposed layout (adjust in the M1 plan if needed):

```
bin/watchbox.js        CLI entry
src/server.js          POST /hook, GET /events (SSE), GET /api/*, static files
src/normalize.js       raw hook payload -> normalized events (SPEC section 4)
src/roles.js           session -> role
src/notes.js           notes paths, routes, markers, write/read by file stat diff (SPEC section 5)
src/handoffs.js        message and file handoff pairing
src/transcripts.js     incremental JSONL tailer, usage dedupe by message.id
src/store.js           events.jsonl append, rotation, replay
src/alerts.js          macOS notifications when an agent waits for the human (SPEC 6.7)
src/state.js           reducer, shared with the browser
src/install.js         install / uninstall into <project>/.claude/settings.local.json
src/demo.js            demo scenario: raw hook payloads + synthetic transcripts through the same pipeline
public/                index.html, app.js, style.css
watchbox.config.json   default config (SPEC section 2.6)
test/                  node --test
```

## Task tracker (koji)

Tickets live in `gojira/vault/` as Markdown, driven by the `koji` CLI (`node gojira/dist/cli.js` when the shell
alias is absent). `koji --help` is the command reference; add `--ai` for plain output. Domain `WB` for work on
watchbox, `WAY` for wayfinding maps. Never edit vault frontmatter by hand: use the CLI. Vault changes are shared
only once committed.

`gojira/` is a vendored tool (source: `metapure/koji`, version in `gojira/.gojira-engine-version`) with its own
`package.json` and dependencies. It is not part of watchbox: the zero-dependency rule below does not apply to it,
watchbox code never imports from it, and it is not edited here (changes go upstream and are re-vendored).

## Harness

`harness/` holds the launcher and the four role prompts of the flow watchbox visualizes (`harness/README.md`).
They are installed as links into `~/.claude/agents` and `~/.local/bin`, so an edit here changes how every new
session on this machine behaves. The prompts and `watchbox.config.json` share a contract (paths, markers, session
names): change both sides in one step. watchbox code never reads `harness/`.

## Hard constraints

- Privacy (SPEC section 8): never persist `tool_input.content`, `new_string`, `tool_response`, Bash command text or
  user prompts. Only paths, tool names, skill names, durations, markers and short snippets of notes and
  inter-session messages (`snippetChars`). Tests must prove that a marker string planted in payload content never
  reaches `events.jsonl`.
- The server binds `127.0.0.1` only and checks the `Host` header. No outbound network calls from server or UI.
- watchbox never writes into a target project except `install` / `uninstall` touching
  `<project>/.claude/settings.local.json`, always with a backup, idempotent, preserving foreign hooks and keys.
- Hooks are `async: true` command hooks with `curl -m 1 … || true`: an agent must never notice when watchbox is down.
- Transcript JSONL format is undocumented: parse every line in `try`, skip unknown record types, dedupe usage by
  `message.id` (one model reply is written as several lines with the same id and usage).

## Checks

- `npm test` before every report (`node --test "test/*.test.js"`; a bare `node --test` also picks up `gojira/test/`).
- M1 onward: `node bin/watchbox.js serve --demo --speed 20` and look at the page in a browser.
- Fixtures in `test/fixtures/` are synthetic and anonymized (`TICKET-123`, "implement endpoint X"). Never paste real
  transcripts, code or ticket text from other projects into this repo.

## Writing style

Code comments, README and reports: short and concrete, no filler. Comments explain why, not what. UI text lives in
one file so the language can change later.
