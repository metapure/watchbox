import { parseArgs } from 'node:util';
import path from 'node:path';
import { writeFile, readdir } from 'node:fs/promises';
import matter from 'gray-matter';
import type { TaskData, SprintData } from '../types.js';
import { getConfig, vaultPath, today, isClosed } from './config.js';
import { read, update, stripWikilink, wrapWikilink } from './frontmatter.js';
import { findSprintFile } from './id.js';
import { bold, dim, gray, colorStatus } from './color.js';
import { isAiMode } from './ai-mode.js';

export async function sprintNew(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      id: { type: 'string' },
      goal: { type: 'string', short: 'g' },
      start: { type: 'string' },
      end: { type: 'string' },
    },
  });

  if (!values.id || !values.goal) {
    console.error('Usage: gojira sprint new --id <SPRINT-ID> --goal <GOAL> [--start DATE] [--end DATE]');
    process.exit(1);
  }

  const dir = vaultPath('sprints');
  const filename = `${values.id}.md`;
  const filePath = path.join(dir, filename);
  const now = today();

  const data: Record<string, unknown> = {
    id: values.id,
    aliases: [values.id],
    goal: values.goal,
    status: 'active',
    start: values.start || now,
    end: values.end || '',
    created: now,
  };

  const body = [
    '',
    '## Sprint Goal',
    '',
    values.goal,
    '',
    '## Tasks',
    '',
    '```dataview',
    'TABLE status, assignee, points, title',
    'FROM "tasks"',
    'WHERE sprint = this.file.link',
    'SORT status ASC',
    '```',
    '',
    '## Carry-over',
    '',
    '```dataview',
    'TABLE status, assignee, points, title',
    'FROM "tasks"',
    'WHERE sprint = this.file.link AND status != "done" AND status != "canceled"',
    'SORT points DESC',
    '```',
    '',
  ].join('\n');

  await writeFile(filePath, matter.stringify(body, data), 'utf-8');
  console.log(`Created: sprints/${filename}`);
}

export async function sprintClose(args: string[]): Promise<void> {
  const [id] = args;

  if (!id) {
    console.error('Usage: gojira sprint close <SPRINT-ID>');
    process.exit(1);
  }

  const dir = vaultPath('sprints');
  const filePath = await findSprintFile(dir, id);
  if (!filePath) {
    console.error(`Sprint not found: ${id}`);
    process.exit(2);
  }

  await update(filePath, { status: 'closed' });

  const tasksDir = vaultPath('tasks');
  const files = await readdir(tasksDir);
  const carryOver: TaskData[] = [];

  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const task = await read<TaskData>(path.join(tasksDir, f));
    if (stripWikilink(task.data.sprint).toUpperCase() === id.toUpperCase() && !isClosed(task.data.status)) {
      carryOver.push(task.data);
    }
  }

  console.log(`Closed sprint: ${id}`);

  if (carryOver.length) {
    const totalPts = carryOver.reduce((s, t) => s + (t.points || 0), 0);
    if (isAiMode()) {
      console.log(`\n## Carry-over (${carryOver.length} tasks, ${totalPts} pts)\n`);
      for (const t of carryOver) {
        const assignee = t.assignee || 'unassigned';
        console.log(`- **${t.id}** ${t.status} [${t.points || 0} pts] ${assignee} — ${t.title}`);
      }
    } else {
      console.log(`\nCarry-over (${carryOver.length} tasks, ${totalPts} pts):`);
      for (const t of carryOver) {
        const assignee = t.assignee ? t.assignee : gray('unassigned');
        console.log(`  ${bold(t.id)} ${colorStatus(t.status)} ${dim(`[${t.points || 0} pts]`)} ${assignee} — ${t.title}`);
      }
    }
  } else {
    console.log('All tasks done — clean sprint!');
  }
}

export async function getClosedSprintIds(): Promise<Set<string>> {
  const dir = vaultPath('sprints');
  const files = await readdir(dir);
  const closed = new Set<string>();
  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const sprint = await read<SprintData>(path.join(dir, f));
    if (sprint.data.status === 'closed') {
      closed.add(sprint.data.id.toUpperCase());
    }
  }
  return closed;
}

export async function sprintCarry(args: string[]): Promise<void> {
  const config = getConfig();
  const [specificSprint] = args;

  const closedIds = await getClosedSprintIds();
  if (!closedIds.size) {
    console.log('No closed sprints with carry-over tasks.');
    return;
  }

  const targetSprints = specificSprint
    ? new Set([specificSprint.toUpperCase()])
    : closedIds;

  const tasksDir = vaultPath('tasks');
  const files = await readdir(tasksDir);
  const moved: TaskData[] = [];

  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const filePath = path.join(tasksDir, f);
    const task = await read<TaskData>(filePath);
    const taskSprint = stripWikilink(task.data.sprint).toUpperCase();

    if (targetSprints.has(taskSprint) && !isClosed(task.data.status)) {
      const originalSprint = stripWikilink(task.data.sprint);
      await update(filePath, {
        sprint: wrapWikilink(config.currentSprint),
        carried_from: wrapWikilink(originalSprint),
        updated: today(),
      });
      moved.push(task.data);
    }
  }

  if (!moved.length) {
    console.log('No carry-over tasks to move.');
    return;
  }

  const totalPts = moved.reduce((s, t) => s + (t.points || 0), 0);
  const ai = isAiMode();

  if (ai) {
    console.log(`Carried ${moved.length} task(s) (${totalPts} pts) → ${config.currentSprint}\n`);
    for (const t of moved) {
      console.log(`- **${t.id}** ${t.status} [${t.points || 0} pts] — ${t.title}`);
    }
  } else {
    console.log(`Carried ${bold(String(moved.length))} task(s) (${totalPts} pts) → ${bold(config.currentSprint)}\n`);
    for (const t of moved) {
      console.log(`  ${bold(t.id)} ${colorStatus(t.status)} ${dim(`[${t.points || 0} pts]`)} — ${t.title}`);
    }
  }
}
