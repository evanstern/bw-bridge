// The saved-approval store and the person-run approve flow.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  approvalDigest,
  approvalsPath,
  approveFlow,
  buildApproval,
  describeApproval,
  loadApprovals,
  pinFiles,
  recentUses,
  resolveProgram,
  revokeApproval,
  runsOtherCode,
  saveApproval,
  verifyPins,
} from "../server/approvals.mjs";

const ITEM = "77777777-7777-4777-8777-777777777777";
const NODE = process.execPath;

async function temp() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "bw-bridge-appr-")));
  return { dir, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

function auditLine(overrides = {}) {
  return JSON.stringify({
    time: "2026-01-01T00:00:00.000Z",
    tool: "run_with_secrets",
    vault: "main",
    bound: [{ name: "TOKEN", item: ITEM, field: "field:authkey" }],
    command: ["node", "deploy.js", "--fast"],
    cwd: "/tmp",
    ...overrides,
  });
}

function scripted(answers) {
  const output = [];
  const asked = [];
  return {
    output,
    asked,
    text: () => output.join(""),
    ask: async (question) => {
      asked.push(question);
      return answers.shift() ?? "";
    },
    write: (text) => output.push(text),
  };
}

test("a bare program name is found on PATH; a path resolves against the directory", async () => {
  const { dir, cleanup } = await temp();
  try {
    const bin = path.join(dir, "bin");
    await fs.mkdir(bin);
    await fs.writeFile(path.join(bin, "tool"), "#!/bin/sh\n", { mode: 0o755 });
    await fs.writeFile(path.join(bin, "notexec"), "x", { mode: 0o644 });
    await fs.writeFile(path.join(dir, "local.sh"), "#!/bin/sh\n", { mode: 0o755 });

    assert.equal(await resolveProgram("tool", dir, `/nonexistent:${bin}`), path.join(bin, "tool"));
    assert.equal(await resolveProgram("notexec", dir, bin), null);
    assert.equal(await resolveProgram("missing", dir, bin), null);
    assert.equal(await resolveProgram("./local.sh", dir, ""), path.join(dir, "local.sh"));
    assert.equal(await resolveProgram("tool", dir, "relative/dir"), null);
    assert.equal(await resolveProgram("", dir, bin), null);
  } finally {
    await cleanup();
  }
});

test("pins cover the program and file arguments, and notice any change", async () => {
  const { dir, cleanup } = await temp();
  try {
    const script = path.join(dir, "deploy.js");
    await fs.writeFile(script, "console.log(1)");
    const pins = await pinFiles([NODE, "deploy.js", "--flag", "not-a-file", dir], dir);
    assert.deepEqual(
      pins.map((pin) => pin.path),
      [NODE, script],
    );
    assert.equal(await verifyPins(pins), true);

    await fs.writeFile(script, "console.log(2)");
    assert.equal(await verifyPins(pins), false);
    await fs.writeFile(script, "console.log(1)");
    assert.equal(await verifyPins(pins), true);
    await fs.rm(script);
    assert.equal(await verifyPins(pins), false);
  } finally {
    await cleanup();
  }
});

test("the digest covers every part of what an approval permits", () => {
  const record = {
    createdAt: "t",
    command: ["/bin/a", "x"],
    env: [{ name: "TOKEN", item: ITEM, field: "password" }],
    cwd: "/tmp",
    pins: [{ path: "/bin/a", sha256: "0".repeat(64) }],
  };
  const base = approvalDigest("main", "deploy", record);
  const variants = [
    approvalDigest("other", "deploy", record),
    approvalDigest("main", "deploy2", record),
    approvalDigest("main", "deploy", { ...record, command: ["/bin/a", "y"] }),
    approvalDigest("main", "deploy", { ...record, cwd: "/var" }),
    approvalDigest("main", "deploy", {
      ...record,
      env: [{ name: "TOKEN", item: ITEM, field: "notes" }],
    }),
    approvalDigest("main", "deploy", {
      ...record,
      pins: [{ path: "/bin/a", sha256: "1".repeat(64) }],
    }),
  ];
  for (const variant of variants) assert.notEqual(variant, base);
  assert.equal(new Set(variants).size, variants.length);
  assert.equal(approvalDigest("main", "deploy", { ...record, createdAt: "later" }), base);
});

test("the store round-trips, is private, and never replaces an approval", async () => {
  const { dir, cleanup } = await temp();
  try {
    assert.deepEqual(await loadApprovals(dir), { approvals: {} });
    const built = await buildApproval(
      { command: [NODE, "-e", "1"], env: [{ name: "TOKEN", item: ITEM, field: "password" }], cwd: dir },
      { pathVariable: "" },
    );
    assert.deepEqual(await saveApproval(dir, "main", "deploy", built.record), { saved: true });
    assert.equal((await fs.stat(approvalsPath(dir))).mode & 0o777, 0o600);
    assert.deepEqual((await loadApprovals(dir)).approvals.main.deploy, built.record);

    assert.deepEqual(await saveApproval(dir, "main", "deploy", built.record), { error: "exists" });
    assert.deepEqual(await saveApproval(dir, "main", "Bad Name", built.record), {
      error: "invalid_name",
    });

    assert.equal(await revokeApproval(dir, "main", "nope"), false);
    assert.equal(await revokeApproval(dir, "main", "deploy"), true);
    assert.deepEqual(await loadApprovals(dir), { approvals: {} });
  } finally {
    await cleanup();
  }
});

test("a store with unknown keys or bad values is rejected whole", async () => {
  const { dir, cleanup } = await temp();
  const good = {
    createdAt: "t",
    command: ["/bin/a"],
    env: [{ name: "TOKEN", item: ITEM, field: "password" }],
    cwd: "/tmp",
    pins: [{ path: "/bin/a", sha256: "0".repeat(64) }],
  };
  const write = (record) =>
    fs.writeFile(approvalsPath(dir), JSON.stringify({ approvals: { main: { deploy: record } } }));
  try {
    await write(good);
    await loadApprovals(dir);
    for (const bad of [
      { ...good, skipConfirmation: true },
      { ...good, pins: [] },
      { ...good, pins: [{ path: "/bin/a", sha256: "short" }] },
      { ...good, command: [] },
      { ...good, env: [{ name: "TOKEN", item: "not-a-uuid", field: "password" }] },
      { ...good, env: [{ name: "TOKEN", item: ITEM, field: "totp" }] },
    ]) {
      await write(bad);
      await assert.rejects(() => loadApprovals(dir));
    }
    await fs.writeFile(approvalsPath(dir), "not json");
    await assert.rejects(() => loadApprovals(dir));
  } finally {
    await cleanup();
  }
});

test("recent uses are distinct, newest first, for one vault, and only well-formed", async () => {
  const { dir, cleanup } = await temp();
  try {
    assert.deepEqual(await recentUses(dir, "main"), []);
    const lines = [
      auditLine({ time: "2026-01-01T00:00:01.000Z", command: ["a"] }),
      auditLine({ time: "2026-01-01T00:00:02.000Z", command: ["b"] }),
      auditLine({ time: "2026-01-01T00:00:03.000Z", command: ["a"] }),
      auditLine({ vault: "other", command: ["c"] }),
      auditLine({ tool: "run_approved", command: ["d"] }),
      auditLine({ command: ["e"], bound: [{ name: "PATH", item: ITEM, field: "password" }] }),
      auditLine({ command: ["f"], cwd: "relative" }),
      auditLine({ command: "g" }),
      "not json",
      "",
    ];
    await fs.writeFile(path.join(dir, "audit.log"), `${lines.join("\n")}\n`);
    const uses = await recentUses(dir, "main");
    assert.deepEqual(
      uses.map((use) => [use.command[0], use.time]),
      [
        ["a", "2026-01-01T00:00:03.000Z"],
        ["b", "2026-01-01T00:00:02.000Z"],
      ],
    );
    assert.equal((await recentUses(dir, "main", 1)).length, 1);
  } finally {
    await cleanup();
  }
});

test("the approve flow saves only after the person types the name twice", async () => {
  const { dir, cleanup } = await temp();
  try {
    await fs.writeFile(path.join(dir, "deploy.js"), "1");
    await fs.writeFile(
      path.join(dir, "audit.log"),
      `${auditLine({ command: [NODE, "deploy.js", "--fast"], cwd: dir })}\n`,
    );
    const flow = (answers) => {
      const io = scripted(answers);
      return approveFlow({ home: dir, vault: "main", ask: io.ask, write: io.write }).then(
        (result) => ({ result, io }),
      );
    };

    for (const [answers, reason] of [
      [[""], "no_choice"],
      [["7"], "no_choice"],
      [["1", "Bad Name"], "invalid_name"],
      [["1", "deploy", "yes"], "not_confirmed"],
      [["1", "deploy", ""], "not_confirmed"],
      [["1", "deploy", "deploy2"], "not_confirmed"],
    ]) {
      assert.deepEqual((await flow(answers)).result, { cancelled: reason });
      assert.deepEqual(await loadApprovals(dir), { approvals: {} });
    }

    const { result, io } = await flow(["1", "deploy", "deploy"]);
    assert.deepEqual(result, { saved: "deploy" });
    const text = io.text();
    // The person sees every argument, the directory, the binding and the pins.
    assert.match(text, /Program: {3}.*node/);
    assert.match(text, /1: "deploy\.js"/);
    assert.match(text, /2: "--fast"/);
    assert.ok(text.includes(`Directory: ${dir}`));
    assert.ok(text.includes(`TOKEN = "field:authkey" of item ${ITEM}`));
    assert.ok(text.includes(path.join(dir, "deploy.js")));
    assert.match(text, /WARNING: node runs other code/);

    const saved = (await loadApprovals(dir)).approvals.main.deploy;
    assert.equal(saved.command[0], NODE);
    assert.deepEqual(
      saved.pins.map((pin) => pin.path),
      [NODE, path.join(dir, "deploy.js")],
    );

    assert.deepEqual((await flow(["1", "deploy", "deploy"])).result, { cancelled: "exists" });
  } finally {
    await cleanup();
  }
});

test("the approve flow stops when there is nothing to save or no such program", async () => {
  const { dir, cleanup } = await temp();
  try {
    const empty = scripted([]);
    assert.deepEqual(
      await approveFlow({ home: dir, vault: "main", ask: empty.ask, write: empty.write }),
      { cancelled: "no_uses" },
    );
    assert.equal(empty.asked.length, 0);

    await fs.writeFile(
      path.join(dir, "audit.log"),
      `${auditLine({ command: ["no-such-program-anywhere"], cwd: dir })}\n`,
    );
    const io = scripted(["1"]);
    assert.deepEqual(
      await approveFlow({ home: dir, vault: "main", ask: io.ask, write: io.write, pathVariable: dir }),
      { cancelled: "program_not_found" },
    );
  } finally {
    await cleanup();
  }
});

test("interpreters and task runners are recognised by name", () => {
  for (const program of ["/usr/bin/node", "/usr/bin/python3.12", "/bin/sh", "/x/npm", "/x/make"]) {
    assert.equal(runsOtherCode(program), true, program);
  }
  for (const program of ["/usr/bin/curl", "/usr/local/bin/tailscale", "/usr/bin/true"]) {
    assert.equal(runsOtherCode(program), false, program);
  }
  const record = {
    command: ["/usr/bin/curl"],
    env: [{ name: "TOKEN", item: ITEM, field: "password" }],
    cwd: "/tmp",
    pins: [{ path: "/usr/bin/curl", sha256: "0".repeat(64) }],
  };
  assert.ok(!describeApproval(record).join("\n").includes("WARNING"));
});
