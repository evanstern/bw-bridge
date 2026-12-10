import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, isVisible, safeUri, summarize } from "../server/project.mjs";
import { COL_A, COL_B, assertNoSecrets, fixtureItems } from "./helpers.mjs";

test("no projection of any fixture item contains a secret value", () => {
  for (const item of fixtureItems()) {
    assertNoSecrets(assert, JSON.stringify(summarize(item)));
    assertNoSecrets(assert, JSON.stringify(describe(item)));
  }
});

test("describe reports which secrets exist without their values", () => {
  const [login] = fixtureItems();
  const detail = describe(login);
  assert.deepEqual(detail.has, {
    password: true,
    totp: true,
    notes: true,
    passkey: true,
  });
  assert.deepEqual(detail.fields, [
    { name: "API region", type: "text" },
    { name: "API token", type: "hidden" },
  ]);
  assert.deepEqual(detail.attachments, [{ fileName: "cert.pem" }]);
  assert.equal(detail.username, "deploy@example.test");
});

test("unknown item properties are dropped", () => {
  const [login] = fixtureItems();
  assert.ok(!("someFutureSecret" in describe(login)));
  assert.ok(!("notes" in describe(login)));
  assert.ok(!("login" in describe(login)));
});

test("safeUri keeps scheme and host only", () => {
  assert.equal(
    safeUri("https://user:pass@app.example.test:8443/a/b?x=1#frag"),
    "https://app.example.test:8443",
  );
  assert.equal(
    safeUri("https://hooks.example.test/services/T000/B000/path-token"),
    "https://hooks.example.test",
  );
  assert.equal(safeUri("not a url"), null);
  assert.equal(safeUri(undefined), null);
});

test("uris that do not parse are omitted", () => {
  const [login] = fixtureItems();
  assert.deepEqual(summarize(login).uris, ["https://app.example.test"]);
});

test("card and ssh key details are limited to brand and fingerprint", () => {
  const items = fixtureItems();
  assert.deepEqual(describe(items[1]).card, { brand: "Visa" });
  assert.deepEqual(describe(items[3]).sshKey, {
    fingerprint: "SHA256:examplefingerprint",
  });
});

test("long vault text is truncated", () => {
  const detail = summarize({ id: "x", name: "n".repeat(5000), type: 1 });
  assert.ok(detail.name.length <= 201);
});

test("isVisible applies the collection limit", () => {
  const personal = { collectionIds: [] };
  const inA = { collectionIds: [COL_A] };
  const inB = { collectionIds: [COL_B] };
  assert.equal(isVisible(personal, []), true);
  assert.equal(isVisible(inB, []), true);
  assert.equal(isVisible(inA, [COL_A]), true);
  assert.equal(isVisible(inB, [COL_A]), false);
  assert.equal(isVisible(personal, [COL_A]), false);
  assert.equal(isVisible({}, [COL_A]), false);
});
