// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Markers drift between ё and е; config regexes are matched against text with ё folded to е. */
/** @param {string} s */
export const foldYo = (s) => s.replace(/ё/g, 'е').replace(/Ё/g, 'Е');

/** @param {string} glob */
export function globToRegExp(glob) {
  const src = glob.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\/]/g, '\\$&')).join('[^/]*');
  return new RegExp(`^${src}$`);
}

/**
 * First matching route wins (SPEC 2.6).
 * @param {string} rel path relative to notesRoot, with forward slashes
 * @param {{ file: string, from: string, to: string[], bookkeeping?: boolean }[]} routes
 */
export function matchRoute(rel, routes) {
  return routes.find((r) => globToRegExp(r.file).test(rel)) ?? null;
}

/** @param {string} rel @param {{ ticketFromPath: string, stepFromPath: string }} cfg */
export function ticketStepFromRel(rel, cfg) {
  const t = new RegExp(cfg.ticketFromPath).exec(rel)?.groups?.ticket;
  const s = new RegExp(cfg.stepFromPath).exec(rel)?.groups?.step;
  return { ticket: t, step: s };
}

/** @param {string} s */
const unquote = (s) => s.replace(/^['"]|['"]$/g, '');

/**
 * Paths under notesRoot mentioned in a shell command or a message text. No shell parsing: tokens that look like
 * paths, resolved against the last `cd`, with simple `NAME=path` variables substituted (SPEC 5.1).
 * @param {string} text
 * @param {string} cwd
 * @param {string} notesRootAbs
 * @returns {string[]} absolute paths
 */
export function extractNotesPaths(text, cwd, notesRootAbs) {
  /** @type {Record<string, string>} */
  const vars = {};
  for (const m of text.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)=("[^"\n]*"|'[^'\n]*'|[^\s;&|]+)/g)) vars[m[1]] = unquote(m[2]);
  const expanded = text.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (all, name) => vars[name] ?? all);
  const out = new Set();
  let dir = cwd;
  for (const seg of expanded.split(/&&|\|\||[;\n|]/)) {
    const cd = /^\s*cd\s+("[^"]*"|'[^']*'|\S+)/.exec(seg);
    if (cd) {
      const target = unquote(cd[1]);
      // `cd "$(git rev-parse --show-toplevel)"` and the like cannot be resolved here; agents use them to go to the
      // project root, which is the hook cwd, so the directory stays as it is.
      if (!/[$`]/.test(target)) dir = path.resolve(dir, target.replace(/^~(?=\/|$)/, os.homedir()));
      continue;
    }
    for (let tok of seg.split(/[\s"'`()<>=,]+/)) {
      tok = tok.replace(/[.:;,)\]]+$/, '');
      // Glob and regex tokens (sed scripts like 1s/.*/x/) are not paths.
      if (!tok || /[*?[\]]/.test(tok) || (!tok.includes('/') && !tok.endsWith('.md'))) continue;
      const abs = path.resolve(dir, tok);
      if (abs.startsWith(notesRootAbs + path.sep)) out.add(abs);
    }
  }
  return [...out];
}

/**
 * Runs config marker regexes over a notes file. Only results are kept, never the text (SPEC 5.4).
 * @param {string} text
 * @param {string} file basename, e.g. spec.md
 * @param {Record<string, { file?: string, line: string, flags?: string }>} markers
 */
export function extractMarkers(text, file, markers) {
  const lines = foldYo(text).split(/\r?\n/);
  /** @param {{ line: string, flags?: string }} m */
  const rx = (m) => new RegExp(foldYo(m.line), [...new Set(`i${m.flags ?? ''}`)].join(''));
  const applies = (/** @type {{ file?: string }} */ m) => !m.file || m.file === file;
  /** @type {Record<string, any>} */
  const res = {};
  const first = (/** @type {string} */ key) => {
    const m = markers[key];
    if (!m || !applies(m)) return undefined;
    const r = rx(m);
    for (const l of lines) {
      const g = r.exec(l);
      if (g) return g;
    }
    return undefined;
  };
  const all = (/** @type {string} */ key, /** @type {string[]} */ ls = lines) => {
    const m = markers[key];
    if (!m || !applies(m)) return [];
    const r = rx(m);
    return ls.map((l) => r.exec(l)).filter((g) => g !== null);
  };
  // spec.md status is the first line; report status repeats per round, the latest counts.
  const spec = first('specStatus');
  if (spec) res.specStatus = spec.groups?.value?.trim();
  const report = all('reportStatus').at(-1);
  if (report) res.reportStatus = report.groups?.value?.trim();
  const verdict = all('reviewVerdict').at(-1);
  if (verdict) res.reviewVerdict = verdict.groups?.value?.trim().toLowerCase();
  const rounds = all('round').map((g) => Number(g.groups?.n));
  if (rounds.length) res.lastRound = Math.max(...rounds);
  const fix = all('fixRound').map((g) => Number(g.groups?.n));
  if (fix.length) res.fixRound = Math.max(...fix);
  if (first('specReviewSection')) res.specReviewSection = true;
  if (first('accepted')) res.accepted = true;
  if (markers.findingLabel && applies(markers.findingLabel)) {
    // Findings of the latest section only: earlier rounds were already counted when they were written.
    const start = lines.findLastIndex((l) => /^##\s/.test(l));
    const labels = all('findingLabel', lines.slice(Math.max(start, 0)));
    if (labels.length) {
      const f = { blocker: 0, fix: 0, question: 0, nit: 0 };
      const map = { 'блокер': 'blocker', 'исправить': 'fix', 'вопрос': 'question', 'мелочь': 'nit' };
      for (const g of labels) {
        const k = /** @type {keyof typeof f} */ (map[/** @type {keyof typeof map} */ (g.groups?.label?.toLowerCase())]);
        if (k) f[k]++;
      }
      res.findings = f;
    }
  }
  return res;
}

/**
 * First `n` chars of the last `## …` section: what was just appended (SPEC 5.4).
 * @param {string} text @param {number} n
 */
export function lastSectionSnippet(text, n) {
  if (!n) return undefined;
  const lines = text.split(/\r?\n/);
  const start = lines.findLastIndex((l) => /^##\s/.test(l));
  return lines.slice(Math.max(start, 0)).join('\n').trim().slice(0, n);
}

/** @typedef {{ mtimeMs: number, size: number, sha1: string }} FileSnap */

/** @param {string} abs @returns {FileSnap | null} */
function snapOf(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return null;
    const sha1 = crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex');
    return { mtimeMs: st.mtimeMs, size: st.size, sha1 };
  } catch {
    return null;
  }
}

/**
 * Decides read vs write by file change, not by parsing the command (SPEC 5.1): heredocs, sed -i, tee and python
 * writes all look the same from here.
 */
export class NotesTracker {
  /** @param {any} cfg */
  constructor(cfg) {
    this.cfg = cfg;
    /** @type {Map<string, FileSnap>} */
    this.snaps = new Map();
    /** @type {Set<string>} */
    this.projects = new Set();
  }

  /** @param {string} cwd */
  root(cwd) {
    return path.resolve(cwd, this.cfg.notesRoot);
  }

  /** Snapshot all routed files the first time a project is seen. @param {string} cwd */
  ensureProject(cwd) {
    if (this.projects.has(cwd)) return;
    this.projects.add(cwd);
    const root = this.root(cwd);
    const walk = (/** @type {string} */ dir) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs);
        else if (matchRoute(this.rel(cwd, abs), this.cfg.routes)) {
          const s = snapOf(abs);
          if (s) this.snaps.set(abs, s);
        }
      }
    };
    walk(root);
  }

  /** @param {string} cwd @param {string} abs */
  rel(cwd, abs) {
    return path.relative(this.root(cwd), abs).split(path.sep).join('/');
  }

  /**
   * @param {string} cwd
   * @param {string[]} absPaths
   * @param {{ toolStartReal: number, forceWrite: boolean }} opts toolStartReal is wall-clock ms, comparable to mtime
   * @returns {{ abs: string, rel: string, file: string, kind: 'write' | 'read' | 'foreign', route: any,
   *   markers?: Record<string, any>, snippet?: string }[]}
   */
  touch(cwd, absPaths, { toolStartReal, forceWrite }) {
    const out = [];
    for (const abs of absPaths) {
      const rel = this.rel(cwd, abs);
      const route = matchRoute(rel, this.cfg.routes);
      if (!route) continue;
      const prev = this.snaps.get(abs);
      const cur = snapOf(abs);
      if (!cur) continue;
      this.snaps.set(abs, cur);
      // mtime older than the tool start means someone else (a human) changed the file in between.
      const byTool = cur.mtimeMs >= toolStartReal - 1000;
      /** @type {'write' | 'read' | 'foreign'} */
      let kind;
      if (forceWrite) kind = 'write';
      else if (!prev) kind = byTool ? 'write' : 'read';
      else if (prev.sha1 === cur.sha1) kind = 'read';
      else kind = byTool ? 'write' : 'foreign';
      const file = path.basename(abs);
      const item = { abs, rel, file, kind, route };
      if (kind !== 'read') {
        let text = '';
        try {
          text = fs.readFileSync(abs, 'utf8');
        } catch {}
        Object.assign(item, {
          markers: extractMarkers(text, file, this.cfg.markers),
          snippet: lastSectionSnippet(text, this.cfg.snippetChars),
        });
      }
      out.push(item);
    }
    return out;
  }
}
