# Feature Specification: Saved approvals for commands that use a secret

**Feature Branch**: `task-1-saved-approvals`

**Created**: 2026-12-10

**Status**: Draft

**Input**: TASK-1. Every `run_with_secrets` call needs a permission prompt. The operator wants to
approve one exact command once, then let Claude run it again without a prompt.

## Decisions

Both decisions are the operator's, made on 2026-12-10.

1. **Scope: specific commands.** A saved approval is one exact command, one set of field bindings
   and one working directory. There is no pattern and no per-vault "allow everything" switch.
2. **Trust: confirm once per session.** The approval store sits in the bw-bridge home. An agent's
   shell and file tools can write that folder. A stored approval alone is therefore not proof that
   a person approved it. The server shows a native confirmation the first time each approval runs
   in a server session.

## Why a new tool

Claude Code grants permission per tool name. An allow rule for an MCP tool cannot carry a
condition on the tool's input. `run_with_secrets` takes a free-form command, so allowing it
permanently approves every command with every reachable secret. A tool whose only inputs are a
vault name and an approval name can be allowed permanently, because it can run only what a person
saved.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Save an approval from a past use (Priority: P1)

The operator approved a `run_with_secrets` call and wants to keep that approval.

**Acceptance Scenarios**:

1. **Given** uses in `audit.log`, **When** the operator runs `bw-bridge approve <vault>` in a
   terminal, **Then** the CLI lists the recent distinct uses for that vault, newest first.
2. **Given** a chosen use, **When** the CLI prints it, **Then** the output shows every command
   argument, the working directory, every binding, the resolved program path and every pinned
   file.
3. **Given** the printed record, **When** the operator types the approval's name to confirm,
   **Then** the approval is saved. Any other answer saves nothing.
4. **Given** standard input that is not a terminal, **When** `approve` runs, **Then** it refuses.
5. **Given** a program that is an interpreter or a task runner, **When** the CLI prints the
   record, **Then** it warns that files the program loads are not pinned.

### User Story 2 - Run a saved approval without a permission prompt (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a saved approval and an unlocked vault, **When** Claude calls `run_approved` with the
   vault and the approval name, **Then** the server runs the saved command with the saved bindings
   in the saved directory and returns scrubbed output.
2. **Given** the first run of an approval in a server session, **When** `run_approved` is called,
   **Then** a native dialog shows the approval name, the command, the directory and each binding
   with its item name. The command runs only if the person allows it.
3. **Given** an approval the person allowed in this session, **When** it runs again unchanged,
   **Then** no dialog appears.
4. **Given** an approval whose stored record changed since the person allowed it, **When** it
   runs, **Then** the dialog appears again.
5. **Given** a denied, timed-out or unavailable dialog, **When** `run_approved` is called,
   **Then** nothing runs and no secret is read into a command.

### User Story 3 - A saved approval stays what the person approved (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a pinned program or pinned file argument whose content changed, **When**
   `run_approved` is called, **Then** it refuses and runs nothing.
2. **Given** a vault whose use tier was turned off, or an item outside the collection limit,
   **When** `run_approved` is called, **Then** it refuses.
3. **Given** any run, **Then** `audit.log` gains a line with the tool, the vault, the approval
   name, the bindings, the command and the directory, and no value.

### User Story 4 - See and revoke approvals (Priority: P2)

**Acceptance Scenarios**:

1. **When** the operator runs `bw-bridge approvals`, **Then** each approval is listed with its
   command, bindings, directory and whether its pinned files still match.
2. **When** the operator runs `bw-bridge revoke <vault> <name>`, **Then** the approval is removed
   and `run_approved` no longer finds it.
3. **When** Claude calls `list_approved`, **Then** it gets names, commands, bindings and
   directories, and no value.

## Requirements *(mandatory)*

- **FR-001**: No MCP tool creates, changes or removes an approval.
- **FR-002**: `run_approved` accepts a vault, an approval name and an optional timeout. It accepts
  no command, binding or directory.
- **FR-003**: Approvals live in `approvals.json` in the bw-bridge home, mode `0600`. `vaults.json`
  does not change shape.
- **FR-004**: An approval stores the absolute program path. The server runs that path, not a
  `PATH` lookup.
- **FR-005**: An approval pins the SHA-256 of the program and of each argument that names an
  existing regular file. The server checks every pin before each run.
- **FR-006**: The session confirmation is keyed by vault, approval name and a digest of the whole
  stored record.
- **FR-007**: The confirmation fails closed. Without a dialog (non-macOS, error, timeout) nothing
  runs.
- **FR-008**: `run_approved` applies the same rules as `run_with_secrets`: use switch, collection
  limit, field rules, variable-name rules, clean child environment, scrub before cut, audit before
  run.
- **FR-010**: The confirmation shows the whole command, directory and field list. An approval
  that does not fit the dialog is refused by `approve` and by `run_approved`. Non-ASCII and
  control characters are shown as escapes.
- **FR-009**: The setup skill tells Claude never to run `approve` or `revoke`, and never to write
  to the bw-bridge home.

## Known limits *(state these in the README)*

- A pin covers the program and its file arguments. It does not cover files those load: imports, a
  `package.json`, a Makefile, a config file found by convention.
- The pin check and the start of the program are two steps. A file changed between them is not
  caught.
- The dialog is clicked by whoever controls the desktop. An agent with desktop control can click
  it.
- An allow rule for `run_approved` covers every saved approval. Claude Code cannot scope it to
  one.

## Success Criteria *(mandatory)*

- **SC-001**: A forged record in `approvals.json` cannot run without the dialog.
- **SC-002**: A changed pinned file stops the run.
- **SC-003**: The pinned tool list in `test/tools.test.mjs` names exactly ten tools.
