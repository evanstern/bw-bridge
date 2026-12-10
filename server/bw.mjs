// The only place that spawns the Bitwarden CLI.
//
// Rules this module enforces:
// - `bw` never runs without a bw-bridge-owned data directory.
// - The child environment is built from an allowlist. Ambient BW_SESSION,
//   BW_CLIENTID and BW_CLIENTSECRET belong to other tooling and are never
//   inherited.
// - Secrets travel by environment, never by argument.
// - No shell is involved.

import { execFile, spawn } from "node:child_process";
import path from "node:path";

/** Variables a child `bw` may inherit from the parent process. */
const INHERITED = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TERM",
  "NODE_EXTRA_CA_CERTS",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
];

const SESSION_KEY = /^[A-Za-z0-9+/=]{16,512}$/;

export function isSessionKey(value) {
  return typeof value === "string" && SESSION_KEY.test(value);
}

export function childEnv(parentEnv, { dataDir, session, extra } = {}) {
  if (typeof dataDir !== "string" || !path.isAbsolute(dataDir)) {
    throw new Error("bw requires an absolute bw-bridge data directory.");
  }
  const env = {};
  for (const key of INHERITED) {
    if (parentEnv[key] !== undefined) env[key] = parentEnv[key];
  }
  env.BITWARDENCLI_APPDATA_DIR = dataDir;
  if (session !== undefined && session !== null) {
    if (!isSessionKey(session)) throw new Error("Malformed session key.");
    env.BW_SESSION = session;
  }
  for (const [key, value] of Object.entries(extra ?? {})) env[key] = value;
  return env;
}

/**
 * Run `bw` non-interactively. Resolves with the exit code and both streams;
 * a non-zero exit is a result, not an exception. Callers must classify
 * failures and must never forward stdout or stderr to a tool result.
 */
export function runBw({
  bwPath = "bw",
  dataDir,
  args,
  session,
  extraEnv,
  parentEnv = process.env,
  timeoutMs = 30_000,
}) {
  const env = childEnv(parentEnv, { dataDir, session, extra: extraEnv });
  return new Promise((resolve) => {
    execFile(
      bwPath,
      [...args, "--nointeraction"],
      { env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") {
          // Spawn failure, timeout or signal: no exit code to report.
          resolve({
            code: null,
            stdout: "",
            stderr: "",
            spawnError: error.code === "ENOENT" ? "not_installed" : "failed",
          });
          return;
        }
        resolve({ code: error ? error.code : 0, stdout, stderr });
      },
    );
  });
}

/**
 * Run `bw` attached to the caller's terminal, for commands a person answers
 * (login, logout). Used by the bw-bridge CLI only, never by the MCP server.
 */
export function runBwInteractive({
  bwPath = "bw",
  dataDir,
  args,
  parentEnv = process.env,
}) {
  const env = childEnv(parentEnv, { dataDir });
  return new Promise((resolve) => {
    const child = spawn(bwPath, args, { env, stdio: "inherit" });
    child.on("error", () => resolve(null));
    child.on("exit", (code) => resolve(code));
  });
}

/** Map CLI output to a fixed failure class. The text itself is never returned. */
export function classifyFailure(result) {
  if (result.spawnError) return result.spawnError;
  const text = `${result.stderr}\n${result.stdout}`;
  if (/not logged in/i.test(text)) return "unauthenticated";
  if (/invalid master password/i.test(text)) return "invalid_password";
  if (/vault is locked|session key|mac failed|mac comparison/i.test(text)) {
    return "locked";
  }
  if (/not found/i.test(text)) return "not_found";
  return "failed";
}

export function parseJson(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}
