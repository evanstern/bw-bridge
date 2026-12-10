// Where a vault's session key lives between calls.
//
// By default the key stays in this process. No other process can ask for it,
// and it is gone when the server exits.
//
// A second `bw unlock` on a data directory invalidates the first session key,
// so two server processes that each unlock the same vault lock each other out.
// Sharing one key avoids that, and it is opt-in: on macOS the shared copy is a
// login-keychain item, which every process running as the user can read
// without a prompt.
//
// The key is never written to a file, a config value or a process argument.

import { execFile, spawn } from "node:child_process";
import { isSessionKey } from "./bw.mjs";
import { VAULT_NAME } from "./profiles.mjs";

export class MemorySessionStore {
  #keys = new Map();
  shared = false;

  async get(vault) {
    return this.#keys.get(vault) ?? null;
  }

  async set(vault, key) {
    this.#keys.set(vault, key);
  }

  async delete(vault) {
    this.#keys.delete(vault);
  }
}

function defaultRun(command, args, { stdin } = {}) {
  return new Promise((resolve) => {
    if (stdin === undefined) {
      execFile(command, args, { timeout: 10_000 }, (error, stdout) => {
        resolve({ code: error ? (error.code ?? 1) : 0, stdout });
      });
      return;
    }
    const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => resolve({ code: 1, stdout: "" }));
    child.on("exit", (code) => resolve({ code: code ?? 1, stdout: "" }));
    child.stdin.end(stdin);
  });
}

export class KeychainSessionStore {
  shared = true;

  /**
   * @param {object} [options]
   * @param {string} [options.service] Keychain service name.
   * @param {string} [options.keychain] Keychain file; the login keychain when omitted.
   * @param {Function} [options.run] Process runner, replaceable in tests.
   */
  constructor({ service = "bw-bridge", keychain, run = defaultRun } = {}) {
    if (!/^[A-Za-z0-9._-]+$/.test(service)) throw new Error("Invalid service.");
    if (keychain !== undefined && /["\\\n]/.test(keychain)) {
      throw new Error("Invalid keychain path.");
    }
    this.service = service;
    this.keychain = keychain;
    this.run = run;
  }

  #check(vault) {
    if (!VAULT_NAME.test(vault)) throw new Error("Invalid vault name.");
  }

  async get(vault) {
    this.#check(vault);
    const args = ["find-generic-password", "-a", vault, "-s", this.service, "-w"];
    if (this.keychain) args.push(this.keychain);
    const result = await this.run("/usr/bin/security", args);
    if (result.code !== 0) return null;
    const key = result.stdout.replace(/\r?\n$/, "");
    return isSessionKey(key) ? key : null;
  }

  async set(vault, key) {
    this.#check(vault);
    if (!isSessionKey(key)) throw new Error("Malformed session key.");
    // `security -i` reads commands from standard input, which keeps the key
    // out of the argument list that any local user can read with `ps`.
    let command = `add-generic-password -U -a ${vault} -s ${this.service} -w ${key}`;
    if (this.keychain) command += ` "${this.keychain}"`;
    const result = await this.run("/usr/bin/security", ["-i"], {
      stdin: `${command}\n`,
    });
    if (result.code !== 0) throw new Error("Keychain write failed.");
  }

  async delete(vault) {
    this.#check(vault);
    const args = ["delete-generic-password", "-a", vault, "-s", this.service];
    if (this.keychain) args.push(this.keychain);
    await this.run("/usr/bin/security", args);
  }
}

/**
 * Pick the session store from BW_BRIDGE_SESSION_STORE.
 *
 * - unset, or any unknown value: memory.
 * - `keychain`: the shared login-keychain store, on macOS only.
 * - `memory`: memory, and bw-bridge never touches the keychain at all.
 */
export function createSessionStore({
  platform = process.platform,
  env = process.env,
} = {}) {
  if (env.BW_BRIDGE_SESSION_STORE === "keychain" && platform === "darwin") {
    return new KeychainSessionStore();
  }
  return new MemorySessionStore();
}

/**
 * A store used only to delete a shared key that an earlier run left behind:
 * a run with sharing on, or a version whose default was the keychain. Null
 * when there is nothing to clean, or when the keychain is off limits.
 */
export function leftoverSharedStore({
  platform = process.platform,
  env = process.env,
} = {}) {
  if (platform !== "darwin") return null;
  const choice = env.BW_BRIDGE_SESSION_STORE;
  // `keychain`: the main store already covers it. `memory`: hands off.
  if (choice === "keychain" || choice === "memory") return null;
  return new KeychainSessionStore();
}
