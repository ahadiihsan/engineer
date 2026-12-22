# Workspace Session vs. Stage / Work-Item Session: Deep Review & Fix Guide

This document compares **Workspace chat sessions** (`scope=workspace`, `item_id="__workspace__"`) and **Stage / work-item chat sessions** (`item=<id>`, `stage=<stage>` / optional `ticket=<file>`) across the backend, MCP server, and frontend. It calls out every confirmed parity gap and bug so another agent can fix them systematically.

---

## 1. Executive Summary

Both session types share the same backend hub (`ChatHub` in [chat/mod.rs](../crates/engineer-server/src/chat/mod.rs)) and the same frontend chat component ([AgentChatView.tsx](../web/src/components/AgentChatView.tsx)), **but the surrounding wiring differs significantly**.

The biggest gaps affecting users right now:

1. **Diff review is broken/no-op in stage sessions** — `ChangedFilesCard` renders in chat, but `App.tsx` does not pass `onReviewChanges`, so clicking **Review** or a file row does nothing.
2. **Local file citation preview is missing in stage sessions** — `App.tsx` does not pass `onOpenLocalFile`, so file links in markdown do not open a preview pane.
3. **No right panel (Terminal / File Preview / Diff Review) in stage sessions** — only `WorkspaceChatView.tsx` mounts `WorkspaceRightPanel`.
4. **Worktree diff snapshot bug in `ChatHub` (backend)** — `ChatHub` always snapshots `base_cfg.mention_targets` (`ws.targets`, the main repo paths) instead of the ticket's isolated git worktree (`prep.cwd`), so `FileChanges` cards in Dev/task sessions miss edits made inside the worktree.
5. **Worktree file resolution gap (backend)** — `resolve_any_workspace_file` only searches `ws.targets` and `ws.artifacts_dir`, not ticket worktree paths, so previewing cited files from a ticket worktree will 404 or show the main repo's copy.
6. **Custom MCP tool cards (`propose_work_items`, etc.) are not rendered in stage sessions** — `App.tsx` does not pass `renderToolCall`.
7. **Header controls (`branchControl`, `resourcesControl`) are missing in stage sessions.**
8. **Intentional vs. incidental backend differences** — SQL MCP is hardcoded `false` in workspace sessions, while `propose_branch_switch` is intentionally gated to workspace sessions only.

---

## 2. Full Feature Parity Matrix

### 2.1 Frontend (`AgentChatView` props & surrounding UI)

| Feature | Workspace session ([WorkspaceChatView.tsx](../web/src/components/WorkspaceChatView.tsx#L1292-L1406)) | Stage / work-item session ([App.tsx](../web/src/App.tsx#L4626-L4706)) | Status |
|---|---|---|---|
| `onReviewChanges` (`ChangedFilesCard` **Review** button & file row click) | Passed → `openDiffReviewTab` | **Omitted** (no-op via `onReviewChanges?.(...)` in [AgentChatView.tsx](../web/src/components/AgentChatView.tsx#L898-L905)) | **Bug / gap** |
| `onOpenLocalFile` (markdown local file citations) | Passed → `openFilePreviewTab` | **Omitted** (no-op in [RichMarkdown.tsx](../web/src/components/RichMarkdown.tsx#L268-L275)) | **Gap** |
| Right panel (`WorkspaceRightPanel`: Terminal, File Preview, Diff Review tabs) | Mounted with resizable vertical split ([WorkspaceChatView.tsx](../web/src/components/WorkspaceChatView.tsx#L1410-L1454)) | **Not mounted** (ticket diffs live separately in `TaskDiffReview` at [App.tsx](../web/src/App.tsx#L3898)) | **Gap** |
| `branchControl` (`WorkspaceBranchPicker`) | Passed ([WorkspaceChatView.tsx](../web/src/components/WorkspaceChatView.tsx#L1298-L1310)) | **Omitted** | **Gap** |
| `resourcesControl` (`ContextResourcesPicker`) | Passed ([WorkspaceChatView.tsx](../web/src/components/WorkspaceChatView.tsx#L1311-L1324)) | **Omitted** | **Gap** |
| `attachmentUploadUrl` | Explicit `/api/workspaces/{ws}/attachments` ([WorkspaceChatView.tsx](../web/src/components/WorkspaceChatView.tsx#L1340)) | Uses default work-item URL (`/api/work-items/{id}/attachments?workspace=...`) | **OK (intentional)** |
| Delete attachment URL | Branches on `itemId === "__workspace__"` ([AgentChatView.tsx](../web/src/components/AgentChatView.tsx#L1102-L1106)) | Uses work-item endpoint | **OK (intentional)** |
| `renderToolCall` | Renders `ProposedBranchSwitchCard` and `ProposedWorkItemsCard` ([WorkspaceChatView.tsx](../web/src/components/WorkspaceChatView.tsx#L1376-L1405)) | **Omitted** (even though `propose_work_items` is registered in MCP for all sessions) | **Gap** |
| `readOnly` | Always live/auto-resumed on click | `selectedSessionId !== "live"` for closed transcripts | **OK (intentional)** |
| `onChangeModel` persistence | Sends WS `set_model` only (server persists per session) | Sends WS `set_model` + `saveRunnerModel(...)` locally ([App.tsx](../web/src/App.tsx#L4683-L4692)) | **Minor inconsistency** |
| Session archive & rename | Supported via `/api/workspaces/{ws}/sessions/{sid}/archive` and `/title` | Not exposed in the same way | **Check if desired** |
| `SessionMode::Terminal` | Not supported (`Chat` only) | Supported alongside `Chat` ([App.tsx](../web/src/App.tsx#L4710-L4745)) | **OK (intentional)** |

### 2.2 Backend (`ws_chat`, `ChatHub`, diff & file APIs)

| Area | Workspace session ([lib.rs](../crates/engineer-server/src/lib.rs#L2664-L2746)) | Stage / work-item session ([lib.rs](../crates/engineer-server/src/lib.rs#L2747-L2813)) | Status |
|---|---|---|---|
| Session storage root | `<artifacts_dir>/.workspace` | `<item_dir>` | **OK (intentional)** |
| Draft guard | N/A | Blocked if `item.readme.meta.draft` | **OK (intentional)** |
| `cwd` | First target repo (fallback `ws.artifacts_dir`) | `resolve_stage_cwd` / `resolve_ticket_cwd` (item dir for Brief/Spec/Tickets/Delivery; target repo or **ticket worktree** for Dev) ([lib.rs](../crates/engineer-server/src/lib.rs#L2815-L2850)) | **OK (intentional)** |
| `extra_source_dirs` | All `ws.targets` paths | All `ws.targets` only when `stage.is_none()`; empty `Vec::new()` when `stage.is_some()` ([lib.rs](../crates/engineer-server/src/lib.rs#L2472-L2476)) | **OK (review)** |
| `system_instruction` | `intake_prompt()` if `purpose == "intake"`, else empty + context resources rule | `prep.seed_prompt` (stage prompt + gcloud rule + context resources rule) when not resuming | **OK (intentional)** |
| `sql_mcp_enabled` / `sql_mcp_internal` | **Hardcoded `false` / `false`** ([lib.rs](../crates/engineer-server/src/lib.rs#L2740-L2741)) | From config (`prep.sql_mcp_enabled` / `prep.sql_mcp_internal`) | **Verify intent** |
| `model` / `thinking_level` | Raw query params (`q.model`, `q.thinking_level`) | Resolved defaults (`prep.effective_model`, `prep.effective_thinking_level`) | **Minor gap** |
| Turn diff baseline & `FileChanges` block | Snapshots `base_cfg.mention_targets` (`ws.targets`) ([chat/mod.rs](../crates/engineer-server/src/chat/mod.rs#L900-L908), [chat/mod.rs](../crates/engineer-server/src/chat/mod.rs#L1066-L1094)) | **Same** — still snapshots `ws.targets` instead of the ticket worktree! | **Bug** |
| Diff review API | `GET /api/workspaces/{ws}/git/diff` → `compute_workspace_diff(&ws)` (uncommitted + untracked across `ws.targets`) ([context_resources.rs](../crates/engineer-server/src/context_resources.rs#L271-L280)) | `GET /api/work-items/{id}/tickets/{ticket}/diff` → `compute_task_diff(&wt_path, &trunk, &task_br)` ([lib.rs](../crates/engineer-server/src/lib.rs#L1315-L1330)) | **Schema/behavior mismatch** |
| Cited file preview API | `GET /api/workspaces/{ws}/directory/file?abs_path=...` → `resolve_any_workspace_file` (searches `ws.targets` and `ws.artifacts_dir`) ([context_resources.rs](../crates/engineer-server/src/context_resources.rs#L470-L543)) | Same endpoint if wired — **does NOT search ticket worktree paths** | **Bug for worktrees** |

### 2.3 MCP Server (`crates/engineer-mcp/src/lib.rs`)

| Tool | Workspace session | Stage / work-item session | Status |
|---|---|---|---|
| `propose_branch_switch` | Exposed and allowed (`ENGINEER_ITEM == "__workspace__"`) ([lib.rs](../crates/engineer-mcp/src/lib.rs#L291-L314), [lib.rs](../crates/engineer-mcp/src/lib.rs#L579-L592)) | Hidden and rejected | **OK (intentional)** |
| `propose_work_items` | Exposed and rendered via `ProposedWorkItemsCard` | Exposed in MCP, **but not rendered via `renderToolCall` in `App.tsx`** | **Gap** |
| All other tools (`get_stage_context`, `submit_stage_artifact`, `advance_stage`, `request_human_approval`, `request_rewind`, `run_verification`, `fail_ticket_verification`, context resources, SQL tools) | Exposed | Exposed | **OK** |

---

## 3. Root Causes of the Key Bugs

### 3.1 Diff Review & File Preview Missing in Stage Sessions
- [DiffReviewPane.tsx](../web/src/components/DiffReviewPane.tsx) currently only supports `GET /api/workspaces/{workspace}/git/diff` (response type `WorkspaceDiffResponse`), which computes uncommitted diffs across `ws.targets`.
- [FilePreviewPane.tsx](../web/src/components/FilePreviewPane.tsx) calls `GET /api/workspaces/{workspace}/directory/file?abs_path=...`.
- [WorkspaceChatView.tsx](../web/src/components/WorkspaceChatView.tsx#L121-L151) and [WorkspaceChatView.tsx](../web/src/components/WorkspaceChatView.tsx#L229-L262) manage right-panel tab state (`rightTabsByWs`, `activeRightTabByWs`, `rightPanelOpen`) locally, so `App.tsx` cannot reuse it without lifting state or mounting a `WorkspaceRightPanel` instance inside the work-item session view.
- In [App.tsx](../web/src/App.tsx#L4626-L4706), `AgentChatView` is rendered without `onReviewChanges`, `onOpenLocalFile`, `renderToolCall`, `branchControl`, or `resourcesControl`.

### 3.2 `ChatHub` Snapshots the Wrong Directory for Ticket Worktree Sessions
In [chat/mod.rs](../crates/engineer-server/src/chat/mod.rs#L901) and [chat/mod.rs](../crates/engineer-server/src/chat/mod.rs#L1067):
```rust
let targets = self.running.base_cfg.mention_targets.clone();
```
In `ws_chat` ([lib.rs](../crates/engineer-server/src/lib.rs#L2795-L2799)), `mention_targets` is always populated from `ws.targets`, ignoring `prep.cwd` (which may be a linked git worktree returned by `resolve_ticket_cwd`).
Result:
- Edits made by a ticket/Dev agent inside its worktree are **invisible** to `snapshot_targets_diff` / `diff_turn_snapshots`.
- No `ChatBlock::FileChanges` card is emitted at the end of the turn (or worse, unrelated edits in the main repo are attributed to the ticket turn).

### 3.3 `resolve_any_workspace_file` Ignores Ticket Worktree Paths
In [context_resources.rs](../crates/engineer-server/src/context_resources.rs#L470-L543), `resolve_any_workspace_file` checks:
1. `<target_name>/<rel_path>` inside `ws.targets`
2. `<rel_path>` inside each `ws.targets` root
3. `<rel_path>` inside `ws.artifacts_dir`

It has no awareness of an optional `item` / `ticket` worktree path, so a cited absolute path inside a worktree will fail to resolve (404), and a relative path will show the main repo file instead of the worktree's modified file.

---

## 4. Recommended Fix Plan (Ordered)

### Task 1 — Fix `ChatHub` Turn Diff Targets for Worktree Sessions (Backend)
- Add a dedicated `diff_targets: Vec<(String, PathBuf)>` field to `ChatLaunchConfig` (keeping `mention_targets` strictly for `@`-mentions), or derive it at launch time in `ws_chat`:
  - For workspace sessions and non-worktree stage sessions: use `ws.targets`.
  - For ticket sessions with a worktree (`prep.cwd` differs from `ws.target(&doc.meta.target_repo)`): replace that target's path in `diff_targets` with `prep.cwd`.
- Update `push_user_message` ([chat/mod.rs](../crates/engineer-server/src/chat/mod.rs#L901)) and `set_turn_active` ([chat/mod.rs](../crates/engineer-server/src/chat/mod.rs#L1067)) to snapshot `base_cfg.diff_targets`.
- **Verify:** Unit or integration test confirming a file edit inside a ticket worktree produces a `ChatBlock::FileChanges` message with the right `target_id` and `path`.

### Task 2 — Support Worktree-Scoped File Preview & Diff in Server APIs (Backend)
- **File preview:** Extend `DirectoryQuery` / `get_directory_file` ([context_resources.rs](../crates/engineer-server/src/context_resources.rs#L545-L625)) with optional `item` and `ticket` query params (or a `worktree_path` validated against the workspace's active worktrees). When present, check that ticket's resolved worktree root *before* `ws.targets`.
- **Diff review:** Either:
  - Add an optional `item` + `ticket` query param to `GET /api/workspaces/{ws}/git/diff` (or a new route) that returns `WorkspaceDiffResponse` computed against the ticket's worktree, **or**
  - Update `DiffReviewPane` to accept an optional `diffUrl` / `source` prop (`workspace` vs `task`) and adapt `TaskDiffResponse` to the same UI view.
  - Keep `TaskDiffReview` ([App.tsx](../web/src/App.tsx#L3898)) for the merge-approval flow (branch vs trunk + commits), while letting chat's **Review** card show the current diff for the session's active scope.

### Task 3 — Wire `WorkspaceRightPanel`, `onReviewChanges`, and `onOpenLocalFile` in Stage Sessions (Frontend)
- Extract or share the right-panel tab state helpers (`openFilePreviewTab`, `openDiffReviewTab`, `openNewTerminalTab`, `closeRightTab`) currently embedded in [WorkspaceChatView.tsx](../web/src/components/WorkspaceChatView.tsx).
- Mount `WorkspaceRightPanel` alongside `AgentChatView` in the work-item session drawer/pane in [App.tsx](../web/src/App.tsx#L4626-L4706) with a resizable split divider matching `WorkspaceChatView`.
- Pass into `AgentChatView`:
  - `onOpenLocalFile` → opens `FilePreviewPane` (passing `item`/`ticket` when a ticket session is active so worktree files resolve accurately).
  - `onReviewChanges` → opens `DiffReviewPane` scoped to the workspace or active ticket worktree, scrolling to `focusFileKey` when clicking a specific file row in `ChangedFilesCard`.

### Task 4 — Wire Remaining `AgentChatView` Parity Props in Stage Sessions (Frontend)
- Pass `renderToolCall` in [App.tsx](../web/src/App.tsx#L4626-L4706) so `propose_work_items` renders `ProposedWorkItemsCard` in stage sessions as well (do **not** render `propose_branch_switch` there since it is intentionally workspace-only).
- Pass `resourcesControl` (`ContextResourcesPicker`) if stage sessions should also expose quick context resource management from the chat header.
- Decide whether `branchControl` (`WorkspaceBranchPicker`) should be shown in stage sessions:
  - **Safe for** Brief/Spec/Tickets/Delivery if desired.
  - **Avoid / make read-only** during active ticket `Dev` sessions that run on an isolated worktree branch (to avoid confusing repo trunk checkout with the worktree branch).

### Task 5 — Review Intentional Backend Differences (Optional Cleanup)
- **SQL MCP in workspace sessions:** Confirm whether `sql_mcp_enabled: false` in [lib.rs](../crates/engineer-server/src/lib.rs#L2740-L2741) is intentional for security/scope. If workspace sessions are meant to query SQL MCP when enabled globally, wire `global.sql_mcp.enabled` and `global.sql_mcp.mcp_internal` the same way `prepare_session_launch` does.
- **Default model & thinking level in workspace sessions:** Currently `ws_chat` only reads `q.model` / `q.thinking_level` instead of resolving global defaults via the same helper used in `prepare_session_launch`.

---

## 5. Verification Checklist

- [ ] Stage chat session: editing a file produces a `ChangedFilesCard`; clicking **Review** opens `DiffReviewPane` in the right panel.
- [ ] Stage chat session: clicking a specific file row in `ChangedFilesCard` opens `DiffReviewPane` and scrolls to that `[data-diff-file="..."]` section.
- [ ] Ticket `Dev` worktree session: editing a file inside the worktree produces a `ChangedFilesCard` (and does **not** pick up unrelated edits in the main repo).
- [ ] Ticket `Dev` worktree session: clicking a cited local file link opens `FilePreviewPane` showing the **worktree** version (even for files that do not exist on trunk).
- [ ] Workspace chat session: `propose_branch_switch` still works; `ChangedFilesCard` → `DiffReviewPane` and local file citations → `FilePreviewPane` continue to work with zero regressions.
- [ ] Stage/work-item session: `propose_branch_switch` remains disabled in MCP.
