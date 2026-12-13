#!/usr/bin/env node
// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { attachAlerts } from '../src/alerts.js';
import { loadConfig } from '../src/config.js';
import { Demo } from '../src/demo.js';
import { install, uninstall } from '../src/install.js';
import { Pipeline } from '../src/pipeline.js';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';

const USAGE = `watchbox [serve] [--port N] [--data-dir DIR] [--config FILE] [--debug-raw]
watchbox serve --demo [--speed N] [--scenario sessions|pool]
watchbox install <project-dir> [--port N]
watchbox uninstall <project-dir>
watchbox replay <events.jsonl> [--port N]`;

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {string[]} */
  const pos = [];
  /** @type {Record<string, string | boolean>} */
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) pos.push(a);
    else if (a === '--demo' || a === '--help' || a === '--debug-raw') flags[a.slice(2)] = true;
    else flags[a.slice(2)] = argv[++i];
  }
  return { pos, flags };
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0] ?? 'serve';
  if (flags.help) return void console.log(USAGE);
  const cfg = loadConfig({
    configPath: typeof flags.config === 'string' ? flags.config : undefined,
    dataDir: typeof flags['data-dir'] === 'string' ? flags['data-dir'] : undefined,
    port: flags.port ? Number(flags.port) : undefined,
  });
  if (cmd === 'install' || cmd === 'uninstall') {
    if (!pos[1]) return void (console.error(USAGE), process.exit(2));
    try {
      if (cmd === 'install') {
        const r = install(pos[1], { port: cfg.port });
        console.log(r.added.length ? `added hooks (${r.added.join(', ')}) to ${r.file}` : `hooks already installed in ${r.file}`);
        if (r.backup) console.log(`backup: ${r.backup}`);
        if (r.ignored === false) console.warn('warning: settings.local.json is not ignored by git');
        if (r.added.length) console.log('sessions that are already running pick up the hooks only after a restart (not verified)');
      } else {
        const r = uninstall(pos[1]);
        console.log(r.removed ? `removed ${r.removed} watchbox hooks from ${r.file}` : `no watchbox hooks in ${r.file}`);
        if (r.backup) console.log(`backup: ${r.backup}`);
      }
    } catch (e) {
      console.error(`watchbox: ${/** @type {Error} */ (e).message}`);
      process.exit(1);
    }
    return;
  }
  if (cmd === 'replay') return replay(pos[1], cfg);
  if (cmd !== 'serve') {
    console.error(USAGE);
    process.exit(2);
  }
  const demo = flags.demo === true;
  const speed = demo ? Number(flags.speed ?? 1) || 1 : 1;
  // The demo has its own data dir, wiped on start, so it never mixes with live events.
  const dataDir = demo ? path.join(cfg.dataDir, 'demo') : cfg.dataDir;
  if (demo) fs.rmSync(dataDir, { recursive: true, force: true });

  const origin = Date.now();
  const clock = demo ? () => origin + (Date.now() - origin) * speed : Date.now;
  const store = new Store(dataDir);
  const pipeline = new Pipeline({ config: cfg, store, clock, speed });
  const events = store.readAll();
  pipeline.restore(events);
  pipeline.start();

  const meta = { mode: demo ? 'demo' : 'live', speed, clockOrigin: origin };
  if (attachAlerts({ pipeline, config: cfg, events, mode: meta.mode })) {
    console.log('watchbox: macOS notifications on (alerts in the config)');
  }
  // Debug only: raw payloads contain code and prompts, so they go to a separate 0600 file, never to events.jsonl.
  const rawFile = flags['debug-raw'] === true ? path.join(dataDir, `raw-${origin}.jsonl`) : undefined;
  if (rawFile) console.log(`watchbox: raw payloads -> ${rawFile}`);
  const server = createServer({ pipeline, port: cfg.port, meta, readEvents: () => store.readAll(), rawFile });
  server.on('error', (e) => {
    console.error(`watchbox: ${e.message}`);
    process.exit(1);
  });
  server.listen(cfg.port, '127.0.0.1', () => {
    console.log(`watchbox: http://127.0.0.1:${cfg.port}  (${meta.mode}${demo ? ` ×${speed}` : ''}, data: ${dataDir})`);
  });

  if (demo) {
    const scenario = typeof flags.scenario === 'string' ? flags.scenario : 'sessions';
    const d = new Demo({ pipeline, clock, speed, scenario });
    const t0 = Date.now();
    d.run()
      .then(() => console.log(`watchbox: demo finished in ${((Date.now() - t0) / 1000).toFixed(0)} s`))
      .catch((e) => console.error('watchbox: demo failed', e))
      .finally(() => d.cleanup());
  }
}

/**
 * A recorded session: the file is only read, hooks get 404, transcripts are not followed, the UI clock stops at the
 * last event.
 * @param {string | undefined} file @param {any} cfg
 */
function replay(file, cfg) {
  if (!file || !fs.existsSync(file)) return void (console.error(USAGE), process.exit(2));
  const store = new Store(path.dirname(path.resolve(file)), { readOnlyFile: path.resolve(file) });
  const events = store.readAll();
  const pipeline = new Pipeline({ config: cfg, store });
  pipeline.restore(events);
  const meta = { mode: 'replay', speed: 1, frozenAt: pipeline.state.lastTs || Date.now(), file: path.basename(file) };
  const server = createServer({ pipeline, port: cfg.port, meta, readEvents: () => events });
  server.on('error', (e) => {
    console.error(`watchbox: ${e.message}`);
    process.exit(1);
  });
  server.listen(cfg.port, '127.0.0.1', () => {
    console.log(`watchbox: http://127.0.0.1:${cfg.port}  (replay of ${file}, ${events.length} events)`);
  });
}

main();
