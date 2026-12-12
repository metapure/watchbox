import { parseArgs } from 'node:util';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import matter from 'gray-matter';
import type { TaskData } from '../types.js';
import { getConfig, vaultPath, today, isClosed } from './config.js';
import { nextTaskId, findFileById, normalizeTaskId, buildStemLookup } from './id.js';
import { read, update, updateBody, stripWikilink, wrapWikilink, resolveWikilink } from './frontmatter.js';
import { withDirLock } from './lock.js';
import { buildTaskTags } from './tags.js';
import { slugify } from './format.js';
import { bold, dim, gray, colorStatus, colorType } from './color.js';
import { isAiMode } from './ai-mode.js';

function resolveId(raw: string): string {
  const config = getConfig();
  const result = normalizeTaskId(raw, config.domains);
  if (result.error) {
    console.error(result.error);
    process.exit(2);
  }
  if (result.ambiguous) {
    console.error(`Ambiguous task ID "${raw}". Did you mean one of: ${result.candidates.join(', ')}?`);
    process.exit(2);
  }
  const id = result.id!;
  if (id !== raw.toUpperCase()) {
    console.log(`Resolved "${raw}" → ${id}`);
  }
  return id;
}

export const DEFAULT_TASK_BODY = '\n## Description\n\n\n## Acceptance Criteria\n- [ ] \n\n## Notes\n\n';

export interface CreateTaskOptions {
  domain: string;
  title: string;
  type?: string;
  /** Omit for the current sprint; pass `null` for a task that belongs to no sprint. */
  sprint?: string | null;
  parent?: string;
  assignee?: string;
  points?: number;
  body?: string;
}

/**
 * Write a new task file. Shared by `koji task new` and `koji way ticket` so both
 * produce byte-identical frontmatter; only the body and defaults differ.
 */
export async function createTask(opts: CreateTaskOptions): Promise<{ id: string; filePath: string }> {
  const config = getConfig();

  const domain = opts.domain.toUpperCase();
  if (!config.domains.includes(domain)) {
    console.error(`Unknown domain: ${domain}. Known: ${config.domains.join(', ')}`);
    process.exit(1);
  }

  const taskType = opts.type || 'story';
  if (!config.taskTypes.includes(taskType)) {
    console.error(`Unknown type: ${taskType}. Known: ${config.taskTypes.join(', ')}`);
    process.exit(1);
  }

  const dir = vaultPath('tasks');
  const now = today();

  let parent = '';
  if (opts.parent) {
    const epicPath = await findFileById(vaultPath('epics'), opts.parent);
    if (!epicPath) {
      console.error(`Epic not found: ${opts.parent}`);
      process.exit(2);
    }
    parent = `[[${path.basename(epicPath, '.md')}|${opts.parent}]]`;
  }

  // Allocating the id and writing the file must be atomic — see withDirLock.
  return withDirLock(dir, async () => {
    const id = await nextTaskId(dir, domain);
    const filePath = path.join(dir, `${id}-${slugify(opts.title)}.md`);

    const data: Record<string, unknown> = {
      id,
      aliases: [id],
      title: opts.title,
      type: taskType,
      status: 'backlog',
      domain,
      assignee: opts.assignee || '',
      sprint: wrapWikilink(opts.sprint === null ? '' : (opts.sprint || config.currentSprint)),
      parent,
      points: opts.points ?? 0,
      blocked_by: [],
      tags: [] as string[],
      created: now,
      updated: now,
    };

    data.tags = buildTaskTags(data as unknown as TaskData);

    await writeFile(filePath, matter.stringify(opts.body ?? DEFAULT_TASK_BODY, data), 'utf-8');
    return { id, filePath };
  });
}

export async function taskNew(args: string[]): Promise<void> {
  const config = getConfig();
  const { values } = parseArgs({
    args,
    options: {
      domain: { type: 'string', short: 'd' },
      title: { type: 'string', short: 't' },
      sprint: { type: 'string', short: 's' },
      assignee: { type: 'string', short: 'a' },
      points: { type: 'string', short: 'p' },
      parent: { type: 'string' },
      type: { type: 'string' },
      'no-sprint': { type: 'boolean' },
    },
  });

  if (!values.domain || !values.title) {
    console.error('Usage: koji task new --domain <DOMAIN> --title <TITLE> [options]');
    console.error('  --sprint, -s    Sprint ID (default: current sprint)');
    console.error('  --no-sprint     Belongs to no sprint — stays off the board');
    console.error('  --assignee, -a  Assignee name');
    console.error('  --points, -p    Story points (default: 0)');
    console.error('  --parent        Parent epic ID');
    console.error(`  --type          ${config.taskTypes.join('|')} (default: story)`);
    process.exit(1);
  }

  if (values['no-sprint'] && values.sprint) {
    console.error('Cannot combine --sprint with --no-sprint.');
    process.exit(1);
  }

  const { id, filePath } = await createTask({
    domain: values.domain,
    title: values.title,
    type: values.type,
    sprint: values['no-sprint'] ? null : values.sprint,
    parent: values.parent,
    assignee: values.assignee,
    points: parseInt(values.points || '0', 10),
  });

  console.log(`Created: ${path.basename(filePath)} (${id})`);
}

export async function taskMove(args: string[]): Promise<void> {
  const config = getConfig();
  const [id, status] = args;

  if (!id || !status) {
    console.error('Usage: koji task move <ID> <STATUS>');
    console.error(`  Statuses: ${config.statuses.join(', ')}`);
    process.exit(1);
  }

  if (!config.statuses.includes(status)) {
    console.error(`Unknown status: ${status}. Known: ${config.statuses.join(', ')}`);
    process.exit(1);
  }

  const resolved = resolveId(id);
  const filePath = await findFileById(vaultPath('tasks'), resolved);
  if (!filePath) {
    console.error(`Task not found: ${resolved}`);
    process.exit(2);
  }

  const file = await read<TaskData>(filePath);
  file.data.status = status;
  file.data.updated = today();
  file.data.tags = buildTaskTags(file.data, file.data.tags);
  await update(filePath, { status, updated: file.data.updated, tags: file.data.tags });
  console.log(`Updated ${resolved}: status → ${status}`);
}

/**
 * Type is the one frontmatter field a task could not change after creation, so a
 * mistyped ticket meant hand-editing the file and running `koji task sync` — the
 * exact behind-the-CLI's-back edit every other field is protected from. Wayfinding
 * hits this hardest: a decision that turns out to be build work is born `errand`
 * and has to become a `story`.
 */
export async function taskRetype(args: string[]): Promise<void> {
  const config = getConfig();
  const [id, type] = args;

  if (!id || !type) {
    console.error('Usage: koji task retype <ID> <TYPE>');
    console.error(`  Types: ${config.taskTypes.join(', ')}`);
    process.exit(1);
  }

  if (!config.taskTypes.includes(type)) {
    console.error(`Unknown type: ${type}. Known: ${config.taskTypes.join(', ')}`);
    process.exit(1);
  }

  const resolved = resolveId(id);
  const filePath = await findFileById(vaultPath('tasks'), resolved);
  if (!filePath) {
    console.error(`Task not found: ${resolved}`);
    process.exit(2);
  }

  const file = await read<TaskData>(filePath);
  const previous = file.data.type;
  if (previous === type) {
    console.log(`${resolved} is already ${type} — nothing to do.`);
    return;
  }

  file.data.type = type;
  file.data.updated = today();
  file.data.tags = buildTaskTags(file.data, file.data.tags);
  await update(filePath, { type, updated: file.data.updated, tags: file.data.tags });
  console.log(`Updated ${resolved}: type ${previous} → ${type}`);
}

export async function taskAssign(args: string[]): Promise<void> {
  const clear = args.includes('--clear');
  const [id, rawAssignee] = args.filter((a) => a !== '--clear');
  // Releasing a claim has to be expressible: a wayfinder ticket claimed by mistake
  // would otherwise stay off the frontier forever, since an empty argument hits the
  // usage guard and "-" just sets an assignee literally named "-".
  const assignee = clear ? '' : rawAssignee;

  if (!id || (!assignee && !clear)) {
    console.error('Usage: koji task assign <ID> <ASSIGNEE> | --clear');
    console.error('  --clear   Release the claim, returning the task to the frontier');
    process.exit(1);
  }

  const resolved = resolveId(id);
  const filePath = await findFileById(vaultPath('tasks'), resolved);
  if (!filePath) {
    console.error(`Task not found: ${resolved}`);
    process.exit(2);
  }

  const file = await read<TaskData>(filePath);
  file.data.assignee = assignee;
  file.data.updated = today();
  file.data.tags = buildTaskTags(file.data, file.data.tags);
  await update(filePath, { assignee, updated: file.data.updated, tags: file.data.tags });
  console.log(clear ? `Updated ${resolved}: claim released` : `Updated ${resolved}: assignee → ${assignee}`);
}

/** Normalized ids of everything a task is blocked by, wikilinks stripped. */
function blockerIds(data: Pick<TaskData, 'blocked_by'>): string[] {
  return (data.blocked_by || []).filter(Boolean).map((b) => stripWikilink(String(b)).toUpperCase());
}

/**
 * Walk the blocked-by graph from `startId` looking for `targetId`.
 *
 * Wayfinder wires blocking edges in a deliberate second pass, which is exactly the
 * situation that produces accidental cycles — and a cycle would silently starve
 * `--unblocked` forever with no error anywhere. Reads only tasks that have blockers.
 */
async function findCycle(startId: string, targetId: string, dir: string): Promise<string[] | null> {
  const seen = new Set<string>();

  async function walk(id: string, path: string[]): Promise<string[] | null> {
    if (id === targetId) return [...path, id];
    if (seen.has(id)) return null;
    seen.add(id);

    const filePath = await findFileById(dir, id);
    if (!filePath) return null;

    const file = await read<TaskData>(filePath);
    for (const next of blockerIds(file.data)) {
      const hit = await walk(next, [...path, id]);
      if (hit) return hit;
    }
    return null;
  }

  return walk(startId, []);
}

export async function taskBlock(args: string[]): Promise<void> {
  const [id, ...rawBlockers] = args;

  if (!id || rawBlockers.length === 0) {
    console.error('Usage: koji task block <ID> <BLOCKER-ID...>');
    process.exit(1);
  }

  const dir = vaultPath('tasks');
  const resolved = resolveId(id);
  const filePath = await findFileById(dir, resolved);
  if (!filePath) {
    console.error(`Task not found: ${resolved}`);
    process.exit(2);
  }

  const lookup = await buildStemLookup(dir);

  // Validate every blocker before writing anything — a partial write would leave the
  // graph in a state the caller did not ask for.
  const blockers: string[] = [];
  for (const raw of rawBlockers) {
    const blockerId = resolveId(raw);

    if (blockerId === resolved) {
      console.error(`Cannot block ${resolved} on itself.`);
      process.exit(1);
    }
    if (!lookup[blockerId]) {
      console.error(`Blocker not found: ${blockerId}`);
      process.exit(2);
    }

    const cycle = await findCycle(blockerId, resolved, dir);
    if (cycle) {
      console.error(`Cycle: ${resolved} → ${cycle.join(' → ')}`);
      process.exit(1);
    }

    if (!blockers.includes(blockerId)) blockers.push(blockerId);
  }

  const file = await read<TaskData>(filePath);
  const existing = (file.data.blocked_by || []).filter(Boolean).map(String);
  const have = new Set(existing.map((b) => stripWikilink(b).toUpperCase()));

  // Keep existing entries exactly as written; only append what is genuinely new.
  const added = blockers.filter((b) => !have.has(b));
  if (added.length === 0) {
    console.log(`${resolved} already blocked by ${blockers.join(', ')} — no change.`);
    return;
  }

  const blocked_by = [...existing, ...added.map((b) => resolveWikilink(b, lookup))];
  await update(filePath, { blocked_by, updated: today() });
  console.log(`Updated ${resolved}: blocked by ${added.join(', ')}`);
}

export async function taskUnblock(args: string[]): Promise<void> {
  const all = args.includes('--all');
  const [id, ...rawBlockers] = args.filter((a) => a !== '--all');

  if (!id || (rawBlockers.length === 0 && !all)) {
    console.error('Usage: koji task unblock <ID> <BLOCKER-ID...> | --all');
    process.exit(1);
  }

  const dir = vaultPath('tasks');
  const resolved = resolveId(id);
  const filePath = await findFileById(dir, resolved);
  if (!filePath) {
    console.error(`Task not found: ${resolved}`);
    process.exit(2);
  }

  const file = await read<TaskData>(filePath);
  const existing = (file.data.blocked_by || []).filter(Boolean).map(String);

  if (existing.length === 0) {
    console.log(`${resolved} has no blockers — no change.`);
    return;
  }

  const drop = new Set(all ? existing.map((b) => stripWikilink(b).toUpperCase()) : rawBlockers.map((r) => resolveId(r)));
  const blocked_by = existing.filter((b) => !drop.has(stripWikilink(b).toUpperCase()));

  if (blocked_by.length === existing.length) {
    console.log(`${resolved} not blocked by ${[...drop].join(', ')} — no change.`);
    return;
  }

  await update(filePath, { blocked_by, updated: today() });
  console.log(`Updated ${resolved}: removed ${existing.length - blocked_by.length} blocker(s)`);
}

const GIST_MAX = 120;

function toGist(answer: string): string {
  const firstLine = answer.trim().split('\n')[0].replace(/\s+/g, ' ').trim();
  return firstLine.length > GIST_MAX ? `${firstLine.slice(0, GIST_MAX)}…` : firstLine;
}

/**
 * The index heading. `koji way new` writes `## Decisions`, but the wayfinder skill's
 * own template says `## Decisions so far` — so a map hand-written from the skill's
 * wording must be recognised too, or resolving would silently add a second index.
 */
const DECISIONS_HEADING_RE = /^##[ \t]+Decisions([ \t]+so[ \t]+far)?[ \t]*$/m;

/** True when this ticket already has a line in the epic's index. */
export function isIndexed(body: string, taskId: string): boolean {
  return new RegExp(`^-.*\\(${taskId}\\)`, 'm').test(body);
}

/**
 * Splice one line into the epic's `## Decisions` index.
 *
 * When the section is absent it is created immediately above `## Tasks` — the
 * hardcoded final section of every epic body — which keeps the dataview at the bottom
 * and leaves a hand-written `## Overview` untouched. Always a single insert at a
 * heading boundary, never a whole-body rewrite.
 */
export function spliceDecision(body: string, line: string): string {
  const decisions = body.match(DECISIONS_HEADING_RE);

  if (decisions) {
    const start = decisions.index! + decisions[0].length;
    const next = body.slice(start).search(/^## /m);
    const cut = next === -1 ? body.length : start + next;
    return `${body.slice(0, cut).trimEnd()}\n${line}\n\n${body.slice(cut)}`;
  }

  const tasks = body.match(/^## Tasks[ \t]*$/m);
  if (tasks) {
    return `${body.slice(0, tasks.index!)}## Decisions\n\n${line}\n\n${body.slice(tasks.index!)}`;
  }

  return `${body.trimEnd()}\n\n## Decisions\n\n${line}\n`;
}

export async function taskResolve(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      answer: { type: 'string', short: 'A' },
      gist: { type: 'string', short: 'g' },
      know: { type: 'boolean', short: 'k' },
      term: { type: 'string' },
      category: { type: 'string' },
      'no-index': { type: 'boolean' },
    },
    allowPositionals: true,
  });

  const [id] = positionals;

  if (!id || !values.answer) {
    console.error('Usage: koji task resolve <ID> --answer "<the answer>" [options]');
    console.error('  --answer, -A    The resolution (required)');
    console.error('  --gist, -g      One-line summary for the epic index (default: first line of --answer)');
    console.error('  --know, -k      Also mint a knowledge entry for the decision');
    console.error('  --term          Knowledge entry term (default: the task title)');
    console.error('  --category      Knowledge category (default: decision)');
    console.error('  --no-index      Skip appending to the parent epic');
    process.exit(1);
  }

  const dir = vaultPath('tasks');
  const resolved = resolveId(id);
  const filePath = await findFileById(dir, resolved);
  if (!filePath) {
    console.error(`Task not found: ${resolved}`);
    process.exit(2);
  }

  const file = await read<TaskData>(filePath);
  const d = file.data;
  const ai = isAiMode();
  const say = (msg: string): void => console.log(ai ? `- ${msg}` : msg);

  const alreadyAnswered = /^## Resolution[ \t]*$/m.test(file.content);
  const parentId = stripWikilink(d.parent || '');
  const epicPath = parentId ? await findFileById(vaultPath('epics'), parentId) : null;

  // Every step below is a separate write, so a crash can land between them. Rather
  // than refusing anything half-finished — which would strand the decision, since the
  // status flip happens last and a closed ticket can't be re-resolved — a re-run
  // repairs whatever is missing and skips whatever is already there.
  const indexed = epicPath ? isIndexed((await read(epicPath)).content, resolved) : false;

  if (d.status === 'done') {
    if (alreadyAnswered && epicPath && !indexed && !values['no-index']) {
      const line = `- [[${path.basename(filePath, '.md')}|${d.title}]] (${resolved}) — ${values.gist || toGist(values.answer!)}`;
      await updateBody(epicPath, (body) => spliceDecision(body, line));
      say(`Re-indexed ${resolved} on ${parentId} (resolution had not been indexed)`);
      return;
    }
    console.error(`Already resolved: ${resolved}. Use koji task edit to amend.`);
    process.exit(2);
  }

  if (!alreadyAnswered) {
    await updateBody(filePath, (body) => `${body.trimEnd()}\n\n## Resolution\n\n${values.answer!.trim()}\n`);
  }

  let knowledgeId: string | undefined;
  if (values.know) {
    const taskLookup = await buildStemLookup(dir);
    const { createKnowledgeEntry } = await import('./knowledge.js');
    const entry = await createKnowledgeEntry({
      term: values.term || d.title,
      domain: d.domain,
      category: values.category || 'decision',
      sections: { Decision: values.answer!.trim() },
      related: [resolveWikilink(resolved, taskLookup)],
    });
    knowledgeId = entry.id;

    const knowStem = path.basename(entry.filePath, '.md');
    await updateBody(filePath, (body) => `${body.trimEnd()}\n\n- Knowledge: [[${knowStem}|${values.term || d.title}]] (${entry.id})\n`);
  }

  // Index BEFORE closing the ticket: a failure here leaves an open ticket that can
  // simply be resolved again, whereas failing after the flip would strand the
  // decision in a ticket the CLI refuses to touch.
  if (!values['no-index']) {
    if (!parentId) {
      console.log('No parent epic — resolution not indexed.');
    } else if (!epicPath) {
      console.warn(`Parent epic not found: ${parentId} — resolution not indexed.`);
    } else if (!indexed) {
      // The id sits outside the wikilink on purpose: stripBodyWikilinks collapses
      // [[stem|title]] to the title, so in --ai mode the id must survive separately.
      const line = `- [[${path.basename(filePath, '.md')}|${d.title}]] (${resolved}) — ${values.gist || toGist(values.answer!)}`;
      await updateBody(epicPath, (body) => spliceDecision(body, line));
      say(`Indexed on ${parentId}`);
    }
  }

  // Last write, and the only one that is hard to undo.
  // `update` re-reads the file, so it must run after every body edit.
  await update(filePath, {
    status: 'done',
    updated: today(),
    tags: buildTaskTags({ ...d, status: 'done' }, d.tags),
  });

  say(`Resolved ${resolved} → done`);
  if (knowledgeId) say(`Minted ${knowledgeId}`);
}

export async function taskSync(): Promise<void> {
  const dir = vaultPath('tasks');
  const { readdir } = await import('node:fs/promises');
  const files = await readdir(dir);
  let synced = 0;

  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const filePath = path.join(dir, f);
    const file = await read<TaskData>(filePath);
    const expected = buildTaskTags(file.data, file.data.tags);
    const current = file.data.tags || [];
    if (JSON.stringify(current) !== JSON.stringify(expected)) {
      await update(filePath, { tags: expected });
      console.log(`  Synced: ${file.data.id} — tags updated`);
      synced++;
    }
  }

  if (synced === 0) {
    console.log('All tasks in sync. Nothing to do.');
  } else {
    console.log(`\nSynced ${synced} task(s).`);
  }
}

/**
 * Blocking edges are permanent, so a ticket that is now takeable still lists the
 * blockers it waited on. Annotate the satisfied ones so the line stops reading as
 * "still blocked". A blocker whose file is missing stays unmarked — the same
 * conservative reading `--unblocked` takes.
 */
async function describeBlockers(blockers: unknown[]): Promise<string[]> {
  const dir = vaultPath('tasks');
  const described: string[] = [];

  for (const b of blockers) {
    const blockerId = stripWikilink(b);
    const filePath = await findFileById(dir, blockerId);
    const status = filePath ? (await read<TaskData>(filePath)).data.status : undefined;
    described.push(status && isClosed(status) ? `${blockerId} (${status})` : blockerId);
  }

  return described;
}

export async function taskShow(args: string[]): Promise<void> {
  const [id] = args;

  if (!id) {
    console.error('Usage: koji task show <ID>');
    process.exit(1);
  }

  const resolved = resolveId(id);
  const filePath = await findFileById(vaultPath('tasks'), resolved);
  if (!filePath) {
    console.error(`Task not found: ${resolved}`);
    process.exit(2);
  }

  console.log(isAiMode() ? `File: ${path.basename(filePath)}` : dim(path.basename(filePath)));

  const file = await read<TaskData>(filePath);
  const d = file.data;

  if (isAiMode()) {
    console.log(`\n# ${d.id}: ${d.title}\n`);
    console.log(`- **Type:** ${d.type}`);
    console.log(`- **Status:** ${d.status}`);
    console.log(`- **Points:** ${d.points || 0}`);
    console.log(`- **Assignee:** ${d.assignee || 'unassigned'}`);
    console.log(`- **Sprint:** ${stripWikilink(d.sprint)}`);
    if (d.parent) console.log(`- **Parent:** ${stripWikilink(d.parent)}`);
    const blockers = await describeBlockers((d.blocked_by || []).filter(Boolean));
    if (blockers.length) console.log(`- **Blocked by:** ${blockers.join(', ')}`);
    console.log('\n---\n');
    const body = file.content.trim();
    if (body) console.log(body);
    return;
  }

  const termWidth = process.stdout.columns || 80;

  console.log(`${bold(d.id)}  ${d.title}`);

  const meta = [
    colorType(d.type),
    colorStatus(d.status),
    dim(`${d.points || 0} pts`),
    d.assignee || gray('unassigned'),
    `Sprint ${stripWikilink(d.sprint)}`,
  ];
  console.log(meta.join(' · '));

  const extras: string[] = [];
  if (d.parent) extras.push(`Parent: ${bold(stripWikilink(d.parent))}`);
  const blockers = await describeBlockers((d.blocked_by || []).filter(Boolean));
  if (blockers.length) extras.push(`Blocked by: ${blockers.map((b) => bold(b)).join(', ')}`);
  if (extras.length) console.log(dim(extras.join('  ')));

  console.log(dim('─'.repeat(termWidth)));

  const body = file.content.trim();
  if (body) console.log(body);
}

export async function taskEdit(args: string[]): Promise<void> {
  const { spawnSync } = await import('node:child_process');
  const [id] = args;

  if (!id) {
    console.error('Usage: koji task edit <ID>');
    process.exit(1);
  }

  const resolved = resolveId(id);
  const filePath = await findFileById(vaultPath('tasks'), resolved);
  if (!filePath) {
    console.error(`Task not found: ${resolved}`);
    process.exit(2);
  }

  const editor = process.env.EDITOR || 'vi';
  const parts = editor.split(/\s+/);
  const { status } = spawnSync(parts[0], [...parts.slice(1), filePath], { stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}
