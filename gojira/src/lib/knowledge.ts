import { parseArgs } from 'node:util';
import path from 'node:path';
import { readdir, writeFile, mkdir } from 'node:fs/promises';
import matter from 'gray-matter';
import type { KnowledgeData } from '../types.js';
import { DEFAULT_KNOWLEDGE_CATEGORIES } from '../types.js';
import { getConfig, vaultPath, today } from './config.js';
import { nextKnowledgeId, findFileById, normalizeKnowledgeId } from './id.js';
import { read, update } from './frontmatter.js';
import { buildKnowledgeTags } from './tags.js';
import { withDirLock } from './lock.js';
import { slugify, table } from './format.js';
import { bold, dim, cyan, magenta, yellow, green, blue, gray } from './color.js';
import { isAiMode } from './ai-mode.js';
import type { ColorFn } from '../types.js';

const CATEGORY_SECTIONS: Record<string, string[]> = {
  concept: ['Definition', 'In Codebase', 'Related'],
  pattern: ['Intent', 'Structure', 'When to Use', 'Example', 'Related'],
  flow: ['Overview', 'Steps', 'Key Code Paths', 'Related'],
  rule: ['Statement', 'Rationale', 'Enforcement', 'Related'],
  decision: ['Context', 'Decision', 'Consequences', 'Related'],
};

const CATEGORY_COLORS: Record<string, ColorFn> = {
  concept: cyan,
  pattern: magenta,
  flow: blue,
  rule: yellow,
  decision: green,
};

const SUMMARY_HEADINGS: Record<string, string> = {
  concept: 'Definition',
  pattern: 'Intent',
  flow: 'Overview',
  rule: 'Statement',
  decision: 'Context',
};

function getCategories(): string[] {
  const config = getConfig();
  return config.knowledgeCategories ?? [...DEFAULT_KNOWLEDGE_CATEGORIES];
}

function colorCategory(cat: string): string {
  const fn = CATEGORY_COLORS[cat];
  return fn ? fn(cat) : cat;
}

function resolveId(raw: string): string {
  const result = normalizeKnowledgeId(raw);
  if (result.error) {
    console.error(result.error);
    process.exit(2);
  }
  return result.id!;
}

async function ensureKnowledgeDir(): Promise<string> {
  const dir = vaultPath('knowledge');
  await mkdir(dir, { recursive: true });
  return dir;
}

async function loadAllEntries(): Promise<{ data: KnowledgeData; content: string; filePath: string }[]> {
  const dir = vaultPath('knowledge');
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return [];
  }

  const entries: { data: KnowledgeData; content: string; filePath: string }[] = [];
  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const filePath = path.join(dir, f);
    const file = await read<KnowledgeData>(filePath);
    entries.push({ data: file.data, content: file.content, filePath });
  }
  return entries;
}

function extractSummary(content: string, category: string): string {
  const heading = SUMMARY_HEADINGS[category] || 'Definition';
  const re = new RegExp(`^## ${heading}\\s*\\n+([\\s\\S]*?)(?=\\n## |$)`, 'm');
  const m = content.match(re);
  if (!m) return '';

  const lines = m[1].split('\n').filter((l) => l.trim() && !l.startsWith('## '));
  if (!lines.length) return '';

  const paragraph = lines
    .join(' ')
    .split('\n\n')[0]
    .replace(/\s+/g, ' ')
    .trim();

  return paragraph;
}

export interface CreateKnowledgeOptions {
  term: string;
  domain: string;
  category?: string;
  /** Prose to seed named body sections with, keyed by heading (e.g. `{ Decision: '…' }`). */
  sections?: Record<string, string>;
  related?: string[];
}

/**
 * Write a knowledge entry. Shared by `koji know new` and `koji task resolve --know`,
 * so a decision minted from a resolved ticket is indistinguishable from a hand-written one.
 */
export async function createKnowledgeEntry(
  opts: CreateKnowledgeOptions,
): Promise<{ id: string; filePath: string }> {
  const config = getConfig();
  const categories = getCategories();

  const domain = opts.domain.toUpperCase();
  if (!config.domains.includes(domain)) {
    console.error(`Unknown domain: ${domain}. Known: ${config.domains.join(', ')}`);
    process.exit(1);
  }

  const category = opts.category || 'concept';
  if (!categories.includes(category)) {
    console.error(`Unknown category: ${category}. Known: ${categories.join(', ')}`);
    process.exit(1);
  }

  const dir = await ensureKnowledgeDir();
  const now = today();

  const sections = CATEGORY_SECTIONS[category] || CATEGORY_SECTIONS['concept'];
  const body =
    '\n' + sections.map((s) => `## ${s}\n\n${opts.sections?.[s] ? `${opts.sections[s]}\n\n` : ''}`).join('\n');

  return withDirLock(dir, async () => {
    const id = await nextKnowledgeId(dir);
    const filePath = path.join(dir, `${id}-${slugify(opts.term)}.md`);

    const data: Record<string, unknown> = {
      id,
      aliases: [id, opts.term],
      term: opts.term,
      category,
      domain,
      related: opts.related ?? [],
      tags: buildKnowledgeTags({ category, domain }),
      created: now,
      updated: now,
    };

    await writeFile(filePath, matter.stringify(body, data), 'utf-8');
    return { id, filePath };
  });
}

export async function knowNew(args: string[]): Promise<void> {
  const config = getConfig();
  const categories = getCategories();
  const { values } = parseArgs({
    args,
    options: {
      term: { type: 'string', short: 't' },
      domain: { type: 'string', short: 'd' },
      category: { type: 'string', short: 'c' },
    },
  });

  if (!values.term || !values.domain) {
    console.error('Usage: koji know new --term <TERM> --domain <DOMAIN> [--category <CATEGORY>]');
    console.error(`  --term, -t      Term name (required)`);
    console.error(`  --domain, -d    Domain (required): ${config.domains.join(', ')}`);
    console.error(`  --category, -c  Category (default: concept): ${categories.join(', ')}`);
    process.exit(1);
  }

  const { id, filePath } = await createKnowledgeEntry({
    term: values.term,
    domain: values.domain,
    category: values.category,
  });

  console.log(`Created: ${path.basename(filePath)} (${id})`);
}

export async function knowList(args: string[]): Promise<void> {
  const config = getConfig();
  const categories = getCategories();

  const { values, positionals } = parseArgs({
    args,
    options: {
      domain: { type: 'string', short: 'd' },
      category: { type: 'string', short: 'c' },
    },
    allowPositionals: true,
  });

  const domainsUpper = config.domains.map((d) => d.toUpperCase());
  let filterDomain = values.domain?.toUpperCase();
  let filterCategory = values.category;

  for (const p of positionals) {
    const upper = p.toUpperCase();
    if (domainsUpper.includes(upper)) {
      filterDomain = upper;
    } else if (categories.includes(p.toLowerCase())) {
      filterCategory = p.toLowerCase();
    }
  }

  let entries = await loadAllEntries();

  if (filterDomain) entries = entries.filter((e) => e.data.domain === filterDomain);
  if (filterCategory) entries = entries.filter((e) => e.data.category === filterCategory);

  if (!entries.length) {
    console.log('No knowledge entries found.');
    return;
  }

  entries.sort((a, b) => a.data.id.localeCompare(b.data.id));

  const ai = isAiMode();
  const headers = ['ID', 'Term', 'Category', 'Domain'];
  const rows = entries.map((e) => [e.data.id, e.data.term, e.data.category, e.data.domain]);

  const colorizers: Record<string, ColorFn> = ai
    ? {}
    : { ID: bold, Category: colorCategory, Domain: dim };

  console.log(table(headers, rows, { colorizers }));
  console.log(ai ? `\n${entries.length} entries` : `\n${dim(`${entries.length} entries`)}`);
}

export async function knowShow(args: string[]): Promise<void> {
  const [id] = args;

  if (!id) {
    console.error('Usage: koji know show <ID>');
    process.exit(1);
  }

  const resolved = resolveId(id);
  const dir = vaultPath('knowledge');
  const filePath = await findFileById(dir, resolved);
  if (!filePath) {
    console.error(`Knowledge entry not found: ${resolved}`);
    process.exit(2);
  }

  console.log(isAiMode() ? `File: ${path.basename(filePath)}` : dim(path.basename(filePath)));

  const file = await read<KnowledgeData>(filePath);
  const d = file.data;

  if (isAiMode()) {
    console.log(`\n# ${d.id}: ${d.term}\n`);
    console.log(`- **Category:** ${d.category}`);
    console.log(`- **Domain:** ${d.domain}`);
    if (d.aliases?.length > 1) {
      const others = d.aliases.filter((a) => a !== d.id && a !== d.term);
      if (others.length) console.log(`- **Aliases:** ${others.join(', ')}`);
    }
    const related = (d.related || []).filter(Boolean);
    if (related.length) console.log(`- **Related:** ${related.join(', ')}`);
    console.log('\n---\n');
    const body = file.content.trim();
    if (body) console.log(body);
    return;
  }

  const termWidth = process.stdout.columns || 80;

  console.log(`${bold(d.id)}  ${d.term}`);
  const meta = [colorCategory(d.category), dim(d.domain)];
  if (d.aliases?.length > 1) {
    const others = d.aliases.filter((a) => a !== d.id && a !== d.term);
    if (others.length) meta.push(gray(`aka: ${others.join(', ')}`));
  }
  console.log(meta.join(' · '));
  console.log(dim('─'.repeat(termWidth)));

  const body = file.content.trim();
  if (body) console.log(body);
}

export async function knowEdit(args: string[]): Promise<void> {
  const { spawnSync } = await import('node:child_process');
  const [id] = args;

  if (!id) {
    console.error('Usage: koji know edit <ID>');
    process.exit(1);
  }

  const resolved = resolveId(id);
  const dir = vaultPath('knowledge');
  const filePath = await findFileById(dir, resolved);
  if (!filePath) {
    console.error(`Knowledge entry not found: ${resolved}`);
    process.exit(2);
  }

  const editor = process.env.EDITOR || 'vi';
  const parts = editor.split(/\s+/);
  const { status } = spawnSync(parts[0], [...parts.slice(1), filePath], { stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}

export async function knowDump(args: string[]): Promise<void> {
  const config = getConfig();
  const categories = getCategories();

  const { values, positionals } = parseArgs({
    args,
    options: {
      domain: { type: 'string', short: 'd' },
      category: { type: 'string', short: 'c' },
    },
    allowPositionals: true,
  });

  const domainsUpper = config.domains.map((d) => d.toUpperCase());
  let filterDomain = values.domain?.toUpperCase();
  let filterCategory = values.category;

  for (const p of positionals) {
    const upper = p.toUpperCase();
    if (domainsUpper.includes(upper)) {
      filterDomain = upper;
    } else if (categories.includes(p.toLowerCase())) {
      filterCategory = p.toLowerCase();
    }
  }

  let entries = await loadAllEntries();

  if (filterDomain) entries = entries.filter((e) => e.data.domain === filterDomain);
  if (filterCategory) entries = entries.filter((e) => e.data.category === filterCategory);

  if (!entries.length) {
    console.log('No knowledge entries found.');
    return;
  }

  const grouped = new Map<string, typeof entries>();
  for (const cat of categories) {
    const matching = entries.filter((e) => e.data.category === cat);
    if (matching.length) {
      matching.sort((a, b) => a.data.term.localeCompare(b.data.term));
      grouped.set(cat, matching);
    }
  }

  const ai = isAiMode();
  const total = entries.length;

  console.log(ai ? `# Project Knowledge Base (${total} entries)\n` : bold(`Project Knowledge Base (${total} entries)\n`));

  for (const [cat, items] of grouped) {
    const label = cat.charAt(0).toUpperCase() + cat.slice(1) + 's';
    console.log(ai ? `## ${label} (${items.length})\n` : `${colorCategory(label)} ${dim(`(${items.length})`)}\n`);

    for (const entry of items) {
      const summary = extractSummary(entry.content, entry.data.category);
      const summaryStr = summary ? ` — ${summary}` : '';

      if (ai) {
        console.log(`**${entry.data.term}** (${entry.data.id}) [${entry.data.domain}]${summaryStr}\n`);
      } else {
        console.log(`  ${bold(entry.data.term)} ${dim(`(${entry.data.id})`)} ${dim(`[${entry.data.domain}]`)}${summaryStr ? dim(summaryStr) : ''}`);
      }
    }

    if (!ai) console.log();
  }
}

export async function knowSync(): Promise<void> {
  const dir = vaultPath('knowledge');
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    console.log('No knowledge directory found.');
    return;
  }

  let synced = 0;

  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const filePath = path.join(dir, f);
    const file = await read<KnowledgeData>(filePath);
    const expected = buildKnowledgeTags(file.data, file.data.tags);
    const current = file.data.tags || [];
    if (JSON.stringify(current) !== JSON.stringify(expected)) {
      await update(filePath, { tags: expected });
      console.log(`  Synced: ${file.data.id} — tags updated`);
      synced++;
    }
  }

  if (synced === 0) {
    console.log('All knowledge entries in sync. Nothing to do.');
  } else {
    console.log(`\nSynced ${synced} ${synced === 1 ? 'entry' : 'entries'}.`);
  }
}
