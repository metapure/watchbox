#!/usr/bin/env node
// @ts-check
// Independent token count over Claude Code transcripts (does not use src/), to check watchbox (SPEC 9, M3).
// Counts every message.id once, sums input, output, cache read, cache creation. Prints numbers only.
//
//   node scripts/count-tokens.js <transcript.jsonl | dir> ... [--events <events.jsonl>]
//
// Directories are read recursively (subagent transcripts live in subagents/). Lines are grouped by their
// sessionId. With --events, the sums of `tokens` events per session are compared with the transcripts.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const ei = args.indexOf('--events');
const eventsFile = ei >= 0 ? args[ei + 1] : undefined;
const inputs = args.filter((_, i) => i !== ei && i !== ei + 1);
if (!inputs.length) {
  console.error('usage: node scripts/count-tokens.js <transcript.jsonl | dir> ... [--events <events.jsonl>]');
  process.exit(2);
}

/** @param {string} p @returns {string[]} */
function files(p) {
  const st = fs.statSync(p);
  if (st.isFile()) return [p];
  return fs.readdirSync(p, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(p, e.name)) : e.name.endsWith('.jsonl') ? [path.join(p, e.name)] : []);
}

const KEYS = ['input', 'output', 'cacheRead', 'cacheCreation'];
const zero = () => ({ input: 0, output: 0, cacheRead: 0, cacheCreation: 0 });
/** @type {Map<string, Record<string, number>>} */
const bySession = new Map();
const seen = new Set();
let lines = 0;
let dupes = 0;
for (const f of inputs.flatMap(files)) {
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    let r;
    try {
      r = JSON.parse(l);
    } catch {
      continue;
    }
    if (r?.type !== 'assistant' || typeof r.message?.id !== 'string' || !r.message.usage) continue;
    lines++;
    if (seen.has(r.message.id)) {
      dupes++;
      continue;
    }
    seen.add(r.message.id);
    const u = r.message.usage;
    const sid = String(r.sessionId ?? path.basename(f, '.jsonl'));
    const t = bySession.get(sid) ?? zero();
    t.input += u.input_tokens ?? 0;
    t.output += u.output_tokens ?? 0;
    t.cacheRead += u.cache_read_input_tokens ?? 0;
    t.cacheCreation += u.cache_creation_input_tokens ?? 0;
    bySession.set(sid, t);
  }
}
const total = (/** @type {Record<string, number>} */ t) => KEYS.reduce((s, k) => s + t[k], 0);
console.log(`assistant lines with usage: ${lines}, unique message ids: ${seen.size}, repeated lines: ${dupes}`);

/** @type {Map<string, { role: string, t: Record<string, number> }>} */
const fromEvents = new Map();
if (eventsFile) {
  for (const l of fs.readFileSync(eventsFile, 'utf8').split('\n')) {
    let e;
    try {
      e = JSON.parse(l);
    } catch {
      continue;
    }
    if (e?.type !== 'tokens') continue;
    const x = fromEvents.get(e.session) ?? { role: e.role, t: zero() };
    for (const k of KEYS) x.t[k] += e[k] ?? 0;
    fromEvents.set(e.session, x);
  }
}

let mismatches = 0;
for (const [sid, t] of bySession) {
  const ev = fromEvents.get(sid);
  const cols = KEYS.map((k) => `${k}=${t[k]}`).join(' ');
  if (!eventsFile) {
    console.log(`${sid.slice(0, 8)} total=${total(t)} ${cols}`);
    continue;
  }
  const same = !!ev && KEYS.every((k) => ev.t[k] === t[k]);
  if (!same) mismatches++;
  console.log(`${sid.slice(0, 8)} ${ev?.role ?? '(no events)'} transcript=${total(t)} events=${ev ? total(ev.t) : '-'} ${same ? 'OK' : `DIFF ${cols}`}`);
}
if (eventsFile) {
  for (const [sid, ev] of fromEvents) if (!bySession.has(sid)) console.log(`${sid.slice(0, 8)} ${ev.role} only in events: ${total(ev.t)}`);
  console.log(mismatches ? `${mismatches} session(s) differ` : 'all sessions match');
  process.exitCode = mismatches ? 1 : 0;
}
