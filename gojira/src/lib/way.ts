import { parseArgs } from 'node:util';
import path from 'node:path';
import type { EpicData, TaskData } from '../types.js';
import { getConfig, vaultPath, isClosed } from './config.js';
import { normalizeEpicId, findFileById, buildStemLookup } from './id.js';
import { read, stripWikilink, stripBodyWikilinks, stripDataviewBlocks } from './frontmatter.js';
import { createEpic, EPIC_TASKS_SECTION } from './epic.js';
import { createTask, taskBlock } from './task.js';
import { loadTasks } from './list.js';
import { table, progressBar } from './format.js';
import { bold, dim, colorStatus, colorType } from './color.js';
import { isAiMode } from './ai-mode.js';

/**
 * The wayfinding ticket types.
 *
 * `errand` is what the wayfinder skill calls `task` — renamed because `task` is the
 * genus in this vault, so a species by the same name would be ambiguous. The skill's
 * own name is accepted as an alias so an agent reading its SKILL.md never hits an error.
 */
const KINDS = ['research', 'prototype', 'grilling', 'errand'];
const KIND_ALIASES: Record<string, string> = { task: 'errand' };

const DEFAULT_MAP_DOMAIN = 'WAY';

function resolveMapId(raw: string): string {
  const config = getConfig();
  const result = normalizeEpicId(raw, config.domains);
  if (result.error) {
    console.error(result.error);
    process.exit(2);
  }
  if (result.ambiguous) {
    console.error(`Ambiguous map ID "${raw}". Did you mean one of: ${result.candidates.join(', ')}?`);
    process.exit(2);
  }
  return result.id!;
}

async function loadMap(raw: string): Promise<{ id: string; filePath: string; data: EpicData; content: string }> {
  const id = resolveMapId(raw);
  const filePath = await findFileById(vaultPath('epics'), id);
  if (!filePath) {
    console.error(`Map not found: ${id}`);
    process.exit(2);
  }
  const file = await read<EpicData>(filePath);
  return { id, filePath, data: file.data, content: file.content };
}

/** All children of a map, regardless of sprint or status. */
function mapTickets(mapId: string, extra: Record<string, unknown> = {}): Promise<TaskData[]> {
  return loadTasks({ all: true, parent: mapId, ...extra });
}

const MAP_BODY = [
  '',
  '## Destination',
  '',
  '<what reaching the end of this map looks like — one or two lines>',
  '',
  '## Notes',
  '',
  '<domain; skills every session should consult; standing preferences for this effort>',
  '',
  '## Decisions',
  '',
  '<!-- one line per resolved ticket — written by `koji task resolve` -->',
  '',
  '## Not yet specified',
  '',
  '<!-- in-scope fog you cannot ticket yet; graduates as the frontier advances -->',
  '',
  '## Out of scope',
  '',
  '<!-- work ruled beyond the destination; closed, never graduates -->',
  '',
  EPIC_TASKS_SECTION,
].join('\n');

export async function wayNew(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      title: { type: 'string', short: 't' },
      domain: { type: 'string', short: 'd' },
      dest: { type: 'string' },
    },
  });

  if (!values.title) {
    console.error('Usage: koji way new --title <TITLE> [--domain <DOMAIN>] [--dest "<destination>"]');
    console.error(`  --domain, -d  Domain (default: ${DEFAULT_MAP_DOMAIN} — the provisional bucket)`);
    console.error('  --dest        One-line description of what this map is finding its way to');
    process.exit(1);
  }

  const body = values.dest
    ? MAP_BODY.replace('<what reaching the end of this map looks like — one or two lines>', values.dest)
    : MAP_BODY;

  const { id, filePath } = await createEpic({
    domain: values.domain || DEFAULT_MAP_DOMAIN,
    title: values.title,
    body,
  });

  console.log(`Created: epics/${path.basename(filePath)} (${id})`);
  console.log(dim('Fill in ## Destination, ## Notes and ## Not yet specified by editing the file.'));
}

export async function wayTicket(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      title: { type: 'string', short: 't' },
      kind: { type: 'string' },
      domain: { type: 'string', short: 'd' },
      'blocked-by': { type: 'string', multiple: true },
    },
    allowPositionals: true,
  });

  const [mapRef] = positionals;

  if (!mapRef || !values.title) {
    console.error('Usage: koji way ticket <MAP-ID> --title "<the question>" [options]');
    console.error(`  --kind        ${KINDS.join(' | ')} (default: grilling)`);
    console.error("  --domain, -d  Domain (default: the map's own)");
    console.error('  --blocked-by  Ticket ids that must resolve first (repeatable)');
    process.exit(1);
  }

  const rawKind = values.kind || 'grilling';
  const kind = KIND_ALIASES[rawKind] || rawKind;
  if (!KINDS.includes(kind)) {
    console.error(`Unknown kind: ${rawKind}. Known: ${KINDS.join(', ')}`);
    process.exit(1);
  }

  const map = await loadMap(mapRef);

  // Validate blockers before creating anything — taskBlock exits on a missing one,
  // which would otherwise leave a freshly created ticket with none of its edges.
  if (values['blocked-by']?.length) {
    const lookup = await buildStemLookup(vaultPath('tasks'));
    for (const raw of values['blocked-by']) {
      if (!lookup[raw.toUpperCase()]) {
        console.error(`Blocker not found: ${raw}`);
        process.exit(2);
      }
    }
  }

  const { id, filePath } = await createTask({
    domain: values.domain || map.data.domain,
    title: values.title,
    type: kind,
    // Planning tickets belong to no sprint, so they never reach the board.
    sprint: null,
    parent: map.id,
    body: '\n## Question\n\n\n',
  });

  console.log(`Created: ${path.basename(filePath)} (${id}) — ${kind}, child of ${map.id}`);

  if (values['blocked-by']?.length) {
    await taskBlock([id, ...values['blocked-by']]);
  }
}

/** Open, unblocked, unassigned children — what a session can take right now. */
async function frontierTickets(mapId: string): Promise<TaskData[]> {
  const tickets = await mapTickets(mapId, { unblocked: true, unassigned: true });
  return tickets.filter((t) => !isClosed(t.status)).sort((a, b) => a.id.localeCompare(b.id));
}

export async function wayFrontier(args: string[]): Promise<void> {
  const allOpen = args.includes('--all-open');
  const [mapRef] = args.filter((a) => a !== '--all-open');

  if (!mapRef) {
    console.error('Usage: koji way frontier <MAP-ID> [--all-open]');
    process.exit(1);
  }

  const map = await loadMap(mapRef);
  const ai = isAiMode();

  const tickets = allOpen
    ? (await mapTickets(map.id)).filter((t) => !isClosed(t.status)).sort((a, b) => a.id.localeCompare(b.id))
    : await frontierTickets(map.id);

  if (!tickets.length) {
    console.log(allOpen ? 'No open tickets.' : 'Frontier is empty — every open ticket is blocked or claimed.');
    return;
  }

  // Blocking edges are permanent, so a ticket on the frontier still carries the
  // blockers it waited on. Annotating the satisfied ones keeps the column from
  // reading as "still blocked" once its blockers are done.
  const statusById = allOpen
    ? new Map((await loadTasks({ all: true })).map((t) => [String(t.id).toUpperCase(), t.status]))
    : new Map<string, string>();

  const formatBlockers = (t: TaskData): string =>
    (t.blocked_by || [])
      .filter(Boolean)
      .map((b) => {
        const id = stripWikilink(String(b));
        return statusById.get(id.toUpperCase()) === 'done' ? `${id} (done)` : id;
      })
      .join(', ') || '—';

  const headers = allOpen ? ['ID', 'Type', 'Status', 'Assignee', 'Blocked by', 'Title'] : ['ID', 'Type', 'Title'];
  const rows = tickets.map((t) =>
    allOpen ? [t.id, t.type, t.status, t.assignee || '—', formatBlockers(t), t.title] : [t.id, t.type, t.title],
  );

  console.log(table(headers, rows, { colorizers: ai ? {} : { ID: bold, Type: colorType, Status: colorStatus } }));
}

export async function wayShow(args: string[]): Promise<void> {
  const [mapRef] = args;

  if (!mapRef) {
    console.error('Usage: koji way show <MAP-ID>');
    process.exit(1);
  }

  const map = await loadMap(mapRef);
  const ai = isAiMode();

  const all = await mapTickets(map.id);
  const resolved = all.filter((t) => t.status === 'done');
  const open = all.filter((t) => !isClosed(t.status));
  const frontier = await frontierTickets(map.id);
  const claimed = open.filter((t) => t.assignee);

  // Counted directly, not by subtracting the other buckets: a ticket can be both
  // blocked and claimed, so `open - frontier - claimed` would report zero blocked
  // while blocked work exists. `blocked` here is every open ticket with an open
  // blocker, whether or not someone has claimed it — so it overlaps `claimed` and
  // the three numbers deliberately do not sum to `open`.
  const openBlocked = await mapTickets(map.id, { blocked: true });
  const blocked = openBlocked.filter((t) => !isClosed(t.status));

  const body = stripDataviewBlocks(stripBodyWikilinks(map.content.trim())).trim();

  if (ai) {
    console.log(`# ${map.id}: ${map.data.title}\n`);
    console.log(`- **Domain:** ${map.data.domain}`);
    console.log(`- **Status:** ${map.data.status}`);
    console.log(`- **Progress:** ${resolved.length}/${all.length} tickets resolved`);
    console.log('\n---\n');
    if (body) console.log(`${body}\n`);
    console.log(`## Frontier (${frontier.length})\n`);
    console.log(
      frontier.length
        ? table(['ID', 'Type', 'Title'], frontier.map((t) => [t.id, t.type, t.title]))
        : '_Empty — every open ticket is blocked or claimed._',
    );
    // Open-but-blocked tickets are counted, not listed: the map is a low-resolution
    // view, and listing them would defeat loading it once per session.
    console.log(`\n## Blocked (${blocked.length})`);
    console.log(`## Claimed (${claimed.length})`);
    console.log(`\n_Open: ${open.length}. Blocked and claimed overlap; use \`koji way frontier ${map.id} --all-open\` for the detail._`);
    return;
  }

  console.log(`${bold(map.id)}  ${map.data.title}`);
  console.log([map.data.domain, colorStatus(map.data.status), dim(`created ${map.data.created}`)].join(' · '));
  console.log(dim('─'.repeat(process.stdout.columns || 80)));
  if (body) console.log(`${body}\n`);
  console.log(progressBar(resolved.length, all.length, 20, 'tickets'));
  console.log(
    dim(
      `Open: ${open.length} · Frontier: ${frontier.length} · Blocked: ${blocked.length} · Claimed: ${claimed.length} · Resolved: ${resolved.length}\n`,
    ),
  );

  if (frontier.length) {
    console.log(bold('Frontier'));
    console.log(
      table(['ID', 'Type', 'Title'], frontier.map((t) => [t.id, t.type, t.title]), {
        colorizers: { ID: bold, Type: colorType },
      }),
    );
  } else {
    console.log(dim('Frontier is empty — every open ticket is blocked or claimed.'));
  }
}
