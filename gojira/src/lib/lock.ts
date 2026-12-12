import { mkdir, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';

/** A lock older than this is assumed to belong to a crashed process and is broken. */
const STALE_MS = 30_000;
const RETRY_MS = 25;
const TIMEOUT_MS = 5_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run `fn` while holding an exclusive lock on `dir`.
 *
 * Ids are allocated as max+1 over existing filenames, which is only safe if the
 * allocate-then-write pair is atomic — two sessions creating a ticket at the same
 * moment otherwise both pick the same number and write two files sharing one id.
 * Wayfinder explicitly expects concurrent sessions, so that race is reachable.
 *
 * `mkdir` is atomic on POSIX and fails with EEXIST when the directory exists, which
 * makes it a usable lock primitive without pulling in a dependency.
 */
export async function withDirLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = path.join(dir, '.id.lock');
  const deadline = Date.now() + TIMEOUT_MS;

  for (;;) {
    try {
      await mkdir(lockPath);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;

      // Break a lock left behind by a process that died mid-write.
      try {
        const held = await stat(lockPath);
        if (Date.now() - held.mtimeMs > STALE_MS) {
          await rmdir(lockPath).catch(() => {});
          continue;
        }
      } catch {
        continue; // vanished between EEXIST and stat — try to take it
      }

      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for lock: ${lockPath}. Remove it if no koji process is running.`);
      }
      await sleep(RETRY_MS);
    }
  }

  try {
    return await fn();
  } finally {
    await rmdir(lockPath).catch(() => {});
  }
}
