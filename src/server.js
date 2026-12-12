// @ts-check
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT } from './config.js';

const MAX_BODY = 5 * 1024 * 1024;
const PUBLIC = path.join(ROOT, 'public');
// The browser imports the shared reducer; nothing else from src/ is served.
const EXTRA = { '/src/state.js': path.join(ROOT, 'src', 'state.js') };
const TYPES = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
});

/**
 * @param {{ pipeline: import('./pipeline.js').Pipeline, port: number, meta: Record<string, any>,
 *   readEvents: () => any[], rawFile?: string }} opts
 */
export function createServer({ pipeline, port, meta, readEvents, rawFile }) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  /** @type {Set<http.ServerResponse>} */
  const clients = new Set();

  pipeline.listeners.add((ev) => {
    const msg = `data: ${JSON.stringify(ev)}\n\n`;
    for (const c of clients) c.write(msg);
  });
  const keepalive = setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
  }, 15000);
  keepalive.unref();

  const server = http.createServer((req, res) => {
    // DNS rebinding: a foreign page resolving its own name to 127.0.0.1 still sends its own Host (SPEC 8).
    if (!allowedHosts.has(req.headers.host ?? '')) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

    // Replay is a recording: live hooks must not mix into it (SPEC 9, M4).
    if (req.method === 'POST' && url.pathname === '/hook' && meta.mode === 'replay') return void res.writeHead(404).end();
    if (req.method === 'POST' && url.pathname === '/hook') {
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        if (size < MAX_BODY) chunks.push(c.subarray(0, MAX_BODY - size));
        size += c.length;
      });
      req.on('end', () => {
        res.writeHead(204).end();
        if (size > MAX_BODY) return; // a cut body is not valid JSON anyway
        setImmediate(() => {
          try {
            const body = Buffer.concat(chunks).toString('utf8');
            if (rawFile) fs.appendFileSync(rawFile, JSON.stringify({ ts: Date.now(), body }) + '\n', { mode: 0o600 });
            pipeline.hook(JSON.parse(body));
          } catch {}
        });
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/hide') return hideRoute(req, res, pipeline, port);
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    if (url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`event: snapshot\ndata: ${JSON.stringify({ state: pipeline.state, meta })}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/api/state') return json(res, { state: pipeline.state, meta });
    if (url.pathname === '/api/events') {
      const since = Number(url.searchParams.get('since') ?? 0);
      return json(res, readEvents().filter((e) => e.ts >= since));
    }
    const file = EXTRA[/** @type {keyof typeof EXTRA} */ (url.pathname)] ??
      path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
    if (!file.startsWith(PUBLIC + path.sep) && !Object.values(EXTRA).includes(file)) {
      res.writeHead(404).end();
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
    });
  });
  return server;
}

/** @param {http.ServerResponse} res @param {any} body */
function json(res, body) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const OTHER_ID = /^other(:[0-9a-f-]{1,8})?$/;

/**
 * Hide a session without a role (SPEC 6.1, 8). The only write from the page: JSON only, so a foreign page cannot
 * send it as a plain form without a CORS preflight we never answer; and a foreign Origin is refused outright.
 * @param {http.IncomingMessage} req @param {http.ServerResponse} res
 * @param {import('./pipeline.js').Pipeline} pipeline @param {number} port
 */
function hideRoute(req, res, pipeline, port) {
  const origin = req.headers.origin;
  const own = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  if ((origin && !own.includes(origin)) || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    return void res.writeHead(403).end();
  }
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size <= 4096) chunks.push(c);
  });
  req.on('end', () => {
    try {
      if (size > 4096) throw new Error('too big');
      const { target = null, hidden } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (typeof hidden !== 'boolean' || (target !== null && !OTHER_ID.test(target))) throw new Error('bad body');
      pipeline.hide(target, hidden);
      res.writeHead(204).end();
    } catch {
      res.writeHead(400).end();
    }
  });
}
