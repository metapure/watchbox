// @ts-check
import crypto from 'node:crypto';

const WINDOW_MS = 10 * 60 * 1000; // SPEC 5.2: pairing window and orphan timeout
const MSG_AFTER_FILE_MS = 2 * 60 * 1000; // SPEC 5.3: a message within 2 min names the file's addressee
const REWRITE_MERGE_MS = 60 * 1000; // SPEC 5.3: agents append one file with several commands in a row

/** @param {string} text */
export function bodyHash(text) {
  return crypto.createHash('sha1').update(text.trim().replace(/\s+/g, ' ')).digest('hex');
}

/**
 * `<cross-session-message from="…" from-name="X" …>body</cross-session-message>` blocks in a prompt or queue record.
 * @param {string} text
 */
export function parseCrossSession(text) {
  const out = [];
  for (const m of text.matchAll(/<cross-session-message\b([^>]*)>([\s\S]*?)<\/cross-session-message>/g)) {
    /** @type {Record<string, string>} */
    const attrs = {};
    for (const a of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
    out.push({ fromName: attrs['from-name'], from: attrs.from, body: m[2] });
  }
  return out;
}

/**
 * Subagent reports handed back to the parent session (observed live): `<agent-message from="<agentId>">`, a fixed
 * preamble line that ends with "The report follows:", then the report indented by two spaces.
 * @param {string} text
 */
export function parseAgentMessages(text) {
  const out = [];
  for (const m of text.matchAll(/<agent-message\b[^>]*\bfrom="([^"]+)"[^>]*>([\s\S]*?)<\/agent-message>/g)) {
    const body = m[2].replace(/^\s*\[Subagent hand-back\][^\n]*\n/, '').replace(/^ {2}/gm, '');
    out.push({ agentId: m[1], body });
  }
  return out;
}

/**
 * @typedef {{
 *   handoffId: string, from: string, to: string | null, candidates?: string[], channel: 'message' | 'file',
 *   path?: string, snippet?: string, msgSnippet?: string, sentTs: number, deliveredTs?: number, latencyMs?: number,
 *   status: 'sent' | 'delivered' | 'orphan' | 'unread', ticket?: string, step?: string, bodyHash?: string, lastWriteTs?: number
 * }} Handoff
 */

/**
 * Pairs sends with deliveries. Every change of a handoff is passed to `emit` as the full record; the reducer
 * upserts by handoffId, so replaying the stored events needs none of this logic.
 */
export class Handoffs {
  /** @param {(h: Handoff) => void} emit @param {() => string} newId */
  constructor(emit, newId) {
    this.emit = emit;
    this.newId = newId;
    /** @type {Map<string, Handoff>} open (not delivered, not orphan) or recent handoffs by id */
    this.open = new Map();
    /** @type {{ hash: string, to: string, ts: number }[]} */
    this.recentDeliveries = [];
  }

  /** Rebuild from stored handoff events after a restart. @param {Handoff} h */
  restore(h) {
    // Only the handoff itself: the stored event's id must not be reused by the next update of it.
    const { id, ts, type, session, role, sub, ...rest } = /** @type {any} */ (h);
    this.open.set(rest.handoffId, rest);
  }

  /** @param {Handoff} h */
  push(h) {
    this.emit({ ...h });
  }

  /**
   * @param {{ ts: number, from: string, toRole: string | null, paths: string[], hash: string, snippet?: string,
   *   ticket?: string, step?: string, anyFile?: boolean }} m
   * anyFile: a subagent's report is the pointer to the file it just wrote, even when it does not name the path.
   */
  messageSent(m) {
    // The file was written before the pointer message: the message upgrades that parcel (SPEC 5.3). A message that
    // names the file takes it however long it waited unread; one that does not, only a fresh write that this
    // addressee may get (agents often say "spec updated, go" without the path).
    const mayGet = (/** @type {Handoff} */ h) => (h.to ? h.to === m.toRole
      : m.anyFile || (!!m.toRole && (h.candidates ?? []).includes(m.toRole)));
    const file = [...this.open.values()]
      .filter((h) => h.channel === 'file' && !h.bodyHash && h.from === m.from && h.path && h.status === 'sent' && (m.paths.includes(h.path) ||
        (mayGet(h) && m.ts - (h.lastWriteTs ?? h.sentTs) <= MSG_AFTER_FILE_MS)))
      .sort((a, b) => Number(m.paths.includes(b.path ?? '')) - Number(m.paths.includes(a.path ?? '')) || b.sentTs - a.sentTs)[0];
    if (file) {
      file.channel = 'message';
      file.bodyHash = m.hash;
      file.msgSnippet = m.snippet;
      // Handed over when the pointer went out, not when the file was first written: a spec written ahead and sent
      // minutes later is no minutes-long flight. The write time stays in lastWriteTs.
      file.lastWriteTs ??= file.sentTs;
      file.sentTs = m.ts;
      if (m.toRole) file.to = m.toRole;
      this.push(file);
      return;
    }
    /** @type {Handoff} */
    const h = {
      handoffId: this.newId(), from: m.from, to: m.toRole, channel: 'message', path: m.paths[0],
      msgSnippet: m.snippet, sentTs: m.ts, status: 'sent', ticket: m.ticket, step: m.step, bodyHash: m.hash,
    };
    this.open.set(h.handoffId, h);
    this.push(h);
  }

  /** @param {{ ts: number, to: string, fromRole: string, hash: string, snippet?: string }} d */
  messageDelivered(d) {
    this.recentDeliveries = this.recentDeliveries.filter((r) => d.ts - r.ts <= WINDOW_MS);
    if (this.recentDeliveries.some((r) => r.hash === d.hash && r.to === d.to)) return;
    this.recentDeliveries.push({ hash: d.hash, to: d.to, ts: d.ts });
    const h = [...this.open.values()]
      .filter((x) => x.bodyHash === d.hash && x.status === 'sent' && Math.abs(d.ts - x.sentTs) <= WINDOW_MS)
      .sort((a, b) => a.sentTs - b.sentTs)[0];
    if (h) {
      Object.assign(h, { to: d.to, deliveredTs: d.ts, latencyMs: Math.max(0, d.ts - h.sentTs), status: 'delivered' });
      this.push(h);
      return;
    }
    // Sender not instrumented (or already delivered via the other source): a delivery without a known send.
    if ([...this.open.values()].some((x) => x.bodyHash === d.hash && x.to === d.to)) return;
    /** @type {Handoff} */
    const n = {
      handoffId: this.newId(), from: d.fromRole, to: d.to, channel: 'message', msgSnippet: d.snippet,
      sentTs: d.ts, deliveredTs: d.ts, status: 'delivered', bodyHash: d.hash,
    };
    this.open.set(n.handoffId, n);
    this.push(n);
  }

  /**
   * @param {{ ts: number, role: string, rel: string, route: { from: string, to: string[], bookkeeping?: boolean },
   *   snippet?: string, ticket?: string, step?: string }} w
   */
  noteWritten(w) {
    if (w.route.bookkeeping || w.route.from !== w.role) return;
    const recent = [...this.open.values()]
      .filter((h) => h.path === w.rel && h.from === w.role)
      .sort((a, b) => b.sentTs - a.sentTs)[0];
    // A rewrite soon after, or while the last write still waits for its addressee: whoever reads it gets the latest
    // text anyway, so it stays one parcel (SPEC 5.3).
    const unaddressed = recent?.channel === 'file' && recent.status === 'sent' && !recent.to;
    if (recent && (unaddressed || w.ts - (recent.lastWriteTs ?? recent.sentTs) <= REWRITE_MERGE_MS)) {
      recent.lastWriteTs = w.ts;
      if (w.snippet) recent.snippet = w.snippet;
      this.push(recent);
      return;
    }
    // A pointer message about this file was already sent: one event, one parcel.
    if (recent && recent.channel === 'message' && w.ts - recent.sentTs <= MSG_AFTER_FILE_MS) {
      if (w.snippet && !recent.snippet) {
        recent.snippet = w.snippet;
        this.push(recent);
      }
      return;
    }
    const to = w.route.to.length === 1 ? w.route.to[0] : null;
    /** @type {Handoff} */
    const h = {
      handoffId: this.newId(), from: w.role, to, channel: 'file', path: w.rel, snippet: w.snippet, sentTs: w.ts,
      lastWriteTs: w.ts, status: 'sent', ticket: w.ticket, step: w.step,
    };
    if (!to) h.candidates = w.route.to;
    this.open.set(h.handoffId, h);
    this.push(h);
  }

  /**
   * A pool subagent started (spawned or resumed): the oldest message sent to its role is delivered.
   * @param {{ ts: number, from: string, to: string }} d
   */
  agentStarted(d) {
    const h = [...this.open.values()]
      .filter((x) => x.channel === 'message' && x.status === 'sent' && x.from === d.from && x.to === d.to &&
        Math.abs(d.ts - x.sentTs) <= WINDOW_MS)
      .sort((a, b) => a.sentTs - b.sentTs)[0];
    if (!h) return;
    Object.assign(h, { deliveredTs: d.ts, latencyMs: Math.max(0, d.ts - h.sentTs), status: 'delivered' });
    this.push(h);
  }

  /** @param {{ ts: number, role: string, rel: string }} r */
  noteRead(r) {
    const h = [...this.open.values()]
      .filter((x) => x.path === r.rel && x.status === 'sent' && x.from !== r.role && x.sentTs <= r.ts &&
        (x.to === r.role || (!x.to && (x.candidates ?? []).includes(r.role))))
      .sort((a, b) => a.sentTs - b.sentTs)[0];
    if (!h) return;
    Object.assign(h, { to: r.role, deliveredTs: r.ts, latencyMs: r.ts - h.sentTs, status: 'delivered' });
    this.push(h);
  }

  /**
   * A committed step: its file parcels still unread are closed, not left hanging at the sender forever.
   * @param {{ ticket: string, step: string }} d
   */
  stepDone(d) {
    for (const h of this.open.values()) {
      if (h.channel !== 'file' || h.status !== 'sent' || h.ticket !== d.ticket || h.step !== d.step) continue;
      h.status = 'unread';
      this.push(h);
    }
  }

  /** Orphans and pruning. @param {number} now */
  tick(now) {
    for (const h of this.open.values()) {
      if (h.status === 'sent' && h.channel === 'message' && now - h.sentTs > WINDOW_MS) {
        h.status = 'orphan';
        this.push(h);
      }
      if (h.status !== 'sent' && now - (h.deliveredTs ?? h.sentTs) > WINDOW_MS) this.open.delete(h.handoffId);
    }
  }
}
