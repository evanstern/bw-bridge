---
id: TASK-1
title: 'Saved approvals: run an approved command with a secret without a prompt'
status: To Do
assignee: []
created_date: '2026-12-10T20:40:00Z'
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
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Only a person can create or revoke an approval, with the bw-bridge CLI in a terminal
- [ ] #2 run_approved accepts a vault and an approval name only, and runs exactly the saved command, bindings and working directory
- [ ] #3 The first run of each approval in a server session shows a native confirmation; a denied or unavailable confirmation runs nothing
- [ ] #4 A changed program or file argument makes run_approved refuse
- [ ] #5 The vault's use switch and collection limit still apply, output is scrubbed and each run is in the audit log
- [ ] #6 README, AGENTS.md and the setup skill describe the feature and its limits
<!-- AC:END -->
