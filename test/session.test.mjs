import assert from "node:assert/strict";
import { test } from "node:test";
import {
  KeychainSessionStore,
  MemorySessionStore,
  createSessionStore,
  leftoverSharedStore,
} from "../server/session.mjs";

const KEY = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo+/w==";

function recorder(reply = { code: 0, stdout: "" }) {
  const calls = [];
  const run = async (command, args, options = {}) => {
    calls.push({ command, args, stdin: options.stdin });
    return typeof reply === "function" ? reply(args) : reply;
  };
  return { calls, run };
}

test("the session key is written through standard input, never an argument", async () => {
  const { calls, run } = recorder();
  const store = new KeychainSessionStore({ run });
  await store.set("main", KEY);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ["-i"]);
  assert.ok(calls[0].stdin.includes(KEY));
  assert.ok(calls[0].stdin.startsWith("add-generic-password -U -a main -s bw-bridge -w "));
});

test("get returns a well-formed key and nothing else", async () => {
  const good = new KeychainSessionStore({
    run: recorder({ code: 0, stdout: `${KEY}\n` }).run,
  });
  assert.equal(await good.get("main"), KEY);

  const missing = new KeychainSessionStore({
    run: recorder({ code: 44, stdout: "" }).run,
  });
  assert.equal(await missing.get("main"), null);

  const garbage = new KeychainSessionStore({
    run: recorder({ code: 0, stdout: "not a key; rm -rf\n" }).run,
  });
  assert.equal(await garbage.get("main"), null);
});

test("malformed keys and names are refused before any process runs", async () => {
  const { calls, run } = recorder();
  const store = new KeychainSessionStore({ run });
  await assert.rejects(() => store.set("main", "key with spaces"));
  await assert.rejects(() => store.set("main", "key\nadd-generic-password"));
  await assert.rejects(() => store.set("../x", KEY));
  await assert.rejects(() => store.get("a b"));
  assert.equal(calls.length, 0);
  assert.throws(() => new KeychainSessionStore({ service: "a b" }));
  assert.throws(() => new KeychainSessionStore({ keychain: 'x"y' }));
});

test("delete targets the vault's item", async () => {
  const { calls, run } = recorder();
  await new KeychainSessionStore({ run }).delete("main");
  assert.deepEqual(calls[0].args, [
    "delete-generic-password",
    "-a",
    "main",
    "-s",
    "bw-bridge",
  ]);
});

test("the session key stays in memory unless sharing is asked for by name", () => {
  const pick = (platform, value) =>
    createSessionStore({
      platform,
      env: value === undefined ? {} : { BW_BRIDGE_SESSION_STORE: value },
    });
  for (const platform of ["darwin", "linux", "win32"]) {
    for (const value of [undefined, "memory", "", "Keychain", "shared", "1"]) {
      assert.ok(pick(platform, value) instanceof MemorySessionStore, `${platform} ${value}`);
    }
  }
  assert.ok(pick("darwin", "keychain") instanceof KeychainSessionStore);
  assert.ok(pick("linux", "keychain") instanceof MemorySessionStore);
  assert.equal(pick("darwin", undefined).shared, false);
});

test("a leftover shared key is cleaned only where that is safe", () => {
  const pick = (platform, value) =>
    leftoverSharedStore({
      platform,
      env: value === undefined ? {} : { BW_BRIDGE_SESSION_STORE: value },
    });
  assert.ok(pick("darwin", undefined) instanceof KeychainSessionStore);
  // `memory` means hands off the keychain; `keychain` is covered by the main store.
  assert.equal(pick("darwin", "memory"), null);
  assert.equal(pick("darwin", "keychain"), null);
  assert.equal(pick("linux", undefined), null);
});
