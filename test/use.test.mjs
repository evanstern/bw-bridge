// The use tier: a command receives a secret, and the model does not.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Bridge, BridgeError } from "../server/bridge.mjs";
import { MemorySessionStore } from "../server/session.mjs";
import { registerTools } from "../server/tools.mjs";
import {
  COL_A,
  ID,
  SECRETS,
  ambientEnv,
  assertNoSecrets,
  fakePrompt,
  makeHome,
} from "./helpers.mjs";

const NODE = process.execPath;
const CWD = os.tmpdir();
const TOKEN = [{ name: "TOKEN", item: ID.note, field: "field:authkey" }];

const code = (expected) => (error) =>
  error instanceof BridgeError && error.code === expected;

async function setup(vault = { allowUse: true }, { unlock = true } = {}) {
  const home = await makeHome({ main: vault });
  const bridge = new Bridge({
    home: home.home,
    env: ambientEnv(),
    sessionStore: new MemorySessionStore(),
    prompt: fakePrompt(),
  });
  if (unlock) await bridge.unlock("main");
  return { home, bridge };
}

const js = (source) => [NODE, "-e", source];
const getCalls = async (home) =>
  (await home.calls("main")).filter((call) => call.args[0] === "get");

test("a vault refuses the use tier until a person enables it", async () => {
  const { home, bridge } = await setup({ allowUse: false });
  try {
    await assert.rejects(
      () => bridge.runWithSecrets("main", { command: js("1"), env: TOKEN, cwd: CWD }),
      code("use_not_allowed"),
    );
    assert.equal((await getCalls(home)).length, 0);
  } finally {
    await home.cleanup();
  }
});

test("the command receives the exact value and the result does not", async () => {
  const { home, bridge } = await setup();
  try {
    const result = await bridge.runWithSecrets("main", {
      command: js(
        'const c=require("crypto");process.stdout.write(c.createHash("sha256").update(process.env.TOKEN).digest("hex"))',
      ),
      env: TOKEN,
      cwd: CWD,
    });
    const expected = crypto.createHash("sha256").update(SECRETS.noteKey).digest("hex");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, expected);
    assert.equal(result.redactions, 0);
    assert.deepEqual(result.bound, TOKEN);
    assertNoSecrets(assert, JSON.stringify(result));
  } finally {
    await home.cleanup();
  }
});

test("the command does not inherit bridge or CLI state", async () => {
  const { home, bridge } = await setup();
  try {
    const result = await bridge.runWithSecrets("main", {
      command: js(
        'process.stdout.write(JSON.stringify(Object.keys(process.env).filter(k=>/^(BW_|BITWARDENCLI_)/.test(k))))',
      ),
      env: TOKEN,
      cwd: CWD,
    });
    assert.equal(result.stdout, "[]");
  } finally {
    await home.cleanup();
  }
});

test("a printed value is scrubbed from stdout and stderr, in several encodings", async () => {
  const { home, bridge } = await setup();
  try {
    const result = await bridge.runWithSecrets("main", {
      command: js(
        [
          "const v=process.env.TOKEN,b=Buffer.from(v);",
          'console.log("raw",v);',
          'console.log("b64",b.toString("base64"));',
          'console.log("hex",b.toString("hex"));',
          'console.log("rev",[...v].reverse().join(""));',
          'console.error("err",v);',
        ].join(""),
      ),
      env: TOKEN,
      cwd: CWD,
    });
    const everything = JSON.stringify(result);
    assertNoSecrets(assert, everything);
    assert.ok(!everything.includes(Buffer.from(SECRETS.noteKey).toString("base64")));
    assert.ok(!everything.includes(Buffer.from(SECRETS.noteKey).toString("hex")));
    assert.equal(result.redactions, 5);
    assert.match(result.stdout, /raw \[bw-bridge:TOKEN\]/);
    assert.match(result.stderr, /err \[bw-bridge:TOKEN\]/);
  } finally {
    await home.cleanup();
  }
});

test("output is scrubbed before it is cut to size", async () => {
  const { home, bridge } = await setup();
  try {
    const result = await bridge.runWithSecrets("main", {
      command: js(
        'const v=process.env.TOKEN;process.stdout.write("x".repeat(40000)+v+"y".repeat(31990))',
      ),
      env: TOKEN,
      cwd: CWD,
    });
    assert.equal(result.outputTruncated, true);
    assert.ok(result.stdout.length <= 32_000);
    assertNoSecrets(assert, result.stdout);
    // The value sat across the cut: no fragment of it may survive either.
    assert.ok(!result.stdout.includes(SECRETS.noteKey.slice(-12)));
  } finally {
    await home.cleanup();
  }
});

test("a value cut off by the capture limit leaves no fragment", async () => {
  const { home, bridge } = await setup();
  try {
    // The capture keeps the first 1 MiB. Put the value across that mark, in
    // each stream, so the capture ends in the first ten characters of it.
    const result = await bridge.runWithSecrets("main", {
      command: js(
        'const v=process.env.TOKEN,p="x".repeat(1024*1024-10);process.stdout.write(p+v+"tail");process.stderr.write(p+v+"tail")',
      ),
      env: TOKEN,
      cwd: CWD,
    });
    assert.equal(result.outputTruncated, true);
    for (const stream of [result.stdout, result.stderr]) {
      assert.ok(stream.length > 0);
      assert.ok(!stream.includes(SECRETS.noteKey.slice(0, 6)));
      assert.match(stream, /^x+$/);
    }
  } finally {
    await home.cleanup();
  }
});

test("a non-zero exit and a timeout are reported, not thrown", async () => {
  const { home, bridge } = await setup();
  try {
    const failed = await bridge.runWithSecrets("main", {
      command: js("process.exit(3)"),
      env: TOKEN,
      cwd: CWD,
    });
    assert.equal(failed.exitCode, 3);
    assert.equal(failed.timedOut, false);

    const slow = await bridge.runWithSecrets("main", {
      command: js("setTimeout(()=>{},30000)"),
      env: TOKEN,
      cwd: CWD,
      timeoutSeconds: 1,
    });
    assert.equal(slow.timedOut, true);
  } finally {
    await home.cleanup();
  }
});

test("a collection limit applies to the use tier, and the command never runs", async () => {
  const { home, bridge } = await setup({ allowUse: true, allowedCollections: [COL_A] });
  const marker = path.join(home.home, "ran");
  try {
    for (const item of [ID.other, ID.card, "66666666-6666-4666-8666-666666666666"]) {
      await assert.rejects(
        () =>
          bridge.runWithSecrets("main", {
            command: js(`require("fs").writeFileSync(${JSON.stringify(marker)},"x")`),
            env: [{ name: "TOKEN", item, field: "password" }],
            cwd: CWD,
          }),
        code("not_found"),
      );
    }
    await assert.rejects(() => fs.stat(marker));
  } finally {
    await home.cleanup();
  }
});

test("bad bindings, commands and directories are refused before anything runs", async () => {
  const { home, bridge } = await setup();
  const before = (await getCalls(home)).length;
  const run = (overrides) =>
    bridge.runWithSecrets("main", { command: js("1"), env: TOKEN, cwd: CWD, ...overrides });
  try {
    for (const name of ["PATH", "NODE_OPTIONS", "BW_SESSION", "LD_PRELOAD", "1X"]) {
      await assert.rejects(
        () => run({ env: [{ name, item: ID.note, field: "field:authkey" }] }),
        code("invalid_env_name"),
      );
    }
    await assert.rejects(() => run({ env: [...TOKEN, ...TOKEN] }), code("invalid_env_name"));
    await assert.rejects(() => run({ env: [] }), code("invalid_binding"));
    await assert.rejects(
      () => run({ env: [{ name: "X", item: ID.note, field: "totp" }] }),
      code("invalid_binding"),
    );
    await assert.rejects(
      () => run({ env: [{ name: "X", item: "--help", field: "password" }] }),
      code("invalid_id"),
    );
    await assert.rejects(() => run({ command: [] }), code("invalid_command"));
    await assert.rejects(() => run({ command: "printenv" }), code("invalid_command"));
    await assert.rejects(() => run({ cwd: "relative" }), code("invalid_cwd"));
    await assert.rejects(() => run({ cwd: "/nonexistent/dir" }), code("invalid_cwd"));
    assert.equal((await getCalls(home)).length, before);
  } finally {
    await home.cleanup();
  }
});

test("missing, empty and unstartable cases use fixed errors", async () => {
  const { home, bridge } = await setup();
  const run = (overrides) =>
    bridge.runWithSecrets("main", { command: js("1"), env: TOKEN, cwd: CWD, ...overrides });
  try {
    await assert.rejects(
      () => run({ env: [{ name: "X", item: ID.note, field: "field:nope" }] }),
      code("no_such_field"),
    );
    await assert.rejects(
      () => run({ env: [{ name: "X", item: ID.note, field: "password" }] }),
      code("no_such_field"),
    );
    await assert.rejects(
      () => run({ command: ["/nonexistent/program"] }),
      code("command_not_started"),
    );
  } finally {
    await home.cleanup();
  }
});

test("a locked vault refuses the use tier", async () => {
  const { home, bridge } = await setup({ allowUse: true }, { unlock: false });
  try {
    await assert.rejects(
      () => bridge.runWithSecrets("main", { command: js("1"), env: TOKEN, cwd: CWD }),
      code("locked"),
    );
  } finally {
    await home.cleanup();
  }
});

test("each use is recorded by name, never by value", async () => {
  const { home, bridge } = await setup();
  try {
    await bridge.runWithSecrets("main", { command: js("1"), env: TOKEN, cwd: CWD });
    const file = path.join(home.home, "audit.log");
    const raw = await fs.readFile(file, "utf8");
    assertNoSecrets(assert, raw);
    const [entry] = raw.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entry.tool, "run_with_secrets");
    assert.equal(entry.vault, "main");
    assert.deepEqual(entry.bound, TOKEN);
    assert.equal(entry.command[0], NODE);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  } finally {
    await home.cleanup();
  }
});

test("over MCP, the tool result is scrubbed and the refusal is a fixed string", async () => {
  const allowed = await setup();
  const denied = await setup({ allowUse: false });
  const connect = async (bridge) => {
    const server = new McpServer({ name: "bw-bridge", version: "test" });
    registerTools(server, bridge);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return client;
  };
  const args = {
    vault: "main",
    command: js('console.log("value is", process.env.TOKEN)'),
    env: TOKEN,
    cwd: CWD,
  };
  try {
    const ok = await (await connect(allowed.bridge)).callTool({
      name: "run_with_secrets",
      arguments: args,
    });
    assert.notEqual(ok.isError, true);
    assertNoSecrets(assert, JSON.stringify(ok));
    assert.match(JSON.parse(ok.content[0].text).stdout, /value is \[bw-bridge:TOKEN\]/);

    const refused = await (await connect(denied.bridge)).callTool({
      name: "run_with_secrets",
      arguments: args,
    });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /does not allow run_with_secrets/);
  } finally {
    await allowed.home.cleanup();
    await denied.home.cleanup();
  }
});
