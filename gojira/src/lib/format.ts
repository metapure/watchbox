import Table from 'cli-table3';
import { bold, blue, green, dim, gray, colorStatus, colorType, statusColor } from './color.js';
import { isAiMode } from './ai-mode.js';
import { assigneeLabel, isClosed } from './config.js';
import type { ColorFn } from '../types.js';

export function slugify(text: string, maxLen = 50): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, maxLen)
    .replace(/-$/, '');
}

function visLen(s: string): number {
  // eslint-disable-next-line no-control-regex
  return String(s).replace(/\x1b\[[0-9;]*m/g, '').length;
}

function computeColWidths(headers: string[], rows: (string | number)[][], termWidth: number): number[] {
  const n = headers.length;
  const natural = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => visLen(String(r[i] ?? '')))),
  );

  const overhead = 2 * n + (n - 1);
  const availContent = termWidth - overhead;

  const flexIdx = headers.indexOf('Title') >= 0 ? headers.indexOf('Title') : n - 1;
  const fixedTotal = natural.reduce((sum, w, i) => (i === flexIdx ? sum : sum + w), 0);
  const flexContent = Math.max(10, availContent - fixedTotal);

  return headers.map((_, i) => (i === flexIdx ? flexContent + 2 : natural[i] + 2));
}

function tableMd(headers: string[], rows: (string | number)[][]): string {
  const escape = (s: string | number): string => String(s ?? '').replace(/\|/g, '\\|');
  const head = '| ' + headers.map(escape).join(' | ') + ' |';
  const sep = '| ' + headers.map(() => '---').join(' | ') + ' |';
  const body = rows.map((r) => '| ' + r.map(escape).join(' | ') + ' |').join('\n');
  return [head, sep, body].join('\n');
}

interface TableOptions {
  colorizers?: Record<string, ColorFn>;
}

export function table(headers: string[], rows: (string | number)[][], { colorizers = {} }: TableOptions = {}): string {
  if (isAiMode()) return tableMd(headers, rows);

  const termWidth = process.stdout.columns || 120;
  const colWidths = computeColWidths(headers, rows, termWidth);

  const t = new Table({
    colWidths,
    wordWrap: true,
    chars: {
      'top': '', 'top-mid': '', 'top-left': '', 'top-right': '',
      'bottom': '', 'bottom-mid': '', 'bottom-left': '', 'bottom-right': '',
      'left': '', 'left-mid': '', 'mid': '', 'mid-mid': '',
      'right': '', 'right-mid': '', 'middle': '│',
    },
    style: { head: [], border: [], 'padding-left': 1, 'padding-right': 1 },
  });

  t.push(headers.map((h) => bold(h)));

  for (const [idx, row] of rows.entries()) {
    const isZebra = idx % 2 === 1;
    t.push(
      row.map((c, i) => {
        let val = String(c ?? '');
        if (headers[i] === 'Title') val = `${isZebra ? blue('◇') : green('◇')} ${val}`;
        const fn = colorizers[headers[i]];
        if (fn) val = fn(val);
        return val;
      }),
    );
  }

  const raw = t.toString();
  // eslint-disable-next-line no-control-regex
  const colorsEnabled = /\x1b\[/.test(raw);
  const output = colorsEnabled ? raw.replace(/│/g, '\x1b[0m│') : raw;
  const lines = output.split('\n');
  const sep = colWidths.map((w) => '─'.repeat(w)).join('┼');
  lines.splice(1, 0, sep);

  return lines.join('\n');
}

interface BoardTask {
  id: string;
  points?: number;
  assignee?: string;
  title: string;
  status: string;
  type?: string;
  updated?: string;
  sprint?: string;
}

const RECENT_DAYS = 3;

function boardHeaders(): string[] {
  return ['ID', 'Type', 'Pts', assigneeLabel(), 'Title'];
}

function toBoardRows(tasks: BoardTask[]): (string | number)[][] {
  return tasks.map((t) => [t.id, t.type || '', t.points ?? 0, t.assignee || '—', t.title]);
}

export function computeBoardColWidths(tasks: BoardTask[]): number[] {
  const termWidth = process.stdout.columns || 120;
  return computeColWidths(boardHeaders(), toBoardRows(tasks), termWidth);
}

function boardTable(tasks: BoardTask[], showHeader = false, colWidths?: number[]): string {
  const headers = boardHeaders();
  const rows = toBoardRows(tasks);

  if (!colWidths) {
    const termWidth = process.stdout.columns || 120;
    colWidths = computeColWidths(headers, rows, termWidth);
  }

  const ASSIGNEE_IDX = headers.indexOf(assigneeLabel());

  const t = new Table({
    colWidths,
    wordWrap: true,
    chars: {
      'top': '', 'top-mid': '', 'top-left': '', 'top-right': '',
      'bottom': '', 'bottom-mid': '', 'bottom-left': '', 'bottom-right': '',
      'left': '', 'left-mid': '', 'mid': '', 'mid-mid': '',
      'right': '', 'right-mid': '', 'middle': '│',
    },
    style: { head: [], border: [], 'padding-left': 1, 'padding-right': 1 },
  });

  if (showHeader) t.push(headers.map((h) => bold(h)));

  for (const [idx, row] of rows.entries()) {
    const isZebra = idx % 2 === 1;
    t.push(
      row.map((c, i) => {
        let val = String(c ?? '');
        if (headers[i] === 'Title') val = `${isZebra ? blue('◇') : green('◇')} ${val}`;
        if (headers[i] === 'ID') val = bold(val);
        if (headers[i] === 'Type') val = colorType(val);
        if (headers[i] === 'Pts') val = dim(val);
        if (i === ASSIGNEE_IDX && val === '—') val = gray(val);
        return val;
      }),
    );
  }

  const raw = t.toString();
  // eslint-disable-next-line no-control-regex
  const colorsEnabled = /\x1b\[/.test(raw);
  const output = colorsEnabled ? raw.replace(/│/g, '\x1b[0m│') : raw;
  if (!showHeader) return output;

  const lines = output.split('\n');
  const sep = colWidths.map((w) => '─'.repeat(w)).join('┼');
  lines.splice(1, 0, sep);
  return lines.join('\n');
}

function boardSectionMd(status: string, tasks: BoardTask[]): string {
  const pts = tasks.reduce((s, t) => s + (t.points || 0), 0);
  const count = tasks.length;
  const heading = count
    ? `## ${status.toUpperCase()} (${count} ${count === 1 ? 'task' : 'tasks'}, ${pts} pts)`
    : `## ${status.toUpperCase()}`;

  if (!count) return `${heading}\n\n(no tasks)\n`;

  const headers = boardHeaders();
  const rows = tasks.map((t) => [t.id, t.type || '', t.points ?? 0, t.assignee || '—', t.title]);

  return `${heading}\n\n${tableMd(headers, rows)}\n`;
}

export interface BoardSectionOptions {
  showHeader?: boolean;
  colWidths?: number[];
}

export function boardSection(status: string, tasks: BoardTask[], opts: BoardSectionOptions = {}): string {
  if (isAiMode()) return boardSectionMd(status, tasks);

  const { showHeader = false, colWidths } = opts;
  const termWidth = process.stdout.columns || 120;
  const color = statusColor(status);
  const pts = tasks.reduce((s, t) => s + (t.points || 0), 0);
  const count = tasks.length;
  const label = count
    ? `── ${status.toUpperCase()} (${count} ${count === 1 ? 'task' : 'tasks'}, ${pts} pts) `
    : `── ${status.toUpperCase()} `;
  const header = color(label);
  const headerLen = label.length;
  const line = header + color('─'.repeat(Math.max(0, termWidth - headerLen)));

  if (!tasks.length) return `${line}\n  ${dim('(no tasks)')}\n`;

  if (isClosed(status)) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - RECENT_DAYS);
    const recent = tasks.filter((t) => t.updated && new Date(t.updated) >= cutoff);
    const older = tasks.filter((t) => !t.updated || new Date(t.updated) < cutoff);

    let result = line + '\n';
    if (recent.length) result += boardTable(recent, showHeader, colWidths) + '\n';
    if (older.length) {
      const olderPts = older.reduce((s, t) => s + (t.points || 0), 0);
      result += `  ${dim(`… and ${older.length} earlier ${older.length === 1 ? 'task' : 'tasks'} (${olderPts} pts)`)}\n`;
    }
    return result;
  }

  return `${line}\n${boardTable(tasks, showHeader, colWidths)}\n`;
}

export function boardCarryOverSection(tasks: BoardTask[], opts: BoardSectionOptions = {}): string {
  if (!tasks.length) return '';

  const pts = tasks.reduce((s, t) => s + (t.points || 0), 0);
  const count = tasks.length;
  const heading = `CARRY-OVER (${count} ${count === 1 ? 'task' : 'tasks'}, ${pts} pts)`;

  const headers = ['ID', 'Type', 'Status', 'Pts', assigneeLabel(), 'Sprint', 'Title'];
  const rows = tasks.map((t) => [
    t.id,
    t.type || '',
    t.status,
    t.points ?? 0,
    t.assignee || '—',
    t.sprint || '',
    t.title,
  ]);

  if (isAiMode()) {
    return `## ${heading}\n\n${tableMd(headers, rows)}\n`;
  }

  const termWidth = process.stdout.columns || 120;
  const label = `── ${heading} `;
  const header = dim(label) + dim('─'.repeat(Math.max(0, termWidth - label.length)));

  const colWidths = computeColWidths(headers, rows, termWidth);
  const ASSIGNEE_IDX = headers.indexOf(assigneeLabel());

  const t = new Table({
    colWidths,
    wordWrap: true,
    chars: {
      'top': '', 'top-mid': '', 'top-left': '', 'top-right': '',
      'bottom': '', 'bottom-mid': '', 'bottom-left': '', 'bottom-right': '',
      'left': '', 'left-mid': '', 'mid': '', 'mid-mid': '',
      'right': '', 'right-mid': '', 'middle': '│',
    },
    style: { head: [], border: [], 'padding-left': 1, 'padding-right': 1 },
  });

  if (opts.showHeader !== false) t.push(headers.map((h) => bold(h)));

  for (const [idx, row] of rows.entries()) {
    const isZebra = idx % 2 === 1;
    t.push(
      row.map((c, i) => {
        let val = String(c ?? '');
        if (headers[i] === 'Title') val = `${isZebra ? blue('◇') : green('◇')} ${val}`;
        if (headers[i] === 'ID') val = bold(val);
        if (headers[i] === 'Type') val = colorType(val);
        if (headers[i] === 'Status') val = colorStatus(val);
        if (headers[i] === 'Pts') val = dim(val);
        if (headers[i] === 'Sprint') val = dim(val);
        if (i === ASSIGNEE_IDX && val === '—') val = gray(val);
        return val;
      }),
    );
  }

  const raw = t.toString();
  // eslint-disable-next-line no-control-regex
  const colorsEnabled = /\x1b\[/.test(raw);
  const output = colorsEnabled ? raw.replace(/│/g, '\x1b[0m│') : raw;
  const lines = output.split('\n');
  if (opts.showHeader !== false) {
    const sep = colWidths.map((w) => '─'.repeat(w)).join('┼');
    lines.splice(1, 0, sep);
  }

  return `${header}\n${lines.join('\n')}\n`;
}

export function progressBar(done: number, total: number, barWidth = 20, unit = 'pts'): string {
  if (total === 0) return dim('no tasks');
  const pct = Math.round((done / total) * 100);
  const filled = Math.round((done / total) * barWidth);
  const empty = barWidth - filled;
  const bar = green('█'.repeat(filled)) + dim('░'.repeat(empty));
  const label = `${pct}% (${done}/${total} ${unit})`;
  return done === total ? green(`${'█'.repeat(barWidth)} ${label}`) : `${bar} ${label}`;
}

export { colorStatus, colorType };
