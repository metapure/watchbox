import { parseArgs } from 'node:util';
import { readdir, stat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import MiniSearch from 'minisearch';
import type { TaskData, EpicData, KnowledgeData, ColorFn } from '../types.js';
import { vaultPath, getConfig } from './config.js';
import { read, stripBodyWikilinks, stripDataviewBlocks } from './frontmatter.js';
import { parseSmartFilters } from './list.js';
import { table, colorStatus } from './format.js';
import { bold, dim, yellow, green } from './color.js';
import { isAiMode } from './ai-mode.js';

const EMBEDDING_MODEL = 'onnx-community/granite-embedding-english-r2-ONNX';
const EMBEDDING_DTYPE = 'fp16';
const CACHE_FILE = '.search-cache.json';
const TEXT_WEIGHT = 0.4;
const SEMANTIC_WEIGHT = 0.6;
const DEFAULT_LIMIT = 10;

interface SearchableItem {
  id: string;
  title: string;
  domain: string;
  type: string;
  status: string;
  description: string;
  fileMtime: number;
}

interface EmbeddingCache {
  model: string;
  version: number;
  items: Record<string, { mtime: number; embedding: number[] }>;
}

interface ScoredResult {
  id: string;
  score: number;
  title: string;
  domain: string;
  type: string;
  status: string;
}

async function loadSearchableItems(): Promise<SearchableItem[]> {
  const items: SearchableItem[] = [];

  const tasksDir = vaultPath('tasks');
  const epicsDir = vaultPath('epics');
  const knowledgeDir = vaultPath('knowledge');

  for (const [dir, kind] of [[tasksDir, 'task'], [epicsDir, 'epic'], [knowledgeDir, 'knowledge']] as const) {
    let files: string[];
    try {
      files = await readdir(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.md')) continue;
      const fullPath = path.join(dir, f);
      const fileStat = await stat(fullPath);

      if (kind === 'task') {
        const file = await read<TaskData>(fullPath);
        const body = stripDataviewBlocks(stripBodyWikilinks(file.content)).trim();
        items.push({
          id: file.data.id,
          title: file.data.title,
          domain: file.data.domain,
          type: file.data.type || 'task',
          status: file.data.status,
          description: body,
          fileMtime: fileStat.mtimeMs,
        });
      } else if (kind === 'epic') {
        const file = await read<EpicData>(fullPath);
        const body = stripDataviewBlocks(stripBodyWikilinks(file.content)).trim();
        items.push({
          id: file.data.id,
          title: file.data.title,
          domain: file.data.domain,
          type: 'epic',
          status: file.data.status,
          description: body,
          fileMtime: fileStat.mtimeMs,
        });
      } else {
        const file = await read<KnowledgeData>(fullPath);
        const body = stripDataviewBlocks(stripBodyWikilinks(file.content)).trim();
        items.push({
          id: file.data.id,
          title: file.data.term,
          domain: file.data.domain,
          type: 'knowledge',
          status: file.data.category,
          description: body,
          fileMtime: fileStat.mtimeMs,
        });
      }
    }
  }

  return items;
}

function textSearch(query: string, items: SearchableItem[]): ScoredResult[] {
  const index = new MiniSearch<SearchableItem>({
    fields: ['id', 'title', 'domain', 'description'],
    storeFields: ['id', 'title', 'domain', 'type', 'status'],
    searchOptions: {
      fuzzy: 0.2,
      prefix: true,
      boost: { title: 3, domain: 2 },
    },
  });

  index.addAll(items);
  const results = index.search(query);

  if (!results.length) return [];

  const maxScore = results[0].score;
  return results.map((r) => ({
    id: r.id as string,
    score: maxScore > 0 ? r.score / maxScore : 0,
    title: r.title as string,
    domain: r.domain as string,
    type: r.type as string,
    status: r.status as string,
  }));
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function embeddingText(item: SearchableItem): string {
  const desc = item.description.slice(0, 2000);
  return desc ? `${item.title}. ${desc}` : item.title;
}

async function loadEmbeddingCache(): Promise<EmbeddingCache> {
  const cachePath = vaultPath(CACHE_FILE);
  try {
    const raw = await readFile(cachePath, 'utf-8');
    return JSON.parse(raw) as EmbeddingCache;
  } catch {
    return { model: EMBEDDING_MODEL, version: 1, items: {} };
  }
}

async function saveEmbeddingCache(cache: EmbeddingCache): Promise<void> {
  const cachePath = vaultPath(CACHE_FILE);
  await writeFile(cachePath, JSON.stringify(cache), 'utf-8');
}

async function semanticSearch(
  query: string,
  items: SearchableItem[],
): Promise<ScoredResult[]> {
  const { pipeline } = await import('@huggingface/transformers');

  const cache = await loadEmbeddingCache();

  if (cache.model !== EMBEDDING_MODEL) {
    cache.items = {};
    cache.model = EMBEDDING_MODEL;
  }

  const stale: SearchableItem[] = [];
  const activeIds = new Set(items.map((i) => i.id));

  for (const item of items) {
    const cached = cache.items[item.id];
    if (!cached || cached.mtime !== item.fileMtime) {
      stale.push(item);
    }
  }

  for (const id of Object.keys(cache.items)) {
    if (!activeIds.has(id)) delete cache.items[id];
  }

  if (stale.length > 0) {
    const total = stale.length;
    process.stderr.write(`Embedding ${total === items.length ? 'all ' : ''}${total} item${total === 1 ? '' : 's'}...`);

    const extractor = await pipeline('feature-extraction', EMBEDDING_MODEL, {
      dtype: EMBEDDING_DTYPE as 'fp16',
    });

    const BATCH = 16;
    for (let i = 0; i < stale.length; i += BATCH) {
      const batch = stale.slice(i, i + BATCH);
      const texts = batch.map(embeddingText);
      const output = await extractor(texts, { pooling: 'cls', normalize: true });
      const embeddings: number[][] = output.tolist() as number[][];

      for (let j = 0; j < batch.length; j++) {
        cache.items[batch[j].id] = {
          mtime: batch[j].fileMtime,
          embedding: embeddings[j],
        };
      }

      process.stderr.write(` ${Math.min(i + BATCH, stale.length)}/${total}`);
    }

    process.stderr.write(' done\n');
    await saveEmbeddingCache(cache);
  }

  const extractor = await pipeline('feature-extraction', EMBEDDING_MODEL, {
    dtype: EMBEDDING_DTYPE as 'fp16',
  });

  const queryOutput = await extractor([query], { pooling: 'cls', normalize: true });
  const queryEmbedding: number[] = (queryOutput.tolist() as number[][])[0];

  const scored: ScoredResult[] = items.map((item) => {
    const itemEmb = cache.items[item.id]?.embedding;
    const score = itemEmb ? cosineSimilarity(queryEmbedding, itemEmb) : 0;
    return {
      id: item.id,
      score: Math.max(0, score),
      title: item.title,
      domain: item.domain,
      type: item.type,
      status: item.status,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const maxScore = scored[0]?.score || 0;
  if (maxScore > 0) {
    for (const r of scored) r.score = r.score / maxScore;
  }

  return scored;
}

function mergeResults(
  textResults: ScoredResult[],
  semanticResults: ScoredResult[],
  items: SearchableItem[],
): ScoredResult[] {
  const textMap = new Map(textResults.map((r) => [r.id, r.score]));
  const semMap = new Map(semanticResults.map((r) => [r.id, r.score]));

  const merged: ScoredResult[] = items.map((item) => {
    const tScore = textMap.get(item.id) || 0;
    const sScore = semMap.get(item.id) || 0;
    const combined = TEXT_WEIGHT * tScore + SEMANTIC_WEIGHT * sScore;
    return {
      id: item.id,
      score: combined,
      title: item.title,
      domain: item.domain,
      type: item.type,
      status: item.status,
    };
  });

  merged.sort((a, b) => b.score - a.score);
  return merged;
}

export async function search(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      'text-only': { type: 'boolean' },
      'semantic-only': { type: 'boolean' },
      limit: { type: 'string', short: 'n' },
      status: { type: 'string' },
      domain: { type: 'string', short: 'd' },
      type: { type: 'string', short: 't' },
      assignee: { type: 'string', short: 'a' },
    },
    allowPositionals: true,
  });

  const config = getConfig();
  const domainsUpper = config.domains.map((d) => d.toUpperCase());

  const filterPositionals: string[] = [];
  const queryWords: string[] = [];
  for (const p of positionals) {
    const upper = p.toUpperCase();
    if (domainsUpper.includes(upper) || config.statuses.includes(p.toLowerCase())
      || config.taskTypes.includes(p.toLowerCase()) || p.startsWith('@')) {
      filterPositionals.push(p);
    } else {
      queryWords.push(p);
    }
  }

  const smart = parseSmartFilters(filterPositionals, config);
  const query = queryWords.join(' ').trim();

  if (!query) {
    console.error('Usage: koji search <query> [filters] [--text-only] [--semantic-only] [--limit/-n <N>]');
    process.exit(1);
  }

  const filters = {
    ...smart,
    ...Object.fromEntries(Object.entries(values).filter(([k, v]) =>
      v !== undefined && ['status', 'domain', 'type', 'assignee'].includes(k),
    )),
  };

  const limit = values.limit ? parseInt(values.limit, 10) : DEFAULT_LIMIT;
  const textOnly = values['text-only'] ?? false;
  const semanticOnly = values['semantic-only'] ?? false;

  let items = await loadSearchableItems();

  if (filters.status) items = items.filter((i) => i.status === filters.status);
  if (filters.domain) items = items.filter((i) => i.domain === filters.domain!.toUpperCase());
  if (filters.type) items = items.filter((i) => i.type === filters.type);

  if (!items.length) {
    console.log('No tasks or epics found matching filters.');
    return;
  }

  const t0 = performance.now();

  let results: ScoredResult[];
  let modeLabel = '';

  if (textOnly) {
    results = textSearch(query, items);
    modeLabel = ' (text-only)';
  } else if (semanticOnly) {
    results = await semanticSearch(query, items);
    modeLabel = ' (semantic-only)';
  } else {
    const [textResults, semanticResults] = await Promise.all([
      Promise.resolve(textSearch(query, items)),
      semanticSearch(query, items),
    ]);
    results = mergeResults(textResults, semanticResults, items);
  }

  const elapsed = Math.round(performance.now() - t0);

  results = results.filter((r) => r.score > 0).slice(0, limit);

  if (!results.length) {
    console.log('No results found.');
    return;
  }

  const ai = isAiMode();

  const filterParts: string[] = [];
  if (filters.status) filterParts.push(`Status: ${filters.status}`);
  if (filters.domain) filterParts.push(`Domain: ${filters.domain}`);
  if (filters.type) filterParts.push(`Type: ${filters.type}`);
  if (filterParts.length) console.log((ai ? filterParts.join(' | ') : dim(filterParts.join('  |  '))) + '\n');

  const headers = ['Score', 'ID', 'Domain', 'Status', 'Title'];
  const rows = results.map((r) => [
    r.score.toFixed(2),
    r.id,
    r.domain,
    r.status,
    r.title,
  ]);

  const colorizers: Record<string, ColorFn> = ai
    ? {}
    : { Status: colorStatus, ID: bold, Score: yellow, Domain: dim };

  console.log(table(headers, rows, { colorizers }));

  const countStr = `${results.length} result${results.length === 1 ? '' : 's'}`;
  const timeStr = `${elapsed} ms`;
  console.log(ai ? `\n${countStr}${modeLabel} (${timeStr})` : `\n${dim(countStr)}${dim(modeLabel)} ${green(`(${timeStr})`)}`);
}
