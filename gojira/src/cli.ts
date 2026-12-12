#!/usr/bin/env node

import { taskNew, taskMove, taskRetype, taskAssign, taskShow, taskSync, taskEdit, taskBlock, taskUnblock, taskResolve } from './lib/task.js';
import { sprintNew, sprintClose, sprintCarry } from './lib/sprint.js';
import { epicNew, epicList, epicShow, epicAssign, epicClose } from './lib/epic.js';
import { knowNew, knowList, knowShow, knowEdit, knowDump, knowSync } from './lib/knowledge.js';
import { list, board } from './lib/list.js';
import { wayNew, wayTicket, wayFrontier, wayShow } from './lib/way.js';
import { search } from './lib/search.js';
import { migrateLinks } from './lib/migrate.js';
import { setAiMode } from './lib/ai-mode.js';
import { getConfig } from './lib/config.js';
import { TASK_ID_RE, EPIC_ID_RE, KNOWLEDGE_ID_RE } from './lib/id.js';
import { spawnSync } from 'node:child_process';
import { domainList, domainAdd, domainRemove, rebuild, autoUpgrade } from './lib/domain.js';

type Handler = (args: string[]) => Promise<void>;
type CommandGroup = Record<string, Handler | string | undefined>;

const CMD_ALIASES: Record<string, string> = {
  t: 'task', s: 'sprint', e: 'epic', k: 'know', l: 'list', ls: 'list', b: 'board', domains: 'domain', move: 'mv',
  find: 'search', f: 'search', w: 'way',
};

const SUB_ALIASES: Record<string, Record<string, string>> = {
  task: { n: 'new', m: 'move', rt: 'retype', a: 'assign', s: 'show', e: 'edit', b: 'block', ub: 'unblock', r: 'resolve' },
  sprint: { n: 'new', c: 'close', k: 'carry' },
  epic: { n: 'new', l: 'list', ls: 'list', s: 'show', a: 'assign', c: 'close' },
  domain: { l: 'list', ls: 'list', n: 'new', remove: 'rm' },
  know: { n: 'new', l: 'list', ls: 'list', s: 'show', e: 'edit', d: 'dump' },
  way: { n: 'new', t: 'ticket', f: 'frontier', s: 'show' },
};

const HELP = `
gojira — Obsidian-powered sprint board CLI

Usage: koji <command> [subcommand] [options]

Commands:
  task new   | t n   Create a new task
  task move  | t m   Change task status
  task retype| t rt  Change task type (story, bug, chore, errand, …)
  task assign| t a   Claim a task (--clear to release)
  task show  | t s   Display task contents
  task edit  | t e   Open task in $EDITOR
  task block | t b   Add blocking edges (blocked_by)
  task unblock|t ub  Remove blocking edges
  task resolve|t r   Answer a decision ticket, close it, index it
  task sync         Rebuild tags from frontmatter fields

  sprint new  | s n   Create a new sprint
  sprint close| s c   Close sprint, show carry-over
  sprint carry| s k   Move carry-over tasks to current sprint

  epic new   | e n   Create a new epic
  epic list  | e l   List all epics
  epic show  | e s   Display epic details + child tasks
  epic assign| e a   Assign task(s) to an epic
  epic close | e c   Close a fully-done epic

  know new   | k n   Create a knowledge entry
  know list  | k l   List knowledge entries
  know show  | k s   Show knowledge entry
  know edit  | k e   Open entry in $EDITOR
  know dump  | k d   Compact knowledge dump (LLM context)
  know sync         Rebuild knowledge tags

  way new    | w n   Create a wayfinding map (an epic of decision tickets)
  way ticket | w t   Add a decision ticket to a map
  way frontier|w f   Show what is takeable on a map right now
  way show   | w s   Load a map at low resolution

  list       | l, ls List tasks (current sprint by default)
  board      | b     Kanban-style board view
  search     | find, f  Hybrid text + semantic search across all tasks/epics/knowledge
  domain     |domains List / add / remove domains
  upgrade            Rebuild CLI from source (skips if unchanged; --force to override)

Quick shortcuts:
  koji PAY                   List tasks for domain (bare domain auto-detected)
  koji backlog               List tasks by status (backlog, todo, in-progress, review, done, canceled)
  koji PAY-001               Show task (bare ID auto-detected)
  koji PAY-E002              Show epic (bare ID auto-detected)
  koji K-001                 Show knowledge entry (bare ID auto-detected)
  koji done PAY-001          Move task to done
  koji canceled PAY-001      Move task to canceled (dropped, not built)
  koji review PAY-001        Move task to review
  koji todo PAY-001          Move task to todo
  koji in-progress PAY-001   Move task to in-progress
  koji mv PAY-001 review     Move task to any status
  koji open PAY-001          Open task in $EDITOR
  koji view PAY-001          Show task in terminal
  koji @mark                 List tasks assigned to mark
  koji epics                 List all epics
  koji epics PAY             List PAY domain epics

Filters (combine freely):
  koji ls MOBILE              List MOBILE domain tasks
  koji l in-progress @mark    List in-progress tasks assigned to mark
  koji l PAY bug              List PAY domain bugs
  koji l --all                List across all sprints
  koji b AUTH                 Board filtered to AUTH domain

Smart positional args — domains, statuses, types, and @assignee
are auto-detected. Named flags (--domain, --status, etc.) still work.

Global flags:
  --ai              Machine-readable markdown output (no colors/decorations)
                    Also activatable via KOJI_AI=1 env var

Run any command with --help for details.
`;

const TASK_HELP = `
Usage: koji task <subcommand> [options]

Subcommands:
  new    | n   Create a new task
  move   | m   Change task status          koji t m AUTH-001 done
  retype | rt  Change task type            koji t rt AUTH-001 chore
  assign | a   Claim / release a task      koji t a AUTH-001 mark
               (release with: koji t a AUTH-001 --clear)
  show   | s   Display task contents       koji t s AUTH-001
  edit   | e   Open task in $EDITOR        koji t e AUTH-001
  block  | b   Add blocking edges          koji t b AUTH-002 AUTH-001
  unblock| ub  Remove blocking edges       koji t ub AUTH-002 --all
  resolve| r   Answer + close a ticket     koji t r AUTH-001 -A "Because X"
  sync         Rebuild tags from frontmatter

Resolve:
  Appends "## Resolution" to the body, closes the ticket, and adds one line to the
  parent epic's "## Decisions" index. Add --know to also mint a knowledge entry
  (category: decision) linked back to the ticket.

Blocking:
  A task is unblocked when every id in its blocked_by is done. Self-blocks and
  cycles are rejected. Find takeable work with: koji list --unblocked --unassigned
`;

const WAY_HELP = `
Usage: koji way <subcommand> [options]

Wayfinding — plan an effort too big for one session as a map of decision tickets,
resolved one at a time until the route is clear. The map is an epic; its tickets are
tasks parented to it, carrying no sprint so they stay off the board.

Subcommands:
  new      | n   Create a map        koji w n -t "Fee snapshots × carve" --dest "..."
  ticket   | t   Add a ticket        koji w t WAY-E001 -t "Where is it computed?"
  frontier | f   What is takeable    koji w f WAY-E001 --ai
  show     | s   Load the map        koji w s WAY-E001 --ai

Flags:
  new       -t/--title (required), -d/--domain (default WAY), --dest
  ticket    -t/--title (required), --kind, -d/--domain, --blocked-by (repeatable)
  frontier  --all-open   Also show blocked and claimed tickets

Ticket kinds: research | prototype | grilling | errand   (default: grilling)
  errand is manual work that unblocks a decision. "task" is accepted as an alias.

The rest of the protocol uses the ordinary task commands:
  koji task assign <ID> <you>     Claim — the session's first write
  koji task assign <ID> --clear   Release a claim taken by mistake
  koji task block <ID> <ID...>    Wire blocking edges
  koji task resolve <ID> -A "..." Answer, close, index on the map

Note: "koji way" is this command group, so it prints this help rather than listing
the WAY domain. Use "koji list WAY --all" for that — the --all matters, since
wayfinding tickets carry no sprint and the default listing is sprint-scoped.
`;

const SPRINT_HELP = `
Usage: koji sprint <subcommand> [options]

Subcommands:
  new   | n   Create a new sprint
  close | c   Close sprint, show carry-over
  carry | k   Move carry-over tasks to current sprint (sets carried_from)

Examples:
  koji sprint carry              Move all carry-over from all closed sprints
  koji sprint carry 2026-W11     Move only W11 carry-over to current sprint
`;

const LIST_HELP = `
Usage: koji list [filters] [options]

Filters (positional — auto-detected):
  AUTH              Domain name
  in-progress       Status (backlog, todo, in-progress, review, done, canceled)
  bug               Type (story, bug, chore, research, prototype, grilling, errand)
  @mark             Assignee

Named flags:
  --domain, -d      Filter by domain
  --status          Filter by status
  --type, -t        Filter by type
  --assignee, -a    Filter by assignee
  --sprint, -s      Filter by sprint (default: current sprint)
  --orphan          Show only tasks without a parent epic
  --parent          Show only children of an epic
  --unassigned      Show only unclaimed tasks
  --unblocked       Show only tasks whose blockers are all done
  --blocked         Show only tasks with at least one open blocker
  --all             Show tasks across all sprints

Examples:
  koji list                    Current sprint, all tasks
  koji l AUTH in-progress      AUTH domain, in-progress status
  koji l @mark bug             Bugs assigned to mark
  koji l --all                 Everything across all sprints
  koji l --orphan --all        Orphan tasks across all sprints
  koji l --all --parent PAY-E008 --unblocked --unassigned
                               The frontier of an epic — what is takeable now
`;

const BOARD_HELP = `
Usage: koji board [filters] [options]

Filters (positional — auto-detected):
  AUTH              Domain name
  @mark             Assignee

Named flags:
  --sprint, -s      Sprint ID (default: current sprint)
  --domain, -d      Filter by domain
  --assignee, -a    Filter by assignee

Examples:
  koji board                   Current sprint kanban
  koji b AUTH                  Board filtered to AUTH domain
  koji b @mark                 Board for mark's tasks only
`;

const EPIC_HELP = `
Usage: koji epic <subcommand> [options]

Subcommands:
  new    | n   Create a new epic            koji e n -d AUTH -t "Title"
  list   | l   List all epics               koji e l
  show   | s   Display epic + child tasks   koji e s AUTH-E001
  assign | a   Assign task(s) to an epic    koji e a PAY-E002 PAY-001 PAY-002
  close  | c   Close a fully-done epic      koji e c KYC-E001

List filters:
  AUTH              Domain name (positional)
  --domain, -d      Filter by domain

Examples:
  koji e l                          All epics
  koji e l PAY                      PAY domain epics only
  koji e s PAY-E002                 Show epic details
  koji e a PAY-E002 PAY-001         Assign PAY-001 to PAY-E002
  koji e a INFRA-E002 INFRA-011 INFRA-012   Bulk assign
`;

const DOMAIN_HELP = `
Usage: koji domain <subcommand> [options]

Subcommands:
  list   | ls, l   List all configured domains
  add    | n       Add a new domain              koji domain add BILLING
  rm     | remove  Remove a domain               koji domain rm BILLING

After add/rm the CLI auto-rebuilds so the change is immediately available.
`;

const SEARCH_HELP = `
Usage: koji search <query> [filters] [options]

Hybrid search across all tasks and epics using full-text (minisearch)
and semantic (granite-embedding) engines.

Filters (positional — auto-detected, same as list):
  CARDS             Domain name
  backlog           Status (backlog, todo, in-progress, review, done, canceled)
  bug               Type (story, bug, chore)

Named flags:
  --status          Filter by status
  --domain, -d      Filter by domain
  --type, -t        Filter by type
  --text-only       Skip semantic search, use full-text only (fast)
  --semantic-only   Skip text search, use semantic only (for comparison)
  --limit, -n <N>   Max results to show (default: 10)

Aliases: find, f

Examples:
  koji search "restructure application"                Hybrid search
  koji search "card fees" --text-only                  Text-only (no model)
  koji search "something about KYC" -n 5              Limit to 5 results
  koji search backlog "fee config"                     Only backlog tasks
  koji search INFRA "legacy cleanup"                   Only INFRA domain
  koji search "card limits" --status todo --domain CARDS  Combined filters
  koji find "reorganize folders"                       Alias
`;

const KNOW_HELP = `
Usage: koji know <subcommand> [options]

Subcommands:
  new    | n   Create a knowledge entry     koji k n -t "recharge" -d CARDS
  list   | l   List entries (filterable)    koji k l CARDS
  show   | s   Show entry contents          koji k s K-001
  edit   | e   Open entry in $EDITOR        koji k e K-001
  dump   | d   Compact dump for LLM context koji k d
  sync         Rebuild tags from frontmatter

Categories: concept, pattern, flow, rule, decision

Examples:
  koji know new -t "recharge" -d CARDS -c concept
  koji know list CARDS                    CARDS domain entries
  koji know list --category pattern       All patterns
  koji know dump                          Full knowledge dump
  koji know dump CARDS                    CARDS domain only
  koji K-001                              Show entry (bare ID)
`;

const GROUP_HELP: Record<string, string> = { task: TASK_HELP, sprint: SPRINT_HELP, epic: EPIC_HELP, domain: DOMAIN_HELP, know: KNOW_HELP, way: WAY_HELP };

function statusShortcut(status: string): Handler {
  return async (args: string[]): Promise<void> => {
    if (args.length && TASK_ID_RE.test(args[0])) {
      await taskMove([args[0], status]);
      return;
    }
    await list(args.length ? [status, ...args] : [status]);
  };
}

const commands: Record<string, Record<string, Handler | string | undefined>> = {
  task: {
    new: taskNew,
    move: taskMove,
    retype: taskRetype,
    assign: taskAssign,
    show: taskShow,
    edit: taskEdit,
    block: taskBlock,
    unblock: taskUnblock,
    resolve: taskResolve,
    sync: taskSync,
  },
  sprint: {
    new: sprintNew,
    close: sprintClose,
    carry: sprintCarry,
  },
  epic: {
    new: epicNew,
    list: epicList,
    show: epicShow,
    assign: epicAssign,
    close: epicClose,
  },
  know: {
    new: knowNew,
    list: knowList,
    show: knowShow,
    edit: knowEdit,
    dump: knowDump,
    sync: knowSync,
  },
  way: {
    new: wayNew,
    ticket: wayTicket,
    frontier: wayFrontier,
    show: wayShow,
  },
  list: { _default: list, _help: LIST_HELP },
  board: { _default: board, _help: BOARD_HELP },
  search: { _default: search, _help: SEARCH_HELP },
  done: { _default: statusShortcut('done') },
  canceled: { _default: statusShortcut('canceled') },
  review: { _default: statusShortcut('review') },
  todo: { _default: statusShortcut('todo') },
  'in-progress': { _default: statusShortcut('in-progress') },
  mv: { _default: async (args: string[]) => taskMove(args) },
  epics: { _default: async (args: string[]) => epicList(args) },
  open: { _default: async (args: string[]) => taskEdit(args) },
  view: { _default: async (args: string[]) => taskShow(args) },
  'migrate-links': { _default: migrateLinks },
  upgrade: { _default: async (args: string[]) => rebuild(args.includes('--force') || args.includes('-f')) },
  domain: {
    list: async () => domainList(),
    add: async (args: string[]) => domainAdd(args),
    rm: async (args: string[]) => domainRemove(args),
  },
};

function resolveAlias(raw: string, map: Record<string, string>): string {
  return map[raw] || raw;
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const aiFlag = rawArgs.includes('--ai') || process.env.KOJI_AI === '1';
  const args = rawArgs.filter((a) => a !== '--ai');

  if (aiFlag) {
    setAiMode(true);
    process.env.NO_COLOR = '1';
  }

  let [command, subcommand, ...rest] = args;

  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log(HELP.trim());
    process.exit(0);
  }

  command = resolveAlias(command, CMD_ALIASES);

  if (command !== 'upgrade') {
    const rebuilt = await autoUpgrade();
    if (rebuilt) {
      const result = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit' });
      process.exit(result.status ?? 1);
    }
  }

  const group = commands[command];
  if (!group) {
    // K-NNN matches both KNOWLEDGE_ID_RE and TASK_ID_RE — check knowledge first
    if (KNOWLEDGE_ID_RE.test(command)) {
      await knowShow([command]);
      return;
    }
    if (EPIC_ID_RE.test(command)) {
      await epicShow([command]);
      return;
    }
    if (TASK_ID_RE.test(command)) {
      await taskShow([command]);
      return;
    }
    const config = getConfig();
    if (config.domains.includes(command.toUpperCase())) {
      const allArgs = [command, subcommand, ...rest].filter(Boolean);
      await list(allArgs);
      return;
    }
    if (config.statuses.includes(command.toLowerCase())) {
      const allArgs = [command, subcommand, ...rest].filter(Boolean);
      await list(allArgs);
      return;
    }
    if (command.startsWith('@') && command.length > 1) {
      const allArgs = [command, subcommand, ...rest].filter(Boolean);
      await list(allArgs);
      return;
    }
    console.error(`Unknown command: ${command}`);
    console.log(HELP.trim());
    process.exit(1);
  }

  if (group._default) {
    const allArgs = [subcommand, ...rest].filter(Boolean);
    if (allArgs.includes('--help') || allArgs.includes('-h')) {
      console.log((typeof group._help === 'string' ? group._help : HELP).trim());
      process.exit(0);
    }
    await (group._default as Handler)(allArgs);
    return;
  }

  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    const help = GROUP_HELP[command];
    if (help) {
      console.log(help.trim());
    } else {
      const subs = Object.keys(group).join(', ');
      console.error(`Usage: koji ${command} <${subs}> [options]`);
    }
    process.exit(subcommand ? 0 : 1);
  }

  subcommand = resolveAlias(subcommand, SUB_ALIASES[command] || {});

  const handler = group[subcommand] as Handler | undefined;
  if (!handler) {
    const subs = Object.keys(group).join(', ');
    console.error(`Unknown subcommand: ${command} ${subcommand}`);
    console.error(`Available: ${subs}`);
    process.exit(1);
  }

  await handler(rest);
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
