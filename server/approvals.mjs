// Saved approvals: commands a person has approved in advance to run with
// vault secrets.
//
// A person creates and removes approvals with the bw-bridge CLI. No MCP tool
// writes this store. The store sits in the bw-bridge home, which any process
// running as the user can write, so a stored record is not proof that a person
// approved it: the server also asks the person once per session (see
// Bridge.runApproved).

import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { UUID, VAULT_NAME } from "./profiles.mjs";
import { FIELD_SPEC, isAllowedEnvName } from "./secrets.mjs";

/** Approval names follow the vault-name rule. */
export const APPROVAL_NAME = VAULT_NAME;

const MAX_ARGS = 64;
const MAX_BINDINGS = 20;

// The confirmation dialog must show an approval in full: it is the only check
// on a record that someone else wrote into the store. An approval that does
// not fit is refused, never shortened.
export const DIALOG_LIMITS = {
  command: 600,
  cwd: 200,
  bindings: 6,
  name: 64,
  field: 100,
};

/** Text with nothing invisible in it: quoted, and non-ASCII shown as escapes. */
export function visible(text) {
  return JSON.stringify(String(text)).replace(
    /[^\x20-\x7e]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

const plain = (text) => (/^[\x21-\x7e]+$/.test(text) ? text : visible(text));

/** The command as a person reads it: the program, then each argument quoted. */
export function renderCommand(command) {
  return [plain(command[0]), ...command.slice(1).map(visible)].join(" ");
}

export function renderDirectory(cwd) {
  return plain(cwd);
}

/** True when the whole approval can be shown in the confirmation dialog. */
export function fitsDialog({ command, env, cwd }) {
  return (
    renderCommand(command).length <= DIALOG_LIMITS.command &&
    renderDirectory(cwd).length <= DIALOG_LIMITS.cwd &&
    env.length <= DIALOG_LIMITS.bindings &&
    env.every(
      (binding) =>
        binding.name.length <= DIALOG_LIMITS.name &&
        visible(binding.field).length <= DIALOG_LIMITS.field,
    )
  );
}

const bindingSchema = z.strictObject({
  name: z.string().min(1).max(128),
  item: z.string().regex(UUID),
  field: z.string().regex(FIELD_SPEC),
});

const approvalSchema = z.strictObject({
  createdAt: z.string().max(64),
  command: z.array(z.string().max(8192)).min(1).max(MAX_ARGS),
  env: z.array(bindingSchema).min(1).max(MAX_BINDINGS),
  cwd: z.string().min(1).max(4096),
  pins: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(4096),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    )
    .min(1)
    .max(MAX_ARGS + 1),
});

const storeSchema = z.strictObject({
  approvals: z
    .record(
      z.string().regex(VAULT_NAME),
      z.record(z.string().regex(APPROVAL_NAME), approvalSchema),
    )
    .default({}),
});

export function approvalsPath(home) {
  return path.join(home, "approvals.json");
}

/** Load the store. A missing file is an empty store; a bad file throws. */
export async function loadApprovals(home) {
  let raw;
  try {
    raw = await fs.readFile(approvalsPath(home), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { approvals: {} };
    throw error;
  }
  return storeSchema.parse(JSON.parse(raw));
}

async function saveApprovals(home, store) {
  const data = storeSchema.parse(store);
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const file = approvalsPath(home);
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, file);
}

/**
 * A digest of everything an approval permits. The session confirmation is
 * keyed by it, so a record changed on disk has to be confirmed again.
 */
export function approvalDigest(vault, name, record) {
  const canonical = JSON.stringify([
    vault,
    name,
    record.command,
    record.env.map((binding) => [binding.name, binding.item, binding.field]),
    record.cwd,
    record.pins.map((pin) => [pin.path, pin.sha256]),
  ]);
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

async function isRegularFile(file) {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Find the program a command names, the way a shell would: a name with a
 * slash is a path (relative to cwd); a bare name is searched on PATH.
 * @returns {Promise<string | null>} An absolute path, or null.
 */
export async function resolveProgram(program, cwd, pathVariable = "") {
  if (typeof program !== "string" || program === "") return null;
  const candidates = program.includes("/")
    ? [path.resolve(cwd, program)]
    : pathVariable
        .split(path.delimiter)
        .filter((directory) => path.isAbsolute(directory))
        .map((directory) => path.join(directory, program));
  for (const candidate of candidates) {
    if (!(await isRegularFile(candidate))) continue;
    try {
      await fs.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Not executable: keep looking.
    }
  }
  return null;
}

/**
 * Pin the program and every argument that names an existing regular file.
 * `command[0]` must already be an absolute path.
 */
export async function pinFiles(command, cwd) {
  const paths = [command[0]];
  for (const argument of command.slice(1)) {
    if (argument === "" || argument.length > 4096 || argument.includes("\0")) continue;
    const candidate = path.resolve(cwd, argument);
    if (!paths.includes(candidate) && (await isRegularFile(candidate))) {
      paths.push(candidate);
    }
  }
  const pins = [];
  for (const file of paths) pins.push({ path: file, sha256: await hashFile(file) });
  return pins;
}

/** True when every pinned file still has the content it had at approval. */
export async function verifyPins(pins) {
  for (const pin of pins) {
    try {
      if ((await hashFile(pin.path)) !== pin.sha256) return false;
    } catch {
      return false;
    }
  }
  return true;
}

const RUNS_OTHER_CODE = new Set([
  "awk", "bash", "bun", "cargo", "dash", "deno", "docker", "env", "fish", "go",
  "java", "just", "ksh", "lua", "make", "node", "npm", "npx", "osascript",
  "perl", "php", "pnpm", "python", "ruby", "sh", "ssh", "sudo", "task", "tsx",
  "xargs", "yarn", "zsh",
]);

/**
 * True when the program is an interpreter or a task runner by name. Such a
 * program runs code from files and settings that a pin does not cover.
 */
export function runsOtherCode(program) {
  const base = path.basename(program).toLowerCase().replace(/[\d.]+$/, "");
  return RUNS_OTHER_CODE.has(base);
}

function validUse(use) {
  if (!use || typeof use !== "object") return false;
  const { command, bound, cwd } = use;
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    command.length > MAX_ARGS ||
    command.some((part) => typeof part !== "string") ||
    command[0] === ""
  ) {
    return false;
  }
  if (!Array.isArray(bound) || bound.length === 0 || bound.length > MAX_BINDINGS) {
    return false;
  }
  const names = new Set();
  for (const binding of bound) {
    if (!bindingSchema.safeParse(binding).success) return false;
    if (!isAllowedEnvName(binding.name) || names.has(binding.name)) return false;
    names.add(binding.name);
  }
  return typeof cwd === "string" && path.isAbsolute(cwd);
}

/**
 * Recent distinct run_with_secrets uses for a vault, newest first, read from
 * the audit log. The log is a file other processes can append to: these are
 * candidates for a person to read and judge, not trusted records.
 */
export async function recentUses(home, vault, limit = 10) {
  let raw;
  try {
    raw = await fs.readFile(path.join(home, "audit.log"), "utf8");
  } catch {
    return [];
  }
  const seen = new Set();
  const uses = [];
  for (const line of raw.split("\n").reverse()) {
    if (uses.length >= limit) break;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.tool !== "run_with_secrets" || entry.vault !== vault) continue;
    if (!validUse(entry)) continue;
    const key = JSON.stringify([entry.command, entry.bound, entry.cwd]);
    if (seen.has(key)) continue;
    seen.add(key);
    uses.push({
      time: typeof entry.time === "string" ? entry.time : "",
      command: entry.command,
      env: entry.bound.map(({ name, item, field }) => ({ name, item, field })),
      cwd: entry.cwd,
    });
  }
  return uses;
}

/**
 * Turn a use into an approval record: resolve the program to an absolute
 * path and pin the files. Nothing is saved.
 * @returns {Promise<{record: object} | {error: string}>}
 */
export async function buildApproval(use, { pathVariable = "", now = new Date() } = {}) {
  if (!validUse({ command: use.command, bound: use.env, cwd: use.cwd })) {
    return { error: "invalid_use" };
  }
  if (!(await fs.stat(use.cwd).then((s) => s.isDirectory(), () => false))) {
    return { error: "directory_not_found" };
  }
  const program = await resolveProgram(use.command[0], use.cwd, pathVariable);
  if (!program) return { error: "program_not_found" };
  const command = [program, ...use.command.slice(1)];
  if (!fitsDialog({ command, env: use.env, cwd: use.cwd })) {
    return { error: "too_long_to_confirm" };
  }
  return {
    record: {
      createdAt: now.toISOString(),
      command,
      env: use.env.map(({ name, item, field }) => ({ name, item, field })),
      cwd: use.cwd,
      pins: await pinFiles(command, use.cwd),
    },
  };
}

/** Human-readable lines describing a record, for the person to read. */
export function describeApproval(record) {
  const lines = [`Program:   ${record.command[0]}`];
  if (record.command.length > 1) {
    lines.push("Arguments:");
    record.command.slice(1).forEach((argument, index) => {
      lines.push(`  ${index + 1}: ${visible(argument)}`);
    });
  } else {
    lines.push("Arguments: none");
  }
  lines.push(`Directory: ${record.cwd}`, "Secrets the command receives:");
  for (const binding of record.env) {
    lines.push(`  ${binding.name} = ${visible(binding.field)} of item ${binding.item}`);
  }
  lines.push("Pinned files (the approval stops working when one changes):");
  for (const pin of record.pins) lines.push(`  ${pin.path}`);
  if (runsOtherCode(record.command[0])) {
    lines.push(
      "",
      `WARNING: ${path.basename(record.command[0])} runs other code. Files it loads that are`,
      "not in the list above are NOT pinned. Whoever can change those files can change",
      "what this approval does with your secret.",
    );
  }
  return lines;
}

/** Save a record under a new name. Refuses to replace an existing approval. */
export async function saveApproval(home, vault, name, record) {
  if (!VAULT_NAME.test(vault) || !APPROVAL_NAME.test(name)) return { error: "invalid_name" };
  const store = await loadApprovals(home);
  if (store.approvals[vault]?.[name]) return { error: "exists" };
  store.approvals[vault] = { ...store.approvals[vault], [name]: record };
  await saveApprovals(home, store);
  return { saved: true };
}

export async function revokeApproval(home, vault, name) {
  const store = await loadApprovals(home);
  if (!store.approvals[vault]?.[name]) return false;
  delete store.approvals[vault][name];
  if (Object.keys(store.approvals[vault]).length === 0) delete store.approvals[vault];
  await saveApprovals(home, store);
  return true;
}

/**
 * The interactive approve flow. `ask(question)` returns the person's typed
 * line; `write(text)` prints. The caller makes sure a person is typing.
 * @returns {Promise<{saved: string} | {cancelled: string}>}
 */
export async function approveFlow({ home, vault, ask, write, pathVariable = "", now }) {
  const uses = await recentUses(home, vault);
  if (uses.length === 0) {
    write(
      `No recorded use for vault "${vault}". Ask Claude to run the command with\n` +
        "run_with_secrets once, approve that call, then run this command again.\n",
    );
    return { cancelled: "no_uses" };
  }
  write(`Recent uses of vault "${vault}", newest first:\n`);
  uses.forEach((use, index) => {
    const bindings = use.env.map((binding) => `${binding.name}=${binding.field}`).join(", ");
    write(
      `  ${index + 1}. ${use.time}\n` +
        `     ${use.command.map(visible).join(" ")}\n` +
        `     secrets: ${bindings}\n     in ${use.cwd}\n`,
    );
  });
  const pick = Number((await ask("Number of the use to save, or Enter to cancel: ")).trim());
  if (!Number.isInteger(pick) || pick < 1 || pick > uses.length) {
    return { cancelled: "no_choice" };
  }
  const built = await buildApproval(uses[pick - 1], { pathVariable, now });
  if (built.error) {
    write(
      built.error === "too_long_to_confirm"
        ? "Cannot save this use: it is too long to show in full in the confirmation dialog.\n"
        : `Cannot save this use: ${built.error.replaceAll("_", " ")}.\n`,
    );
    return { cancelled: built.error };
  }
  write(`\nThis approval would let Claude run, without asking each time:\n\n`);
  write(`${describeApproval(built.record).join("\n")}\n\n`);
  write(
    "Read every line above. This list comes from a log file that other programs can\n" +
      "write, so save it only if it is exactly what you approved earlier.\n\n",
  );
  const name = (await ask("Name for this approval (lowercase letters, digits, dashes): ")).trim();
  if (!APPROVAL_NAME.test(name)) {
    write("That is not a valid name. Nothing was saved.\n");
    return { cancelled: "invalid_name" };
  }
  const again = (await ask(`Type "${name}" again to save it, or anything else to cancel: `)).trim();
  if (again !== name) {
    write("Nothing was saved.\n");
    return { cancelled: "not_confirmed" };
  }
  const result = await saveApproval(home, vault, name, built.record);
  if (result.error) {
    write(
      result.error === "exists"
        ? `An approval named "${name}" already exists. Revoke it first.\n`
        : "Nothing was saved.\n",
    );
    return { cancelled: result.error };
  }
  write(`Saved approval "${name}" for vault "${vault}".\n`);
  return { saved: name };
}
