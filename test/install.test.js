// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { HOOK_EVENTS, addHooks, install, removeHooks, uninstall } from '../src/install.js';
import { tmpDir } from './helpers.js';

const FIXTURE = new URL('./fixtures/settings.local.json', import.meta.url);

function project() {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.copyFileSync(FIXTURE, path.join(dir, '.claude', 'settings.local.json'));
  return dir;
}
const read = (/** @type {string} */ dir) => JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8'));
const ours = (/** @type {any} */ s, /** @type {string} */ ev) =>
  s.hooks[ev].flatMap((/** @type {any} */ g) => g.hooks).filter((/** @type {any} */ h) => h.command.includes('src=watchbox'));

test('install adds one async hook per event, keeps foreign hooks and keys, makes a backup', () => {
  const dir = project();
  const original = read(dir);
  const r = install(dir, { port: 7777, now: new Date(2026, 11, 5, 10, 0, 0) });
  assert.deepEqual(r.added, HOOK_EVENTS);
  assert.ok(r.backup?.endsWith('settings.local.json.watchbox-bak-20261205100000'));
  assert.deepEqual(JSON.parse(fs.readFileSync(/** @type {string} */ (r.backup), 'utf8')), original);
  const s = read(dir);
  assert.deepEqual(Object.keys(s), ['permissions', 'hooks', 'env']);
  assert.deepEqual(s.permissions, original.permissions);
  assert.deepEqual(s.env, original.env);
  for (const ev of HOOK_EVENTS) {
    const [h, ...more] = ours(s, ev);
    assert.equal(more.length, 0, ev);
    assert.equal(h.async, true);
    assert.equal(h.type, 'command');
    assert.match(h.command, /^curl -s -m 1 .*http:\/\/127\.0\.0\.1:7777\/hook\?src=watchbox.* \|\| true$/);
  }
  // Foreign groups stay first and untouched.
  assert.deepEqual(s.hooks.SessionStart[0], original.hooks.SessionStart[0]);
  assert.deepEqual(s.hooks.PreToolUse[0], original.hooks.PreToolUse[0]);
});

test('install is idempotent', () => {
  const dir = project();
  install(dir, { port: 7777 });
  const once = read(dir);
  const r = install(dir, { port: 7777 });
  assert.deepEqual(r.added, []);
  assert.equal(r.backup, null);
  assert.deepEqual(read(dir), once);
});

test('uninstall returns the file to its original content', () => {
  const dir = project();
  const original = read(dir);
  install(dir, { port: 7777 });
  const r = uninstall(dir);
  assert.equal(r.removed, HOOK_EVENTS.length);
  assert.ok(r.backup);
  assert.deepEqual(read(dir), original);
});

test('no settings file: install creates it, uninstall leaves an empty object', () => {
  const dir = tmpDir();
  const r = install(dir, { port: 9000 });
  assert.equal(r.backup, null);
  assert.match(ours(read(dir), 'Stop')[0].command, /127\.0\.0\.1:9000/);
  uninstall(dir);
  assert.deepEqual(read(dir), {});
});

test('invalid JSON: refused, nothing written', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, '.claude'));
  const file = path.join(dir, '.claude', 'settings.local.json');
  fs.writeFileSync(file, '{ "hooks": ');
  assert.throws(() => install(dir, { port: 7777 }), /invalid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "hooks": ');
  assert.deepEqual(fs.readdirSync(path.join(dir, '.claude')), ['settings.local.json']);
});

test('our hook mixed into a foreign group: only ours is removed', () => {
  const cmd = { type: 'command', command: "curl … 'http://127.0.0.1:7777/hook?src=watchbox' || true" };
  const s = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other' }, cmd] }] } };
  assert.deepEqual(removeHooks(s).settings, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other' }] }] } });
  assert.deepEqual(addHooks(s, 7777).added.includes('Stop'), false);
});
