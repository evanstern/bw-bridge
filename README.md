# bw-bridge

A Claude plugin for Bitwarden and Vaultwarden vaults.

bw-bridge runs a local MCP server that lets Claude find items in your vaults
and, when you allow it, pass a secret to a command without the value entering
the conversation. One server handles several vaults at once: a bitwarden.com
account, a Vaultwarden on your LAN, and a Vaultwarden on an external host are
the same code path with a different server URL.

**Status: version 0.3, early.** Tested against a fake CLI, and tried by hand
against one real Vaultwarden. See [Not done yet](#not-done-yet).

## What Claude can do

| Tool | Result |
| --- | --- |
| `list_vaults` | Registered vault names, their servers, and whether use is enabled |
| `status` | `unauthenticated`, `locked` or `unlocked`, and the last sync time |
| `unlock` | Opens a native dialog for your master password |
| `lock` | Locks the vault and discards the session key |
| `sync` | Pulls the latest vault data |
| `search` | Item metadata: id, name, type, username, URL hosts, folder and collection ids |
| `get_item` | The same metadata, custom field names, and which secrets the item holds |
| `run_with_secrets` | Runs one command with chosen fields in its environment; returns the scrubbed output. Off until you enable it for a vault |
| `list_approved` | The saved approvals for a vault: names, commands, bindings, directories |
| `run_approved` | Runs a saved approval by name. It accepts no command of its own |

## What Claude cannot do

- Get a password, TOTP code, note, custom field value, card number or private key back from a tool.
- Create, edit or delete anything in a vault.
- Register a vault, change a vault's server, enable the use tier, or log in.
- Save or revoke an approval.
- See or supply your master password.

## What this protects, and what it does not

Read this before you rely on it.

- **It keeps secret values out of the transcript in ordinary use.** No tool
  returns a value, and `run_with_secrets` removes a value from command output
  when it appears as is or in a common encoding (base64, hex, URL-encoded,
  reversed).
- **It is not a sandbox against the agent.** In Claude Code the agent has a
  shell that runs as you. A command that receives a secret can leak it in a
  form the scrubber does not know. The control is the permission prompt: it
  shows the command and the fields before anything runs.
- **Do not choose "always allow" for `run_with_secrets`.** That approves every
  later command with every secret the vault can reach. The tool also runs
  outside the rules you set for Claude's own shell tool.
- **Some permission modes approve tools without asking.** Add the ask rule in
  [Force a prompt](#force-a-prompt) before you enable the use tier.
- **A saved approval is only as fixed as the files it pins.** See
  [What a saved approval does not cover](#what-a-saved-approval-does-not-cover).
- **Code running as you can see the session key while a call runs.** The key
  stays in the server's memory, but each call passes it to the `bw` process in
  its environment, where your other processes can read it for about a second.
  During an unlock the same is true of your master password.
- **Session sharing makes that permanent.** With sharing on, the key is a
  login-keychain item that any of your processes can read without a prompt,
  for as long as the vault is unlocked. Sharing is off unless you turn it on.
- **The hard limit is what the account can read.** Give a vault a collection
  limit, or give the agent its own account. A vault with no limit exposes
  everything your account can read, personal items included.

## How it works

- The Bitwarden CLI (`bw`) is the client. Bitwarden decrypts on the client, so
  the CLI does the cryptography and tracks server changes.
- Each vault has its own CLI data directory under the bw-bridge home. Your
  default `bw` profile is never read or changed.
- The MCP server speaks stdio to Claude only. It opens no network listener.
- The session key stays in the server's memory. It is gone when the Claude
  session ends.
- A second `bw unlock` invalidates the first session key. Each Claude session
  runs its own server, so an unlock in one session locks the vault in every
  other session. [Session sharing](#share-one-unlock-between-sessions) removes
  that limit at a cost.

## Requirements

- Node.js 20 or later
- The Bitwarden CLI, `bw`
- macOS for the unlock dialog, and for session sharing if you turn it on

## Install for development

1. Install the dependencies.

   ```bash
   npm ci
   ```

2. Run the tests.

   ```bash
   npm test
   ```

3. Start Claude Code with the plugin loaded from this directory.

   ```bash
   claude --plugin-dir .
   ```

## Register a vault

Run these commands in a terminal, from this directory. Claude does not run them for you.

1. Register the vault. Use a short name and your server URL.

   ```bash
   node bin/bw-bridge.mjs add-vault personal https://vault.bitwarden.com
   ```

2. Log in.

   ```bash
   node bin/bw-bridge.mjs login personal
   ```

   If the login reports "No providers available for this client", add `--apikey`.
   Use your personal API key. Its `client_id` starts with `user.`.

3. Check the result. The expected status is `locked`.

   ```bash
   node bin/bw-bridge.mjs status personal
   ```

4. Ask Claude to unlock the vault. Type your master password into the dialog.

## Limit a vault to some collections

1. Ask Claude to search the vault. Each result lists its `collectionIds`.
2. Run `add-vault` again with one `--collection <uuid>` for each collection.

   ```bash
   node bin/bw-bridge.mjs add-vault personal https://vault.bitwarden.com --collection <uuid>
   ```

A limited vault hides every item outside those collections, including personal
items. Running `add-vault` again keeps the limit. To remove the limit, run
`add-vault` with `--all-collections`.

## Let Claude use a secret

The use tier is off for every vault until you turn it on.

1. Limit the vault to the collections Claude needs. See the section above.
2. Add the ask rule. See [Force a prompt](#force-a-prompt).
3. Turn the use tier on.

   ```bash
   node bin/bw-bridge.mjs add-vault personal https://vault.bitwarden.com --allow-use
   ```

4. Restart any Claude session that has the plugin loaded.
5. Ask Claude to run a command with a field from an item. Name the item and the field.
6. Read the permission prompt. It shows the command and the fields. Approve one call at a time.

Claude binds a field to an environment variable and the command reads that
variable. A field is `username`, `password`, `notes`, or `field:<custom field name>`.

### Force a prompt

Add this rule to your Claude Code user settings, `~/.claude/settings.json`. It
makes Claude Code ask before every `run_with_secrets` call, in every permission
mode except `dontAsk`, which denies the call instead. An ask rule wins over an
allow rule.

```json
{
  "permissions": {
    "ask": ["mcp__plugin_bw-bridge_vaults__run_with_secrets"]
  }
}
```

A `PermissionRequest` hook or a mod can still approve a call for you. Do not
install one that approves this tool.

To turn the use tier off, run `add-vault` with `--deny-use`. bw-bridge records
each use in `audit.log` under its home directory: the time, the vault, the item
ids, the field names and the command. It never records a value.

## Approve a command once, then run it without a prompt

A saved approval is one exact command, one set of fields and one directory. You
save it. Claude runs it by name with the `run_approved` tool, which accepts no
command of its own.

### Save an approval

1. Ask Claude to run the command with `run_with_secrets`. Approve that call.
2. Run `approve` in a terminal. It refuses piped input.

   ```bash
   node bin/bw-bridge.mjs approve personal
   ```

3. Pick the use by its number.
4. Read every line the command prints: the program, each argument, the directory, the fields and the pinned files.
5. Type a name for the approval. Type the name again to save it.

### Let `run_approved` skip the permission prompt

Add this rule to `~/.claude/settings.json`. Keep the ask rule for `run_with_secrets`.

```json
{
  "permissions": {
    "allow": ["mcp__plugin_bw-bridge_vaults__run_approved"],
    "ask": ["mcp__plugin_bw-bridge_vaults__run_with_secrets"]
  }
}
```

The allow rule covers every saved approval. Claude Code cannot limit it to one.

### What happens on a run

1. bw-bridge checks that the vault's use tier is on and that every pinned file is unchanged.
2. The first run of an approval in a Claude session opens a dialog. It shows the command, the directory and each field with its item name.
3. Choose "Allow for this session" to run it. Later runs of that approval in the same session open no dialog.
4. An approval whose saved record changed opens the dialog again.

The dialog exists because the approval file sits in a folder that Claude's
shell can write. A record in that file is not proof that you approved it.
`approve` refusing piped input is a speed bump only: a program that fakes a
terminal gets past it. The dialog is the control.

The dialog shows the whole command, never a shortened one. An approval too long
to show in full cannot be saved or run: at most 600 characters of command, 200
of directory and 6 fields.

### List and revoke

```bash
node bin/bw-bridge.mjs approvals
```

```bash
node bin/bw-bridge.mjs revoke personal <approval>
```

An approval whose pinned file changed stops working. Revoke it and save it again.

### What a saved approval does not cover

- **Files the program loads.** bw-bridge pins the program and each argument
  that names a file. It does not pin an import, a `package.json`, a Makefile or
  a config file found by convention. Whoever can edit those can change what the
  approved command does with your secret. `approve` warns when the program is
  an interpreter or a task runner.
- **The moment between the check and the start.** A file changed in that
  instant is not caught.
- **Who clicks the dialog.** An agent that controls your desktop can click it.
- **Secrets in other vault items.** The approval names its items; it cannot
  reach others.

Prefer approvals whose program is a fixed tool with fixed arguments.

## Lock a vault from a terminal

```bash
node bin/bw-bridge.mjs lock personal
```

This also removes a shared session key from the keychain, if there is one.

## Share one unlock between sessions

By default each Claude session unlocks a vault for itself, and an unlock in one
session locks the vault in the others. Session sharing lets every session use
one unlock. It is available on macOS only.

Know the cost first. With sharing on, the session key is a login-keychain item
(service `bw-bridge`). Any process that runs as you can read it without a
prompt, for as long as the vault is unlocked. That includes an agent's shell.

1. Set `BW_BRIDGE_SESSION_STORE=keychain` in the environment that Claude Code starts from.
2. Restart every Claude session that has the plugin loaded.
3. Lock each vault when you finish. See the section above.

This procedure has not been tried end to end. The desktop app does not start
from a shell, so a variable set in a shell profile may not reach it.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `BW_BRIDGE_HOME` | Where bw-bridge keeps `vaults.json`, `approvals.json`, `audit.log` and the CLI profiles | `~/.config/bw-bridge` |
| `BW_BRIDGE_BW_PATH` | Path of the `bw` executable | The path `add-vault` recorded, then `bw` on `PATH` |
| `BW_BRIDGE_SESSION_STORE` | `keychain` turns session sharing on (macOS). `memory` keeps the default and also stops bw-bridge from touching the keychain at all | Memory. `lock` and `unlock` remove a shared key that an earlier run left in the keychain |

Claude Code starts the server, so set a variable in the environment that Claude
Code itself starts from.

## Other security notes

- Item names, usernames and URL hosts are untrusted input. Tool descriptions
  tell the model not to follow instructions found in them. Command output from
  `run_with_secrets` is untrusted too.
- A URL is reduced to its scheme and host. The path, query and user info are
  dropped because they can carry tokens.
- Item names and usernames are shown as stored. Do not keep a secret in either.
- A secret cannot be bound to a variable that changes how a program loads code,
  such as `PATH`, `NODE_OPTIONS`, `LD_*`, `DYLD_*` or `GIT_*`.
- The design rules are listed in [AGENTS.md](AGENTS.md).

## Not done yet

- **Env file.** Writing chosen fields to a `0600` file. Deferred: a file at rest is readable by the agent's own file tools.
- **Approvals that vary.** A saved approval is exact; there is no pattern for an argument that changes.
- **A confirmation dialog off macOS.** Without one, `run_approved` refuses.
- **Reveal tier.** An opt-in tool that returns one value, gated by a permission rule.
- **A session broker.** One process that holds the session key and serves only the tools, so sessions can share an unlock without a key that other processes can read.
- **TOTP codes** as a bindable field.
- **Install from a marketplace.** The installed copy has no `node_modules`; the dependency step is not built.
- **Linux and Windows.** No unlock dialog and no session sharing.
- **Hiding the key from `ps`.** The CLI takes the session key and the master password by environment variable only.
- **Headless unlock.** No Keychain-stored master password option.
- **Automated live verification.** The suite runs against a fake CLI only.
