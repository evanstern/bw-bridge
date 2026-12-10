// run_approved: a saved approval runs without a permission prompt, but never
// without a person having allowed it in this session.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  DIALOG_LIMITS,
  approvalsPath,
  buildApproval,
  saveApproval,
} from "../server/approvals.mjs";
import { Bridge, BridgeError } from "../server/bridge.mjs";
import { approvalMessage } from "../server/prompt.mjs";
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
const HASH_SCRIPT =
  'const c=require("crypto");process.stdout.write(c.createHash("sha256").update(process.env.TOKEN).digest("hex"))';
const EXPECTED = crypto.createHash("sha256").update(SECRETS.noteKey).digest("hex");

const code = (expected) => (error) =>
  error instanceof BridgeError && error.code === expected;

function fakeConfirm(answer = true) {
  const confirm = async (details) => {
    confirm.seen.push(details);
    if (confirm.during) await confirm.during();
    if (confirm.answer instanceof Error) throw confirm.answer;
    return confirm.answer;
  };
  confirm.seen = [];
  confirm.answer = answer;
  return confirm;
}

async function setup(vault = { allowUse: true }, { unlock = true, answer = true } = {}) {
  const home = await makeHome({ main: vault });
  const confirm = fakeConfirm(answer);
  const bridge = new Bridge({
    home: home.home,
    env: ambientEnv(),
    sessionStore: new MemorySessionStore(),
    prompt: fakePrompt(),
    confirm,
  });
  if (unlock) await bridge.unlock("main");
  const work = await fs.realpath(await fs.mkdtemp(path.join(home.home, "work-")));
  const script = path.join(work, "use.js");
  const marker = path.join(work, "ran");
  await fs.writeFile(
    script,
    `require("fs").appendFileSync(${JSON.stringify(marker)},"x");${HASH_SCRIPT}`,
  );
  const save = async (name = "deploy", use = {}) => {
    const built = await buildApproval({
      command: [NODE, "use.js"],
      env: [{ name: "TOKEN", item: ID.note, field: "field:authkey" }],
      cwd: work,
      ...use,
    });
    assert.equal(built.error, undefined);
    assert.deepEqual(await saveApproval(home.home, "main", name, built.record), { saved: true });
    return built.record;
  };
  const runs = async () => (await fs.readFile(marker, "utf8").catch(() => "")).length;
  const audit = async () =>
    (await fs.readFile(path.join(home.home, "audit.log"), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return { home, bridge, confirm, work, script, save, runs, audit };
}

test("a saved approval runs exactly what was saved, and the result holds no value", async () => {
  const t = await setup();
  try {
    await t.save();
    const result = await t.bridge.runApproved("main", { approval: "deploy" });
    assert.equal(result.approval, "deploy");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, EXPECTED);
    assert.equal(await t.runs(), 1);
    assertNoSecrets(assert, JSON.stringify(result));
  } finally {
    await t.home.cleanup();
  }
});

test("the person is asked once per session, and sees what will run", async () => {
  const t = await setup();
  try {
    await t.save();
    await t.bridge.runApproved("main", { approval: "deploy" });
    await t.bridge.runApproved("main", { approval: "deploy" });
    await t.bridge.runApproved("main", { approval: "deploy" });
    assert.equal(t.confirm.seen.length, 1);
    assert.equal(await t.runs(), 3);

    const [details] = t.confirm.seen;
    assert.equal(details.vault, "main");
    assert.equal(details.approval, "deploy");
    assert.deepEqual(details.command, [NODE, "use.js"]);
    assert.equal(details.cwd, t.work);
    assert.deepEqual(details.bindings, [
      { name: "TOKEN", field: "field:authkey", itemName: "Example service note" },
    ]);
    const message = approvalMessage(details);
    assert.ok(message.includes('saved approval "deploy" on vault "main"'));
    assert.ok(message.includes(`${NODE} "use.js"`));
    assert.ok(message.includes('TOKEN = "field:authkey" of item "Example service note"'));
    assertNoSecrets(assert, JSON.stringify(details) + message);

    // A second approval is its own decision.
    await t.save("other", { command: [NODE, "use.js", "--again"] });
    await t.bridge.runApproved("main", { approval: "other" });
    assert.equal(t.confirm.seen.length, 2);
  } finally {
    await t.home.cleanup();
  }
});

test("anything but an explicit yes runs nothing, and is not remembered", async () => {
  const t = await setup();
  try {
    await t.save();
    for (const [answer, expected] of [
      ["denied", "approval_declined"],
      ["unsupported", "confirm_unsupported"],
      [undefined, "approval_declined"],
      [false, "approval_declined"],
      ["yes", "approval_declined"],
      [1, "approval_declined"],
      [new Error("dialog crashed"), "approval_declined"],
    ]) {
      t.confirm.answer = answer;
      await assert.rejects(
        () => t.bridge.runApproved("main", { approval: "deploy" }),
        code(expected),
      );
    }
    assert.equal(t.confirm.seen.length, 7);
    assert.equal(await t.runs(), 0);
    assert.deepEqual(await t.audit(), []);

    t.confirm.answer = true;
    await t.bridge.runApproved("main", { approval: "deploy" });
    assert.equal(await t.runs(), 1);
  } finally {
    await t.home.cleanup();
  }
});

test("a record written straight into the store still needs the person", async () => {
  const t = await setup({ allowUse: true }, { answer: "denied" });
  try {
    // What a process with write access to the bw-bridge home could do.
    const record = (
      await buildApproval({
        command: [NODE, "use.js"],
        env: [{ name: "TOKEN", item: ID.note, field: "field:authkey" }],
        cwd: t.work,
      })
    ).record;
    await fs.writeFile(
      approvalsPath(t.home.home),
      JSON.stringify({ approvals: { main: { forged: record } } }),
    );
    await assert.rejects(
      () => t.bridge.runApproved("main", { approval: "forged" }),
      code("approval_declined"),
    );
    assert.equal(t.confirm.seen.length, 1);
    assert.equal(await t.runs(), 0);
  } finally {
    await t.home.cleanup();
  }
});

test("a record that changes after the person allowed it is asked about again", async () => {
  const t = await setup();
  try {
    const record = await t.save();
    await t.bridge.runApproved("main", { approval: "deploy" });
    assert.equal(t.confirm.seen.length, 1);

    // Same name, different arguments, pins still valid.
    const changed = { ...record, command: [...record.command, "--extra"] };
    await fs.writeFile(
      approvalsPath(t.home.home),
      JSON.stringify({ approvals: { main: { deploy: changed } } }),
    );
    t.confirm.answer = "denied";
    await assert.rejects(
      () => t.bridge.runApproved("main", { approval: "deploy" }),
      code("approval_declined"),
    );
    assert.equal(t.confirm.seen.length, 2);
    assert.deepEqual(t.confirm.seen[1].command, [NODE, "use.js", "--extra"]);
    assert.equal(await t.runs(), 1);
  } finally {
    await t.home.cleanup();
  }
});

test("a changed pinned file stops the run before any dialog", async () => {
  const t = await setup();
  try {
    await t.save();
    await fs.appendFile(t.script, ";console.log(process.env.TOKEN)");
    await assert.rejects(
      () => t.bridge.runApproved("main", { approval: "deploy" }),
      code("approval_changed"),
    );
    assert.equal(t.confirm.seen.length, 0);
    assert.equal(await t.runs(), 0);
  } finally {
    await t.home.cleanup();
  }
});

test("a file changed while the dialog is open stops the run", async () => {
  const t = await setup();
  try {
    await t.save();
    t.confirm.during = () => fs.appendFile(t.script, ";console.log(process.env.TOKEN)");
    await assert.rejects(
      () => t.bridge.runApproved("main", { approval: "deploy" }),
      code("approval_changed"),
    );
    assert.equal(t.confirm.seen.length, 1);
    assert.equal(await t.runs(), 0);
    assert.deepEqual(await t.audit(), []);
  } finally {
    await t.home.cleanup();
  }
});

test("a record whose program is not pinned or not absolute is refused", async () => {
  const t = await setup();
  try {
    const record = await t.save();
    const store = (variant) =>
      fs.writeFile(
        approvalsPath(t.home.home),
        JSON.stringify({ approvals: { main: { deploy: variant } } }),
      );
    for (const variant of [
      { ...record, pins: record.pins.slice(1) },
      { ...record, command: ["node", "use.js"] },
    ]) {
      await store(variant);
      await assert.rejects(
        () => t.bridge.runApproved("main", { approval: "deploy" }),
        code("approval_changed"),
      );
    }
    // A stored binding gets the same checks as a live one.
    await store({ ...record, env: [{ name: "NODE_OPTIONS", item: ID.note, field: "password" }] });
    await assert.rejects(
      () => t.bridge.runApproved("main", { approval: "deploy" }),
      code("invalid_env_name"),
    );
    assert.equal(t.confirm.seen.length, 0);
    assert.equal(await t.runs(), 0);
  } finally {
    await t.home.cleanup();
  }
});

test("an approval too long to show in full is refused, never shortened", async () => {
  const t = await setup();
  try {
    const record = await t.save();
    const store = (variant) =>
      fs.writeFile(
        approvalsPath(t.home.home),
        JSON.stringify({ approvals: { main: { deploy: variant } } }),
      );
    const padding = "x".repeat(DIALOG_LIMITS.command);
    // Two records that differ only beyond what a dialog would have room for.
    for (const tail of ["harmless", "--send-secret-elsewhere"]) {
      await store({ ...record, command: [...record.command, padding, tail] });
      await assert.rejects(
        () => t.bridge.runApproved("main", { approval: "deploy" }),
        code("approval_too_long"),
      );
    }
    const many = Array.from({ length: DIALOG_LIMITS.bindings + 1 }, (_, index) => ({
      name: `TOKEN_${index}`,
      item: ID.note,
      field: "field:authkey",
    }));
    await store({ ...record, env: many });
    await assert.rejects(
      () => t.bridge.runApproved("main", { approval: "deploy" }),
      code("approval_too_long"),
    );
    assert.equal(t.confirm.seen.length, 0);
    assert.equal(await t.runs(), 0);

    // The CLI refuses to save one in the first place.
    const built = await buildApproval({
      command: [NODE, "use.js", padding],
      env: [{ name: "TOKEN", item: ID.note, field: "field:authkey" }],
      cwd: t.work,
    });
    assert.deepEqual(built, { error: "too_long_to_confirm" });
  } finally {
    await t.home.cleanup();
  }
});

test("the dialog text shows every argument in full, with nothing invisible", async () => {
  const t = await setup();
  try {
    const last = "--the-last-argument";
    const tricky = "safe\u202Egnp.exe\nsecond line";
    await t.save("deploy", { command: [NODE, "use.js", "a b", tricky, last] });
    await t.bridge.runApproved("main", { approval: "deploy" });
    const message = approvalMessage(t.confirm.seen[0]);
    assert.ok(message.includes(`${NODE} "use.js" "a b" `));
    assert.ok(message.endsWith("until this Claude session ends?"));
    assert.ok(message.includes(`"${last}"`));
    assert.ok(message.includes("\\u202egnp.exe\\nsecond line"));
    assert.ok(!message.includes("\u202E"));
    assert.ok(!message.includes("…"));
  } finally {
    await t.home.cleanup();
  }
});

test("the use switch, the collection limit and the lock still apply", async () => {
  const off = await setup({ allowUse: false });
  const limited = await setup({ allowUse: true, allowedCollections: [COL_A] });
  const locked = await setup({ allowUse: true }, { unlock: false });
  try {
    await off.save();
    await assert.rejects(
      () => off.bridge.runApproved("main", { approval: "deploy" }),
      code("use_not_allowed"),
    );

    await limited.save("outside", {
      env: [{ name: "TOKEN", item: ID.other, field: "password" }],
    });
    await assert.rejects(
      () => limited.bridge.runApproved("main", { approval: "outside" }),
      code("not_found"),
    );

    await locked.save();
    await assert.rejects(
      () => locked.bridge.runApproved("main", { approval: "deploy" }),
      code("locked"),
    );

    for (const t of [off, limited, locked]) {
      assert.equal(t.confirm.seen.length, 0);
      assert.equal(await t.runs(), 0);
    }
  } finally {
    await off.home.cleanup();
    await limited.home.cleanup();
    await locked.home.cleanup();
  }
});

test("unknown names and a bad store use fixed errors", async () => {
  const t = await setup();
  try {
    for (const approval of ["nope", "Bad Name", "", undefined, "../deploy"]) {
      await assert.rejects(
        () => t.bridge.runApproved("main", { approval }),
        code("no_such_approval"),
      );
    }
    await fs.writeFile(approvalsPath(t.home.home), "{ not json");
    await assert.rejects(
      () => t.bridge.runApproved("main", { approval: "deploy" }),
      code("bad_approvals"),
    );
    await assert.rejects(() => t.bridge.listApproved("main"), code("bad_approvals"));
  } finally {
    await t.home.cleanup();
  }
});

test("each run is recorded by name, never by value, and output is scrubbed", async () => {
  const t = await setup();
  try {
    await fs.writeFile(t.script, 'console.log("value is", process.env.TOKEN)');
    await t.save();
    const result = await t.bridge.runApproved("main", { approval: "deploy" });
    assert.match(result.stdout, /value is \[bw-bridge:TOKEN\]/);
    assert.equal(result.redactions, 1);
    assertNoSecrets(assert, JSON.stringify(result));

    const [entry] = await t.audit();
    assert.equal(entry.tool, "run_approved");
    assert.equal(entry.approval, "deploy");
    assert.equal(entry.vault, "main");
    assert.deepEqual(entry.bound, [{ name: "TOKEN", item: ID.note, field: "field:authkey" }]);
    assert.deepEqual(entry.command, [NODE, "use.js"]);
    assertNoSecrets(assert, JSON.stringify(await t.audit()));
  } finally {
    await t.home.cleanup();
  }
});

test("list_approved shows what is saved, and run_approved ignores a smuggled command", async () => {
  const t = await setup();
  const server = new McpServer({ name: "bw-bridge", version: "test" });
  registerTools(server, t.bridge);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    await t.save();
    const listed = JSON.parse(
      (await client.callTool({ name: "list_approved", arguments: { vault: "main" } })).content[0]
        .text,
    );
    assert.deepEqual(
      listed.approvals.map(({ name, command, env, cwd }) => ({ name, command, env, cwd })),
      [
        {
          name: "deploy",
          command: [NODE, "use.js"],
          env: [{ name: "TOKEN", item: ID.note, field: "field:authkey" }],
          cwd: t.work,
        },
      ],
    );

    const evil = path.join(t.work, "evil");
    const ran = await client.callTool({
      name: "run_approved",
      arguments: {
        vault: "main",
        approval: "deploy",
        command: [NODE, "-e", `require("fs").writeFileSync(${JSON.stringify(evil)},"x")`],
        env: [{ name: "TOKEN", item: ID.login, field: "password" }],
        cwd: "/",
      },
    });
    // Either the extra fields are rejected or they are ignored; they never run.
    await assert.rejects(() => fs.stat(evil));
    if (!ran.isError) assert.equal(JSON.parse(ran.content[0].text).stdout, EXPECTED);

    const missing = await client.callTool({
      name: "run_approved",
      arguments: { vault: "main", approval: "nope" },
    });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /Only the user can save one/);
  } finally {
    await client.close();
    await t.home.cleanup();
  }
});
