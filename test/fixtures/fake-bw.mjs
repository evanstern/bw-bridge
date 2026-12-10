#!/usr/bin/env node
// A stand-in for the Bitwarden CLI. State lives in `fake.json` inside the data
// directory, and every call is appended to `calls.jsonl` (argument list and
// environment variable NAMES only).
//
// Failure messages carry LEAK_MARKER so tests can prove CLI output never
// reaches a tool result.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const LEAK_MARKER = "cli-output-LEAK-marker";

const dataDir = process.env.BITWARDENCLI_APPDATA_DIR;
if (!dataDir) {
  process.stderr.write("fake-bw: no BITWARDENCLI_APPDATA_DIR\n");
  process.exit(97);
}
const statePath = path.join(dataDir, "fake.json");
const state = fs.existsSync(statePath)
  ? JSON.parse(fs.readFileSync(statePath, "utf8"))
  : { serverUrl: null, loggedIn: false, password: null, session: null, items: [] };
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));

const argv = process.argv.slice(2);
fs.appendFileSync(
  path.join(dataDir, "calls.jsonl"),
  `${JSON.stringify({ args: argv, envNames: Object.keys(process.env).sort() })}\n`,
);

const interactive = argv[0] === "login" || argv[0] === "logout";
const args = argv.filter((arg) => arg !== "--nointeraction");
if (!interactive && args.length === argv.length) {
  process.stderr.write("fake-bw: --nointeraction is required\n");
  process.exit(98);
}

function fail(message) {
  process.stderr.write(`${message} ${LEAK_MARKER}\n`);
  process.exit(1);
}

function option(name) {
  const prefix = `--${name}=`;
  const hit = args.find((arg) => arg.startsWith(prefix));
  return hit === undefined ? undefined : hit.slice(prefix.length);
}

function requireSession() {
  if (!state.loggedIn) fail("You are not logged in.");
  if (!state.session || process.env.BW_SESSION !== state.session) {
    fail("Vault is locked.");
  }
}

const newKey = () => crypto.randomBytes(48).toString("base64");

switch (args[0]) {
  case "status": {
    const unlocked = state.session && process.env.BW_SESSION === state.session;
    process.stdout.write(
      JSON.stringify({
        serverUrl: state.serverUrl,
        lastSync: null,
        userEmail: state.loggedIn ? "someone@example.test" : null,
        status: !state.loggedIn ? "unauthenticated" : unlocked ? "unlocked" : "locked",
      }),
    );
    break;
  }
  case "config": {
    if (args[1] !== "server") fail("Unknown config.");
    if (args[2] === undefined) {
      process.stdout.write(String(state.serverUrl));
      break;
    }
    if (state.loggedIn) fail("Logout required before server config update.");
    state.serverUrl = args[2];
    save();
    process.stdout.write("Saved setting `config`.");
    break;
  }
  case "login": {
    state.loggedIn = true;
    state.password ??= "login-password";
    state.session = newKey();
    save();
    process.stdout.write(`export BW_SESSION="${state.session}"\n`);
    break;
  }
  case "logout": {
    if (!state.loggedIn) fail("You are not logged in.");
    state.loggedIn = false;
    state.session = null;
    save();
    break;
  }
  case "unlock": {
    if (!state.loggedIn) fail("You are not logged in.");
    const index = args.indexOf("--passwordenv");
    const variable = index === -1 ? undefined : args[index + 1];
    if (!variable || process.env[variable] !== state.password) {
      fail("Invalid master password.");
    }
    state.session = newKey();
    save();
    process.stdout.write(state.session);
    break;
  }
  case "lock": {
    if (!state.loggedIn) fail("You are not logged in.");
    state.session = null;
    save();
    process.stdout.write("Your vault is locked.");
    break;
  }
  case "sync": {
    requireSession();
    process.stdout.write("Syncing complete.");
    break;
  }
  case "list": {
    requireSession();
    let items = state.items;
    const search = option("search");
    const collection = option("collectionid");
    if (search !== undefined) {
      items = items.filter((item) =>
        item.name.toLowerCase().includes(search.toLowerCase()),
      );
    }
    if (collection !== undefined) {
      items = items.filter((item) => (item.collectionIds ?? []).includes(collection));
    }
    process.stdout.write(JSON.stringify(items));
    break;
  }
  case "get": {
    requireSession();
    const item = state.items.find((candidate) => candidate.id === args[2]);
    if (!item) fail("Not found.");
    process.stdout.write(JSON.stringify(item));
    break;
  }
  default:
    fail("Unknown command.");
}
