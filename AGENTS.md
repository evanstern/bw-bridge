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
  - `approvals.mjs` — saved approvals: the store, the file pins, the person-run approve flow
  - `session.mjs`, `lock.mjs`, `prompt.mjs`, `profiles.mjs` — session key store, per-vault lock, password dialog, vault profiles
- `bin/bw-bridge.mjs` — the CLI a person runs to register a vault, log in, enable the use tier, and save or revoke an approval
- `skills/setup/` — tells Claude which commands to give the user
- `test/` — `node --test` suite with a fake `bw`
- `specs/` — Spec Kit specs, one directory per feature
- `backlog/`, `.specify/`, `.claude/`, `.pdlc` — the development lifecycle: board, spec tooling, agent definitions and the root-guard hook. Not part of the plugin

## Commands

- Install dependencies: `npm ci`
- Run the tests: `npm test`
- Validate the plugin: `claude plugin validate .`

## Invariants

These are the security design. Do not change one without the operator's decision.

1. No tool returns a secret value on purpose. Item data reaches a model only through `server/project.mjs`, which is an allowlist. `run_with_secrets` returns command output only after `server/scrub.mjs` has removed the bound values.
2. No tool changes vault contents. There is no create, edit, delete, Send or organization-admin tool.
3. No tool registers a vault, enables the use tier, logs in, or saves or revokes an approval. A person runs those steps with `bin/bw-bridge.mjs`.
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

16. `run_approved` accepts a vault name and an approval name. It never accepts a command, a binding or a directory.
17. A stored approval is not trusted alone. The person confirms each approval once per server session, and again when its record changes. Anything but an explicit yes runs nothing.
18. `run_approved` runs the pinned absolute program path. It checks every pin before the confirmation and again before the run.
19. The confirmation shows the whole command, directory and field list. An approval that does not fit is refused, never shortened. Only item names are clipped.
20. `bw-bridge approve` refuses piped input and needs a typed confirmation. Add no flag or variable that skips either. This check is a speed bump; rule 17 is the control.

Tests pin invariants 1, 2, 3, 5, 7, 8 and 11 through 20. Keep them green and extend them with any change to the tool surface.

## Known limits

Do not describe the plugin as stronger than this.

- Scrubbing is best effort. A command built to leak a value can leak it.
- An agent with a shell runs as the user. It can see a `bw` child's environment while a call runs. With keychain sharing on, it can also read the session key from the login keychain at any time.
- Without sharing, an unlock in one Claude session locks the vault in every other session.
- A pin covers the program and its file arguments, not the files those load. An agent that controls the desktop can click the confirmation.
- The hard limits are the account's access, the vault's collection limit, and the permission prompt.

## Tests

- Never run tests against a real vault, the real password dialog or the login keychain.
- Use the fake CLI at `test/fixtures/fake-bw.mjs` and inject the session store, the prompt and the confirmation.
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

<!-- pdlc:grounding BEGIN v1.4.0 — planted by pdlc:bootstrap; refreshed wholesale on update. Keep project-specific edits OUTSIDE this block. -->
# bw-bridge — praxis development lifecycle (PDLC)

This project is developed with the **praxisflux** plugin suite. This block is the always-on
grounding: it names the loop, each plugin's role, and the rules that hold between them. The
procedures live in the plugins' skills (lazy-loaded); this block makes the rules apply even
when no skill has triggered.

## The loop

Ground the codebase → plan as specs → build → re-ground → teach/render:

```
grounding-wiki (docs/wiki) ──corpus──▶ codebase-to-course (docs/course)
        │
        └─grounding─▶ spec/plan ──▶ build ──▶ wiki-update (re-ground) ──▶ …
```

## Plugin roles (entry skills)

- **grounding-wiki** — the code-grounded corpus in `docs/wiki/`: per-concept notes pinned to
  the commit they were verified against. Build once with `/grounding-wiki:wiki-build`; after
  merging changes that touch files any note lists as sources, run `/grounding-wiki:wiki-update`.
- **codebase-to-course** — interactive single-page HTML course in `docs/course/`, for
  non-technical readers. Reads `docs/wiki/` as its primary input when present.
- **build** — implements a SPEC handed off through `.handoff/` (`/build:implement`) and
  returns findings to the producer.
- **research** — drop-anywhere cited-fact vaults (`research:research-vault` → `analyze-vault`
  → `vault-artifact`) for grounding external topics.
- **spec-bridge** — the kanban view over Spec Kit specs (see the Spec Kit block below, if
  opted in).
- **pdlc** — the lifecycle's own verbs: `pdlc:bootstrap` (re)stamps this grounding after
  plugin upgrades; `/pdlc:sweep` orchestrates a set of board tasks through the whole loop —
  an authored, operator-signed-off runbook, then spec → PR → merge → re-ground per task,
  parallel lanes with serial merges; `/pdlc:design-rounds` handles the task a sweep cannot
  start — work whose deliverable is not knowable until an operator has seen options and
  picked one (UI and visual design, competing layouts), running comparable rounds against a
  long-running worktree and ending with a decision record plus a spec written against the
  choice; `/pdlc:refactor-triage` closes the loop after a sweep — evaluate the merged work
  for debt and drift, triage every finding with the operator, and card accepted items back
  onto the board as sweepable tasks; `/pdlc:pr-review-sweep` works a PR review — triage each
  comment, card the fixes and deferrals, sweep the fixes, and reply on the threads.

## Rules that always hold

- **Artifact-grounded action:** never do anything without leaving a durable paper trail
  and/or gating against real physical evidence in the project — a file, a git commit, a
  task/issue. Artifacts that survive for human review are the only currency of state and
  decision: a choice living only in a chat turn, or a commitment left as prose where its
  durable home is the tracker, did not happen. Decisions are derived FROM artifacts and
  produce NEW artifacts; a question an existing artifact or principle already answers is
  resolved from it, not re-asked as a preference.
- **One TASK, one PR:** a TASK is a top-level deliverable and maps 1:1 to a pull request —
  one task, one branch, one PR. An EPIC (whatever the task system calls it) groups
  deliverable TASKs and gets no PR of its own; a SUBTASK is internal work breakdown and
  never gets its own PR: subtasks land as commits on the parent TASK's single branch and
  merge together in that TASK's one PR. A PR exists only where it carries a stated reason
  for a human to approve (a policy ratified, a posture changed, a contract made binding) —
  never a diff for its own sake; work too small to give a reviewer a real decision merges
  into the deliverable it serves.
- **Gates:** a status can never exceed the artifacts that prove it. Enforcement is
  per-plugin: spec-bridge, educate, research, reorient, and team-review ship Stop hooks;
  grounding-wiki's freshness gate runs as check scripts and CI, not a hook. When a gate
  blocks, produce the missing artifact — don't argue with the gate or edit derived state
  by hand.
- **Handoffs:** plugins compose only through files + gates, never by calling each other.
  Payloads ride the gitignored `.handoff/` transport; evidence lives in tracked state.
- **Grounding freshness:** `docs/wiki/` is load-bearing, not decoration. Changes that touch
  pinned sources aren't done until the wiki is re-pinned (`/grounding-wiki:wiki-update`).
- **Corpus loading:** when a grounded corpus is present (`docs/wiki/` or similar), load its
  `INDEX.md` first and route; load notes just-in-time — never bulk-load the corpus.
  Whole-corpus orientation reads `CAPSULES.md` when it exists; without one, INDEX plus
  just-in-time notes.

## Model tiers — who does what work

**Implementation work is dispatched to an implementer agent at the task's tier — your own
hands do not do it.** That obligation is on you, right now, however this work reached you:
through `pdlc:sweep`, through a handoff document, or as a direct request from the operator.
If you are holding a spec, a task id, or a handoff and are about to edit the files it names,
the next action is a dispatch, not an edit. **The posture: thinking is Opus/Fable-tier,
execution is Sonnet/Haiku-tier.** You plan, gate, and judge at the top of the ladder; the
work of implementing a written spec runs at the cheapest tier that can hold it. An escalation
tier exists for tasks whose judgment calls the spec does not already settle — reaching for it
is an operator checkpoint, not an implementer's own call.

**There is no "this one is knowledge-shaped" exemption — it was considered and refused.**
Doctrine, prose and docs edits are dispatched like everything else: on 2026-07-30
`docs/design/sweep-cost-levers-runbook.md` dispatched TASK-86/87/88 — all pure prose edits to
a SKILL.md — to an opus implementer rather than inline, logging each one's token count. "Knowledge-shaped" is not a boundary: any lane
can be argued into it after the fact, by the party that did the work, which is precisely how
the 2026-09-10 Lane 4 miss (`docs/design/lane-4-dispatch-gap.md`) would be retroactively
legitimized. If inline is ever right it is an **operator checkpoint recorded before the
work** — structurally identical to a tier escalation, not a new category.

**Where the ladder lives: `.claude/model-tiers.json`.** That file — not this block — declares
the tiers, their model IDs, their scopes, and which one is the default. It is a plain tracked
file **outside every marker**: bumping a model ID or adding a tier is a one-line edit, no
drift, no `--force`, no re-plant. Model families rev on independent cadences and new ones
arrive unannounced, so the tier map is deliberately open — a tier this doctrine never
anticipated is a config key, not a code change.

```
.claude/model-tiers.json  →  pdlc/scripts/tiers.mjs  →  .claude/agents/*.md  →  harness
       (you edit)              (regenerates)              (generated — do not edit)
```

Regenerate after every config edit: `node <pdlc>/scripts/tiers.mjs --root .` (`--check` exits
nonzero when a definition is stale, which is what CI and a sweep's precondition gate run).

**Write the model ID in the form THIS host accepts.** There is no universal spelling. A
plain Claude Code install takes the bare API ID (`claude-sonnet-5`) or an alias (`sonnet`); a
host behind a routing proxy may require its own augmented form (e.g. `cc/claude-sonnet-5[1m]`),
and on such a host the bare ID and the alias are both **rejected**. Resolve your host's form
once — the `ANTHROPIC_DEFAULT_*_MODEL` env values are a strong hint, and a one-off dispatch
proves it — then write that form in the config. This is precisely why the ladder is host
config and not plugin doctrine: the right ID depends on where you are running.

**How a tier is pinned — two mechanisms, neither assumed.** The pin can reach the harness
through the agent definition's frontmatter (`.claude/agents/<tier>-implementer.md`,
`model: <id>`) or through the dispatch call's `model` parameter. **Both have been observed
failing, on different hosts:** on 2026-07-31 the dispatch-call parameter was silently ignored
and dispatches ran on the orchestrator's session model at ~2× the unit price
(`docs/design/board-cost-test-runbook.md`, TASK-74 row); on 2026-08-10 the reverse — the
frontmatter pin rejected an ID the dispatch parameter resolved fine. Prefer the frontmatter
pin, because it is durable across sessions where the parameter is per-call, and pass the
parameter too where it works. But **treat neither as proof.** The load-bearing rule is the
one below.

**Verify the served model; never infer it.** A green `--check` proves the file says Sonnet,
not that Sonnet ran. Confirm the model that actually served from the first dispatch's
transcript before launching siblings — a wrong pin caught after one agent is a rounding
error; caught after a lane of them, it is the whole lane's budget.

**Then record it on the board task, in this exact form — one line per dispatch:**

```
Dispatch: tier=<tier> pinned=<model-id> served=<model-id>
```

`served=` is the model the transcript shows, as a bare ID with no spaces; a placeholder
(`TBD`, `pending`) does not count, and neither does prose after the ID. This line is the only
residue that distinguishes a dispatched task from one implemented inline — the commits,
specs and ticks are identical — so a task's PR is **not merge-ready without it**, and
`spec-bridge`'s gate reports a claimed card that lacks one (opt in with
`"requireDispatchRecord": true` in `.spec-bridge.json`).

**The advisor — consult, never delegate.** A session whose host sets `advisorModel` (via
`/advisor`; a plugin cannot set it) has a no-parameter `advisor` tool. Each consult forwards the
whole transcript, **uncached**, so consult at named checkpoints only. A checkpoint is a no-op,
and writes no line, when the session has no `advisor` tool, when the session model already is
the advisor model, or when `advisor.consultAt` omits its ID. Four guardrails hold. A consult
never satisfies an operator checkpoint: sign-off, tier escalation, lane amendment, triage
verdicts and design selection stay the operator's. A consult never licenses inline
implementation and never licenses skipping a tier escalation: advice that says "just do it
inline" or "sonnet can handle it" changes nothing about dispatch. An unscheduled consult is
allowed, and must be logged as such. Weigh advice against evidence; when evidence wins, record
`outcome=diverged`.

**Then record each consult as one line:**

```
Advisor: phase=<checkpoint-id> served=<model-id> outcome=<adopted|diverged>
```

Read `served=` from the transcript: the `model` of the `usage.iterations[]` entry whose `type`
is `advisor_message`. Never write a placeholder or the settings alias. `phase` is a checkpoint
ID, or `unscheduled-<reason>` for any other consult. Append the line to the board task's notes
(`backlog task edit <id> --append-notes`); a consult before any card exists goes in the
skill's own record artifact. The optional top-level `advisor` key in `.claude/model-tiers.json`
(`model`, optional `consultAt`) opts a repo in. It is never a tier.

**Regenerating is not enough — the agent registry is read at session start.** A newly
generated definition is invisible to dispatch until the session restarts, and an edited one
keeps dispatching its *old* pin (observed 2026-08-10: a new tier reported "agent type not
found" while an existing tier dispatched with its pre-regeneration model). After a config
edit: regenerate, then **restart the session** before trusting any dispatch.

**Which one is authoritative.** This section is the **planted default** — posture and
mechanism, refreshed wholesale when you re-run `pdlc:bootstrap`. The agent definition's
`model:` is **authoritative at dispatch**: it is the model that actually runs. The config is
what you edit; the generated definition is what holds. Never hand-edit a generated definition
— the generator reports it as `drifted` and refuses to overwrite it without `--force`, so a
hand edit silently decouples the pin from the config until someone runs `--check`.

<!-- pdlc:peer:backlog BEGIN -->
## Backlog.md — the board (officially supported peer)

Backlog.md is this project's kanban; the board is the plan of record. Statuses flow
**To Do → In Progress → Done**.

- Start from `backlog task list --plain`; read a task with `backlog task view TASK-x --plain`.
- Record plans (`--plan`), progress (`--append-notes`), and tick acceptance criteria
  (`--check-ac <n>`) as they come true; finish with `--final-summary` and `-s Done`.
- **One task, one PR:** a top-level TASK gets one branch and one PR. Dotted-id subtasks
  (TASK-x.y) are internal breakdown — they ride the parent task's branch and merge in its
  PR, never their own.
- **Board edits ride the task's own branch.** A task's claim, notes, AC ticks, dispatch
  lines, and Done flip all land as commits on that task's branch. They merge with the rest
  of the task's PR — never as a separate commit on the default branch.
- **Edits not tied to one task land separately.** New cards, triage, and sweep logs batch
  into one `board: sync` commit per session or sweep, on the default branch.
- **Main's board lags open branches by design.** A card can show In Progress on its own
  branch before main sees it. This is expected, not drift.
- **Gates judge board state on the PR branch.** A gate never compares main's board against
  an open branch's spec state.
- **Never hand-edit** files under `backlog/` — always the `backlog` CLI, so metadata and
  relationships stay consistent.
<!-- pdlc:peer:backlog END -->

<!-- pdlc:peer:spec-kit BEGIN -->
## Spec Kit — specs drive the work (officially supported peer)

Features are specified with GitHub Spec Kit (`specify`) under `specs/NNN-<feature>/`
(spec.md, plan.md, tasks.md). The spec dir is the source of truth for its feature.

- Put a spec on the board with `spec-bridge:link`; after working a spec, run
  `spec-bridge:sync` to move the linked task, re-mirror phase criteria, and record progress.
- The bridge gate blocks a linked task's status from exceeding what the spec artifacts
  prove — produce the artifact, then sync.
- A spec's linked task is the deliverable: it lands as **one PR**. Spec phases and their
  mirrored criteria are internal breakdown, not PR boundaries.
<!-- pdlc:peer:spec-kit END -->
<!-- pdlc:grounding END -->
