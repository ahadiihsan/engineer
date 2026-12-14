# Product Requirements Document (PRD): Agent Dev Playbook Control Plane (`engineer`)

> **Note (Historical PRD):** This document reflects the original v2.0 design. For the current as-built E2E documentation synced with the codebase, see [feature-documentation.md](feature-documentation.md).

**Version:** 2.0  
**Status:** Architecture & Delivery Refinement  
**Format:** YAML Frontmatter + Markdown (`.md`) State Machine  

> **Changelog from v1.0:** Decoupled artifact storage from target codebases (`artifacts_dir` + `target_repos`), narrowed scope to **plan, breakdown, and verify** (leaving coding rules to each target repo's native tooling such as `rusticate` or linters), and introduced a **Core Engine + Multi-Surface Adapter** architecture (CLI, MCP, Web UI, and thin Skill/Plugin).

---

## 1. Executive Brief & Core Philosophy

### 1.1 Problem Statement
Modern AI-assisted software engineering ("vibe coding" and autonomous agent execution) breaks down at scale due to three recurring failure modes:
1. **Context Window Pollution:** Long continuous agent sessions accumulate raw stack traces, telemetry dumps, and obsolete Q&A, causing hallucinations, high token costs, and "lost-in-the-middle" degradation.
2. **Codebase Clutter & Harness Fatigue:** Scattering `RULES.md`, AI prompts, and ephemeral planning artifacts inside `src/` or project repos pollutes business logic, complicates `grep`, and forces teams to install yet another markdown harness into every repo.
3. **Spec/Design Drift (One-Way Waterfall Trap):** When an architectural constraint or senior-level engineering insight is discovered during technical design or verification, agents either silently hack around the spec or create conflicting documentation across stages.

### 1.2 Product Vision
Build a **local-first, file-driven Engineering Control Plane (`engineer`)** grounded in **Interpretable Context Methodology (ICM)**. It guides engineers and coding agents through a deterministic **8-stage state machine** to plan work, slice executable tickets, and validate/verify results—without dictating how the agent writes code.

Instead of a complex multi-agent swarm or a central database, **the filesystem is the single source of truth**. Every stage runs in a **fresh, stateless context** that mounts only compressed YAML+Markdown artifacts from the preceding stage, enforces strict triage/verification gates, and supports **controlled upstream rewinds** when reality invalidates upstream assumptions.

### 1.3 Core Architectural Principles
1. **Zero AI Artifacts in Target Codebases:** Engineers explicitly select an **Artifact Location** (`artifacts_dir`) and one or more **Target Codebases** (`target_repos`). Target repositories remain 100% pure code—no ephemeral planning files or harness markdown required in `src/` or git history.
2. **Plan, Breakdown & Verify — Never Rule How the Agent Codes:** `engineer` does *not* impose language-specific coding styles or architectural prose rules. Each target repo enforces its own code standards via native tooling (e.g., `cargo rusticate verify`, `tsc`, ESLint, Biome, or repo-local `AGENTS.md`). `engineer` owns **context boundaries, ticket slicing, and two-layer verification**.
3. **Fresh Context Per Node (Stateless Execution):** No conversational history carries over between pipeline nodes. Files on disk (`brief.md` → `spec.md` → `design.md` → `ticket-XX.md`) act as compressed handoff checkpoints.
4. **YAML Frontmatter + Markdown Body:** Machine-readable state (`stage`, `gate`, `rewind_target`, `active_ticket`, `target_repo`) lives in a 6–10 line YAML header; human- and LLM-readable reasoning lives in the Markdown body.
5. **One Core Engine, Many Surfaces:** Operate the exact same state machine via **CLI**, **MCP Server**, **Web Control Plane UI**, or a **thin Skill/Plugin** pointer.

---

## 2. Decoupled Workspace & Directory Architecture

`engineer` binds an external **Artifact Store** to one or more **Target Codebases** via a lightweight `workspace.yaml` manifest:

```text
<artifacts_dir>/                         # User-selected location (e.g. ~/.engineer/workspaces/acme/ or a dedicated docs repo)
├── workspace.yaml                       # Binds artifact store to target_repos[], base branches, & verify commands
├── playbook/                            # Optional: created only via `engineer playbook eject` to override defaults
├── architecture/                        # Optional evergreen system map & ADRs (or pointer to repo's docs/)
├── active-work/                         # Ephemeral state-machine folders (1 folder per feature/issue)
│   ├── FEAT-204/
│   │   ├── README.md                    # Master state header, artifact index, and append-only Revision Log
│   │   ├── brief.md                     # Distilled hypothesis/goal, scope, and success metrics
│   │   ├── spec.md                      # Behavioral rules, requirements, edge cases, Q&A
│   │   ├── design.md                    # Code mapping, target crosscheck, traceability diagram
│   │   ├── rewind-request.md            # Temporary lock file emitted when design/verification invalidates upstream
│   │   ├── verification-report.md       # Latest two-layer verification output
│   │   └── tickets/
│   │       ├── ticket-01.md
│   │       └── ticket-02.md
│   └── ISSUE-402/
│       └── ...
└── archive/                             # Completed work items moved here at delivery

<target_repo>/                           # 100% pure application code (zero engineer artifacts required)
├── apps/
├── packages/
└── (native repo tooling: rusticate, eslint, pytest, etc.)
```

### 2.1 `workspace.yaml` Schema
```yaml
id: acme-platform
artifacts_dir: /Users/dev/.engineer/workspaces/acme
targets:
  - name: backend
    path: /Users/dev/Projects/acme
    base_branch: main
    verify_cmd: cargo test
  - name: frontend
    path: /Users/dev/Projects/acme-web
    base_branch: main
    verify_cmd: pnpm typecheck && pnpm test
delivery_sync:
  enabled: false                         # Optional: export permanent ADR/summary into target repo on delivery
  path: docs/architecture/decisions/
```

---

## 3. Tech Stack & Multi-Surface Delivery Architecture

To avoid forcing engineers into a single harness or duplicating SOP markdown across repositories, `engineer` ships as a **single static Rust binary** (`engineer`) separating the **Core Engine** from **Thin Delivery Surfaces**:

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                          DELIVERY SURFACES                              │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌─────────────┐ │
│  │     CLI      │  │   Web UI +   │  │  MCP Server  │  │ Thin Skill  │ │
│  │   (`clap`)   │  │ Interactive  │  │ (`eng mcp`)  │  │  / Plugin   │ │
│  │              │  │  PTY (`axum`)│  │  [Iteration] │  │             │ │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘  └──────┬──────┘ │
└─────────┼─────────────────┼─────────────────┼─────────────────┼─────────┘
          │                 │                 │                 │
          └─────────────────┴────────┬────────┴─────────────────┘
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                     `engineer-core` (Rust Library)                      │
│  • State Machine (YAML + Markdown parser/validator)                     │
│  • Embedded Playbook Resolver + `playbook eject` override loader        │
│  • ICM Context Manifest Builder (exact mounted vs. excluded files)      │
│  • Target Repo Adapter (read-only src/, git diff, verify_cmd runner)    │
│  • Rewind & Revision Log Manager                                        │
└─────────────────────────────────────────────────────────────────────────┘
```

### 3.1 Delivery Surfaces
1. **CLI (`engineer-cli` via `clap`):** The foundational primitive (`engineer init`, `engineer ui`, `engineer mount <ID>`, `engineer advance <ID>`, `engineer verify <ID>`, `engineer rewind <ID>`, `engineer playbook eject`, `engineer run <ID>`). Works in terminals, CI pipelines, or wrapped by external runners.
2. **Web Control Plane UI + Interactive Web CLI (`engineer-server`):** Local-first `axum` server embedding the React/Vite frontend (`rust-embed`), `notify` file-watcher (SSE/WebSocket), and a **real interactive terminal (`portable-pty` + `xterm.js`)** so engineers can chat/interview with the agent (`brief`, `spec`) and review gates/rewinds in one place.
3. **MCP Server (`engineer-mcp`, Iteration 2):** Zero-bloat IDE agent interface (`get_stage_context`, `submit_stage_artifact`, `request_rewind`, `run_verification`) with explicit `session_boundary` signals to enforce fresh context across IDE sessions.
4. **Thin Skill / Plugin:** A minimal (~15-line) optional shim pointing the IDE agent to `engineer` MCP/CLI rather than embedding playbook logic.

### 3.2 Zero-Markdown Default & `engineer playbook eject`
* **Default Behavior:** `engineer` ships with all stage prompts (`triage`, `brief`, `spec`, `design`, `tickets`, `verify`) **compiled into the binary**. A freshly initialized `<artifacts_dir>` contains **zero** playbook markdown files.
* **Explicit Eject for Overrides:** Teams that want to customize stage prompts run `engineer playbook eject` (or `engineer playbook eject --stage spec`), which dumps the active embedded markdown templates into `<artifacts_dir>/playbook/`. When resolving a stage prompt, `engineer-core` checks `<artifacts_dir>/playbook/<stage>.md` first and falls back to the compiled-in default for any non-ejected stage.

---

## 4. End-to-End Pipeline & State Machine

The system unifies **reactive incident triage** and **proactive feature delivery** into one convergent workflow governed by two decision diamonds (`triage gate` and `verification`) and an upstream rewind loop.

### 4.1 System Flow Diagram

```text
  [issue] ──> [notifier]
     │
     ▼
┌─────────────────────────────────────────┐
│ BOUNDED TRIAGE CONTEXT (Heavy Logs)     │
│ • get stdout / database / mixpanel logs │
│ • read related code                     │
└────────────────────┬────────────────────┘
                     ▼
          [hypothesis and brief]
                     │
                     ▼
              < triage gate > ──── (Low-risk hotfix) ──────────────────────┐
                     │                                                     │
            (Complex / Feature)                                            │
                     │                                                     ▼
   [feature] ────────┼──> ┌─────────────────────────┐                 ┌─────────┐
                     └──> │      DEV PLAYBOOK       │ ──────────────> │ tickets │
                          │ 1. gen README.md        │                 └────┬────┘
                          │ 2. produce brief.md     │                      │
                          │ 3. brainstorm spec.md   │                      ▼
                          │ 4. compile design.md    │                  ┌───────┐
                          │ 5. breakdown tickets    │                  │ pager │
                          └────────────▲────────────┘                  └───┬───┘
                                       │                                   │
                                (Rewind / Fail)                            ▼
                                       │                           ┌─────────────┐
                                       │                           │ development │
                                       │                           └──────┬──────┘
                                       │                                  │
                                       └────── < verification > ◄─────────┘
                                                      │
                                                   (Pass)
                                                      ▼
                                                ┌──────────┐
                                                │ delivery │
                                                └──────────┘
```

### 4.2 Canonical State Enum (`stage` & `gate`)

Every folder's `README.md` tracks its position across **8 Kanban columns** (`stage`) and **5 gate statuses** (`gate`):

| Column # | `stage` Value | Description | Active Artifact |
| :--- | :--- | :--- | :--- |
| **1** | `triage` | Raw intake from `issue` notifier or `feature` request | `README.md` |
| **2** | `brief` | Hypothesis, interview phase, scope, goal, and metrics | `brief.md` |
| **3** | `spec` | Rules, requirements, scenarios, and Q&A | `spec.md` |
| **4** | `design` | Target code mapping, native-rule crosscheck, diagrams | `design.md` |
| **5** | `tickets` | Feature slicing into atomic executable tasks | `tickets/ticket-XX.md` |
| **6** | `dev` | Pager dispatch and active code implementation in `target_repo` | `tickets/ticket-XX.md` |
| **7** | `verification` | Two-layer verification (repo-native gate + spec/diff alignment) | `verification-report.md` |
| **8** | `delivery` | Verified, merged, optional ADR sync, archived | `README.md` |

**Gate Values (`gate`):**
* `pending` — Ready for execution or awaiting input.
* `awaiting_approval` — Artifact generated; waiting for human sign-off before advancing.
* `passed` — Stage criteria met; eligible to advance to next `stage`.
* `rewind_required` — Upstream conflict detected; execution halted until human approves patch in `rewind-request.md`.
* `bypassed` — Used when `triage gate` fast-tracks a trivial hotfix directly from `brief` to `tickets`.

---

## 5. Detailed Node & Context Manifest Specification

Each node runs in a **fresh, stateless context** with a strictly bounded manifest computed by the Core Engine (`engineer mount <ID>` or `get_stage_context`).

### Node 1: Issue Intake & Bounded Log Triage
* **Trigger:** Automated `notifier` webhook (Sentry, PagerDuty, Datadog) or manual `issue` creation.
* **Mounted Context:** Incident payload + deterministic log filter scripts (`stdout`, `database`, `mixpanel`) + read-only access to stack-trace source files in `target_repo`.
* **Excluded Context:** All other `active-work/` folders.
* **Behavior:**
  1. Executes pre-filters (deduplicate stack traces, cap `tail -n 100`, filter by `trace_id` or `user_id`) so raw telemetry stays bounded (~15k tokens max).
  2. Reads only the functions/modules implicated in the trace.
  3. Synthesizes findings into `brief.md` and initializes `README.md`.
  4. **Purges raw logs** upon session termination—raw telemetry is never passed to downstream nodes.

### Node 2: Triage Gate (`< triage gate >`)
* **Trigger:** Completion of `hypothesis and brief` for an `ISSUE`.
* **Behavior:** Evaluates risk and blast radius:
  * **Fast-Track Path (`gate: bypassed` → `stage: tickets`):** Single-file bug, zero schema/API contract changes, clear root cause. Emits `tickets/ticket-01.md` and routes directly to `pager`.
  * **Standard Path (`gate: passed` → `stage: spec`):** Multi-service impact, state machine changes, schema migrations, or ambiguous requirements. Enters the full `dev playbook`.

### Node 3: Dev Playbook — Step 1 (`gen README.md`)
* **Trigger:** New `feature` intake or `issue` entering the full playbook.
* **Mounted Context:** Intake prompt + `workspace.yaml` + `architecture/` index (if present).
* **Behavior:** Creates `<artifacts_dir>/active-work/<ID>/README.md` (`stage: brief`, `gate: pending`), artifact index, and append-only `## Revision Log`.

### Node 4: Dev Playbook — Step 2 (`produce brief.md`)
* **Trigger:** `stage: brief`, `gate: pending`.
* **Mounted Context:** `README.md` + `architecture/` index + interactive human interview Q&A.
* **Behavior:**
  1. Conducts a focused interview (max 3–5 high-leverage questions) to lock **Scope** (In/Out), **Goal**, and **Success Measurement**.
  2. Writes `brief.md` ($\le 60$ lines) and advances `README.md` to `stage: spec`, `gate: pending`.

### Node 5: Dev Playbook — Step 3 (`brainstorm spec.md`)
* **Trigger:** `stage: spec`, `gate: pending`.
* **Mounted Context:** `README.md` + `brief.md` + relevant domain docs in `architecture/`. *(Raw logs and interview transcripts excluded).*
* **Behavior:**
  1. Translates `brief.md` into **Behavioral Rules**, **Functional Requirements**, **Acceptance Scenarios** (Given/When/Then), and resolved **Edge-Case Q&A**.
  2. Writes `spec.md` ($\le 120$ lines).
  3. Sets `gate: awaiting_approval` for human sign-off, then advances to `stage: design`.

### Node 6: Dev Playbook — Step 4 (`compile design.md` + Upstream Conflict Check)
* **Trigger:** `stage: design`, `gate: pending`.
* **Mounted Context:** `README.md` (including `Revision Log`) + `spec.md` + `target_repo` files (read-only) + `architecture/`.
* **Behavior:**
  1. **Mandatory Upstream Conflict Check (Before Writing Design):** Compares technical reality in `target_repo` against `spec.md` and `brief.md`.
     * **If Conflict / Senior Insight Detected:**
       1. **HALT immediately**—do *not* write `design.md`.
       2. Write `rewind-request.md` detailing the codebase constraint, exact `-` / `+` line patch proposed for `spec.md` (or `brief.md`), and downstream impact.
       3. Update `README.md` to `gate: rewind_required`, `rewind_target: spec` (or `brief`).
     * **If Aligned:**
       1. Maps exact `target_repo` and file paths to create/modify.
       2. Crosschecks against the target repo's own constraints/ADRs (if any).
       3. Generates ASCII/Mermaid sequence diagram and traceability matrix linking every `spec.md` rule to a target module.
       4. Writes `design.md` ($\le 150$ lines) and advances `README.md` to `stage: tickets`.

### Node 7: Dev Playbook — Step 5 (`breakdown tickets`)
* **Trigger:** `stage: tickets`, `gate: pending`.
* **Mounted Context:** `README.md` + `spec.md` + `design.md`.
* **Behavior:**
  1. Slices `design.md` into independent, vertically testable execution tickets (`tickets/ticket-01.md`, `ticket-02.md`, ...).
  2. Each ticket specifies: `target_repo`, exact `target_paths`, acceptance criteria from `spec.md`, required tests, and dependencies.
  3. Advances `README.md` to `stage: dev`.

### Node 8: Pager & Development (`pager` → `development`)
* **Trigger:** `stage: dev`, `gate: pending` (dispatched one ticket at a time via `pager`).
* **Mounted Context:** **Only** `tickets/ticket-XX.md` + `design.md` + target files in `target_repo`. *(Excludes `brief.md`, `spec.md`, and sibling tickets).*
* **Behavior:**
  1. Engineer or coding agent implements changes in `target_repo` using the repo's own conventions and tooling.
  2. Marks `ticket-XX.md` status as `verification` and routes to Node 9.

### Node 9: Two-Layer Verification Gate (`< verification >`)
* **Trigger:** Ticket implementation complete (`stage: verification`).
* **Mounted Context:** `git diff` from `target_repo` + `spec.md` + `tickets/ticket-XX.md` + Layer 1 check output.
* **Behavior:**
  1. **Layer 1 — Repo-Native Gate:** Core Engine executes `verify_cmd` from `workspace.yaml` inside `target_repo` (e.g., `cargo rusticate verify`, `pnpm test`, `pytest`). If Layer 1 fails, implementation returns to `dev` immediately—no LLM tokens wasted on spec review.
  2. **Layer 2 — Spec-to-Diff Alignment:** A fresh verification context inspects `git diff` against every Given/When/Then scenario in `spec.md` and `ticket-XX.md`:
     * **If Fail / Architectural Insight Discovered (`gate: rewind_required`):** Writes `rewind-request.md` with findings, sets `rewind_target: design | spec`, and halts for human review.
     * **If Pass (`gate: passed`):** Marks ticket `done`. If more tickets remain, `pager` dispatches `ticket-(XX+1).md`; once all tickets pass, advances to `stage: delivery`.

### Node 10: Delivery & Knowledge Sync (`delivery`)
* **Trigger:** All tickets verified (`stage: delivery`, `gate: passed`).
* **Mounted Context:** `README.md` + `design.md` + `architecture/`.
* **Behavior:**
  1. Appends permanent architectural notes or ADRs into `<artifacts_dir>/architecture/` (and optionally into `target_repo` if `delivery_sync.enabled` is true).
  2. Marks `README.md` as `stage: delivery`, `gate: passed` and moves the folder to `<artifacts_dir>/archive/`.

---

## 6. Upstream Rewind Protocol (Back-Propagation)

When an engineer or agent discovers an insight during `design` or `verification` that invalidates `spec.md` or `brief.md`, the system executes a deterministic **4-step Rewind Loop** across stateless sessions:

1. **Halt & Emit (`Design` or `Verification` Session):** Writes `rewind-request.md`, sets `gate: rewind_required` and `rewind_target: spec | brief` in `README.md`, and exits.
2. **Human Approval Gate (Web UI / CLI):** Engineer inspects the side-by-side `-` / `+` diff in `rewind-request.md` and selects **Apply Patch** or **Override (Keep Original)**.
3. **Stateless Patch Execution (`Spec` or `Brief` Patch Session):** A fresh session mounts *only* `README.md`, `rewind-request.md`, and the target file (`spec.md` or `brief.md`). It applies the diff, appends a 2-line timestamped explanation to `README.md` under `## Revision Log`, deletes `rewind-request.md`, and sets `gate: pending` on the target stage.
4. **Clean Restart (`Design` Session):** A brand-new `Design` session launches with the updated `spec.md` and `Revision Log`—carrying **zero anchoring bias** from the earlier failed run.

---

## 7. File Schemas (YAML + Markdown)

### 7.1 `README.md` (State Machine Controller)
```markdown
---
id: FEAT-204
title: Real-time payment webhook status sync
type: FEATURE                  # FEATURE | ISSUE
stage: design                  # triage | brief | spec | design | tickets | dev | verification | delivery
gate: rewind_required          # pending | awaiting_approval | passed | rewind_required | bypassed
rewind_target: spec            # brief | spec | design | null
active_ticket: null            # ticket-01.md | null
---

# FEAT-204: Real-time payment webhook status sync

## Artifact Index
- [x] `brief.md` — Approved (2026-12-08)
- [!] `spec.md` — Blocked (upstream patch requested)
- [ ] `design.md` — Halted pending spec patch
- [ ] `tickets/` — Not started

## Revision Log
- `2026-12-08 16:10` `[brief -> spec]`: Scoped to checkout confirmation modal and SSE channel.
- `2026-12-08 17:32` `[design -> rewind]`: Halted design; Kafka consumer lacks partition-key affinity on `intentId`.
```

### 7.2 `tickets/ticket-01.md` (Unified Execution Unit)
```markdown
---
id: TICKET-204-1
parent: FEAT-204
status: ready                  # ready | in_progress | verification | done
target_repo: backend
target_paths:
  - apps/api/src/billing/webhook-consumer.ts
  - packages/shared/src/events/payment-event.ts
---

# TICKET-204-1: Attach monotonic sequence_version to payment events

## Context & Design Reference
Implements Section 2 of `design.md`. Ensures out-of-order Kafka partitions cannot regress UI state.

## Acceptance Criteria
1. Every emitted `PaymentStateEvent` includes integer `sequence_version` sourced from `payments.version`.
2. Unit test simulates `SUCCEEDED (v2)` arriving before `PENDING (v1)` and verifies reducer ignores `v1`.
```

---

## 8. Control Plane UI Specification

The UI is a thin, local-first React/Vite web application served directly from the `engineer` binary (`axum` + `rust-embed` + `notify` file watcher), reading and writing `<artifacts_dir>/active-work/` without a database.

### 8.1 Layout Structure
1. **Workspace Switcher Header:** Select active `workspace.yaml` (showing bound `artifacts_dir` and `target_repos` health).
2. **Top Section — Interactive Pipeline & Gate Topology (35% viewport height):**
   * Renders the live SVG/Canvas node graph (`issue/notifier` + `feature` → `triage gate` → `dev playbook` → `tickets` → `pager` → `development` → `verification` → `delivery`, including the rewind feedback arc).
   * Highlights the active node for the currently selected work item.
   * Displays a **Context Isolation Pill** showing exact mounted vs. excluded files for the next stateless run.
3. **Bottom Section — 8-Column Lifecycle Board (65% viewport height):**
   * Columns: `Triage` | `Brief` | `Spec` | `Design` | `Tickets` | `Dev` | `Verification` | `Delivery`.
   * Each card displays ID, title, type badge (`FEAT` / `ISSUE`), active ticket indicator (`ticket-02.md`), and visual amber/red border when `gate: rewind_required`.
4. **Slide-Over Artifact Drawer & PR Rewind Diff Modal:**
   * Clicking any card opens a clean Markdown viewer/editor for `README.md`, `brief.md`, `spec.md`, `design.md`, and `tickets/*.md`.
   * When `gate: rewind_required`, pins an inline GitHub-PR style diff banner (`-` removed lines / `+` added lines) with **Approve Patch & Rewind** and **Override** buttons.
5. **Interactive Web CLI (`portable-pty` + `xterm.js`):**
   * Collapsible bottom terminal pane backed by a real `portable-pty` session over WebSocket.
   * Clicking **Start Stage** spawns a **fresh** agent process (`claude`, `codex`, `opencode`, or configured runner) with *only* the stage's mounted context injected. Engineers can interact directly (e.g., answering `brief` interview questions or steering `spec` brainstorming), then tear down the PTY and spawn a clean session for the next stage.

---

## 9. Implementation Roadmap (Phased Delivery)

* **Phase 1 — `engineer-core` & `engineer-cli`:** Build the Cargo workspace, YAML+Markdown state machine (`workspace.yaml`, `README.md`, `ticket-XX.md`), embedded playbook resolver + `engineer playbook eject`, ICM Context Manifest builder, Layer 1 `verify_cmd` runner, and CLI (`init`, `new`, `mount`, `advance`, `verify`, `rewind`).
* **Phase 2 — `engineer-server` & Interactive Web UI:** Build the `axum` server (`notify` SSE/WS watcher, `portable-pty` WebSocket terminal, `rust-embed` static serving) and React/Vite frontend (topology graph, 8-column board, artifact/rewind diff drawer, `xterm.js` interactive CLI).
* **Phase 3 — `engineer-mcp` & Thin Skill Shim:** Expose `engineer-core` over MCP (`get_stage_context`, `submit_stage_artifact`, `request_rewind`, `run_verification` with `session_boundary` signals) plus a ~15-line skill/plugin pointer for IDE agents.
* **Phase 4 — Webhook & Pager Automation:** Wire Sentry/GitHub issue webhooks into Node 1 (Bounded Log Triage) and automated CI/git hooks into Node 9 (Two-Layer Verification Gate).
