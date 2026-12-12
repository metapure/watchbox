import { parseArgs } from 'node:util';
import path from 'node:path';
import { readdir, writeFile } from 'node:fs/promises';
import matter from 'gray-matter';
import type { EpicData, TaskData, ColorFn } from '../types.js';
import { getConfig, vaultPath, today, isClosed } from './config.js';
import { nextEpicId, findFileById, normalizeEpicId, normalizeTaskId } from './id.js';
import { read, update, stripWikilink, stripBodyWikilinks, stripDataviewBlocks } from './frontmatter.js';
import { withDirLock } from './lock.js';
import { slugify, table, progressBar, colorStatus, colorType } from './format.js';
import { assigneeLabel } from './config.js';
import { bold, dim, gray } from './color.js';
import { isAiMode } from './ai-mode.js';

/** The `## Tasks` dataview every epic ends with. */
export const EPIC_TASKS_SECTION = [
  '## Tasks',
  '',
  '```dataview',
  'TABLE status, assignee, sprint, points, title',
  'FROM "tasks"',
  'WHERE parent = this.file.link',
  'SORT status ASC',
  '```',
  '',
].join('\n');

const DEFAULT_EPIC_BODY = ['', '## Overview', '', '', EPIC_TASKS_SECTION].join('\n');

/** Write a new epic file. Shared by `koji epic new` and `koji way new`. */
export async function createEpic(opts: {
  domain: string;
  title: string;
  body?: string;
}): Promise<{ id: string; filePath: string }> {
  const config = getConfig();

  const domain = opts.domain.toUpperCase();
  if (!config.domains.includes(domain)) {
    console.error(`Unknown domain: ${domain}. Known: ${config.domains.join(', ')}`);
    process.exit(1);
  }

  const dir = vaultPath('epics');

  return withDirLock(dir, async () => {
    const id = await nextEpicId(dir, domain);
    const filePath = path.join(dir, `${id}-${slugify(opts.title)}.md`);

    const data: Record<string, unknown> = {
      id,
      aliases: [id],
      title: opts.title,
      domain,
      status: 'active',
      created: today(),
    };

    await writeFile(filePath, matter.stringify(opts.body ?? DEFAULT_EPIC_BODY, data), 'utf-8');
    return { id, filePath };
  });
}

export async function epicNew(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      domain: { type: 'string', short: 'd' },
      title: { type: 'string', short: 't' },
    },
  });

  if (!values.domain || !values.title) {
    console.error('Usage: gojira epic new --domain <DOMAIN> --title <TITLE>');
    process.exit(1);
  }

  const { id, filePath } = await createEpic({ domain: values.domain, title: values.title });
  console.log(`Created: epics/${path.basename(filePath)} (${id})`);
}

function resolveEpicId(raw: string): string {
  const config = getConfig();
  const result = normalizeEpicId(raw, config.domains);
  if (result.error) {
    console.error(result.error);
    process.exit(2);
  }
  if (result.ambiguous) {
    console.error(`Ambiguous epic ID "${raw}". Did you mean one of: ${result.candidates.join(', ')}?`);
    process.exit(2);
  }
  const id = result.id!;
  if (id !== raw.toUpperCase()) {
    console.log(`Resolved "${raw}" → ${id}`);
  }
  return id;
}

function resolveTaskId(raw: string): string {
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

export async function epicClose(args: string[]): Promise<void> {
  const [rawId] = args;

  if (!rawId) {
    console.error('Usage: koji epic close <EPIC-ID>');
    process.exit(1);
  }

  const id = resolveEpicId(rawId);
  const filePath = await findFileById(vaultPath('epics'), id);
  if (!filePath) {
    console.error(`Epic not found: ${id}`);
    process.exit(2);
  }

  const file = await read<EpicData>(filePath);
  if (isClosed(file.data.status)) {
    console.log(`${id} is already ${file.data.status}.`);
    return;
  }

  const tasks = await getChildTasks(id);
  const pending = tasks.filter((t) => !isClosed(t.status));

  if (pending.length) {
    console.error(`Cannot close ${id} — ${pending.length} task(s) not done:`);
    for (const t of pending) console.error(`  ${t.id} [${t.status}] ${t.title}`);
    process.exit(2);
  }

  // An epic whose every ticket was dropped was itself dropped, not delivered.
  const status = tasks.length > 0 && tasks.every((t) => t.status === 'canceled') ? 'canceled' : 'done';
  await update(filePath, { status });
  console.log(`Closed ${id}: status → ${status} (${tasks.filter((t) => t.status === 'done').length} done, ${tasks.filter((t) => t.status === 'canceled').length} canceled)`);
}

export async function epicAssign(args: string[]): Promise<void> {
  const [rawEpic, ...rawTasks] = args;

  if (!rawEpic || !rawTasks.length) {
    console.error('Usage: koji epic assign <EPIC-ID> <TASK-ID...>');
    process.exit(1);
  }

  const epicId = resolveEpicId(rawEpic);
  const epicPath = await findFileById(vaultPath('epics'), epicId);
  if (!epicPath) {
    console.error(`Epic not found: ${epicId}`);
    process.exit(2);
  }

  for (const raw of rawTasks) {
    const taskId = resolveTaskId(raw);
    const taskPath = await findFileById(vaultPath('tasks'), taskId);
    if (!taskPath) {
      console.error(`Task not found: ${taskId} — skipped`);
      continue;
    }

    const file = await read<TaskData>(taskPath);
    const currentParent = stripWikilink(file.data.parent || '');
    if (currentParent === epicId) {
      console.log(`${taskId} already belongs to ${epicId} — skipped`);
      continue;
    }

    await update(taskPath, { parent: `[[${epicId}]]` });
    const prev = currentParent ? ` (was ${currentParent})` : '';
    console.log(`${taskId} → ${epicId}${prev}`);
  }
}

async function loadEpics(filters: { domain?: string } = {}): Promise<EpicData[]> {
  const dir = vaultPath('epics');
  const files = await readdir(dir);
  const epics: EpicData[] = [];

  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const file = await read<EpicData>(path.join(dir, f));
    const d = file.data;
    if (filters.domain && d.domain !== filters.domain.toUpperCase()) continue;
    epics.push(d);
  }

  return epics;
}

async function progressByEpic(epicIds: string[]): Promise<Record<string, { total: number; done: number }>> {
  const dir = vaultPath('tasks');
  const files = await readdir(dir);
  const progress: Record<string, { total: number; done: number }> = Object.fromEntries(
    epicIds.map((id) => [id, { total: 0, done: 0 }]),
  );

  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const file = await read<TaskData>(path.join(dir, f));
    const parent = stripWikilink(file.data.parent || '');
    if (parent && progress[parent] !== undefined && file.data.status !== 'canceled') {
      progress[parent].total++;
      if (file.data.status === 'done') progress[parent].done++;
    }
  }

  return progress;
}

async function getChildTasks(epicId: string): Promise<TaskData[]> {
  const dir = vaultPath('tasks');
  const files = await readdir(dir);
  const tasks: TaskData[] = [];

  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const file = await read<TaskData>(path.join(dir, f));
    const parent = stripWikilink(file.data.parent || '');
    if (parent === epicId) tasks.push(file.data);
  }

  return tasks;
}

export async function epicList(args: string[]): Promise<void> {
  const config = getConfig();
  const { values, positionals } = parseArgs({
    args,
    options: {
      domain: { type: 'string', short: 'd' },
    },
    allowPositionals: true,
  });

  let domain = values.domain;
  for (const arg of positionals) {
    const upper = arg.toUpperCase();
    if (config.domains.includes(upper)) {
      domain = upper;
    } else {
      console.warn(`Unknown filter: "${arg}" (not a domain)`);
    }
  }

  const filters: { domain?: string } = {};
  if (domain) filters.domain = domain;

  const epics = await loadEpics(filters);

  const ai = isAiMode();
  if (domain) console.log((ai ? `Domain: ${domain}` : dim(`Domain: ${domain}`)) + '\n');

  if (!epics.length) {
    console.log('No epics found.');
    return;
  }

  epics.sort((a, b) => a.id.localeCompare(b.id));

  const progress = await progressByEpic(epics.map((e) => e.id));

  const headers = ['ID', 'Domain', 'Status', 'Tasks', 'Created', 'Title'];
  const rows = epics.map((e) => {
    const p = progress[e.id];
    return [e.id, e.domain, e.status, `${p.done}/${p.total}`, e.created, e.title];
  });

  const colorizers: Record<string, ColorFn> = ai ? {} : { Status: colorStatus, ID: bold, Tasks: dim };

  console.log(table(headers, rows, { colorizers }));
  console.log(`\n${epics.length} epic(s)`);
}

export async function epicShow(args: string[]): Promise<void> {
  const [id] = args;

  if (!id) {
    console.error('Usage: koji epic show <ID>');
    process.exit(1);
  }

  const resolved = resolveEpicId(id);
  const filePath = await findFileById(vaultPath('epics'), resolved);
  if (!filePath) {
    console.error(`Epic not found: ${resolved}`);
    process.exit(2);
  }

  const file = await read<EpicData>(filePath);
  const d = file.data;
  const ai = isAiMode();

  const tasks = await getChildTasks(resolved);
  tasks.sort((a, b) => a.id.localeCompare(b.id));

  const body = stripDataviewBlocks(stripBodyWikilinks(file.content.trim())).trim();

  const live = tasks.filter((t) => t.status !== 'canceled');
  const doneTasks = tasks.filter((t) => t.status === 'done').length;
  const totalPts = live.reduce((s, t) => s + (t.points || 0), 0);
  const donePts = tasks.filter((t) => t.status === 'done').reduce((s, t) => s + (t.points || 0), 0);

  const headers = ['ID', 'Type', 'Status', assigneeLabel(), 'Pts', 'Sprint', 'Title'];
  const rows = tasks.map((t) => [
    t.id,
    t.type,
    t.status,
    t.assignee || '—',
    t.points || 0,
    stripWikilink(t.sprint),
    t.title,
  ]);

  if (ai) {
    console.log(`# ${d.id}: ${d.title}\n`);
    console.log(`- **Domain:** ${d.domain}`);
    console.log(`- **Status:** ${d.status}`);
    console.log(`- **Created:** ${d.created}`);
    console.log(`- **Progress:** ${doneTasks}/${live.length} tasks done, ${donePts}/${totalPts} pts`);
    console.log('\n---\n');
    if (body) console.log(body);
    if (tasks.length) {
      console.log(`\n## Child Tasks (${tasks.length})\n`);
      console.log(table(headers, rows));
    }
    return;
  }

  const termWidth = process.stdout.columns || 80;

  console.log(`${bold(d.id)}  ${d.title}`);
  const meta = [d.domain, colorStatus(d.status), dim(d.created)];
  console.log(meta.join(' · '));
  const ptsLabel = totalPts > 0 ? dim(` (${donePts}/${totalPts} pts)`) : '';
  console.log(`${bold('Progress:')} ${progressBar(doneTasks, live.length, 20, 'tasks')}${ptsLabel}`);
  console.log(dim('─'.repeat(termWidth)));

  if (body) console.log(body);

  if (tasks.length) {
    console.log(`\n${bold(`Child Tasks (${tasks.length})`)}`);
    const colorizers: Record<string, ColorFn> = { Status: colorStatus, Type: colorType, ID: bold, Pts: dim };
    console.log(table(headers, rows, { colorizers }));

    const counts: Record<string, number> = {};
    for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1;
    const summary = Object.entries(counts)
      .map(([s, n]) => `${n} ${s}`)
      .join(', ');
    console.log(summary);
  }
}
