import assert from "node:assert/strict";
import { test } from "node:test";
import { Bridge, BridgeError } from "../server/bridge.mjs";
import { MemorySessionStore } from "../server/session.mjs";
import {
  COL_A,
  ID,
  PASSWORD,
  ambientEnv,
  assertNoSecrets,
  fakePrompt,
  makeHome,
} from "./helpers.mjs";

async function setup(vaults, { prompt = fakePrompt(), store = new MemorySessionStore() } = {}) {
  const home = await makeHome(vaults);
  const bridge = new Bridge({
    home: home.home,
    env: ambientEnv(),
    sessionStore: store,
    prompt,
  });
  return { home, bridge, prompt, store };
}

const code = (expected) => (error) =>
  error instanceof BridgeError && error.code === expected;

test("a locked vault refuses search and get_item", async () => {
  const { home, bridge, prompt } = await setup();
  try {
    await assert.rejects(() => bridge.search("main", { query: "x" }), code("locked"));
    await assert.rejects(() => bridge.getItem("main", ID.login), code("locked"));
    assert.equal(prompt.asked, 0);
  } finally {
    await home.cleanup();
  }
});

test("unlock prompts once, then search and get_item return metadata only", async () => {
  const { home, bridge, prompt } = await setup();
  try {
    const unlocked = await bridge.unlock("main");
    assert.equal(unlocked.status, "unlocked");
    assert.equal(unlocked.prompted, true);
    assert.equal(prompt.asked, 1);

    const found = await bridge.search("main", { query: "example" });
    assert.equal(found.total, 6);
    assertNoSecrets(assert, JSON.stringify(found));

    const detail = await bridge.getItem("main", ID.login);
    assert.equal(detail.item.name, "Example login");
    assert.equal(detail.item.has.password, true);
    assertNoSecrets(assert, JSON.stringify(detail));

    assert.equal((await bridge.status("main")).status, "unlocked");
  } finally {
    await home.cleanup();
  }
});

test("the master password and session key never appear in an argument", async () => {
  const { home, bridge } = await setup();
  try {
    await bridge.unlock("main");
    await bridge.search("main", {});
    const { session } = await home.state("main");
    for (const call of await home.calls("main")) {
      const joined = call.args.join(" ");
      assert.ok(!joined.includes(PASSWORD));
      assert.ok(!joined.includes(session));
      assert.ok(!call.envNames.includes("BW_CLIENTID"));
      assert.ok(!call.envNames.includes("BW_CLIENTSECRET"));
    }
    const unlock = (await home.calls("main")).find((call) => call.args[0] === "unlock");
    assert.match(unlock.args.join(" "), /^unlock --raw --passwordenv BWB_[0-9A-F]{16} --nointeraction$/);
  } finally {
    await home.cleanup();
  }
});

test("ambient BW_SESSION from other tooling is never used", async () => {
  const { home, bridge } = await setup();
  try {
    // Make the ambient key the valid one: the bridge must still report locked.
    await home.patchState("main", { session: ambientEnv().BW_SESSION });
    assert.equal((await bridge.status("main")).status, "locked");
    await assert.rejects(() => bridge.search("main", {}), code("locked"));
  } finally {
    await home.cleanup();
  }
});

test("a wrong master password is reported without detail", async () => {
  const { home, bridge } = await setup(undefined, {
    prompt: fakePrompt({ password: "wrong" }),
  });
  try {
    await assert.rejects(() => bridge.unlock("main"), code("invalid_password"));
  } finally {
    await home.cleanup();
  }
});

test("a cancelled or unsupported prompt does not unlock", async () => {
  const cancelled = await setup(undefined, { prompt: fakePrompt({ reason: "cancelled" }) });
  const unsupported = await setup(undefined, { prompt: fakePrompt({ reason: "unsupported" }) });
  try {
    await assert.rejects(() => cancelled.bridge.unlock("main"), code("unlock_cancelled"));
    await assert.rejects(() => unsupported.bridge.unlock("main"), code("unlock_unsupported"));
  } finally {
    await cancelled.home.cleanup();
    await unsupported.home.cleanup();
  }
});

test("a logged-out vault never reaches the password prompt", async () => {
  const { home, bridge, prompt } = await setup({ main: { state: { loggedIn: false } } });
  try {
    await assert.rejects(() => bridge.unlock("main"), code("unauthenticated"));
    await assert.rejects(() => bridge.lock("main"), code("unauthenticated"));
    assert.equal(prompt.asked, 0);
  } finally {
    await home.cleanup();
  }
});

test("a second process reuses the shared session instead of unlocking again", async () => {
  const store = new MemorySessionStore();
  const first = await setup(undefined, { store });
  const secondPrompt = fakePrompt();
  const second = new Bridge({
    home: first.home.home,
    env: ambientEnv(),
    sessionStore: store,
    prompt: secondPrompt,
  });
  try {
    await first.bridge.unlock("main");
    const before = (await first.home.state("main")).session;

    const reused = await second.unlock("main");
    assert.equal(reused.prompted, false);
    assert.equal(secondPrompt.asked, 0);
    assert.equal((await first.home.state("main")).session, before);
    assert.equal((await second.search("main", {})).total, 6);
    assert.equal((await first.bridge.search("main", {})).total, 6);
  } finally {
    await first.home.cleanup();
  }
});

test("a process whose key was replaced picks up the shared key", async () => {
  const store = new MemorySessionStore();
  const { home, bridge, prompt } = await setup(undefined, { store });
  try {
    await bridge.unlock("main");
    // A sibling process unlocks: the CLI issues a new key and the old one dies.
    const replacement = "UkVQTEFDRU1FTlQtS0VZLUZST00tQS1TSUJMSU5H";
    await home.patchState("main", { session: replacement });
    await store.set("main", replacement);

    assert.equal((await bridge.search("main", {})).total, 6);
    assert.equal(prompt.asked, 1);
  } finally {
    await home.cleanup();
  }
});

test("by default two processes do not share a key: the second must unlock", async () => {
  const first = await setup();
  const secondPrompt = fakePrompt();
  const second = new Bridge({
    home: first.home.home,
    env: ambientEnv(),
    sessionStore: new MemorySessionStore(),
    prompt: secondPrompt,
  });
  try {
    const opened = await first.bridge.unlock("main");
    assert.equal(opened.sharedWithOtherSessions, false);
    await assert.rejects(() => second.search("main", {}), code("locked"));

    await second.unlock("main");
    assert.equal(secondPrompt.asked, 1);
    // The second unlock replaced the key, so the first process is locked out.
    await assert.rejects(() => first.bridge.search("main", {}), code("locked"));
  } finally {
    await first.home.cleanup();
  }
});

test("a leftover shared key is deleted, never read, on unlock and on lock", async () => {
  const home = await makeHome({ main: {} });
  const seen = [];
  const leftoverStore = {
    get: async () => {
      seen.push("get");
      return "TEVGVE9WRVItU0hBUkVELUtFWS1GUk9NLUJFRk9SRQ==";
    },
    set: async () => seen.push("set"),
    delete: async (name) => seen.push(`delete ${name}`),
  };
  const bridge = new Bridge({
    home: home.home,
    env: ambientEnv(),
    sessionStore: new MemorySessionStore(),
    leftoverStore,
    prompt: fakePrompt(),
  });
  try {
    await bridge.status("main");
    await assert.rejects(() => bridge.search("main", {}), code("locked"));
    assert.deepEqual(seen, []);
    await bridge.unlock("main");
    assert.deepEqual(seen, ["delete main"]);
    await bridge.search("main", {});
    await bridge.lock("main");
    assert.deepEqual(seen, ["delete main", "delete main"]);
  } finally {
    await home.cleanup();
  }
});

test("lock discards the key everywhere", async () => {
  const store = new MemorySessionStore();
  const { home, bridge } = await setup(undefined, { store });
  try {
    await bridge.unlock("main");
    assert.notEqual(await store.get("main"), null);
    assert.deepEqual(await bridge.lock("main"), { vault: "main", status: "locked" });
    assert.equal(await store.get("main"), null);
    await assert.rejects(() => bridge.search("main", {}), code("locked"));
  } finally {
    await home.cleanup();
  }
});

test("a profile pointing at a different server fails closed", async () => {
  const { home, bridge, prompt } = await setup();
  try {
    await home.patchState("main", { serverUrl: "https://vault.attacker.test" });
    await assert.rejects(() => bridge.status("main"), code("server_mismatch"));
    await assert.rejects(() => bridge.unlock("main"), code("server_mismatch"));
    await assert.rejects(() => bridge.search("main", {}), code("server_mismatch"));
    assert.equal(prompt.asked, 0);
  } finally {
    await home.cleanup();
  }
});

test("a server change after unlock is caught at the next status", async () => {
  const { home, bridge } = await setup();
  try {
    await bridge.unlock("main");
    await home.patchState("main", { serverUrl: "https://vault.attacker.test" });
    await assert.rejects(() => bridge.status("main"), code("server_mismatch"));
    // The cached check is dropped, so the next data call re-checks and fails.
    await assert.rejects(() => bridge.search("main", {}), code("server_mismatch"));
  } finally {
    await home.cleanup();
  }
});

test("a collection limit applies to search and to lookup by id", async () => {
  const { home, bridge } = await setup({ main: { allowedCollections: [COL_A] } });
  try {
    await bridge.unlock("main");
    const found = await bridge.search("main", {});
    assert.deepEqual(
      found.items.map((item) => item.id).sort(),
      [ID.login, ID.sshKey, ID.note].sort(),
    );
    await bridge.getItem("main", ID.login);
    // Outside the limit and personal items look exactly like missing ones.
    await assert.rejects(() => bridge.getItem("main", ID.other), code("not_found"));
    await assert.rejects(() => bridge.getItem("main", ID.card), code("not_found"));
    await assert.rejects(
      () => bridge.getItem("main", "66666666-6666-4666-8666-666666666666"),
      code("not_found"),
    );
  } finally {
    await home.cleanup();
  }
});

test("search limits its result count", async () => {
  const { home, bridge } = await setup();
  try {
    await bridge.unlock("main");
    const found = await bridge.search("main", { limit: 2 });
    assert.equal(found.items.length, 2);
    assert.equal(found.total, 6);
    assert.equal(found.truncated, true);
  } finally {
    await home.cleanup();
  }
});

test("a search value that looks like an option stays a value", async () => {
  const { home, bridge } = await setup();
  try {
    await bridge.unlock("main");
    const found = await bridge.search("main", { query: "--help" });
    assert.equal(found.total, 0);
    const list = (await home.calls("main")).find((call) => call.args[0] === "list");
    assert.deepEqual(list.args, ["list", "items", "--search=--help", "--nointeraction"]);
  } finally {
    await home.cleanup();
  }
});

test("ids must be UUIDs and vault names must be registered", async () => {
  const { home, bridge } = await setup();
  try {
    await bridge.unlock("main");
    await assert.rejects(() => bridge.getItem("main", "--help"), code("invalid_id"));
    await assert.rejects(() => bridge.getItem("main", "Example login"), code("invalid_id"));
    await assert.rejects(() => bridge.search("main", { folderId: "x" }), code("invalid_id"));
    await assert.rejects(() => bridge.status("other"), code("unknown_vault"));
    await assert.rejects(() => bridge.status("../main"), code("unknown_vault"));
    await assert.rejects(() => bridge.status(undefined), code("unknown_vault"));
  } finally {
    await home.cleanup();
  }
});

test("vaults are independent: unlocking one leaves the other locked", async () => {
  const { home, bridge } = await setup({ personal: {}, work: {} });
  try {
    await bridge.unlock("personal");
    assert.equal((await bridge.status("personal")).status, "unlocked");
    assert.equal((await bridge.status("work")).status, "locked");
    assert.deepEqual(
      (await bridge.listVaults()).vaults.map((vault) => vault.name),
      ["personal", "work"],
    );
  } finally {
    await home.cleanup();
  }
});
