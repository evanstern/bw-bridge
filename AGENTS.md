# bw-bridge

A Claude plugin that gives access to Bitwarden and Vaultwarden vaults through a
local stdio MCP server. The server drives the Bitwarden CLI (`bw`). It finds
items by metadata and can pass a secret to a command; it never returns a secret.

## Layout

- `.claude-plugin/plugin.json` — plugin manifest; declares the `vaults` MCP server inline. A root `.mcp.json` would also load as a project server when Claude runs inside this repo
- `server/` — the MCP server
  - `tools.mjs` — the tool surface (the complete list of what a model can do)
  - `bridge.mjs` — vault operations behind the tools
  - `project.mjs` — the allowlist that decides what item data a model sees
  - `bw.mjs` — the only module that spawns `bw`
  - `secrets.mjs`, `exec.mjs`, `scrub.mjs` — the use tier: pick a field, run the command, scrub its output
  - `session.mjs`, `lock.mjs`, `prompt.mjs`, `profiles.mjs` — session key store, per-vault lock, password dialog, vault profiles
- `bin/bw-bridge.mjs` — the CLI a person runs to register a vault, log in, and enable the use tier
- `skills/setup/` — tells Claude which commands to give the user
- `test/` — `node --test` suite with a fake `bw`

## Commands

- Install dependencies: `npm ci`
- Run the tests: `npm test`
- Validate the plugin: `claude plugin validate .`

## Invariants

These are the security design. Do not change one without the operator's decision.

1. No tool returns a secret value on purpose. Item data reaches a model only through `server/project.mjs`, which is an allowlist. `run_with_secrets` returns command output only after `server/scrub.mjs` has removed the bound values.
2. No tool changes vault contents. There is no create, edit, delete, Send or organization-admin tool.
3. No tool registers a vault, enables the use tier, or logs in. A person runs those steps with `bin/bw-bridge.mjs`.
4. `bw` runs only with a bw-bridge-owned data directory. Never touch the default `bw` profile.
5. A child `bw` never inherits `BW_SESSION`, `BW_CLIENTID` or `BW_CLIENTSECRET` from the parent environment.
6. Secrets travel by environment variable or standard input. Never put a secret in a process argument, a file, a log or plugin configuration.
7. CLI output never reaches a tool result. Tool errors are fixed strings from `server/tools.mjs`.
8. A vault operation fails closed when the CLI profile's server differs from the vault's registered server.
9. The server is local stdio only. Do not use `bw serve` and do not open a network listener.
10. Vault text (item names, usernames, URL hosts) and command output are untrusted input.
11. The use tier is off for a vault until a person enables it. It obeys the vault's collection limit.
12. A use-tier command never inherits the session key or the CLI data directory. A secret is never bound to a variable that changes how a program loads code.
13. Scrub the whole captured output before cutting it to size.
14. Every use is written to `audit.log` before the command runs. The record holds names and ids, never values.
15. The session key stays in the server's memory by default. Keychain sharing is on only when a person sets `BW_BRIDGE_SESSION_STORE=keychain`. No code path reads a leftover shared key.

Tests pin invariants 1, 2, 3, 5, 7, 8, 11, 12, 13, 14 and 15. Keep them green and extend them with any change to the tool surface.

## Known limits

Do not describe the plugin as stronger than this.

- Scrubbing is best effort. A command built to leak a value can leak it.
- An agent with a shell runs as the user. It can see a `bw` child's environment while a call runs. With keychain sharing on, it can also read the session key from the login keychain at any time.
- Without sharing, an unlock in one Claude session locks the vault in every other session.
- The hard limits are the account's access, the vault's collection limit, and the permission prompt.

## Tests

- Never run tests against a real vault, the real password dialog or the login keychain.
- Use the fake CLI at `test/fixtures/fake-bw.mjs` and inject the session store and the prompt.
- Never put a real hostname, item name or account name in a fixture.

## Worktrees

All work that needs a branch happens in a git worktree. Never switch the root checkout to a feature branch.

- Create a worktree at `.worktrees/<name>`, cut from the default branch: `git worktree add .worktrees/task-<n> -b task-<n>-<slug> main`.
- `.worktrees/` is gitignored.
- The root checkout stays on `main`, clean.
- Remove the worktree and delete the branch only after the change has merged.

## Dependencies

- `@modelcontextprotocol/sdk` and `zod` are pinned to exact versions. Review the diff of `package-lock.json` on every change.
- Add no other runtime dependency without the operator's decision.
