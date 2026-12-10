# Implementation Plan: Saved approvals

**Input**: `specs/001-saved-approvals/spec.md`

## Shape

| Piece | File | Notes |
| --- | --- | --- |
| Approval store | `server/approvals.mjs` | Schema, load, save, digest, pins, program lookup, recent uses from `audit.log` |
| Confirmation dialog | `server/prompt.mjs` | `confirmApproval`, `osascript`, text passed as an argument, default button Deny |
| Bridge | `server/bridge.mjs` | `listApproved`, `runApproved`; `runWithSecrets` split into shared private steps |
| Tools | `server/tools.mjs` | `list_approved`, `run_approved`, new fixed error strings |
| CLI | `bin/bw-bridge.mjs` | `approve`, `approvals`, `revoke`; `approve` needs a terminal |

## Stored record

```json
{
  "approvals": {
    "<vault>": {
      "<name>": {
        "createdAt": "2026-12-10T00:00:00.000Z",
        "command": ["/abs/program", "arg"],
        "env": [{ "name": "TOKEN", "item": "<uuid>", "field": "field:authkey" }],
        "cwd": "/abs/dir",
        "pins": [{ "path": "/abs/program", "sha256": "<hex>" }]
      }
    }
  }
}
```

- An approval name follows the vault-name rule: lowercase letters, digits, dashes, at most 32.
- The digest is the SHA-256 of the record serialized with sorted keys, plus vault and name.

## Run order in `runApproved`

1. Load the vault; refuse unless the use tier is on.
2. Load the approval; refuse if absent or malformed.
3. Validate the stored command, bindings and directory with the same checks as `run_with_secrets`.
4. Check every pin.
5. Read the fields under the vault lock. A locked vault stops here.
6. Confirm, unless this digest was allowed in this session. The dialog shows item names.
7. Check every pin again.
8. Write the audit line, run, scrub, cut, return.

Step 6 comes after step 5 so the dialog can show item names, and so a locked vault does not raise
a dialog. Values read in step 5 are discarded when the person denies.

## Program lookup at approval time

- A program with a slash resolves against the recorded directory.
- A bare name is searched on the operator's `PATH`.
- The CLI warns for interpreters and task runners by basename.

## Tests

- `test/approvals.test.mjs`: store round trip, strict schema, file mode, pins, digest, program
  lookup, recent uses, create and revoke with an injected `ask`.
- `test/approved.test.mjs`: every acceptance scenario of stories 2 and 3 against the fake CLI,
  with an injected confirmation.
- `test/tools.test.mjs`, `test/e2e.test.mjs`: ten tools.
- `test/cli.test.mjs`: `approve` refuses without a terminal; `approvals` and `revoke`.
- Mutation checks: remove the pin check; remove the confirmation; key the confirmation by name
  only; remove the terminal check.
