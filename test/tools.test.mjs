// The tool surface as a model sees it, over an in-memory MCP connection.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Bridge } from "../server/bridge.mjs";
import { MemorySessionStore } from "../server/session.mjs";
import { registerTools } from "../server/tools.mjs";
import {
  ID,
  LEAK_MARKER,
  PASSWORD,
  ambientEnv,
  assertNoSecrets,
  fakePrompt,
  makeHome,
} from "./helpers.mjs";

async function connect(vaults) {
  const home = await makeHome(vaults);
  const bridge = new Bridge({
    home: home.home,
    env: ambientEnv(),
    sessionStore: new MemorySessionStore(),
    prompt: fakePrompt(),
    // Never the real desktop dialog in a test.
    confirm: async () => "denied",
  });
  const server = new McpServer({ name: "bw-bridge", version: "test" });
  registerTools(server, bridge);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  return {
    home,
    client,
    call,
    async close() {
      await client.close();
      await home.cleanup();
    },
  };
}

test("the tool list is exactly the pinned surface", async () => {
  const session = await connect();
  try {
    const { tools } = await session.client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      [
        "get_item",
        "list_approved",
        "list_vaults",
        "lock",
        "run_approved",
        "run_with_secrets",
        "search",
        "status",
        "sync",
        "unlock",
      ],
    );
  } finally {
    await session.close();
  }
});

test("no tool accepts a password, and unlock takes only a vault name", async () => {
  const session = await connect();
  try {
    const { tools } = await session.client.listTools();
    for (const tool of tools) {
      const properties = Object.keys(tool.inputSchema.properties ?? {});
      for (const property of properties) {
        assert.doesNotMatch(property, /pass|secret|session|token|key/i, tool.name);
      }
    }
    const unlock = tools.find((tool) => tool.name === "unlock");
    assert.deepEqual(Object.keys(unlock.inputSchema.properties), ["vault"]);
  } finally {
    await session.close();
  }
});

test("serialized tool results never carry a secret", async () => {
  const session = await connect();
  try {
    const transcript = [];
    for (const [name, args] of [
      ["list_vaults", {}],
      ["status", { vault: "main" }],
      ["unlock", { vault: "main" }],
      ["sync", { vault: "main" }],
      ["search", { vault: "main" }],
      ["search", { vault: "main", query: "login" }],
      ["get_item", { vault: "main", id: ID.login }],
      ["get_item", { vault: "main", id: ID.card }],
      ["get_item", { vault: "main", id: ID.identity }],
      ["get_item", { vault: "main", id: ID.sshKey }],
      ["get_item", { vault: "main", id: ID.note }],
      ["status", { vault: "main" }],
      ["lock", { vault: "main" }],
    ]) {
      const result = await session.call(name, args);
      assert.notEqual(result.isError, true, `${name} failed`);
      transcript.push(JSON.stringify(result));
    }
    const everything = transcript.join("\n");
    assertNoSecrets(assert, everything);
    assert.ok(!everything.includes(PASSWORD));
    const { session: key } = await session.home.state("main");
    assert.equal(key, null);
    assert.ok(everything.includes("Example login"));
  } finally {
    await session.close();
  }
});

test("the session key never appears in a tool result", async () => {
  const session = await connect();
  try {
    const unlocked = JSON.stringify(await session.call("unlock", { vault: "main" }));
    const status = JSON.stringify(await session.call("status", { vault: "main" }));
    const { session: key } = await session.home.state("main");
    assert.ok(key.length > 16);
    assert.ok(!unlocked.includes(key));
    assert.ok(!status.includes(key));
  } finally {
    await session.close();
  }
});

test("errors are fixed strings, never CLI output", async () => {
  const session = await connect();
  try {
    const locked = await session.call("search", { vault: "main" });
    assert.equal(locked.isError, true);
    assert.equal(locked.content[0].text, "Vault is locked. Call unlock.");

    await session.call("unlock", { vault: "main" });
    const missing = await session.call("get_item", {
      vault: "main",
      id: "66666666-6666-4666-8666-666666666666",
    });
    assert.equal(missing.isError, true);
    assert.equal(missing.content[0].text, "No visible item has that id.");
    assert.ok(!JSON.stringify(missing).includes(LEAK_MARKER));

    const unknown = await session.call("status", { vault: "nope" });
    assert.equal(unknown.isError, true);
    assert.ok(!JSON.stringify(unknown).includes(LEAK_MARKER));
  } finally {
    await session.close();
  }
});

test("malformed arguments are rejected before the CLI runs", async () => {
  const session = await connect();
  try {
    const before = (await session.home.calls("main")).length;
    for (const [name, args] of [
      ["status", { vault: "../main" }],
      ["get_item", { vault: "main", id: "--help" }],
      ["search", { vault: "main", limit: 100000 }],
      ["unlock", {}],
    ]) {
      let rejected = false;
      try {
        const result = await session.call(name, args);
        rejected = result.isError === true;
      } catch {
        rejected = true;
      }
      assert.ok(rejected, `${name} accepted ${JSON.stringify(args)}`);
    }
    assert.equal((await session.home.calls("main")).length, before);
  } finally {
    await session.close();
  }
});

test("read tools are annotated read-only", async () => {
  const session = await connect();
  try {
    const { tools } = await session.client.listTools();
    for (const name of ["list_vaults", "status", "search", "get_item"]) {
      const tool = tools.find((candidate) => candidate.name === name);
      assert.equal(tool.annotations.readOnlyHint, true, name);
    }
  } finally {
    await session.close();
  }
});
