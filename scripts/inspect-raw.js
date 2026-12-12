#!/usr/bin/env node
// @ts-check
// Reads a --debug-raw capture and the transcripts it points to, and prints only structure and answers to the
// open questions 1-4 (SPEC 10): key names, event names, notification types, hash comparisons. Never content.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { parseCrossSession } from '../src/handoffs.js';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/inspect-raw.js <raw-*.jsonl>');
  process.exit(2);
}
const sha = (/** @type {string} */ s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);
const norm = (/** @type {string} */ s) => s.trim().replace(/\s+/g, ' ');

/** @type {any[]} */
const raws = [];
for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  try {
    const { ts, body } = JSON.parse(line);
    raws.push({ ts, ...JSON.parse(body) });
  } catch {}
}

/** @type {Map<string, any>} */
const sessions = new Map();
const keysByEvent = /** @type {Record<string, Set<string>>} */ ({});
const notif = /** @type {Record<string, number>} */ ({});
for (const r of raws) {
  const s = sessions.get(r.session_id) ?? { id: r.session_id, agentType: undefined, title: undefined, events: {}, transcript: r.transcript_path, name: undefined };
  sessions.set(r.session_id, s);
  if (r.agent_type && !r.agent_id) s.agentType = r.agent_type;
  if (r.session_title) s.title = r.session_title;
  s.events[r.hook_event_name] = (s.events[r.hook_event_name] ?? 0) + 1;
  (keysByEvent[r.hook_event_name] ??= new Set());
  for (const k of Object.keys(r)) if (k !== 'ts') keysByEvent[r.hook_event_name].add(k);
  if (r.hook_event_name === 'Notification') notif[r.notification_type ?? '(none)'] = (notif[r.notification_type ?? '(none)'] ?? 0) + 1;
}

console.log('== sessions');
for (const s of sessions.values()) {
  let name;
  try {
    for (const l of fs.readFileSync(s.transcript, 'utf8').split('\n')) {
      try {
        const rec = JSON.parse(l);
        if (rec.type === 'agent-name') name = rec.agentName;
      } catch {}
    }
  } catch {}
  s.name = name;
  console.log(`${s.id.slice(0, 8)} agent_type=${s.agentType} session_title=${s.title} transcript agent-name=${name}`);
  console.log(`   events ${JSON.stringify(s.events)}`);
}

console.log('\n== payload keys per event (Q3: session_title in SessionStart?)');
for (const [ev, ks] of Object.entries(keysByEvent)) console.log(`${ev}: ${[...ks].sort().join(', ')}`);

console.log('\n== notification_type values (Q4)');
console.log(JSON.stringify(notif));

// Deliveries per recipient: transcript enqueue records vs UserPromptSubmit with a cross-session tag.
console.log('\n== deliveries (Q1: UserPromptSubmit for a busy recipient?)');
/** @type {{ to: string, hash: string, body: string, enqueueTs: string, ups: boolean, busy: boolean }[]} */
const deliveries = [];
for (const s of sessions.values()) {
  const upsHashes = new Set(raws.filter((r) => r.session_id === s.id && r.hook_event_name === 'UserPromptSubmit')
    .flatMap((r) => parseCrossSession(String(r.prompt ?? '')).map((m) => sha(norm(m.body)))));
  let lines = [];
  try {
    lines = fs.readFileSync(s.transcript, 'utf8').split('\n');
  } catch {}
  // Busy = an UserPromptSubmit of this session started a turn that had not stopped when the message was enqueued.
  const turns = [];
  let open = null;
  for (const r of raws.filter((x) => x.session_id === s.id)) {
    if (r.hook_event_name === 'UserPromptSubmit') open = r.ts;
    if ((r.hook_event_name === 'Stop' || r.hook_event_name === 'StopFailure') && open) {
      turns.push([open, r.ts]);
      open = null;
    }
  }
  if (open) turns.push([open, Infinity]);
  for (const l of lines) {
    let rec;
    try {
      rec = JSON.parse(l);
    } catch {
      continue;
    }
    if (rec.type !== 'queue-operation' || rec.operation !== 'enqueue' || typeof rec.content !== 'string') continue;
    for (const m of parseCrossSession(rec.content)) {
      const t = Date.parse(rec.timestamp);
      const busy = turns.some(([a, b]) => t > a + 500 && t < b);
      const h = sha(norm(m.body));
      deliveries.push({ to: s.name ?? s.id.slice(0, 8), hash: h, body: m.body, enqueueTs: rec.timestamp, ups: upsHashes.has(h), busy });
      console.log(`to=${s.name ?? s.id.slice(0, 8)} from=${m.fromName} body#${h} recipient_busy=${busy} UserPromptSubmit_seen=${upsHashes.has(h)}`);
    }
  }
}

console.log('\n== SendMessage body vs delivered body (Q2)');
for (const r of raws.filter((x) => x.hook_event_name === 'PreToolUse' && x.tool_name === 'SendMessage')) {
  const msg = String(r.tool_input?.message ?? r.tool_input?.content ?? '');
  const from = sessions.get(r.session_id)?.name ?? r.session_id.slice(0, 8);
  const exact = deliveries.find((d) => d.body === msg);
  const trimmed = deliveries.find((d) => d.body.trim() === msg.trim());
  const normalized = deliveries.find((d) => d.hash === sha(norm(msg)));
  console.log(`from=${from} to=${JSON.stringify(r.tool_input?.to)} input_keys=${Object.keys(r.tool_input ?? {}).join(',')} ` +
    `exact=${!!exact} trimmed=${!!trimmed} normalized=${!!normalized}${normalized ? ` -> ${normalized.to}` : ''}`);
}
