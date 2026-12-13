# harness

The multi-session flow that watchbox visualizes: a launcher and four role prompts. watchbox itself only watches;
this folder is what starts the sessions and tells them how to work.

```
harness/install.sh             # link prompts into ~/.claude/agents and the launcher into ~/.local/bin
harness/install.sh --uninstall # remove those links
```

Then, inside any project:

```
harness [--qa] [--print]   # start a watchbox for the project, install its hooks, open one session per role
harness run <role>         # one session in this terminal: orchestrator | implementer | reviewer | qa
harness status | stop | restart | uninstall
```

Needs zsh, the `claude` CLI and Node.js 22+. Tabs open by themselves in Warp; elsewhere `harness` prints the
commands to run. Each project gets its own port (from 7778) and data dir (`~/.watchbox/projects/<project>/`).

## Files

- `bin/harness`: the launcher. Finds watchbox from its own location; `WATCHBOX_HOME` overrides.
- `agents/orchestrator.md`: plans, writes specs, triages findings, accepts steps. Writes no code.
- `agents/implementer.md`, `agents/reviewer.md`, `agents/qa.md`: the other roles.
- Models: the orchestrator, implementer and reviewer keep the model in their frontmatter and hand breadth work
  (finding code, collecting facts) to Sonnet `Explore` workers; `qa` runs on Sonnet.

A project may override a role with its own `.claude/agents/<role>.md`.

## Contract with watchbox

The prompts and `watchbox.config.json` must agree, change them together:

- paths: `.claude/notes/<ID>/steps/<NN-name>/{spec,report,review,qa}.md` (`notesRoot`, `routes`);
- markers: the status line, verdicts, round and finding headings, in Russian (`markers`);
- session names: `<project>-<role>` (`roles`, written per project by the launcher).

## Task tracker

The orchestrator keeps the ticket (goal, steps, decisions, what is needed to continue) in koji when the project
has a `gojira/` directory, and in `.claude/notes/<ID>/<ID>.md` otherwise. Step files stay under `.claude/notes`
in both cases, so watchbox sees the same thing.
