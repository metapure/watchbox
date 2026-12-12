import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getConfig, rootPath } from './config.js';

const CONF_PATH = () => rootPath('src', 'gojira.conf.ts');
const HASH_PATH = () => rootPath('.build-hash');

export async function domainList(): Promise<void> {
  const config = getConfig();
  console.log(config.domains.join('\n'));
}

export async function domainAdd(args: string[]): Promise<void> {
  const name = args[0]?.toUpperCase();
  if (!name || !/^[A-Z][A-Z0-9_-]*$/.test(name)) {
    console.error('Usage: koji domains add <DOMAIN>  (uppercase letters, digits, hyphens, underscores)');
    process.exit(1);
  }

  const config = getConfig();
  if (config.domains.includes(name)) {
    console.error(`Domain "${name}" already exists.`);
    process.exit(1);
  }

  const newDomains = [...config.domains, name];
  await updateDomainsInConf(newDomains);
  await rebuild();
  console.log(`Added domain: ${name}`);
}

export async function domainRemove(args: string[]): Promise<void> {
  const name = args[0]?.toUpperCase();
  if (!name) {
    console.error('Usage: koji domains rm <DOMAIN>');
    process.exit(1);
  }

  const config = getConfig();
  if (!config.domains.includes(name)) {
    console.error(`Domain "${name}" not found. Known: ${config.domains.join(', ')}`);
    process.exit(1);
  }

  const newDomains = config.domains.filter((d) => d !== name);
  await updateDomainsInConf(newDomains);
  await rebuild();
  console.log(`Removed domain: ${name}`);
}

async function updateDomainsInConf(domains: string[]): Promise<void> {
  const confPath = CONF_PATH();
  const src = await readFile(confPath, 'utf-8');
  const arrayStr = domains.map((d) => `'${d}'`).join(', ');
  const updated = src.replace(/domains:\s*\[[^\]]*\]/, `domains: [${arrayStr}]`);
  await writeFile(confPath, updated, 'utf-8');
}

async function computeSourceHash(): Promise<string> {
  const root = rootPath();
  const srcDir = path.join(root, 'src');
  const entries = await readdir(srcDir, { withFileTypes: true, recursive: true });
  const tsFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith('.ts'))
    .map((e) => path.join(e.parentPath ?? e.path, e.name))
    .sort();

  const hash = createHash('sha256');
  for (const file of tsFiles) {
    hash.update(await readFile(file));
  }
  for (const extra of ['package.json', 'tsconfig.json']) {
    try {
      hash.update(await readFile(path.join(root, extra)));
    } catch {
      /* file may not exist */
    }
  }
  return hash.digest('hex').slice(0, 16);
}

/** Silent check — returns true if it rebuilt. */
export async function autoUpgrade(): Promise<boolean> {
  const hashPath = HASH_PATH();
  const currentHash = await computeSourceHash();

  try {
    const stored = (await readFile(hashPath, 'utf-8')).trim();
    if (stored === currentHash) return false;
  } catch {
    /* no hash file yet — first build */
  }

  const root = rootPath();
  process.stderr.write('Source changed, rebuilding…');
  execSync('npm run build', { cwd: root, stdio: 'pipe' });
  await writeFile(hashPath, currentHash + '\n', 'utf-8');
  process.stderr.write(' done.\n');
  return true;
}

export async function rebuild(force = false): Promise<void> {
  if (!force) {
    const rebuilt = await autoUpgrade();
    if (!rebuilt) process.stderr.write('Already up to date.\n');
    return;
  }

  const root = rootPath();
  const hashPath = HASH_PATH();
  process.stderr.write('Rebuilding…');
  execSync('npm run build', { cwd: root, stdio: 'pipe' });
  const currentHash = await computeSourceHash();
  await writeFile(hashPath, currentHash + '\n', 'utf-8');
  process.stderr.write(' done.\n');
}
