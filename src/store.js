// @ts-check
import fs from 'node:fs';
import path from 'node:path';

const ROTATE_BYTES = 50 * 1024 * 1024;

/** @param {Date} d */
const stamp = (d) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14);

/** Append-only events.jsonl with rotation (SPEC 3.7). Files are 0600: they hold paths and snippets. */
export class Store {
  /** @param {string} dir @param {{ readOnlyFile?: string }} [opts] */
  constructor(dir, opts = {}) {
    this.dir = dir;
    this.readOnlyFile = opts.readOnlyFile;
    this.file = path.join(dir, 'events.jsonl');
    if (!this.readOnlyFile) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  /** Rotated files first (oldest to newest), then the live file. */
  files() {
    if (this.readOnlyFile) return [this.readOnlyFile];
    let names = [];
    try {
      names = fs.readdirSync(this.dir).filter((n) => /^events-\d+(-\d+)?\.jsonl$/.test(n)).sort();
    } catch {}
    const all = names.map((n) => path.join(this.dir, n));
    if (fs.existsSync(this.file)) all.push(this.file);
    return all;
  }

  /** @returns {any[]} */
  readAll() {
    const out = [];
    for (const f of this.files()) {
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line));
        } catch {}
      }
    }
    return out;
  }

  /** @param {any} ev */
  append(ev) {
    if (this.readOnlyFile) return;
    try {
      if (fs.statSync(this.file).size > ROTATE_BYTES) {
        let target = path.join(this.dir, `events-${stamp(new Date())}.jsonl`);
        for (let i = 1; fs.existsSync(target); i++) target = path.join(this.dir, `events-${stamp(new Date())}-${i}.jsonl`);
        fs.renameSync(this.file, target);
      }
    } catch {}
    fs.appendFileSync(this.file, JSON.stringify(ev) + '\n', { mode: 0o600 });
  }
}
