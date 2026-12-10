// The vault operations behind the MCP tools.
//
// Everything here is read-only with respect to vault contents. Failures are
// reported as BridgeError codes; CLI output is never passed to a caller.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  APPROVAL_NAME,
  approvalDigest,
  fitsDialog,
  loadApprovals,
  verifyPins,
} from "./approvals.mjs";
import { classifyFailure, isSessionKey, parseJson, runBw } from "./bw.mjs";
import { commandEnv, runCommand } from "./exec.mjs";
import { withVaultLock } from "./lock.mjs";
import {
  UUID,
  VAULT_NAME,
  loadConfig,
  normalizeServerUrl,
  profileDir,
} from "./profiles.mjs";
import { describe, isVisible, summarize } from "./project.mjs";
import { confirmApproval, promptPassword } from "./prompt.mjs";
import { createScrubber } from "./scrub.mjs";
import { FIELD_SPEC, extractField, isAllowedEnvName } from "./secrets.mjs";
import { MemorySessionStore } from "./session.mjs";

export class BridgeError extends Error {
  constructor(code) {
    super(code);
    this.name = "BridgeError";
    this.code = code;
  }
}

const SERVER_CHECK_TTL_MS = 5 * 60_000;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const MAX_BINDINGS = 20;
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 600;
const OUTPUT_TAIL = 32_000;

function tail(text) {
  return text.length > OUTPUT_TAIL
    ? { text: text.slice(-OUTPUT_TAIL), cut: true }
    : { text, cut: false };
}

export class Bridge {
  #home;
  #env;
  #store;
  #leftover;
  #prompt;
  #confirm;
  /** Digests of the approvals the person has allowed in this session. */
  #confirmed = new Set();
  #memory = new Map();
  #serverChecked = new Map();

  /**
   * @param {object} options
   * @param {string} options.home bw-bridge home directory.
   * @param {object} [options.env] Parent environment.
   * @param {object} [options.sessionStore] Session store; memory by default.
   * @param {object} [options.leftoverStore] A shared store this process does
   *   not read, cleared whenever the key it may hold has just become invalid.
   * @param {Function} [options.prompt] Master password prompt.
   * @param {Function} [options.confirm] Asks the person to allow a saved
   *   approval; resolves true, "denied" or "unsupported".
   */
  constructor({
    home,
    env = process.env,
    sessionStore = new MemorySessionStore(),
    leftoverStore = null,
    prompt = promptPassword,
    confirm = confirmApproval,
  }) {
    this.#home = home;
    this.#env = env;
    this.#store = sessionStore;
    this.#leftover = leftoverStore;
    this.#prompt = prompt;
    this.#confirm = confirm;
  }

  /** Remove a dead shared key an earlier run left behind. Never read it. */
  async #clearLeftover(name) {
    if (!this.#leftover) return;
    try {
      await this.#leftover.delete(name);
    } catch {
      // The key is already invalid; removing it is housekeeping.
    }
  }

  async #vault(name) {
    if (typeof name !== "string" || !VAULT_NAME.test(name)) {
      throw new BridgeError("unknown_vault");
    }
    let config;
    try {
      config = await loadConfig(this.#home);
    } catch {
      throw new BridgeError("bad_config");
    }
    const profile = config.vaults[name];
    if (!profile) throw new BridgeError("unknown_vault");
    const dataDir = profileDir(this.#home, name);
    try {
      const stat = await fs.stat(dataDir);
      if (!stat.isDirectory()) throw new Error("not a directory");
    } catch {
      throw new BridgeError("not_set_up");
    }
    const bwPath = this.#env.BW_BRIDGE_BW_PATH || config.bwPath || "bw";
    return { name, profile, dataDir, bwPath };
  }

  #run(vault, args, { session, extraEnv, timeoutMs } = {}) {
    return runBw({
      bwPath: vault.bwPath,
      dataDir: vault.dataDir,
      args,
      session,
      extraEnv,
      timeoutMs,
      parentEnv: this.#env,
    });
  }

  /**
   * Read CLI status and fail closed unless the CLI profile points at the
   * server this vault was registered with.
   */
  async #status(vault, session) {
    const result = await this.#run(vault, ["status"], { session });
    if (result.code !== 0) throw new BridgeError(classifyFailure(result));
    const status = parseJson(result.stdout);
    if (!status || typeof status.status !== "string") {
      throw new BridgeError("failed");
    }
    const expected = normalizeServerUrl(vault.profile.serverUrl);
    if (!expected || normalizeServerUrl(status.serverUrl) !== expected) {
      this.#serverChecked.delete(vault.name);
      throw new BridgeError("server_mismatch");
    }
    this.#serverChecked.set(vault.name, Date.now());
    return {
      status: status.status,
      lastSync: typeof status.lastSync === "string" ? status.lastSync : null,
    };
  }

  async #checkServer(vault) {
    const checked = this.#serverChecked.get(vault.name) ?? 0;
    if (Date.now() - checked < SERVER_CHECK_TTL_MS) return;
    await this.#status(vault, null);
  }

  async #storeGet(name) {
    try {
      return await this.#store.get(name);
    } catch {
      return null;
    }
  }

  /** Session keys this process could use, most likely first, without repeats. */
  async #candidates(name) {
    const keys = [this.#memory.get(name), await this.#storeGet(name)];
    return [...new Set(keys.filter((key) => isSessionKey(key)))];
  }

  /**
   * Run a CLI call that needs an unlocked vault. If this process's key was
   * replaced by a sibling process's unlock, pick up the shared key and retry.
   */
  async #withSession(vault, call) {
    await this.#checkServer(vault);
    const candidates = await this.#candidates(vault.name);
    if (candidates.length === 0) throw new BridgeError("locked");
    let failure = "locked";
    for (const session of candidates) {
      const result = await call(session);
      if (result.code === 0) {
        this.#memory.set(vault.name, session);
        return result;
      }
      failure = classifyFailure(result);
      if (failure !== "locked") break;
    }
    if (failure === "locked") this.#memory.delete(vault.name);
    throw new BridgeError(failure);
  }

  async listVaults() {
    let config;
    try {
      config = await loadConfig(this.#home);
    } catch {
      throw new BridgeError("bad_config");
    }
    return {
      vaults: Object.entries(config.vaults).map(([name, profile]) => ({
        name,
        serverUrl: profile.serverUrl,
        restrictedToCollections: profile.allowedCollections.length > 0,
        useEnabled: profile.allowUse,
      })),
    };
  }

  async status(name) {
    const vault = await this.#vault(name);
    return withVaultLock(vault.dataDir, async () => {
      const candidates = await this.#candidates(name);
      let state = null;
      for (const session of candidates) {
        state = await this.#status(vault, session);
        if (state.status === "unlocked") {
          this.#memory.set(name, session);
          break;
        }
      }
      state ??= await this.#status(vault, null);
      return {
        vault: name,
        serverUrl: vault.profile.serverUrl,
        status: state.status,
        lastSync: state.lastSync,
      };
    });
  }

  async unlock(name) {
    const vault = await this.#vault(name);
    return withVaultLock(vault.dataDir, async () => {
      // Reuse a live session before asking for the master password: a fresh
      // unlock would invalidate the key every sibling process is using.
      let state = null;
      for (const session of await this.#candidates(name)) {
        state = await this.#status(vault, session);
        if (state.status === "unlocked") {
          this.#memory.set(name, session);
          return { vault: name, status: "unlocked", prompted: false };
        }
      }
      state ??= await this.#status(vault, null);
      if (state.status === "unauthenticated") {
        throw new BridgeError("unauthenticated");
      }

      const answer = await this.#prompt({
        vault: name,
        serverUrl: vault.profile.serverUrl,
      });
      if (!answer || typeof answer.password !== "string") {
        throw new BridgeError(
          answer?.reason === "unsupported"
            ? "unlock_unsupported"
            : "unlock_cancelled",
        );
      }

      const variable = `BWB_${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
      const result = await this.#run(
        vault,
        ["unlock", "--raw", "--passwordenv", variable],
        { extraEnv: { [variable]: answer.password }, timeoutMs: 60_000 },
      );
      if (result.code !== 0) {
        const failure = classifyFailure(result);
        throw new BridgeError(
          failure === "invalid_password" || failure === "unauthenticated"
            ? failure
            : "failed",
        );
      }
      const key = result.stdout.trim();
      if (!isSessionKey(key)) throw new BridgeError("failed");

      this.#memory.set(name, key);
      // The unlock above invalidated every earlier key for this vault.
      await this.#clearLeftover(name);
      let shared = Boolean(this.#store.shared);
      try {
        await this.#store.set(name, key);
      } catch {
        shared = false;
      }
      return {
        vault: name,
        status: "unlocked",
        prompted: true,
        sharedWithOtherSessions: shared,
      };
    });
  }

  async lock(name) {
    const vault = await this.#vault(name);
    return withVaultLock(vault.dataDir, async () => {
      const result = await this.#run(vault, ["lock"]);
      this.#memory.delete(name);
      try {
        await this.#store.delete(name);
      } catch {
        // The key is already invalid once the CLI has locked.
      }
      await this.#clearLeftover(name);
      if (result.code !== 0) {
        // A logged-out vault is not "locked": say so instead of implying it.
        throw new BridgeError(
          classifyFailure(result) === "unauthenticated"
            ? "unauthenticated"
            : "failed",
        );
      }
      return { vault: name, status: "locked" };
    });
  }

  async sync(name) {
    const vault = await this.#vault(name);
    return withVaultLock(vault.dataDir, async () => {
      await this.#withSession(vault, (session) =>
        this.#run(vault, ["sync"], { session, timeoutMs: 120_000 }),
      );
      return { vault: name, synced: true };
    });
  }

  async search(name, { query, url, folderId, collectionId, limit } = {}) {
    const vault = await this.#vault(name);
    for (const id of [folderId, collectionId]) {
      if (id !== undefined && !UUID.test(id)) throw new BridgeError("invalid_id");
    }
    const allowed = vault.profile.allowedCollections;
    const cap = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);

    // `--name=value` keeps a value that starts with dashes from being read
    // as another option.
    const args = ["list", "items"];
    if (query) args.push(`--search=${query}`);
    if (url) args.push(`--url=${url}`);
    if (folderId) args.push(`--folderid=${folderId}`);
    if (collectionId) args.push(`--collectionid=${collectionId}`);

    return withVaultLock(vault.dataDir, async () => {
      const result = await this.#withSession(vault, (session) =>
        this.#run(vault, args, { session }),
      );
      const items = parseJson(result.stdout);
      if (!Array.isArray(items)) throw new BridgeError("failed");
      const visible = items.filter(
        (item) => item && typeof item === "object" && isVisible(item, allowed),
      );
      return {
        vault: name,
        total: visible.length,
        truncated: visible.length > cap,
        items: visible.slice(0, cap).map(summarize),
      };
    });
  }

  async getItem(name, id) {
    const vault = await this.#vault(name);
    if (typeof id !== "string" || !UUID.test(id)) {
      throw new BridgeError("invalid_id");
    }
    return withVaultLock(vault.dataDir, async () => {
      const result = await this.#withSession(vault, (session) =>
        this.#run(vault, ["get", "item", id], { session }),
      );
      const item = parseJson(result.stdout);
      // An item outside the allowed collections is reported exactly like a
      // missing one, so an id cannot be used to probe for its existence.
      if (
        !item ||
        typeof item !== "object" ||
        item.id !== id ||
        !isVisible(item, vault.profile.allowedCollections)
      ) {
        throw new BridgeError("not_found");
      }
      return { vault: name, item: describe(item) };
    });
  }

  /** Append one line to the use-tier audit log. Names and ids only, never values. */
  async #audit(record) {
    const line = `${JSON.stringify({ time: new Date().toISOString(), ...record })}\n`;
    try {
      await fs.appendFile(path.join(this.#home, "audit.log"), line, { mode: 0o600 });
    } catch {
      // No record, no use: refuse rather than run unaudited.
      throw new BridgeError("failed");
    }
  }

  /**
   * Run a command with secret fields bound to environment variables. The
   * values go to the child process only; its output is scrubbed before it is
   * returned. Scrubbing is best effort: see server/scrub.mjs.
   */
  /** The checks every use shares, whoever supplied the command. */
  async #checkUse({ command, bindings, cwd }) {
    if (
      !Array.isArray(command) ||
      command.length === 0 ||
      command.some((part) => typeof part !== "string") ||
      command[0] === ""
    ) {
      throw new BridgeError("invalid_command");
    }
    if (
      !Array.isArray(bindings) ||
      bindings.length === 0 ||
      bindings.length > MAX_BINDINGS
    ) {
      throw new BridgeError("invalid_binding");
    }
    const names = new Set();
    for (const binding of bindings) {
      if (!binding || !isAllowedEnvName(binding.name) || names.has(binding.name)) {
        throw new BridgeError("invalid_env_name");
      }
      if (typeof binding.item !== "string" || !UUID.test(binding.item)) {
        throw new BridgeError("invalid_id");
      }
      if (typeof binding.field !== "string" || !FIELD_SPEC.test(binding.field)) {
        throw new BridgeError("invalid_binding");
      }
      names.add(binding.name);
    }
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) {
      throw new BridgeError("invalid_cwd");
    }
    try {
      if (!(await fs.stat(cwd)).isDirectory()) throw new Error("not a directory");
    } catch {
      throw new BridgeError("invalid_cwd");
    }
  }

  /**
   * Read the bound fields under the vault lock. Returns the values and each
   * item's name; the names are vault text, for a person to read.
   */
  async #readSecrets(vault, bindings) {
    const allowed = vault.profile.allowedCollections;
    return withVaultLock(vault.dataDir, async () => {
      const items = new Map();
      const secrets = [];
      for (const binding of bindings) {
        if (!items.has(binding.item)) {
          const result = await this.#withSession(vault, (session) =>
            this.#run(vault, ["get", "item", binding.item], { session }),
          );
          const item = parseJson(result.stdout);
          if (
            !item ||
            typeof item !== "object" ||
            item.id !== binding.item ||
            !isVisible(item, allowed)
          ) {
            throw new BridgeError("not_found");
          }
          items.set(binding.item, item);
        }
        const field = extractField(items.get(binding.item), binding.field);
        if (field.error) throw new BridgeError(field.error);
        secrets.push({ name: binding.name, value: field.value });
      }
      const itemNames = new Map(
        [...items].map(([id, item]) => [id, typeof item.name === "string" ? item.name : ""]),
      );
      return { secrets, itemNames };
    });
  }

  /** Record the use, run the command outside the vault lock, scrub the output. */
  async #runBound({ vaultName, audit, command, bindings, cwd, timeoutSeconds, secrets }) {
    const seconds = Math.min(
      Math.max(Number(timeoutSeconds) || DEFAULT_TIMEOUT_S, 1),
      MAX_TIMEOUT_S,
    );
    const bound = bindings.map(({ name: variable, item, field }) => ({
      name: variable,
      item,
      field,
    }));
    await this.#audit({ ...audit, vault: vaultName, bound, command, cwd });

    const result = await runCommand({
      command,
      cwd,
      env: commandEnv(
        this.#env,
        Object.fromEntries(secrets.map((secret) => [secret.name, secret.value])),
      ),
      timeoutMs: seconds * 1000,
    });
    if (result.spawnFailed) throw new BridgeError("command_not_started");

    // Scrub the whole capture first, then cut: a value must not survive by
    // straddling the cut. When the capture itself hit its size limit, it may
    // end in the first part of a value, which no pattern can match; drop as
    // many trailing characters as the longest form of any value.
    const scrub = createScrubber(secrets);
    const clean = (text) => {
      const scrubbed = scrub(text);
      if (!result.truncated) return scrubbed;
      const keep = Math.max(0, scrubbed.text.length - scrub.longest);
      return { text: scrubbed.text.slice(0, keep), redactions: scrubbed.redactions };
    };
    const stdout = clean(result.stdout);
    const stderr = clean(result.stderr);
    const out = tail(stdout.text);
    const err = tail(stderr.text);
    return {
      vault: vaultName,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      bound,
      redactions: stdout.redactions + stderr.redactions,
      outputTruncated: result.truncated || out.cut || err.cut,
      stdout: out.text,
      stderr: err.text,
    };
  }

  async runWithSecrets(name, { command, env: bindings, cwd, timeoutSeconds } = {}) {
    const vault = await this.#vault(name);
    if (!vault.profile.allowUse) throw new BridgeError("use_not_allowed");
    await this.#checkUse({ command, bindings, cwd });
    const { secrets } = await this.#readSecrets(vault, bindings);
    return this.#runBound({
      vaultName: name,
      audit: { tool: "run_with_secrets" },
      command,
      bindings,
      cwd,
      timeoutSeconds,
      secrets,
    });
  }

  async #approvals(name) {
    try {
      return (await loadApprovals(this.#home)).approvals[name] ?? {};
    } catch {
      throw new BridgeError("bad_approvals");
    }
  }

  /** The saved approvals for a vault. No values, and nothing a tool can change. */
  async listApproved(name) {
    await this.#vault(name);
    const saved = await this.#approvals(name);
    return {
      vault: name,
      approvals: Object.entries(saved).map(([approval, record]) => ({
        name: approval,
        command: record.command,
        env: record.env,
        cwd: record.cwd,
        createdAt: record.createdAt,
      })),
    };
  }

  /**
   * Run a saved approval. The caller supplies a name and nothing else: the
   * command, the bindings and the directory come from the store.
   *
   * The store is a file that other processes can write, so a record alone is
   * not trusted. The person confirms each approval once per server session,
   * and again whenever its record changes.
   */
  async runApproved(name, { approval, timeoutSeconds } = {}) {
    const vault = await this.#vault(name);
    if (!vault.profile.allowUse) throw new BridgeError("use_not_allowed");
    if (typeof approval !== "string" || !APPROVAL_NAME.test(approval)) {
      throw new BridgeError("no_such_approval");
    }
    const record = (await this.#approvals(name))[approval];
    if (!record) throw new BridgeError("no_such_approval");
    const { command, env: bindings, cwd, pins } = record;

    await this.#checkUse({ command, bindings, cwd });
    // The program runs by the absolute path that was pinned, never by a PATH
    // lookup in this process's environment.
    if (!path.isAbsolute(command[0]) || !pins.some((pin) => pin.path === command[0])) {
      throw new BridgeError("approval_changed");
    }
    if (!(await verifyPins(pins))) throw new BridgeError("approval_changed");
    // The person must be able to read all of it in the dialog.
    if (!fitsDialog(record)) throw new BridgeError("approval_too_long");

    // Read the fields first: a locked vault stops here without a dialog, and
    // the dialog can name the items. A denial discards the values.
    const { secrets, itemNames } = await this.#readSecrets(vault, bindings);

    const digest = approvalDigest(name, approval, record);
    if (!this.#confirmed.has(digest)) {
      let answer;
      try {
        answer = await this.#confirm({
          vault: name,
          approval,
          command,
          cwd,
          bindings: bindings.map((binding) => ({
            name: binding.name,
            field: binding.field,
            itemName: itemNames.get(binding.item),
          })),
        });
      } catch {
        answer = "denied";
      }
      // Fail closed: anything but an explicit yes runs nothing.
      if (answer !== true) {
        throw new BridgeError(
          answer === "unsupported" ? "confirm_unsupported" : "approval_declined",
        );
      }
      this.#confirmed.add(digest);
    }

    // The dialog can stay open for minutes: check the files again.
    if (!(await verifyPins(pins))) throw new BridgeError("approval_changed");

    const result = await this.#runBound({
      vaultName: name,
      audit: { tool: "run_approved", approval },
      command,
      bindings,
      cwd,
      timeoutSeconds,
      secrets,
    });
    return { approval, ...result };
  }
}
