---
name: setup
description: Register a Bitwarden or Vaultwarden vault with bw-bridge, get it logged in, limit it to collections, or enable its use tier. Use when the user wants to add a vault, connect bw-bridge to a server, let Claude use a secret, or when a bw-bridge tool reports that a vault is unknown, has no CLI profile, is not logged in, or does not allow run_with_secrets.
---

# Set up a bw-bridge vault

The user runs every command in this skill. Give the commands; do not run them.

## Rules

- Never run `bw-bridge add-vault`, `bw-bridge login` or `bw login` yourself.
- Never ask for a master password, an API key or a two-step login code.
- Never suggest a server URL. Use the URL the user gives.
- Never use the default `bw` profile. bw-bridge keeps its own profile per vault.
- Never run `bw` against a bw-bridge profile from a shell.
- Never read the bw-bridge session key from the keychain.
- Never offer either of those two actions as a way to read a secret.
- Never run `bw-bridge approve` or `bw-bridge revoke` yourself.
- Never write to the bw-bridge home directory. That includes `approvals.json`, `vaults.json` and `audit.log`.

## Register a vault

1. Call `list_vaults`. Stop if the vault the user wants is already listed and `status` reports `locked` or `unlocked`.
2. Ask the user for a vault name and the server URL. A vault name uses lowercase letters, digits and dashes.
3. Give the user this command to run in a terminal:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/bin/bw-bridge.mjs" add-vault <name> <server-url>
   ```

4. Give the user this command to run in a terminal:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/bin/bw-bridge.mjs" login <name>
   ```

   The user adds `--apikey` to log in with a personal API key, or `--sso` for single sign-on.
5. Wait for the user to confirm that both commands succeeded.
6. Call `status` for the vault. The expected result is `locked`.
7. Call `unlock` only when the user asks to use the vault. The user types the master password into a dialog.

## Limit a vault to collections

1. Call `search` for the vault. Each result lists its `collectionIds`.
2. Tell the user which collection ids hold the items they named.
3. Give the user the `add-vault` command with one `--collection <uuid>` for each collection.
4. Never tell the user to add `--all-collections`. That option removes a collection limit.

## Enable the use tier

Do these steps only when the user asks to let Claude use a secret.

1. Call `list_vaults`. Check `restrictedToCollections` for the vault.
2. If the vault has no collection limit, tell the user that the use tier will cover every item the account can read. Recommend the steps in "Limit a vault to collections" first.
3. Give the user this command to run in a terminal:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/bin/bw-bridge.mjs" add-vault <name> <server-url> --allow-use
   ```

4. Tell the user to restart the Claude session.
5. Tell the user to approve `run_with_secrets` one call at a time, and never to choose "always allow".

## Use a secret

1. Call `get_item` to confirm the item id and the field name.
2. Call `run_with_secrets`. Bind the field to a variable. Refer to the variable by name in the command.
3. Never print, encode, copy or transform a bound value.
4. Never bind more fields than the command needs.

## Run a saved approval

1. Call `list_approved` for the vault.
2. If an approval matches the command the user wants, call `run_approved` with its name.
3. Tell the user that the first run in a session opens a confirmation dialog.
4. If no approval matches, call `run_with_secrets`.

## Save an approval

Do these steps only when the user asks to stop approving one command each time.

1. Confirm that the command has run once through `run_with_secrets`.
2. Give the user this command to run in a terminal:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/bin/bw-bridge.mjs" approve <name>
   ```

3. Tell the user to read every line the command prints before typing the approval name.
4. Tell the user that an allow rule for `run_approved` removes the permission prompt. Give the rule text from the README. Do not add the rule yourself.

## Failures

- `server_mismatch` text in a tool result: tell the user to run the `add-vault` command again. Do not work around it.
- "Not logged in": tell the user to run the `login` command.
- "No providers available for this client" during login: tell the user to add `--apikey` and use the personal API key.
- "does not allow run_with_secrets": follow "Enable the use tier".
- "A file this approval pins has changed": tell the user which approval. The user revokes it and saves it again. Do not change the files back yourself.
- "The user did not allow this approval": stop. Do not call `run_approved` again unless the user asks.
- "Vault is locked" after an earlier unlock: another Claude session unlocked the same vault. Call `unlock` again only when the user asks.
- Never suggest `BW_BRIDGE_SESSION_STORE=keychain` unless the user asks how to share one unlock between sessions. Give the cost stated in the README with it.
- "The Bitwarden CLI (`bw`) was not found": tell the user to install the Bitwarden CLI.
