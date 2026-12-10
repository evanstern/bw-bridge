import assert from "node:assert/strict";
import { test } from "node:test";
import { childEnv, classifyFailure, isSessionKey, runBw } from "../server/bw.mjs";
import { ambientEnv, makeHome } from "./helpers.mjs";

test("childEnv never inherits ambient Bitwarden credentials", () => {
  const env = childEnv(ambientEnv({ SOMETHING_ELSE: "x" }), { dataDir: "/tmp/x" });
  assert.equal(env.BW_SESSION, undefined);
  assert.equal(env.BW_CLIENTID, undefined);
  assert.equal(env.BW_CLIENTSECRET, undefined);
  assert.equal(env.SOMETHING_ELSE, undefined);
  assert.equal(env.BITWARDENCLI_APPDATA_DIR, "/tmp/x");
  assert.equal(env.PATH, process.env.PATH);
});

test("childEnv refuses to run without an absolute data directory", () => {
  assert.throws(() => childEnv({}, {}));
  assert.throws(() => childEnv({}, { dataDir: "relative/dir" }));
  assert.throws(() => childEnv({}, { dataDir: "" }));
});

test("childEnv sets only a well-formed session key", () => {
  const key = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=";
  assert.equal(childEnv({}, { dataDir: "/tmp/x", session: key }).BW_SESSION, key);
  assert.throws(() => childEnv({}, { dataDir: "/tmp/x", session: "bad key\n" }));
  assert.equal(isSessionKey("short"), false);
});

test("runBw adds --nointeraction and keeps ambient credentials out of the child", async () => {
  const home = await makeHome();
  try {
    const result = await runBw({
      bwPath: (await import("./helpers.mjs")).FAKE_BW,
      dataDir: home.dataDir("main"),
      args: ["status"],
      parentEnv: ambientEnv(),
    });
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(result.stdout).status, "locked");
    const [call] = await home.calls("main");
    assert.deepEqual(call.args, ["status", "--nointeraction"]);
    assert.ok(!call.envNames.includes("BW_SESSION"));
    assert.ok(!call.envNames.includes("BW_CLIENTID"));
    assert.ok(!call.envNames.includes("BW_CLIENTSECRET"));
  } finally {
    await home.cleanup();
  }
});

test("runBw reports a missing executable without throwing", async () => {
  const result = await runBw({
    bwPath: "/nonexistent/bw",
    dataDir: "/tmp",
    args: ["status"],
    parentEnv: {},
  });
  assert.equal(result.code, null);
  assert.equal(classifyFailure(result), "not_installed");
});

test("classifyFailure maps CLI text to fixed classes", () => {
  const of = (stderr) => classifyFailure({ code: 1, stdout: "", stderr });
  assert.equal(of("You are not logged in."), "unauthenticated");
  assert.equal(of("Vault is locked."), "locked");
  assert.equal(of("Invalid master password."), "invalid_password");
  assert.equal(of("Not found."), "not_found");
  assert.equal(of("something else"), "failed");
});
