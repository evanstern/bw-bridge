// The real server process over stdio, against the fake CLI.
//
// This test never calls `unlock`: in the real process that opens the native
// password dialog. Unlock behaviour is covered in bridge.test.mjs and
// tools.test.mjs with an injected prompt.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { makeHome } from "./helpers.mjs";

const SERVER_ENTRY = fileURLToPath(new URL("../server/index.mjs", import.meta.url));

test("the server starts over stdio and serves a locked vault", async () => {
  const home = await makeHome({ personal: {}, work: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      BW_BRIDGE_HOME: home.home,
      BW_BRIDGE_SESSION_STORE: "memory",
      BW_SESSION: "ambient-session-from-other-tooling",
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "e2e", version: "0" });
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion().name, "bw-bridge");

    const { tools } = await client.listTools();
    assert.equal(tools.length, 10);

    const listed = await client.callTool({ name: "list_vaults", arguments: {} });
    assert.deepEqual(
      JSON.parse(listed.content[0].text).vaults.map((vault) => vault.name),
      ["personal", "work"],
    );

    const status = await client.callTool({
      name: "status",
      arguments: { vault: "work" },
    });
    assert.equal(JSON.parse(status.content[0].text).status, "locked");

    const search = await client.callTool({
      name: "search",
      arguments: { vault: "work", query: "example" },
    });
    assert.equal(search.isError, true);
    assert.equal(search.content[0].text, "Vault is locked. Call unlock.");
  } finally {
    await client.close();
    await home.cleanup();
  }
});
