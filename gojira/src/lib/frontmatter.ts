import { readFile, writeFile } from 'node:fs/promises';
import matter from 'gray-matter';

export async function read<T = Record<string, unknown>>(filePath: string): Promise<matter.GrayMatterFile<string> & { data: T }> {
  const raw = await readFile(filePath, 'utf-8');
  return matter(raw) as matter.GrayMatterFile<string> & { data: T };
}

export async function write(filePath: string, data: Record<string, unknown>, content?: string): Promise<void> {
  const output = matter.stringify(content || '', data);
  await writeFile(filePath, output, 'utf-8');
}

export async function update(filePath: string, updates: Record<string, unknown>): Promise<Record<string, unknown>> {
  const file = await read(filePath);
  Object.assign(file.data, updates);
  await write(filePath, file.data, file.content);
  return file.data;
}

const FRONTMATTER_RE = /^(---\r?\n[\s\S]*?\r?\n---\r?\n)([\s\S]*)$/;

/**
 * Rewrite only the body of a file, leaving the frontmatter block byte-identical.
 *
 * `update` round-trips the whole file through gray-matter, which re-serializes the
 * YAML and normalizes quoting. For hand-written epics that is destructive churn, so
 * body-only edits (appending a `## Resolution`, splicing a `## Decisions` line) go
 * through here instead.
 */
export async function updateBody(filePath: string, transform: (body: string) => string): Promise<void> {
  const raw = await readFile(filePath, 'utf-8');
  const match = raw.match(FRONTMATTER_RE);

  if (!match) {
    await writeFile(filePath, transform(raw), 'utf-8');
    return;
  }

  await writeFile(filePath, match[1] + transform(match[2]), 'utf-8');
}

export function wrapWikilink(value: string | undefined | null): string {
  if (!value || typeof value !== 'string') return '';
  if (value.startsWith('[[')) return value;
  return `[[${value}]]`;
}

export function stripWikilink(value: unknown): string {
  if (typeof value === 'string' && value.startsWith('[[') && value.endsWith(']]')) {
    const inner = value.slice(2, -2);
    const pipeIdx = inner.indexOf('|');
    return pipeIdx >= 0 ? inner.slice(pipeIdx + 1) : inner;
  }
  return String(value ?? '');
}

/**
 * Build `[[filename-stem|id]]` so Obsidian resolves by filename, displays the short ID.
 * Falls back to `[[id]]` when the lookup has no entry (e.g. sprint files whose name = id).
 */
export function stripBodyWikilinks(text: string): string {
  return text.replace(/\[\[([^\]]+?)\|([^\]]+?)\]\]/g, '$2').replace(/\[\[([^\]]+?)\]\]/g, '$1');
}

export function stripDataviewBlocks(text: string): string {
  return text
    .replace(/## Tasks\s*\n+```dataview[\s\S]*?```/g, '')
    .replace(/```dataview[\s\S]*?```/g, '')
    .replace(/\n{3,}/g, '\n\n');
}

export function resolveWikilink(id: string, lookup?: Record<string, string>): string {
  if (!id) return '';
  const stem = lookup?.[id];
  if (stem && stem !== id) return `[[${stem}|${id}]]`;
  return `[[${id}]]`;
}
