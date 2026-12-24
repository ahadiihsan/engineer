# `engineer` — As-Built E2E Feature Documentation

**Status:** Synced with codebase (`v0.1.0`)
**Supersedes:** [agent_dev_playbook_control_plane_prd.md](agent_dev_playbook_control_plane_prd.md) (original v2.0 PRD)

---

## 1. System Architecture & Surfaces

`engineer` is a local-first, filesystem-backed **Engineering Control Plane** shipped as a single Rust binary (`engineer`) with an embedded React 19 / Vite / Tailwind v4 frontend (`rust-embed`).

```mermaid
flowchart TB
    subgraph Surfaces["Delivery Surfaces"]
        CLI["CLI (engineer-cli / clap)"]
        WEB["Web Control Plane UI (React + BoardUI)"]
        MCP["MCP Server (engineer-mcp / stdio JSON-RPC)"]
    end

    subgraph Server["engineer-server (Axum HTTP + SSE + WS)"]
        API["REST API (/api/*)"]
        SSE["SSE Watcher (/api/events)"]
        ORCH["Task Orchestrator & Scheduler"]
        WT["Git Worktree Manager"]
        CHUB["ChatHub (/api/chat WS)"]
        PHUB["SessionHub / PTY (/api/pty WS)"]
        GH["GitHub Poller (60s via gh CLI)"]
    end

    subgraph Core["engineer-core (Filesystem State Machine)"]
        STATE["Work Items & Tickets (YAML + MD)"]
        EXEC["Execution State (execution_state.yaml)"]
        MAN["Context Manifest & Playbooks"]
        VER["Layer 1 Verify Runner (sh -c)"]
        CFG["Global & Workspace Config + AES-GCM Secrets"]
    end

    subgraph Disk["Local Filesystem & External CLIs"]
        FS["~/.engineer/ + artifacts_dir/"]
        REPO["Target Git Repos + .worktrees/"]
        AGENTS["CLIs: claude, codex, agy, opencode, deepseek, command-code, gcloud, sql-mcp"]
    end

    WEB --> API & SSE & CHUB & PHUB
    CLI --> Core
    CLI -->|"engineer ui"| Server
    CLI -->|"engineer mcp"| MCP
    MCP --> Core
    MCP -->|"sql_* bridge"| AGENTS
    API & ORCH & GH --> Core
    ORCH --> WT & CHUB
    WT --> REPO
    CHUB & PHUB --> AGENTS
    Core --> FS
    VER --> REPO
```

### Workspace & Disk Layout

```text
~/.engineer/ (or dirname($ENGINEER_CONFIG))
├── config.yaml                          # GlobalConfig (workspaces, active_workspace, github_issue_listener, sql_mcp, gcloud, agents)
└── master.key                           # 32-byte AES-256-GCM key (base64, 0600 on Unix)

<artifacts_dir>/
├── workspace.yaml                       # WorkspaceConfig (targets[] — optional git/non-git folders, github_repositories, github_projects, dev_execution)
├── playbook/<stage>.md                  # Optional ejected prompt overrides (`engineer playbook eject`)
├── .workspace/
│   ├── sessions/
│   │   ├── index.json                   # Vec<SessionRecord> (workspace-scoped chats, with title, purpose, archived)
│   │   └── sess-NNN.chat.jsonl          # Workspace Chat JSONL transcript
│   └── attachments/att-<ms>-<name>      # Uploaded media for workspace chats (<= 20 MiB)
├── .worktrees/<ITEM-ID>/<TICKET-ID>/    # Isolated git worktrees created during task execution
├── active-work/<ITEM-ID>/
│   ├── README.md                        # WorkItemMeta YAML frontmatter (incl. tags[]) + Description / Explanation / Artifact Index / Revision Log
│   ├── inquiry.md                       # Initial problem description (or GitHub-synced issue body)
│   ├── brief.md | spec.md | design.md   # Stage artifacts
│   ├── verification-report.md           # Layer 1 verify_cmd stdout/stderr + git diff --stat, per repository
│   ├── verification_state.yaml          # Latest check of each repository, written only by ecplane; delivery reads it
│   ├── rewind-request.md                # Temporary lock file while gate == rewind_required
│   ├── evidence/*.md                    # Triage evidence (auto-listed in brief.md ## Additional Notes)
│   ├── tickets/*.md                     # TicketMeta YAML frontmatter + acceptance criteria
│   ├── execution_state.yaml             # WorkItemExecutionState (sequence_active, work_trunks, per-ticket ExecState)
│   ├── sessions/
│   │   ├── index.json                   # Vec<SessionRecord>
│   │   └── sess-NNN.{log|chat.jsonl}    # PTY raw log or structured Chat JSONL transcript
│   └── attachments/att-<ms>-<name>      # Uploaded media (<= 20 MiB)
└── archive/<ITEM-ID>/                   # Work item folder moved here upon reaching Delivery
```

---

## 2. Work Item Creation, Tags & Intake Flows

Work items enter the system through **four** paths:

1. **Web UI (`+ New Work Item` → `Manual input`)** → `POST /api/work-items?workspace=<ws>`
   - Fields: workspace selector (when >1 workspace exists), `type` (`FEATURE` | `ISSUE`), `id` (required, e.g. `FEAT-204`), `title` (required), `description` (Markdown, optional), optional normalized `tags`, `draft` (boolean switch), plus optional media attachments uploaded into `attachments/`.
2. **Web UI (`+ New Work Item` → `Assisted by agent` / `New PRD intake`)** → Workspace Chat (`scope=workspace&purpose=intake`) seeded with `crates/engineer-core/prompts/intake.md`
   - Agent inspects existing work items via `list_work_items` and submits a read-only split proposal via `engineer-mcp`'s `propose_work_items` tool.
   - Chat UI renders `ProposedWorkItemsCard` for human confirmation: users toggle items, edit IDs/titles/tags, pick `Draft` vs `Brief` per item (or batch), and commit via `POST /api/workspaces/{workspace}/work-items/batch`.
3. **CLI (`engineer new <feature|issue> <id> <title>`)** → `create_work_item`.
4. **GitHub Issue & ProjectV2 Listener** (`github::listen`, polls every 60s via `gh api` when `github_issue_listener` is enabled, or on manual `Refresh` in the Draft column) → `sync_github_issue`.
   - Creates `GH-<number>` as `WorkType::Issue`, `draft: true`.
   - Re-syncs updates from GitHub without changing `stage`, preserving local notes below `<!-- engineer:local-inquiry -->`.

### Work Item Tags & Topbar Dual-Mode Bar
- **Tags (`tags: Vec<String>`)**: Normalized (`trim`, strip `#`, lowercase, whitespace → `-`, deduplicated) on `WorkItemMeta` in `README.md`. Editable at creation or inline in the work-item detail header (`PUT /api/work-items/{id}/tags`), rendered as `TagChip` pills on board cards, and searchable via `#tag` or tag substring.
- **Topbar Dual-Mode Search / Ask AI Composer**: Defaults to compact card/tag search (`Search cards or #tag…`) with an **Ask AI** pill (`/` shortcut). Switching modes preserves text focus and carries any existing search query into the prompt; expanding into an in-flow BoardUI composer with file attachment (`+`), target workspace selector (when >1 selected), agent runner, `ModelSelector`, and send (`↑`) launches directly into a workspace-scoped chat session.

### What Creation Writes to Disk
- Validates `id` is non-empty, not `.`/`..`, and contains no `/` or `\`; rejects duplicates in both `active-work/` and `archive/`.
- Initial `stage`: `ISSUE` → `triage`; `FEATURE` → `brief`. Initial `gate`: `pending`.
- Creates `active-work/<ID>/inquiry.md` and `active-work/<ID>/README.md` (with `Artifact Index` and `[init]` revision log entry).
- Draft items (`draft: true`) sit in the **Draft** column and block stage advancement and agent sessions until promoted via **Move to Planning** (`POST /api/work-items/{id}/plan`).

---

## 3. Pipeline Stages, Gates & Rewind Protocol

### 3.1 Work Item Stage State Machine (`README.md`)

Every work item tracks `stage` (8 stages) and `gate` (`pending` | `awaiting_approval` | `passed` | `rewind_required` | `bypassed`).

```mermaid
stateDiagram-v2
    [*] --> Draft: "Create (draft=true) or GitHub Sync"
    [*] --> Triage: "Create ISSUE (draft=false)"
    [*] --> Brief: "Create FEATURE (draft=false)"

    Draft --> Triage: "Move to Planning (ISSUE)"
    Draft --> Brief: "Move to Planning (FEATURE)"

    Triage --> Brief: "advance (standard)"
    Triage --> Tickets: "bypass (fast-track, no tickets yet)"
    Triage --> Dev: "bypass (fast-track, tickets exist)"

    Brief --> Spec: "advance (requires brief.md)"
    Spec --> Design: "advance (requires spec.md)"
    Design --> Tickets: "advance (requires design.md)"
    Tickets --> Dev: "advance (requires >=1 tickets/*.md)"
    Dev --> Verification: "advance"
    Verification --> Delivery: "advance, once the latest work passed verification (auto-archives to archive/)"

    Delivery --> [*]
```

### 3.2 Stage-to-Board Column Mapping (Web UI)

The UI renders a **6-column board with two paired collapsible accordions**:

| Board Column | Paired With | Renders | Stages Included |
| :--- | :--- | :--- | :--- |
| **Draft** *(collapsible)* | Planning | Parent work items | Any item with `draft: true` |
| **Planning** *(collapsible)* | Draft | Parent work items | `triage`, `brief`, `spec`, `design`, plus `tickets` with 0 tickets |
| **Ready to Dev** *(fixed)* | — | Sliced tickets grouped by parent | Tickets with `status: ready` |
| **In Progress** *(collapsible)* | Delivery | Sliced tickets grouped by parent + unsliced `dev` items | Tickets with `status: in_progress` |
| **Verification** *(fixed)* | — | Sliced tickets grouped by parent + `verification` items with no open ticket | Tickets with `status: verification` |
| **Delivery** *(collapsible)* | In Progress | Parent work items (`archive/`) | `stage: delivery` |

### 3.3 Human Approval & Rewind Flow

- **Approval Gate**: Agents call MCP `request_human_approval` or `submit_stage_artifact(..., await_approval=true)` to set `gate: awaiting_approval`. This blocks `advance_work_item`, shows a `"Needs Human"` badge, and queues the item in **Review Board**. Clicking **Approve & Advance →** calls `POST /approve-advance` (and auto-calls `POST /execution/start` when advancing out of `tickets`).
- **Rewind Request**: Triggered via UI (**Fail Verification → Request Redesign** → `POST /rewind`), MCP (`request_rewind`), or CLI (`engineer rewind`). Writes `rewind-request.md`, sets `gate: rewind_required` and `rewind_target`, and pauses `sequence_active`.
- **Rewind Resolution**: `POST /rewind-resolve` (`{ apply: true | false }`) deletes `rewind-request.md`, resets `gate: pending` and `rewind_target: null`, and if `apply: true`, sets `stage = target`.

---

## 4. Task Execution Orchestration & Git Worktree Lifecycle

### 4.1 Dual State Model
1. **Board status (`tickets/*.md` frontmatter `status`)**: `ready` (aliases `pending`) | `in_progress` | `verification` | `done`.
2. **Runtime execution state (`execution_state.yaml` `exec_state`)**: `idle` | `queued` (aliases `pending`) | `running` | `awaiting_review` | `conflict` | `merged` | `failed` | `interrupted`.

### 4.2 E2E Orchestrated Execution Flow

```mermaid
sequenceDiagram
    actor User
    participant UI as Web UI
    participant Orch as Orchestrator
    participant Git as git_worktree.rs
    participant Chat as ChatHub (Headless Agent)

    User->>UI: Approve Tasks & Start Dev / Start Sequence
    UI->>Orch: POST /execution/start
    Orch->>Orch: sequence_active = true, queue auto_work Ready tickets
    Orch->>Orch: select_next_tasks (deps merged/verif/done, sort priority>severity>order, cap max_parallel)
    Orch->>Git: ensure_work_trunk (work/<item-id> from base_branch)
    Orch->>Git: create_task_worktree (.worktrees/<item>/<ticket> on tasks/<item>/<ticket>)
    Orch->>Chat: launch_headless_chat (ChatMode, ApprovalLevel::Auto, cwd=worktree)
    Note over Orch,Chat: Ticket status=in_progress, exec_state=running

    Chat-->>Orch: turn_tx emits (active=false)
    Orch->>Git: compute_task_diff (merge-base vs worktree)
    Orch->>Orch: exec_state = awaiting_review, tick_scheduler()

    User->>UI: Inspect TaskDiffReview
    alt Approve & Merge
        UI->>Orch: POST /tickets/{ticket}/approve-merge
        Orch->>Git: Check clean worktree + git rebase work/<item-id>
        alt Clean Rebase
            Orch->>Git: Merge to work/<item-id> (squash / rebase_ff / merge)
            Orch->>Git: Remove worktree & delete task branch
            Orch->>Orch: status=verification, exec_state=merged, tick_scheduler()
        else Rebase Conflict
            Orch->>Orch: exec_state = conflict
            Orch->>Chat: Send conflict resolution prompt
        end
    else Request Changes
        UI->>Orch: POST /tickets/{ticket}/request-changes
        Orch->>Orch: exec_state = running
        Orch->>Chat: Send feedback prompt
    end

    User->>UI: Run Verify -> Approve Task (Done)
    UI->>Orch: POST /tickets/{file}/status { status: done }
    Note over Orch: If all tickets Done -> auto-advance parent to Delivery (archive/)
```

### 4.3 Scheduling & Concurrency Rules
- **Startup Recovery**: On `engineer-server` boot, persisted `Running` tickets are marked `Interrupted`, and `sequence_active` is reset to `false`.
- **Workspace Concurrency Cap**: `max_parallel_tasks` (default `2`) is enforced across all active work items in the workspace.
- **Dependency Gating**: A ticket's `depends_on` list is satisfied when each dependency has `exec_state == merged` OR `status` in `{verification, done}`.
- **Priority Ordering**: `priority` (`urgent > high > medium > low`) → `severity` (`critical > major > minor > trivial`) → `order` ascending → `id` ascending.
- **Agent Resolution Order**: Ticket `agent_config` (`mode: custom`) → Workspace `dev_execution.default_agent` → Global `agents.default_models[agent]`.

---

## 5. Agent Sessions: Chat Mode vs Terminal (PTY)

| Aspect | Chat Mode (`/api/chat` WS) | Terminal / PTY Mode (`/api/pty` WS) |
| :--- | :--- | :--- |
| **Supported Runners** | `claude`, `codex`, `agy`, `opencode`, `commandcode` | `claude`, `codex`, `agy`, `opencode`, `deepseek`, `commandcode`, `shell` |
| **Driver Protocol** | `claude` (`stream-json`), `codex` (`app-server` JSON-RPC), `agy` & `opencode` (`acp` JSON-RPC) | `portable-pty` + `xterm.js` |
| **MCP Registration** | Auto-registers `engineer mcp` stdio server (`--mcp-config` for Claude, `-c mcp_servers.engineer` for Codex, `mcpServers` in ACP `session/new`) | Depends on CLI config |
| **Transcript Persistence** | `<item>/sessions/sess-NNN.chat.jsonl` or `<ws>/.workspace/sessions/sess-NNN.chat.jsonl` | `<item>/sessions/sess-NNN.log` |
| **Scope & Lifecycle** | Work-item bound (`item=...`) or workspace-scoped (`scope=workspace`); early prompts queued until driver init completes; workspace sessions auto-resume on click and can be archived (`PUT /api/workspaces/{ws}/sessions/{sid}/archive`) | Work-item bound (`item=...`) |
| **Orchestrator Usage** | Used exclusively by background task execution (`ApprovalLevel::Auto`) | Never used by orchestrator |
| **Media Attachments** | Supported (`POST /attachments`, <= 20 MiB, magic-byte check) and mounted in context manifests | Not supported |
| **Model & Effort Picker** | Unified `ModelSelector` (groups model effort variants + `Faster` ↔ `Smarter` thinking-level control) | Uses runner default or session launch flags |
| **Live Supervision** | Reattachable via `ChatHub` (signed-in, same-origin only); replays JSONL + streams live events; inline approval cards (`ask`, `auto_edits`, `auto`) & DOMPurify-sanitized Markdown | Reattachable via `SessionHub` (signed-in, same-origin only); replays ring buffer + streams PTY output |

---

## 6. Workspaces & Settings

### 6.1 Workspaces
- **VS Code–Inspired Welcome Empty State (`WorkspaceEmptyState.tsx`, `AddWorkspaceModal.tsx`)**: When no workspaces are registered, **Dashboard**, **Board**, and **Workspaces** render a centered Welcome screen with **Add workspace…** (`POST /api/workspaces`, supporting git repositories, plain non-git folders via `POST /api/pick-folder`, or standalone planning-only workspaces via `init_standalone_workspace`), **Configure Engineer settings**, and a copyable `engineer init` CLI snippet.
- **Workspaces Chat View (`WorkspaceChatView.tsx`)**: Two-pane workspace & session explorer:
  - **Sidebar**: Top `New chat` and `New PRD intake` actions (prompting a searchable workspace picker when >1 workspace exists), per-workspace session list with auto-resume on click and hover/focus archive toggle (`PUT /api/workspaces/{ws}/sessions/{sid}/archive`), and hover/focus workspace actions: **`+`** (new chat in workspace) and **`⋮`** menu (**Settings** full panel, **Manage files**, **Open in file manager**, **Delete from Engineer**).
  - **Workspace Removal (`DELETE /api/workspaces/{ws}`)**: Unregisters the workspace from `~/.engineer/config.yaml` without deleting files/repos on disk, updates `active_workspace`, clears stale board cards/localStorage selection, and delists the workspace from all SQL MCP credentials.
- **Workspace Settings Panel (`WorkspaceSettingsPanel`, `PUT /api/workspaces/{ws}/settings`)**: Opens directly as a full panel inside the Workspaces main pane (or modal):
  - **Source Folders (`targets`)**: Add/remove target codebases via OS-native folder picker (`POST /pick-folder`). Auto-derives `github_repositories` from `git remote -v` (ignoring non-git folders).
  - **GitHub Organization Projects**: Add/remove `https://github.com/orgs/<org>/projects/<num>` URLs; validates and fetches titles via `gh api graphql`.
  - **Dev Execution**: Configures `default_agent`, `model` + `thinking_level` (via the unified `ModelSelector` with `Agent default` fallback), `max_parallel_tasks`, and `merge_strategy` (`squash` | `rebase_ff` | `merge`). Note: parallel git worktree execution in `Dev` requires a git repository target.

### 6.2 Global Settings (`GET`/`PUT /api/settings`)
Organized in `EngineerSettings` as a two-pane category layout (**AI Agents**, **GitHub**, **SQL Databases**, **Google Cloud**):
1. **AI Agents**: Scans `PATH` for `codex`, `claude`, `agy`, `opencode`, `deepseek`, `command-code`; enables/disables runners and configures `default_model` and `default_thinking_level` via `ModelSelector`.
2. **GitHub**: Toggles 60s background polling of connected repos and GitHub Projects into Draft work items.
3. **SQL Databases (SQL MCP)**: Enables SQL tools in `engineer-mcp`, read-only toggle (with hardened read-only SQL filtering), encrypted DB credentials (AES-256-GCM via `~/.engineer/master.key`), per-workspace scoping (delisted automatically on workspace removal), and live connection testing (`SELECT 1`).
4. **Google Cloud (GCloud CLI)**: Enable toggle, read-only mode, live auth check (`gcloud auth list` + ADC), and modal login flow.

---

## 7. Dashboard, Usage & Workspace Files

- **Dashboard & Agent Limits (`usage.rs`, `DashboardView.tsx`, `AgentLimitsSidebar.tsx`)**: Aggregates per-workspace AI token/cost usage across sessions (`ai_usage`) and live agent quota/rate limits (cached in `limits_cache`), rendered with BoardUI KPI stat cards.
- **Workspace File Manager (`GET /api/workspaces/{workspace}/files`, `WorkspaceFilesView.tsx`, `MarkdownEditor.tsx`)**: Lists attachments and artifacts across `active-work/` and `archive/`, with in-app preview, Markdown editing, and OS explorer open.
- **Review Board (`ReviewBoardView.tsx`)**: Surfaces `awaiting_approval` and `rewind_required` items with batch approval and rewind resolution.

---

## 8. PRD vs. Code Drift Summary

| Feature / Area | Original PRD (v2.0) | Actual Codebase |
| :--- | :--- | :--- |
| **Board Layout** | 8-column lifecycle board + top interactive SVG Pipeline Topology Graph | **6-column board** with 2 paired collapsible accordions. No topology graph. |
| **Intake & Drafts** | Webhook notifier (Sentry/PagerDuty/Datadog) + bounded log scripts | **GitHub Issues & ProjectV2 60s polling**, manual `New Work Item` modal, and **Workspace PRD intake** (`propose_work_items` MCP tool + human confirmation into `Draft` or `Brief`) with normalized `tags`. |
| **Workspaces & Onboarding** | CLI `engineer init` only | **VS Code–style Welcome empty state + `AddWorkspaceModal`** (git repo, non-git folder, or standalone), **Workspace Chat** with session archive & auto-resume, full-panel workspace settings, and workspace delisting on removal. |
| **Task Execution** | Sequential single-ticket "pager" editing target repo directly | **Parallel background `Orchestrator`** with work trunk (`work/<id>`), isolated worktrees (`tasks/<id>/<ticket>`), in-app `TaskDiffReview`, local merge strategies, and conflict supervision. |
| **Agent Interaction** | Collapsible bottom `xterm.js` PTY terminal only | **Structured Chat Mode** (default, with media attachments & inline approvals) + toggleable **Terminal (PTY)** in a split pane inside the Work Item modal. |
| **Delivery Stage** | Active Stage 8 agent session that writes ADRs & runs `delivery_sync` | **Auto-archived** to `archive/<ID>` upon advancing from `Verification` or marking last ticket `Done`, if the latest work passed verification. |
| **Integrations** | Not in PRD | **SQL MCP bridge**, **GCloud CLI**, **GitHub Projects**, and **Agent model probing**. |
