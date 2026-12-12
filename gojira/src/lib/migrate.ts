import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { TaskData, EpicData, SprintData } from '../types.js';
import { vaultPath } from './config.js';
import { read, write, stripWikilink, resolveWikilink } from './frontmatter.js';
import { buildTaskTags } from './tags.js';

async function buildLookup(dir: string): Promise<Record<string, string>> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md'));
  const lookup: Record<string, string> = {};
  for (const f of files) {
    const filePath = path.join(dir, f);
    const file = await read<{ id: string }>(filePath);
    lookup[file.data.id] = f.replace('.md', '');
  }
  return lookup;
}

function resolveBodyLinks(content: string, lookup: Record<string, string>): string {
  return content.replace(/\[\[([A-Z][A-Z0-9_-]*-E?\d+)\]\]/g, (match, id: string) => {
    const stem = lookup[id];
    if (stem && stem !== id) return `[[${stem}|${id}]]`;
    return match;
  });
}

async function migrateTasks(epicLookup: Record<string, string>, taskLookup: Record<string, string>): Promise<number> {
  const dir = vaultPath('tasks');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md'));
  let count = 0;

  for (const f of files) {
    const filePath = path.join(dir, f);
    const file = await read<TaskData>(filePath);
    const d = file.data;

    const parentId = d.parent ? stripWikilink(String(d.parent)) : '';
    const sprintId = d.sprint ? stripWikilink(String(d.sprint)) : '';

    const data: Record<string, unknown> = {
      id: d.id,
      aliases: [d.id],
      title: d.title,
      type: d.type,
      status: d.status,
      domain: d.domain,
      assignee: d.assignee || '',
      sprint: sprintId ? `[[${sprintId}]]` : '',
      parent: parentId ? resolveWikilink(parentId, epicLookup) : '',
      points: d.points ?? 0,
      blocked_by: (d.blocked_by || [])
        .filter(Boolean)
        .map((b) => resolveWikilink(stripWikilink(String(b)), taskLookup)),
      tags: buildTaskTags(d, d.tags),
      created: d.created,
      updated: d.updated,
    };

    const content = resolveBodyLinks(file.content, { ...epicLookup, ...taskLookup });
    await write(filePath, data, content);
    console.log(`  task: ${data.id}`);
    count++;
  }

  return count;
}

async function migrateEpics(epicLookup: Record<string, string>, taskLookup: Record<string, string>): Promise<number> {
  const dir = vaultPath('epics');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md'));
  let count = 0;

  for (const f of files) {
    const filePath = path.join(dir, f);
    const file = await read<EpicData>(filePath);
    const d = file.data;

    const data: Record<string, unknown> = {
      id: d.id,
      aliases: [d.id],
      title: d.title,
      domain: d.domain,
      status: d.status,
      created: d.created,
    };

    const content = resolveBodyLinks(
      file.content
        .replace(/WHERE parent = this\.id/g, 'WHERE parent = this.file.link')
        .replace(/WHERE parent = this\.file\.link/g, 'WHERE parent = this.file.link'),
      { ...epicLookup, ...taskLookup },
    );

    await write(filePath, data, content);
    console.log(`  epic: ${data.id}`);
    count++;
  }

  return count;
}

async function migrateSprints(): Promise<number> {
  const dir = vaultPath('sprints');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md'));
  let count = 0;

  for (const f of files) {
    const filePath = path.join(dir, f);
    const file = await read<SprintData>(filePath);
    const d = file.data;

    const data: Record<string, unknown> = {
      id: d.id,
      aliases: [d.id],
      goal: d.goal,
      status: d.status,
      start: d.start,
      end: d.end,
      created: d.created,
    };

    const content = file.content
      .replace(/WHERE sprint = this\.id/g, 'WHERE sprint = this.file.link')
      .replace(/WHERE sprint = this\.file\.link/g, 'WHERE sprint = this.file.link');

    await write(filePath, data, content);
    console.log(`  sprint: ${data.id}`);
    count++;
  }

  return count;
}

export async function migrateLinks(): Promise<void> {
  console.log('Migrating vault to wikilinks + aliases + hierarchical tags...\n');

  console.log('Building lookup maps...');
  const epicLookup = await buildLookup(vaultPath('epics'));
  const taskLookup = await buildLookup(vaultPath('tasks'));

  const tasks = await migrateTasks(epicLookup, taskLookup);
  const epics = await migrateEpics(epicLookup, taskLookup);
  const sprints = await migrateSprints();

  console.log(`\nDone: ${tasks} tasks, ${epics} epics, ${sprints} sprints migrated.`);
}
