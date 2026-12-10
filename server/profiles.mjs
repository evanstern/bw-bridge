// Vault profiles: where bw-bridge keeps its own state, and which vaults exist.
//
// Every vault gets its own Bitwarden CLI data directory under the bw-bridge
// home. The default `bw` profile is never read or written.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

/** Vault names become directory names and keychain accounts: keep them strict. */
export const VAULT_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const serverUrl = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  }, "serverUrl must be an http(s) URL with no credentials, query or fragment");

const vaultSchema = z.strictObject({
  serverUrl,
  // When non-empty, only items in one of these collections are visible.
  allowedCollections: z.array(z.string().regex(UUID)).default([]),
  // Whether run_with_secrets may pass this vault's secrets to a command.
  // Only a person sets this, with `bw-bridge add-vault --allow-use`.
  allowUse: z.boolean().default(false),
});

const configSchema = z.strictObject({
  // Absolute path of the `bw` executable, recorded by `bw-bridge add-vault`.
  bwPath: z.string().min(1).optional(),
  vaults: z.record(z.string().regex(VAULT_NAME), vaultSchema).default({}),
});

export function homeDir(env = process.env) {
  if (env.BW_BRIDGE_HOME) return path.resolve(env.BW_BRIDGE_HOME);
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "bw-bridge");
}

export function configPath(home) {
  return path.join(home, "vaults.json");
}

export function profileDir(home, name) {
  if (!VAULT_NAME.test(name)) throw new Error("Invalid vault name.");
  return path.join(home, "profiles", name);
}

/** Compare server URLs the way a person would: ignore case of host and a trailing slash. */
export function normalizeServerUrl(value) {
  if (typeof value !== "string" || value === "") return null;
  try {
    const url = new URL(value);
    const pathname = url.pathname.replace(/\/+$/, "");
    return `${url.protocol}//${url.host}${pathname}`;
  } catch {
    return null;
  }
}

export async function loadConfig(home) {
  let raw;
  try {
    raw = await fs.readFile(configPath(home), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return configSchema.parse({});
    throw error;
  }
  return configSchema.parse(JSON.parse(raw));
}

export async function saveConfig(home, config) {
  const parsed = configSchema.parse(config);
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const target = configPath(home);
  const temp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(parsed, null, 2)}\n`, {
    mode: 0o600,
  });
  await fs.rename(temp, target);
  return parsed;
}

export async function ensureProfileDir(home, name) {
  const dir = profileDir(home, name);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}
