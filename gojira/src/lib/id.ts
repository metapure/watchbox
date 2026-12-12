import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { NormalizeResult } from '../types.js';

// Detects strings like PAY-001, TOWER-FIGHT-001 (domain may contain hyphens)
export const TASK_ID_RE = /^[A-Z][A-Z0-9_-]*-\d+$/i;
// Detects strings like PAY-E001, TOWER-FIGHT-E001
export const EPIC_ID_RE = /^[A-Z][A-Z0-9_-]*-E\d+$/i;
// Detects strings like K-001, K-042
export const KNOWLEDGE_ID_RE = /^K-\d+$/i;

export async function nextTaskId(dir: string, domain: string): Promise<string> {
  const files = await readdir(dir);
  const re = new RegExp(`^${domain}-(\\d+)`);
  let max = 0;
  for (const f of files) {
    const m = f.match(re);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `${domain}-${String(max + 1).padStart(3, '0')}`;
}

export async function nextEpicId(dir: string, domain: string): Promise<string> {
  const files = await readdir(dir);
  const re = new RegExp(`^${domain}-E(\\d+)`);
  let max = 0;
  for (const f of files) {
    const m = f.match(re);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `${domain}-E${String(max + 1).padStart(3, '0')}`;
}

export async function nextKnowledgeId(dir: string): Promise<string> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return 'K-001';
  }
  const re = /^K-(\d+)/i;
  let max = 0;
  for (const f of files) {
    const m = f.match(re);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `K-${String(max + 1).padStart(3, '0')}`;
}

export function normalizeKnowledgeId(raw: string): NormalizeResult {
  const input = raw.trim().toUpperCase();

  const full = input.match(/^K-(\d+)$/);
  if (full) {
    const padded = String(parseInt(full[1], 10)).padStart(3, '0');
    return { id: `K-${padded}` };
  }

  const compact = input.match(/^K(\d+)$/);
  if (compact) {
    const padded = String(parseInt(compact[1], 10)).padStart(3, '0');
    return { id: `K-${padded}` };
  }

  return { error: `Cannot parse knowledge ID: ${raw}` };
}

export async function findFileById(dir: string, id: string): Promise<string | null> {
  const needle = id.toUpperCase();
  const files = await readdir(dir);
  const match = files.find((f) => f.toUpperCase().startsWith(`${needle}-`) && f.endsWith('.md'));
  if (!match) return null;
  return path.join(dir, match);
}

const STEM_ID_RE = /^([A-Z][A-Z0-9_-]*-E?\d+)-/i;

/**
 * Map every id in a directory to its filename stem, for `resolveWikilink`.
 *
 * Reads filenames only — no frontmatter parsing — so it stays cheap enough to call
 * once per command. Relies on the same filename-prefix convention as `findFileById`.
 */
export async function buildStemLookup(dir: string): Promise<Record<string, string>> {
  const files = await readdir(dir);
  const lookup: Record<string, string> = {};

  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const stem = f.slice(0, -3);
    const m = stem.match(STEM_ID_RE);
    if (m) lookup[m[1].toUpperCase()] = stem;
  }

  return lookup;
}

const MAX_DOMAIN_DISTANCE = 2;

export function normalizeTaskId(raw: string, domains: string[]): NormalizeResult {
  const input = raw.trim().toUpperCase();

  let prefix: string;
  let numStr: string;

  // Split from the right: everything before the last "-NNN" is the domain
  const rightSplit = input.match(/^(.+)-(\d+)$/);
  if (rightSplit) {
    prefix = rightSplit[1];
    numStr = rightSplit[2];
  } else {
    // Compact form without hyphens: AUTH001
    const m = input.match(/^([A-Z][A-Z0-9_-]*)(\d+)$/);
    if (!m) return { error: `Cannot parse task ID: ${raw}` };
    prefix = m[1];
    numStr = m[2];
  }

  const padded = String(parseInt(numStr, 10)).padStart(3, '0');

  if (domains.includes(prefix)) return { id: `${prefix}-${padded}` };

  const scored = domains
    .map((d) => ({ domain: d, dist: levenshtein(prefix, d) }))
    .filter((x) => x.dist <= MAX_DOMAIN_DISTANCE && x.dist <= Math.floor(Math.max(prefix.length, x.domain.length) / 2))
    .sort((a, b) => a.dist - b.dist);

  if (scored.length === 0) return { error: `Unknown domain "${prefix}" in "${raw}"` };
  if (scored.length === 1 || scored[0].dist < scored[1].dist) {
    return { id: `${scored[0].domain}-${padded}` };
  }

  const best = scored[0].dist;
  const candidates = scored.filter((x) => x.dist === best).map((x) => `${x.domain}-${padded}`);
  return { ambiguous: true, candidates };
}

export function normalizeEpicId(raw: string, domains: string[]): NormalizeResult {
  const input = raw.trim().toUpperCase();

  let prefix: string;
  let numStr: string;

  // Split from the right: everything before the last "-ENNN" is the domain
  const rightSplit = input.match(/^(.+)-E(\d+)$/);
  if (rightSplit) {
    prefix = rightSplit[1];
    numStr = rightSplit[2];
  } else {
    // Compact form: AUTHE001
    const m = input.match(/^([A-Z][A-Z0-9_-]*)E(\d+)$/);
    if (!m) return { error: `Cannot parse epic ID: ${raw}` };
    prefix = m[1];
    numStr = m[2];
  }

  const padded = String(parseInt(numStr, 10)).padStart(3, '0');

  if (domains.includes(prefix)) return { id: `${prefix}-E${padded}` };

  const scored = domains
    .map((d) => ({ domain: d, dist: levenshtein(prefix, d) }))
    .filter((x) => x.dist <= MAX_DOMAIN_DISTANCE && x.dist <= Math.floor(Math.max(prefix.length, x.domain.length) / 2))
    .sort((a, b) => a.dist - b.dist);

  if (scored.length === 0) return { error: `Unknown domain "${prefix}" in "${raw}"` };
  if (scored.length === 1 || scored[0].dist < scored[1].dist) {
    return { id: `${scored[0].domain}-E${padded}` };
  }

  const best = scored[0].dist;
  const candidates = scored.filter((x) => x.dist === best).map((x) => `${x.domain}-E${padded}`);
  return { ambiguous: true, candidates };
}

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => {
    const row = new Array<number>(n + 1);
    row[0] = i;
    return row;
  });
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0));
  return dp[m][n];
}

export async function findSprintFile(dir: string, id: string): Promise<string | null> {
  const needle = id.toUpperCase();
  const files = await readdir(dir);
  const match = files.find((f) => f.toUpperCase() === `${needle}.MD`);
  if (!match) return null;
  return path.join(dir, match);
}
