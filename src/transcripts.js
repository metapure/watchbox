// @ts-check
import fs from 'node:fs';

/**
 * Incremental JSONL reader. The format is undocumented (SPEC 3.8): every line is parsed in try, an incomplete last
 * line waits in the buffer until its newline arrives.
 */
export class Tailer {
  constructor() {
    /** @type {Map<string, { session: string, sub?: { id: string, type: string }, offset: number, buf: Buffer }>} */
    this.files = new Map();
  }

  /** @param {string} file @param {string} session @param {{ id: string, type: string }} [sub] subagent transcript */
  track(file, session, sub) {
    if (!this.files.has(file)) this.files.set(file, { session, sub, offset: 0, buf: Buffer.alloc(0) });
  }

  /** @param {string} file @returns {any[]} parsed records, unknown shapes included */
  read(file) {
    const f = this.files.get(file);
    if (!f) return [];
    let fd;
    try {
      fd = fs.openSync(file, 'r');
    } catch {
      return [];
    }
    try {
      const size = fs.fstatSync(fd).size;
      if (size < f.offset) {
        f.offset = 0;
        f.buf = Buffer.alloc(0);
      }
      if (size === f.offset) return [];
      const chunk = Buffer.alloc(size - f.offset);
      fs.readSync(fd, chunk, 0, chunk.length, f.offset);
      f.offset = size;
      f.buf = Buffer.concat([f.buf, chunk]);
    } finally {
      fs.closeSync(fd);
    }
    const out = [];
    let nl;
    while ((nl = f.buf.indexOf(0x0a)) !== -1) {
      const line = f.buf.subarray(0, nl).toString('utf8');
      f.buf = f.buf.subarray(nl + 1);
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {}
    }
    return out;
  }
}

const CONSUMED_PREFIX = 'Another Claude session sent a message:';

/**
 * Maps one transcript record to what watchbox uses (SPEC 3.8). Everything else is skipped.
 * @param {any} rec
 * @returns {{ kind: 'tokens', messageId: string, model?: string, usage: any } |
 *   { kind: 'enqueue' | 'consumed', text: string } | { kind: 'name', name: string } |
 *   { kind: 'agentType', agentType: string } | null}
 */
export function classifyRecord(rec) {
  if (!rec || typeof rec !== 'object') return null;
  if (rec.type === 'assistant' && typeof rec.message?.id === 'string' && rec.message.usage) {
    return { kind: 'tokens', messageId: rec.message.id, model: rec.message.model, usage: rec.message.usage };
  }
  if (rec.type === 'queue-operation' && rec.operation === 'enqueue' && typeof rec.content === 'string') {
    return { kind: 'enqueue', text: rec.content };
  }
  if (rec.type === 'user' && typeof rec.message?.content === 'string' && rec.message.content.startsWith(CONSUMED_PREFIX)) {
    return { kind: 'consumed', text: rec.message.content };
  }
  if (rec.type === 'agent-name' && typeof rec.agentName === 'string') return { kind: 'name', name: rec.agentName };
  if (rec.type === 'agent-setting' && typeof rec.agentSetting === 'string') {
    return { kind: 'agentType', agentType: rec.agentSetting };
  }
  return null;
}

/** The four counted usage fields; thinking is shown separately, it is already inside output. @param {any} u */
export function usageToTokens(u) {
  const n = (/** @type {any} */ v) => (Number.isFinite(v) ? v : 0);
  const t = {
    input: n(u.input_tokens),
    output: n(u.output_tokens),
    cacheRead: n(u.cache_read_input_tokens),
    cacheCreation: n(u.cache_creation_input_tokens),
  };
  const thinking = u.output_tokens_details?.thinking_tokens;
  return Number.isFinite(thinking) ? { ...t, thinking } : t;
}
