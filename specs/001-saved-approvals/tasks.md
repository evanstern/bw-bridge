# Tasks: Saved approvals for commands that use a secret

**Input**: `specs/001-saved-approvals/` (spec.md, plan.md)

**Tests**: each phase adds its tests with its code.

## Phase 1: Approval store

- [x] T001 Add `server/approvals.mjs`: schema, load, save, digest, pins, program lookup, recent uses
- [x] T002 Add `createApproval` and `revokeApproval` with an injected `ask`
- [x] T003 Add `test/approvals.test.mjs`

## Phase 2: Run a saved approval (US2, US3)

- [x] T004 Add `confirmApproval` to `server/prompt.mjs`
- [x] T005 Split `runWithSecrets` into shared private steps in `server/bridge.mjs`
- [x] T006 Add `listApproved` and `runApproved` to `server/bridge.mjs`
- [x] T007 Add `list_approved` and `run_approved` to `server/tools.mjs`; update the pinned tool list
- [x] T008 Add `test/approved.test.mjs`

## Phase 3: CLI (US1, US4)

- [x] T009 Add `approve`, `approvals` and `revoke` to `bin/bw-bridge.mjs`
- [x] T010 Extend `test/cli.test.mjs`

## Phase 4: Verify and document

- [x] T011 Run `npm test` and `claude plugin validate .`
- [x] T012 Run the mutation checks in plan.md
- [x] T013 Update `README.md`, `AGENTS.md` and `skills/setup/SKILL.md`; set version 0.3.0

## Dependencies

- Phase 2 needs Phase 1. Phase 3 needs Phase 1.
