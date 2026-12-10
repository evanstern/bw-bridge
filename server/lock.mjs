// One `bw` invocation per vault at a time.
//
// Several Claude sessions each start their own server process, and all of them
// share one CLI data directory per vault. The CLI rewrites that directory's
// data file, and an unlock replaces the session key, so calls are serialized:
// a promise chain inside this process, and a lock file across processes.

import fs from "node:fs/promises";
import path from "node:path";

const chains = new Map();

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

async function acquire(lockPath, { waitMs, staleMs }) {
  const deadline = Date.now() + waitMs;
  let delay = 25;
  for (;;) {
    try {
      const handle = await fs.open(lockPath, "wx", 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    try {
      const [stat, owner] = await Promise.all([
        fs.stat(lockPath),
        fs.readFile(lockPath, "utf8"),
      ]);
      const pid = Number.parseInt(owner, 10);
      const dead = Number.isInteger(pid) && pid > 0 && !isAlive(pid);
      if (dead || Date.now() - stat.mtimeMs > staleMs) {
        await fs.rm(lockPath, { force: true });
        continue;
      }
    } catch {
      continue; // The lock vanished between the open and the stat: retry.
    }
    if (Date.now() >= deadline) {
      const error = new Error("Vault is busy.");
      error.code = "busy";
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    delay = Math.min(delay * 2, 500);
  }
}

/**
 * Run `fn` while holding the vault's lock. `staleMs` must exceed the longest
 * time a holder can legitimately take, which is the unlock dialog.
 */
export async function withVaultLock(
  dataDir,
  fn,
  { waitMs = 60_000, staleMs = 300_000 } = {},
) {
  const previous = chains.get(dataDir) ?? Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate);
  chains.set(dataDir, tail);
  await previous;

  const lockPath = path.join(dataDir, ".bw-bridge.lock");
  try {
    await acquire(lockPath, { waitMs, staleMs });
    try {
      return await fn();
    } finally {
      await fs.rm(lockPath, { force: true });
    }
  } finally {
    release();
    if (chains.get(dataDir) === tail) chains.delete(dataDir);
  }
}
