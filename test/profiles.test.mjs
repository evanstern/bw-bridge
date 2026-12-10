import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  VAULT_NAME,
  configPath,
  homeDir,
  loadConfig,
  normalizeServerUrl,
  profileDir,
  saveConfig,
} from "../server/profiles.mjs";

test("vault names cannot escape the profiles directory", () => {
  for (const good of ["home", "work-2", "a"]) assert.ok(VAULT_NAME.test(good));
  for (const bad of ["", "../x", "a/b", "A", "-a", "a b", "a".repeat(33), "a."]) {
    assert.ok(!VAULT_NAME.test(bad), bad);
    assert.throws(() => profileDir("/home", bad));
  }
  assert.equal(profileDir("/home", "work"), "/home/profiles/work");
});

test("homeDir honours BW_BRIDGE_HOME, then XDG_CONFIG_HOME", () => {
  assert.equal(homeDir({ BW_BRIDGE_HOME: "/x/y" }), "/x/y");
  assert.equal(homeDir({ XDG_CONFIG_HOME: "/cfg" }), "/cfg/bw-bridge");
});

test("normalizeServerUrl ignores a trailing slash and host case", () => {
  assert.equal(
    normalizeServerUrl("https://Vault.Example.test/"),
    "https://vault.example.test",
  );
  assert.equal(
    normalizeServerUrl("https://vault.example.test/base/"),
    "https://vault.example.test/base",
  );
  assert.equal(normalizeServerUrl(null), null);
  assert.equal(normalizeServerUrl("nope"), null);
});

test("config round-trips and is written owner-only", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "bw-bridge-cfg-"));
  try {
    assert.deepEqual((await loadConfig(home)).vaults, {});
    await saveConfig(home, {
      vaults: { main: { serverUrl: "https://vault.example.test" } },
    });
    const config = await loadConfig(home);
    assert.deepEqual(config.vaults.main, {
      serverUrl: "https://vault.example.test",
      allowedCollections: [],
      allowUse: false,
    });
    const mode = (await fs.stat(configPath(home))).mode & 0o777;
    assert.equal(mode, 0o600);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("config rejects bad names, bad URLs and unknown keys", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "bw-bridge-cfg-"));
  const bad = [
    { vaults: { "../x": { serverUrl: "https://vault.example.test" } } },
    { vaults: { main: { serverUrl: "ftp://vault.example.test" } } },
    { vaults: { main: { serverUrl: "https://user:pw@vault.example.test" } } },
    { vaults: { main: { serverUrl: "https://vault.example.test/?a=b" } } },
    { vaults: { main: { serverUrl: "https://vault.example.test", masterPassword: "x" } } },
    { vaults: { main: { serverUrl: "https://vault.example.test", allowedCollections: ["x"] } } },
  ];
  try {
    for (const config of bad) {
      await assert.rejects(() => saveConfig(home, config));
    }
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
