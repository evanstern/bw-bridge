// Run one command for the use tier and capture its output.
//
// No shell: the command is an argument list. The child gets the server's own
// environment with everything that belongs to the bridge or the Bitwarden CLI
// removed, plus the secret bindings.

import { spawn } from "node:child_process";

const CAPTURE_LIMIT = 1024 * 1024;

/** The environment a use-tier command starts from: no bridge or CLI state. */
export function commandEnv(parentEnv, bindings) {
  const env = {};
  for (const [key, value] of Object.entries(parentEnv)) {
    if (/^(BW_|BITWARDENCLI_)/.test(key)) continue;
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...bindings };
}

/**
 * @returns {Promise<{exitCode: number|null, timedOut: boolean, spawnFailed: boolean,
 *   stdout: string, stderr: string, truncated: boolean}>}
 */
export function runCommand({ command, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command[0], command.slice(1), {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true, // Own process group, so a timeout can stop the whole tree.
      });
    } catch {
      resolve({ exitCode: null, timedOut: false, spawnFailed: true, stdout: "", stderr: "", truncated: false });
      return;
    }

    const chunks = { stdout: [], stderr: [] };
    const sizes = { stdout: 0, stderr: 0 };
    let truncated = false;
    let timedOut = false;
    let settled = false;

    for (const stream of ["stdout", "stderr"]) {
      child[stream].on("data", (chunk) => {
        const room = CAPTURE_LIMIT - sizes[stream];
        if (room <= 0) {
          truncated = true;
          return;
        }
        const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
        if (kept.length < chunk.length) truncated = true;
        chunks[stream].push(kept);
        sizes[stream] += kept.length;
      });
    }

    const stop = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);

    const finish = (exitCode, spawnFailed) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode,
        timedOut,
        spawnFailed,
        stdout: Buffer.concat(chunks.stdout).toString("utf8"),
        stderr: Buffer.concat(chunks.stderr).toString("utf8"),
        truncated,
      });
    };
    child.on("error", () => finish(null, true));
    child.on("close", (code) => finish(code, false));
  });
}
