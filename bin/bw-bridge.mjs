#!/usr/bin/env node
// bw-bridge CLI: the commands a person runs in a terminal.
//
// Registering a vault and logging in are deliberately not MCP tools. A model
// that could point a vault at a server and then ask for a login would be a
// credential-phishing path, so both steps stay with the person. Saving an
// approval stays here for the same reason: it removes a prompt, so only a
// person at a terminal may do it.

import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import {
  APPROVAL_NAME,
  approveFlow,
  describeApproval,
  loadApprovals,
  revokeApproval,
  verifyPins,
} from "../server/approvals.mjs";
import { parseJson, runBw, runBwInteractive } from "../server/bw.mjs";
import { createSessionStore, leftoverSharedStore } from "../server/session.mjs";
import {
  UUID,
  VAULT_NAME,
  ensureProfileDir,
  homeDir,
  loadConfig,
  normalizeServerUrl,
  profileDir,
  saveConfig,
} from "../server/profiles.mjs";

const USAGE = `Usage:
  bw-bridge add-vault <name> <server-url> [options]
      --collection <uuid>   Limit the vault to this collection (repeatable)
      --all-collections     Remove the collection limit
      --allow-use           Let Claude run commands with this vault's secrets
      --deny-use            Turn that off again
  bw-bridge login <name> [--apikey | --sso]
  bw-bridge logout <name>
  bw-bridge lock <name>
  bw-bridge status <name>
  bw-bridge approve <name>            Save a past use as a standing approval
  bw-bridge approvals [name]          List saved approvals
  bw-bridge revoke <name> <approval>  Remove a saved approval
  bw-bridge list
  bw-bridge home

Names: lowercase letters, digits and dashes, 32 characters at most.
Server URL examples: https://vault.bitwarden.com, https://vault.example.net`;

function die(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

async function findOnPath(command, env) {
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    try {
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Keep looking.
    }
  }
  return null;
}

async function resolveBw(config, env) {
  return env.BW_BRIDGE_BW_PATH || config.bwPath || (await findOnPath("bw", env));
}

async function cliStatus(bwPath, dataDir, env) {
  const result = await runBw({ bwPath, dataDir, args: ["status"], parentEnv: env });
  if (result.spawnError === "not_installed") {
    die("The Bitwarden CLI (`bw`) was not found.");
  }
  const status = result.code === 0 ? parseJson(result.stdout) : undefined;
  if (!status) die("`bw status` failed.");
  return status;
}

async function requireVault(home, name, env) {
  if (!VAULT_NAME.test(name ?? "")) die("Invalid vault name.");
  const config = await loadConfig(home);
  const profile = config.vaults[name];
  if (!profile) die(`Unknown vault "${name}". Run \`bw-bridge list\`.`);
  const bwPath = await resolveBw(config, env);
  if (!bwPath) die("The Bitwarden CLI (`bw`) was not found on PATH.");
  const dataDir = profileDir(home, name);
  const status = await cliStatus(bwPath, dataDir, env);
  if (
    normalizeServerUrl(status.serverUrl) !== normalizeServerUrl(profile.serverUrl)
  ) {
    die(
      `Refusing to continue: the CLI profile for "${name}" points at ` +
        `${status.serverUrl ?? "no server"}, not ${profile.serverUrl}.\n` +
        `Run \`bw-bridge add-vault ${name} ${profile.serverUrl}\` again.`,
    );
  }
  return { profile, bwPath, dataDir, status };
}

async function addVault(home, env, args) {
  const [name, url, ...rest] = args;
  if (!VAULT_NAME.test(name ?? "")) die(`Invalid vault name.\n\n${USAGE}`);
  const serverUrl = normalizeServerUrl(url);
  if (!serverUrl) die(`Invalid server URL.\n\n${USAGE}`);

  const requested = [];
  let allCollections = false;
  let useFlag;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--all-collections") {
      allCollections = true;
    } else if (rest[i] === "--allow-use" || rest[i] === "--deny-use") {
      const wanted = rest[i] === "--allow-use";
      if (useFlag !== undefined && useFlag !== wanted) {
        die(`Use --allow-use or --deny-use, not both.\n\n${USAGE}`);
      }
      useFlag = wanted;
    } else if (rest[i] === "--collection" && UUID.test(rest[i + 1] ?? "")) {
      requested.push(rest[i + 1]);
      i += 1;
    } else {
      die(`Invalid option.\n\n${USAGE}`);
    }
  }
  if (allCollections && requested.length > 0) {
    die(`Use --collection or --all-collections, not both.\n\n${USAGE}`);
  }

  const config = await loadConfig(home);
  // Running add-vault again is the documented repair step. It must never
  // widen access as a side effect: an existing collection limit stays unless
  // the person replaces it or passes --all-collections.
  const existing = config.vaults[name]?.allowedCollections ?? [];
  const allowedCollections = allCollections
    ? []
    : requested.length > 0
      ? requested
      : existing;
  // The same rule for the use tier: a repair run keeps it as it was, and it
  // only ever turns on when the person asks for it by name.
  const allowUse = useFlag ?? config.vaults[name]?.allowUse ?? false;
  const bwPath = await resolveBw(config, env);
  if (!bwPath) die("The Bitwarden CLI (`bw`) was not found on PATH.");

  const dataDir = await ensureProfileDir(home, name);
  const before = await cliStatus(bwPath, dataDir, env);
  if (normalizeServerUrl(before.serverUrl) !== serverUrl) {
    if (before.status !== "unauthenticated") {
      die(
        `Vault "${name}" is logged in to ${before.serverUrl}.\n` +
          `Run \`bw-bridge logout ${name}\` first.`,
      );
    }
    const result = await runBw({
      bwPath,
      dataDir,
      args: ["config", "server", serverUrl],
      parentEnv: env,
    });
    if (result.code !== 0) die("`bw config server` failed.");
    const after = await cliStatus(bwPath, dataDir, env);
    if (normalizeServerUrl(after.serverUrl) !== serverUrl) {
      die("The CLI did not accept the server URL.");
    }
  }

  config.bwPath = bwPath;
  config.vaults[name] = { serverUrl, allowedCollections, allowUse };
  await saveConfig(home, config);
  const scope =
    allowedCollections.length > 0
      ? `Limited to ${allowedCollections.length} collection(s): ${allowedCollections.join(", ")}`
      : "No collection limit: every item the account can read is visible.";
  let use = "Use tier: off. Claude can find items but cannot use their secrets.";
  if (allowUse) {
    use =
      "Use tier: ON. Claude can run commands with this vault's secrets.\n" +
      "  A command that receives a secret can print it. Review each command\n" +
      "  before you approve it, and do not choose \"always allow\" for run_with_secrets.\n" +
      "  Some permission modes approve tools without asking. Add the ask rule\n" +
      "  from the README section \"Force a prompt\" to your Claude Code settings.";
    if (allowedCollections.length === 0) {
      use +=
        "\n  WARNING: this vault has no collection limit, so that covers every\n" +
        "  item the account can read, personal items included.\n" +
        "  Add --collection <uuid> to narrow it.";
    }
  }
  process.stdout.write(
    `Vault "${name}" registered for ${serverUrl}.\n${scope}\n${use}\n` +
      `Next: bw-bridge login ${name}\n`,
  );
}

async function login(home, env, args) {
  const [name, flag] = args;
  if (flag !== undefined && flag !== "--apikey" && flag !== "--sso") {
    die(`Invalid option.\n\n${USAGE}`);
  }
  const vault = await requireVault(home, name, env);
  if (vault.status.status !== "unauthenticated") {
    process.stdout.write(`Vault "${name}" is already logged in.\n`);
    return;
  }
  process.stdout.write(`Logging in to ${vault.profile.serverUrl}\n`);
  const code = await runBwInteractive({
    bwPath: vault.bwPath,
    dataDir: vault.dataDir,
    args: flag ? ["login", flag] : ["login"],
    parentEnv: env,
  });
  if (code !== 0) {
    die(
      flag
        ? "Login did not complete."
        : "Login did not complete.\n" +
            'If the message above was "No providers available for this client", ' +
            "the account's two-step login method is one the CLI cannot use.\n" +
            `Run: bw-bridge login ${name} --apikey`,
    );
  }
  // A password login prints a session key to this terminal. Lock at once so
  // that key is dead; the MCP server gets its own key when Claude unlocks.
  await runBw({
    bwPath: vault.bwPath,
    dataDir: vault.dataDir,
    args: ["lock"],
    parentEnv: env,
  });
  process.stdout.write(
    `\nVault "${name}" is logged in and locked.\n` +
      `Any session key printed above is no longer valid.\n` +
      `Ask Claude to unlock the vault when you need it.\n`,
  );
}

async function logout(home, env, args) {
  const [name] = args;
  if (!VAULT_NAME.test(name ?? "")) die("Invalid vault name.");
  const config = await loadConfig(home);
  if (!config.vaults[name]) die(`Unknown vault "${name}".`);
  const bwPath = await resolveBw(config, env);
  if (!bwPath) die("The Bitwarden CLI (`bw`) was not found on PATH.");
  const result = await runBw({
    bwPath,
    dataDir: profileDir(home, name),
    args: ["logout"],
    parentEnv: env,
  });
  process.stdout.write(
    result.code === 0
      ? `Vault "${name}" is logged out.\n`
      : `Vault "${name}" was not logged in.\n`,
  );
}

async function lock(home, env, args) {
  const [name] = args;
  if (!VAULT_NAME.test(name ?? "")) die("Invalid vault name.");
  const config = await loadConfig(home);
  if (!config.vaults[name]) die(`Unknown vault "${name}".`);
  const bwPath = await resolveBw(config, env);
  if (!bwPath) die("The Bitwarden CLI (`bw`) was not found on PATH.");
  await runBw({ bwPath, dataDir: profileDir(home, name), args: ["lock"], parentEnv: env });
  // Remove a shared session key too: the one sharing uses, or one an earlier
  // run left in the keychain.
  for (const store of [createSessionStore({ env }), leftoverSharedStore({ env })]) {
    try {
      await store?.delete(name);
    } catch {
      // Locking the CLI has already made the key useless.
    }
  }
  process.stdout.write(`Vault "${name}" is locked.\n`);
}

async function approve(home, env, args) {
  const [name] = args;
  if (!VAULT_NAME.test(name ?? "")) die("Invalid vault name.");
  const config = await loadConfig(home);
  if (!config.vaults[name]) die(`Unknown vault "${name}".`);
  // An approval removes a permission prompt, so piped input is refused and no
  // flag skips this. It is a speed bump: a program that fakes a terminal gets
  // past it. The control is the confirmation dialog the server shows.
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    die(
      "`bw-bridge approve` needs a terminal. It does not accept piped input.",
    );
  }
  if (!config.vaults[name].allowUse) {
    process.stdout.write(
      `Note: the use tier is off for "${name}", so a saved approval cannot run yet.\n\n`,
    );
  }
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const result = await approveFlow({
      home,
      vault: name,
      ask: (question) => terminal.question(question),
      write: (text) => process.stdout.write(text),
      pathVariable: env.PATH ?? "",
    });
    if (result.saved) {
      process.stdout.write(
        "Claude can now run it with the run_approved tool. The first run in each Claude\n" +
          "session shows a confirmation dialog.\n",
      );
    }
  } finally {
    terminal.close();
  }
}

async function approvals(home, args) {
  const [only] = args;
  if (only !== undefined && !VAULT_NAME.test(only)) die("Invalid vault name.");
  let store;
  try {
    store = await loadApprovals(home);
  } catch {
    die("The saved approvals file is invalid.");
  }
  const vaults = Object.entries(store.approvals).filter(
    ([vault]) => only === undefined || vault === only,
  );
  if (vaults.every(([, saved]) => Object.keys(saved).length === 0)) {
    process.stdout.write("No saved approvals.\n");
    return;
  }
  for (const [vault, saved] of vaults) {
    for (const [approval, record] of Object.entries(saved)) {
      const intact = await verifyPins(record.pins);
      process.stdout.write(
        `${vault} / ${approval}  (saved ${record.createdAt})\n` +
          describeApproval(record)
            .map((line) => `  ${line}`)
            .join("\n") +
          `\n  Pinned files: ${intact ? "unchanged" : "CHANGED - this approval will not run"}\n\n`,
      );
    }
  }
}

async function revoke(home, args) {
  const [name, approval] = args;
  if (!VAULT_NAME.test(name ?? "")) die("Invalid vault name.");
  if (!APPROVAL_NAME.test(approval ?? "")) die("Invalid approval name.");
  let removed;
  try {
    removed = await revokeApproval(home, name, approval);
  } catch {
    die("The saved approvals file is invalid.");
  }
  if (!removed) die(`No approval named "${approval}" for vault "${name}".`);
  process.stdout.write(`Revoked approval "${approval}" for vault "${name}".\n`);
}

async function status(home, env, args) {
  const vault = await requireVault(home, args[0], env);
  process.stdout.write(
    `${args[0]}: ${vault.status.status} at ${vault.profile.serverUrl}\n`,
  );
}

async function list(home) {
  const config = await loadConfig(home);
  const names = Object.keys(config.vaults);
  if (names.length === 0) {
    process.stdout.write("No vaults registered.\n");
    return;
  }
  for (const name of names) {
    const profile = config.vaults[name];
    const scope =
      profile.allowedCollections.length > 0
        ? ` (${profile.allowedCollections.length} collection(s) only)`
        : "";
    process.stdout.write(`${name}\t${profile.serverUrl}${scope}\n`);
  }
}

const [command, ...args] = process.argv.slice(2);
const env = process.env;
const home = homeDir(env);

switch (command) {
  case "add-vault":
    await addVault(home, env, args);
    break;
  case "login":
    await login(home, env, args);
    break;
  case "logout":
    await logout(home, env, args);
    break;
  case "lock":
    await lock(home, env, args);
    break;
  case "status":
    await status(home, env, args);
    break;
  case "approve":
    await approve(home, env, args);
    break;
  case "approvals":
    await approvals(home, args);
    break;
  case "revoke":
    await revoke(home, args);
    break;
  case "list":
    await list(home);
    break;
  case "home":
    process.stdout.write(`${home}\n`);
    break;
  default:
    process.stdout.write(`${USAGE}\n`);
    process.exit(command === undefined || command === "help" ? 0 : 1);
}
