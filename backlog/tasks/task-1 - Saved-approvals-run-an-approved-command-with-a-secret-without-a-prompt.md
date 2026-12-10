---
id: TASK-1
title: 'Saved approvals: run an approved command with a secret without a prompt'
status: Done
assignee: []
created_date: '2026-12-10T20:40:00Z'
updated_date: '2026-12-10T21:00:00Z'
labels: []
dependencies: []
ordinal: 1000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Every run_with_secrets call needs a permission prompt. The operator wants to approve one exact command and field binding once, then let Claude run it again without a prompt.

Decisions (operator, 2026-12-10):
- Scope: specific commands only. A saved approval is one exact command, field binding and working directory. There is no blanket switch.
- Trust: the approval store sits in the bw-bridge home, which an agent's shell can write. The server therefore shows a native confirmation the first time each approval runs in a session.

Spec: specs/001-saved-approvals
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Only a person can create or revoke an approval, with the bw-bridge CLI in a terminal
- [x] #2 run_approved accepts a vault and an approval name only, and runs exactly the saved command, bindings and working directory
- [x] #3 The first run of each approval in a server session shows a native confirmation; a denied or unavailable confirmation runs nothing
- [x] #4 A changed program or file argument makes run_approved refuse
- [x] #5 The vault's use switch and collection limit still apply, output is scrubbed and each run is in the audit log
- [x] #6 README, AGENTS.md and the setup skill describe the feature and its limits
- [x] #7 Spec phase: Approval store
- [x] #8 Spec phase: Run a saved approval (US2, US3)
- [x] #9 Spec phase: CLI (US1, US4)
- [x] #10 Spec phase: Verify and document
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Per specs/001-saved-approvals/plan.md: approval store (server/approvals.mjs), confirmation dialog (server/prompt.mjs), listApproved and runApproved (server/bridge.mjs), two tools, three CLI commands.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-10: built on task-1-saved-approvals. npm test: 103 pass, 0 fail. Eight mutation checks each caught by a test: no pin checks, no pin check after the dialog, confirmation skipped, confirmation keyed by name only, any truthy answer allows, unpinned program accepted, approve without a terminal, use switch unchecked. Real server smoke run: ten tools, list_approved and run_approved answer with fixed strings. The dialog's AppleScript compiles.

AC 3 stays open: the confirmation is tested with an injected stand-in only. The real macOS dialog has not been shown to a person. Live check needed before Done: save one approval with the CLI, run it twice in one session (one dialog), deny once (nothing runs).

2026-12-10, after review: the confirmation now shows the whole command, directory and field list, with non-ASCII and control characters as escapes. An approval that does not fit (600 characters of command, 200 of directory, 6 fields) is refused by approve and by run_approved. npm test: 105 pass. Two more mutation checks caught: too-long approvals allowed through, invisible characters not escaped.

2026-12-10, live check by the operator on the real vault: saved one approval with the CLI in a terminal; ran it twice in one session and saw one dialog; denied it in a fresh session and nothing ran. The audit log holds two run_approved entries from the first session and none after the denial. approvals.json and audit.log are mode 600.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Saved approvals shipped as version 0.3.0. A person saves one exact command, its field bindings and its directory with the CLI. Claude runs it by name with run_approved, which accepts no command. The server confirms each approval once per session with a native dialog that shows the whole command, and checks file pins before the dialog and again before the run. 105 tests pass; ten mutation checks were each caught; the operator ran the live check. Known limits are in the README: pins do not cover files the program loads, an agent with desktop control can click the dialog, and an allow rule for run_approved covers every approval.
<!-- SECTION:FINAL_SUMMARY:END -->
