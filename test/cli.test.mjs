// The person-facing CLI, against the fake `bw`.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FAKE_BW } from "./helpers.mjs";

const CLI = fileURLToPath(new URL("../bin/bw-bridge.mjs", import.meta.url));

async function tempHome() {
  await fs.chmod(FAKE_BW, 0o755);
  return fs.mkdtemp(path.join(os.tmpdir(), "bw-bridge-cli-"));
}

function run(home, args) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      {
        // A command that waits for typed input must fail the test, not hang it.
        timeout: 20_000,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          BW_BRIDGE_HOME: home,
          BW_BRIDGE_BW_PATH: FAKE_BW,
          // Keep the tests away from the real login keychain.
          BW_BRIDGE_SESSION_STORE: "memory",
          BW_CLIENTID: "user.ambient-client-id",
          BW_CLIENTSECRET: "ambient-client-secret",
          BW_SESSION: "ambient-session-from-other-tooling",
        },
      },
      (error, stdout, stderr) => {
        resolve({ code: error ? error.code : 0, stdout, stderr });
      },
    );
  });
}

const readJson = async (file) => JSON.parse(await fs.readFile(file, "utf8"));

test("add-vault registers the vault and points its own profile at the server", async () => {
  const home = await tempHome();
  try {
    const result = await run(home, ["add-vault", "work", "https://vault.example.test/"]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Next: bw-bridge login work/);

    const config = await readJson(path.join(home, "vaults.json"));
    assert.deepEqual(config.vaults.work, {
      serverUrl: "https://vault.example.test",
      allowedCollections: [],
      allowUse: false,
    });
    assert.match(result.stdout, /Use tier: off/);
    assert.equal(config.bwPath, FAKE_BW);

    const state = await readJson(path.join(home, "profiles", "work", "fake.json"));
    assert.equal(state.serverUrl, "https://vault.example.test");

    const list = await run(home, ["list"]);
    assert.match(list.stdout, /work\thttps:\/\/vault\.example\.test/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("add-vault rejects bad names, bad URLs and bad options", async () => {
  const home = await tempHome();
  try {
    for (const args of [
      ["add-vault", "../x", "https://vault.example.test"],
      ["add-vault", "work", "ftp://vault.example.test"],
      ["add-vault", "work", "https://vault.example.test", "--collection", "nope"],
      ["add-vault", "work"],
    ]) {
      assert.equal((await run(home, args)).code, 1, args.join(" "));
    }
    await assert.rejects(() => fs.stat(path.join(home, "vaults.json")));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("running add-vault again keeps an existing collection limit", async () => {
  const home = await tempHome();
  const colA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const colB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const url = "https://vault.example.test";
  const limit = async () =>
    (await readJson(path.join(home, "vaults.json"))).vaults.work.allowedCollections;
  try {
    const first = await run(home, ["add-vault", "work", url, "--collection", colA]);
    assert.match(first.stdout, /Limited to 1 collection/);
    assert.deepEqual(await limit(), [colA]);

    // The repair step the tools recommend: name and URL only.
    const again = await run(home, ["add-vault", "work", url]);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /Limited to 1 collection/);
    assert.deepEqual(await limit(), [colA]);

    await run(home, ["add-vault", "work", url, "--collection", colB]);
    assert.deepEqual(await limit(), [colB]);

    const both = await run(home, ["add-vault", "work", url, "--collection", colA, "--all-collections"]);
    assert.equal(both.code, 1);
    assert.deepEqual(await limit(), [colB]);

    const widened = await run(home, ["add-vault", "work", url, "--all-collections"]);
    assert.match(widened.stdout, /No collection limit/);
    assert.deepEqual(await limit(), []);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("the use tier turns on only by name, survives a repair run, and warns", async () => {
  const home = await tempHome();
  const colA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const url = "https://vault.example.test";
  const vault = async () => (await readJson(path.join(home, "vaults.json"))).vaults.work;
  try {
    await run(home, ["add-vault", "work", url]);
    assert.equal((await vault()).allowUse, false);

    const on = await run(home, ["add-vault", "work", url, "--allow-use"]);
    assert.equal((await vault()).allowUse, true);
    assert.match(on.stdout, /Use tier: ON/);
    assert.match(on.stdout, /WARNING: this vault has no collection limit/);

    // The repair step keeps it; it never turns on or off by accident.
    await run(home, ["add-vault", "work", url]);
    assert.equal((await vault()).allowUse, true);

    const narrowed = await run(home, ["add-vault", "work", url, "--collection", colA]);
    assert.equal((await vault()).allowUse, true);
    assert.match(narrowed.stdout, /Use tier: ON/);
    assert.doesNotMatch(narrowed.stdout, /WARNING/);

    const both = await run(home, ["add-vault", "work", url, "--allow-use", "--deny-use"]);
    assert.equal(both.code, 1);

    await run(home, ["add-vault", "work", url, "--deny-use"]);
    assert.equal((await vault()).allowUse, false);
    assert.deepEqual((await vault()).allowedCollections, [colA]);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("lock locks the CLI profile", async () => {
  const home = await tempHome();
  try {
    await run(home, ["add-vault", "work", "https://vault.example.test"]);
    await run(home, ["login", "work"]);
    const file = path.join(home, "profiles", "work", "fake.json");
    await fs.writeFile(file, JSON.stringify({ ...(await readJson(file)), session: "QUJDREVGR0hJSktMTU5PUA==" }));
    const result = await run(home, ["lock", "work"]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal((await readJson(file)).session, null);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("approve refuses when no person is at a terminal", async () => {
  const home = await tempHome();
  try {
    await run(home, ["add-vault", "work", "https://vault.example.test", "--allow-use"]);
    await fs.writeFile(
      path.join(home, "audit.log"),
      `${JSON.stringify({
        time: "2026-01-01T00:00:00.000Z",
        tool: "run_with_secrets",
        vault: "work",
        bound: [
          { name: "TOKEN", item: "77777777-7777-4777-8777-777777777777", field: "password" },
        ],
        command: [process.execPath, "-e", "1"],
        cwd: home,
      })}\n`,
    );
    // The test runner's child has pipes, not a terminal: exactly an agent's shell.
    const result = await run(home, ["approve", "work"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /needs a person at a terminal/);
    await assert.rejects(() => fs.stat(path.join(home, "approvals.json")));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("approvals lists what is saved and revoke removes it", async () => {
  const home = await tempHome();
  const { buildApproval, saveApproval } = await import("../server/approvals.mjs");
  try {
    assert.match((await run(home, ["approvals"])).stdout, /No saved approvals/);

    const script = path.join(home, "deploy.sh");
    await fs.writeFile(script, "#!/bin/sh\n", { mode: 0o755 });
    const built = await buildApproval({
      command: [script, "--fast"],
      env: [{ name: "TOKEN", item: "77777777-7777-4777-8777-777777777777", field: "password" }],
      cwd: home,
    });
    await saveApproval(home, "work", "deploy", built.record);

    const listed = await run(home, ["approvals"]);
    assert.equal(listed.code, 0, listed.stderr);
    assert.match(listed.stdout, /work \/ deploy/);
    assert.match(listed.stdout, /1: "--fast"/);
    assert.match(listed.stdout, /Pinned files: unchanged/);
    assert.match((await run(home, ["approvals", "other"])).stdout, /No saved approvals/);

    await fs.appendFile(script, "echo changed\n");
    assert.match((await run(home, ["approvals", "work"])).stdout, /CHANGED/);

    assert.equal((await run(home, ["revoke", "work", "nope"])).code, 1);
    assert.equal((await run(home, ["revoke", "work", "Bad Name"])).code, 1);
    const revoked = await run(home, ["revoke", "work", "deploy"]);
    assert.equal(revoked.code, 0, revoked.stderr);
    assert.match((await run(home, ["approvals"])).stdout, /No saved approvals/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("add-vault will not move a logged-in profile to another server", async () => {
  const home = await tempHome();
  try {
    await run(home, ["add-vault", "work", "https://vault.example.test"]);
    await run(home, ["login", "work"]);
    const moved = await run(home, ["add-vault", "work", "https://vault.attacker.test"]);
    assert.equal(moved.code, 1);
    assert.match(moved.stderr, /logout work/);
    const config = await readJson(path.join(home, "vaults.json"));
    assert.equal(config.vaults.work.serverUrl, "https://vault.example.test");
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("login leaves the vault logged in and locked, without ambient API keys", async () => {
  const home = await tempHome();
  try {
    await run(home, ["add-vault", "work", "https://vault.example.test"]);
    const result = await run(home, ["login", "work"]);
    assert.equal(result.code, 0, result.stderr);

    const dir = path.join(home, "profiles", "work");
    const state = await readJson(path.join(dir, "fake.json"));
    assert.equal(state.loggedIn, true);
    assert.equal(state.session, null);

    const calls = (await fs.readFile(path.join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    for (const call of calls) {
      assert.ok(!call.envNames.includes("BW_CLIENTID"));
      assert.ok(!call.envNames.includes("BW_CLIENTSECRET"));
      assert.ok(!call.envNames.includes("BW_SESSION"));
    }

    const status = await run(home, ["status", "work"]);
    assert.match(status.stdout, /work: locked at https:\/\/vault\.example\.test/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("login refuses a profile that points at a different server", async () => {
  const home = await tempHome();
  try {
    await run(home, ["add-vault", "work", "https://vault.example.test"]);
    const file = path.join(home, "profiles", "work", "fake.json");
    const state = await readJson(file);
    await fs.writeFile(file, JSON.stringify({ ...state, serverUrl: "https://vault.attacker.test" }));
    const result = await run(home, ["login", "work"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Refusing to continue/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
