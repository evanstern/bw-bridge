import assert from "node:assert/strict";
import { test } from "node:test";
import { createScrubber } from "../server/scrub.mjs";
import { extractField, isAllowedEnvName } from "../server/secrets.mjs";

const VALUE = "svckey-S3CRET-abcdefghijklmnop/+=";

test("a value is removed as is and in common encodings", () => {
  const scrub = createScrubber([{ name: "TOKEN", value: VALUE }]);
  const buffer = Buffer.from(VALUE);
  const forms = [
    VALUE,
    buffer.toString("base64"),
    buffer.toString("base64").replace(/=+$/, ""),
    buffer.toString("base64url"),
    buffer.toString("hex"),
    buffer.toString("hex").toUpperCase(),
    encodeURIComponent(VALUE),
    [...VALUE].reverse().join(""),
  ];
  for (const form of forms) {
    const result = scrub(`before ${form} after`);
    assert.equal(result.text, "before [bw-bridge:TOKEN] after", form);
    assert.equal(result.redactions, 1);
  }
});

test("every occurrence is counted and text without a value is untouched", () => {
  const scrub = createScrubber([{ name: "TOKEN", value: VALUE }]);
  assert.equal(scrub(`${VALUE} ${VALUE}\n${VALUE}`).redactions, 3);
  assert.deepEqual(scrub("nothing to see"), { text: "nothing to see", redactions: 0 });
});

test("a JSON-escaped value is removed", () => {
  const value = 'quote"back\\slash';
  const scrub = createScrubber([{ name: "X", value }]);
  const result = scrub(JSON.stringify({ leaked: value }));
  assert.ok(!result.text.includes("back"));
});

test("a multi-line value is removed line by line", () => {
  const value = "-----BEGIN KEY-----\nAAAABBBBCCCCDDDD\nEEEEFFFFGGGGHHHH\n-----END KEY-----";
  const scrub = createScrubber([{ name: "KEY", value }]);
  const result = scrub("line: EEEEFFFFGGGGHHHH");
  assert.equal(result.text, "line: [bw-bridge:KEY]");
});

test("the longer value wins when one contains another", () => {
  const scrub = createScrubber([
    { name: "SHORT", value: "abcdefgh" },
    { name: "LONG", value: "abcdefgh-and-more" },
  ]);
  assert.equal(scrub("abcdefgh-and-more").text, "[bw-bridge:LONG]");
});

test("extractField reads the named field only", () => {
  const item = {
    notes: "a note",
    login: { username: "user", password: "pw" },
    fields: [
      { name: "authkey", value: "k1", type: 1 },
      { name: "twice", value: "a", type: 0 },
      { name: "twice", value: "b", type: 0 },
      { name: "blank", value: "", type: 0 },
    ],
  };
  assert.deepEqual(extractField(item, "username"), { value: "user" });
  assert.deepEqual(extractField(item, "password"), { value: "pw" });
  assert.deepEqual(extractField(item, "notes"), { value: "a note" });
  assert.deepEqual(extractField(item, "field:authkey"), { value: "k1" });
  assert.deepEqual(extractField(item, "field:missing"), { error: "no_such_field" });
  assert.deepEqual(extractField(item, "field:twice"), { error: "ambiguous_field" });
  assert.deepEqual(extractField(item, "field:blank"), { error: "empty_field" });
  assert.deepEqual(extractField(item, "totp"), { error: "no_such_field" });
  assert.deepEqual(extractField({ type: 2 }, "password"), { error: "no_such_field" });
});

test("variable names that change how a program loads code are refused", () => {
  for (const good of ["TOKEN", "TS_AUTHKEY", "_x", "API_KEY_2"]) {
    assert.equal(isAllowedEnvName(good), true, good);
  }
  for (const bad of [
    "PATH",
    "HOME",
    "NODE_OPTIONS",
    "LD_PRELOAD",
    "DYLD_INSERT_LIBRARIES",
    "BASH_ENV",
    "GIT_SSH_COMMAND",
    "PYTHONPATH",
    "BW_SESSION",
    "BITWARDENCLI_APPDATA_DIR",
    "1X",
    "A-B",
    "A B",
    "",
    undefined,
  ]) {
    assert.equal(isAllowedEnvName(bad), false, String(bad));
  }
});
