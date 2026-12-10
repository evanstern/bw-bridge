#!/usr/bin/env node
// bw-bridge MCP server: local stdio only. It never listens on a socket.

import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Bridge } from "./bridge.mjs";
import { homeDir } from "./profiles.mjs";
import { createSessionStore, leftoverSharedStore } from "./session.mjs";
import { registerTools } from "./tools.mjs";

const manifest = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);

const bridge = new Bridge({
  home: homeDir(process.env),
  env: process.env,
  sessionStore: createSessionStore({ env: process.env }),
  leftoverStore: leftoverSharedStore({ env: process.env }),
});

const server = new McpServer({ name: "bw-bridge", version: manifest.version });
registerTools(server, bridge);
await server.connect(new StdioServerTransport());
