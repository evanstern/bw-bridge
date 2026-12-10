// Shared test scaffolding: a temporary bw-bridge home wired to the fake CLI.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FAKE_BW = fileURLToPath(new URL("./fixtures/fake-bw.mjs", import.meta.url));
export const LEAK_MARKER = "cli-output-LEAK-marker";

export const SERVER = "https://vault.example.test";
export const PASSWORD = "correct horse battery staple";

export const COL_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const COL_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

export const ID = {
  login: "11111111-1111-4111-8111-111111111111",
  card: "22222222-2222-4222-8222-222222222222",
  identity: "33333333-3333-4333-8333-333333333333",
  sshKey: "44444444-4444-4444-8444-444444444444",
  other: "55555555-5555-4555-8555-555555555555",
  note: "77777777-7777-4777-8777-777777777777",
};

/** Every value here must never appear in anything a model can read. */
export const SECRETS = {
  password: "pw-S3CRET-01",
  totp: "JBSWY3DPEHPK3PXP",
  notes: "note-S3CRET-02",
  textField: "field-S3CRET-03",
  hiddenField: "hidden-S3CRET-04",
  uriToken: "tok-S3CRET-05",
  uriPassword: "uripass-S3CRET-06",
  cardNumber: "4111111111111111",
  cardCode: "9876",
  ssn: "078-05-1120",
  passport: "P-S3CRET-07",
  license: "L-S3CRET-08",
  privateKey: "PRIVATE-KEY-S3CRET-09",
  history: "old-S3CRET-10",
  passkey: "fido-S3CRET-11",
  attachmentUrl: "https://files.example.test/S3CRET-12",
  futureField: "future-S3CRET-13",
  noteKey: "svckey-S3CRET-14-abcdefghijklmnopqrstuvwxyz",
};

export function fixtureItems() {
  return [
    {
      id: ID.login,
      name: "Example login",
      type: 1,
      folderId: null,
      organizationId: "99999999-9999-4999-8999-999999999999",
      collectionIds: [COL_A],
      notes: SECRETS.notes,
      revisionDate: "2026-01-02T03:04:05.000Z",
      someFutureSecret: SECRETS.futureField,
      login: {
        username: "deploy@example.test",
        password: SECRETS.password,
        totp: SECRETS.totp,
        uris: [
          {
            uri: `https://user:${SECRETS.uriPassword}@app.example.test/login?token=${SECRETS.uriToken}#${SECRETS.uriToken}`,
          },
          { uri: "not a url" },
        ],
        fido2Credentials: [{ keyValue: SECRETS.passkey }],
      },
      fields: [
        { name: "API region", value: SECRETS.textField, type: 0 },
        { name: "API token", value: SECRETS.hiddenField, type: 1 },
      ],
      passwordHistory: [{ password: SECRETS.history, lastUsedDate: "2025-01-01" }],
      attachments: [{ fileName: "cert.pem", url: SECRETS.attachmentUrl }],
    },
    {
      id: ID.card,
      name: "Example card",
      type: 3,
      collectionIds: [],
      card: {
        brand: "Visa",
        cardholderName: "A Person",
        number: SECRETS.cardNumber,
        code: SECRETS.cardCode,
        expMonth: "1",
        expYear: "2030",
      },
    },
    {
      id: ID.identity,
      name: "Example identity",
      type: 4,
      collectionIds: [],
      identity: {
        ssn: SECRETS.ssn,
        passportNumber: SECRETS.passport,
        licenseNumber: SECRETS.license,
      },
    },
    {
      id: ID.sshKey,
      name: "Example key",
      type: 5,
      collectionIds: [COL_A],
      sshKey: {
        privateKey: SECRETS.privateKey,
        publicKey: "ssh-ed25519 AAAAexample",
        keyFingerprint: "SHA256:examplefingerprint",
      },
    },
    {
      // The shape of the real use case: a secure note in an organization
      // collection whose only content is one hidden custom field.
      id: ID.note,
      name: "Example service note",
      type: 2,
      organizationId: "99999999-9999-4999-8999-999999999999",
      collectionIds: [COL_A],
      notes: null,
      secureNote: { type: 0 },
      fields: [{ name: "authkey", value: SECRETS.noteKey, type: 1 }],
    },
    {
      id: ID.other,
      name: "Example other team",
      type: 1,
      collectionIds: [COL_B],
      login: { username: "other@example.test", password: SECRETS.password, uris: [] },
    },
  ];
}

export function assertNoSecrets(assert, text) {
  for (const [label, value] of Object.entries(SECRETS)) {
    assert.ok(!text.includes(value), `secret "${label}" leaked`);
  }
  assert.ok(!text.includes(LEAK_MARKER), "CLI output leaked");
}

/**
 * Create a temporary home with the given vaults, each backed by fake CLI state.
 * @param {Record<string, {allowedCollections?: string[], allowUse?: boolean, state?: object}>} vaults
 */
export async function makeHome(vaults = { main: {} }) {
  await fs.chmod(FAKE_BW, 0o755);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "bw-bridge-test-"));
  const config = { bwPath: FAKE_BW, vaults: {} };
  for (const [name, options] of Object.entries(vaults)) {
    config.vaults[name] = {
      serverUrl: SERVER,
      allowedCollections: options.allowedCollections ?? [],
      allowUse: options.allowUse ?? false,
    };
    const dir = path.join(home, "profiles", name);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "fake.json"),
      JSON.stringify({
        serverUrl: SERVER,
        loggedIn: true,
        password: PASSWORD,
        session: null,
        items: fixtureItems(),
        ...options.state,
      }),
    );
  }
  await fs.writeFile(path.join(home, "vaults.json"), JSON.stringify(config));

  const dataDir = (name) => path.join(home, "profiles", name);
  return {
    home,
    dataDir,
    async state(name) {
      return JSON.parse(await fs.readFile(path.join(dataDir(name), "fake.json"), "utf8"));
    },
    async patchState(name, patch) {
      const file = path.join(dataDir(name), "fake.json");
      const current = JSON.parse(await fs.readFile(file, "utf8"));
      await fs.writeFile(file, JSON.stringify({ ...current, ...patch }));
    },
    async calls(name) {
      try {
        const raw = await fs.readFile(path.join(dataDir(name), "calls.jsonl"), "utf8");
        return raw.trim().split("\n").map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    },
    cleanup: () => fs.rm(home, { recursive: true, force: true }),
  };
}

/** A parent environment carrying credentials that belong to other tooling. */
export function ambientEnv(extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    BW_SESSION: "ambient-session-from-other-tooling",
    BW_CLIENTID: "user.ambient-client-id",
    BW_CLIENTSECRET: "ambient-client-secret",
    ...extra,
  };
}

/** A prompt that answers with a fixed password and counts how often it was asked. */
export function fakePrompt(answer = { password: PASSWORD }) {
  const prompt = async () => {
    prompt.asked += 1;
    return answer;
  };
  prompt.asked = 0;
  return prompt;
}
