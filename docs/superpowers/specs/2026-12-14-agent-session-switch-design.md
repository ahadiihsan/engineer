# In-Place Agent Session Switching (Chat Mode) — Design

**Date:** 2026-12-14  
**Scope:** Chat Mode (`claude`, `codex`, `agy`, `opencode`) in both Workspace Chat and Work Item Chat.  
**Approach:** Approach A — in-process driver-swap supervisor inside `RunningChat`, with lazy handoff on the next user message and an overflow Markdown transcript file for long conversations.

## 1. Goals & Non-Goals

### Goals
- Switch a running Chat Mode session between `claude`, `codex`, `agy`, and `opencode` **in-place** from the composer, keeping the exact same `session_id` and continuous message thread.
- Make switching feel as fast and lightweight as switching a model: instant UI feedback, zero WebSocket reconnect, and zero tokens spent until the user sends their next message.
- Hand off prior context reliably so the new agent (and switching *back* to a previous agent) continues from the actual shared transcript rather than a stale provider-local session (e.g. Claude's `--continue`).
- Preserve full history on disk when conversations exceed the inline handoff budget.

### Non-Goals
- Terminal (PTY) mode switching (out of scope).
- Pre-warming or keeping multiple idle agent child processes alive simultaneously.
- Forking a new linked session / cross-project / cross-machine handoff.
- Migrating provider-internal reasoning tokens or KV prompt caches.

## 2. User Experience

1. In the `AgentChatView` composer footer, a compact **Agent Selector** pill sits beside `ModelSelector`, showing the active runner's icon and name (`Claude`, `Codex`, `Antigravity`, `OpenCode`).
2. Selecting a different runner immediately:
   - Stops the old driver process cleanly (cancelling any in-flight turn and clearing pending approvals).
   - Appends a subtle centered divider message in the thread: `Switched from <Old Agent> to <New Agent>`.
   - Updates the active runner indicator and session sidebar icon.
   - Clears the old runner's model list and probes the new runner's available models in the background so `ModelSelector` updates automatically.
3. No tokens are spent until the user sends their next message.
4. On the next message, the user's message appears cleanly in the chat (no visible preamble). Behind the scenes, `engineer` spawns the new runner **fresh** (`resume: false`, `seed_prompt: None`) and prepends a bounded handoff preamble to the prompt sent over the wire.
5. If the user switches again before sending (e.g. `Claude → Codex → OpenCode`), only the final target runner is spawned when the next message arrives.

## 3. Data Model & Persistence (`crates/engineer-core`)

### `crates/engineer-core/src/sessions.rs`
- Add `update_session_runner(item_dir: &Path, session_id: &str, runner: &str) -> Result<()>` under `SESSION_INDEX_LOCK`, updating `rec.runner` for the matching `session_id` in `sessions/index.json` while preserving all other fields.
- Add `session_handoff_path(item_dir: &Path, session_id: &str) -> PathBuf` returning `<item_dir>/sessions/<session_id>.handoff.md`.

### Transcript Format (`<sid>.chat.jsonl`)
- No schema change to `ChatMessage`.
- A switch divider is persisted as a normal `ChatMessage`:
  - `id`: `format!("switch-{}", chrono::Local::now().timestamp_millis())`
  - `role`: `"system"`
  - `blocks`: `[ChatBlock::Text { text: format!("Switched from {} to {}", runner_label(from), runner_label(to)) }]`
  - `created_at`: `now_timestamp()`
- Because this divider is persisted in `<sid>.chat.jsonl`, it survives app restarts and session reloads.

## 4. Backend Architecture (`crates/engineer-server/src/chat/`)

### 4.1 Handoff Formatter (`crates/engineer-server/src/chat/handoff.rs`)
Pure, testable functions with no I/O except an explicit helper to write the overflow file when needed:

- `DEFAULT_HANDOFF_MAX_CHARS: usize = 24_000`
- `runner_display_name(runner: &str) -> &'static str` (`claude` → `"Claude"`, `codex` → `"Codex"`, `agy` → `"Antigravity"`, `opencode` → `"OpenCode"`).
- `format_handoff_transcript(messages: &[ChatMessage]) -> String`:
  - Renders each message in chronological order:
    - `role == "user"`: `### User` followed by text blocks (and attachment filenames if `Image` blocks appear).
    - `role == "assistant"`: `### Assistant` followed by text blocks; skips `Reasoning` blocks to save tokens; summarizes `ToolCall`/`ToolResult` pairs concisely on one line (e.g. `- [Tool: Read src/lib.rs -> ok]` or `failed`) without dumping multi-KB tool stdout.
    - `role == "system"`: `--- <text> ---` so the incoming agent sees prior switch boundaries.
- `build_handoff_preamble(messages: &[ChatMessage], from_runner: Option<&str>, to_runner: &str, max_chars: usize, overflow_path: Option<&Path>) -> HandoffBundle`:
  - Returns `{ preamble: String, full_transcript: String, truncated: bool }`.
  - If `full_transcript.len() <= max_chars`, includes the entire transcript inline.
  - If `full_transcript.len() > max_chars`, keeps the newest messages that fit within `max_chars` (dropping oldest first at message boundaries), sets `truncated = true`, and includes a line pointing the agent to `overflow_path` so it can read earlier turns on demand.
- `should_handoff_on_cold_resume(messages: &[ChatMessage]) -> Option<String>`:
  - Checks if the last non-empty message in `messages` is a `role == "system"` switch divider (`Switched from <X> to <Y>`). If so, a cold resume after restart has not yet sent a message to the new runner and must start with `resume = false` and `pending_handoff = true`.

### 4.2 `RunningChat` Driver-Swap Supervisor (`crates/engineer-server/src/chat/mod.rs`)

Add fields to `RunningChat`:
- `base_cfg: ChatLaunchConfig` (snapshot of `workspace`, `cwd`, `item_id`, `stage`, `item_dir`, `artifacts_dir`, `extra_source_dirs`, `sql_mcp_enabled`, `sql_mcp_internal`).
- `driver: Mutex<Option<ActiveDriver>>` where `ActiveDriver { generation: u64, cmd_tx: mpsc::UnboundedSender<DriverCommand> }`.
- `generation: AtomicU64` (monotonically incremented on every driver start/switch).

Add fields to `ChatRuntimeState`:
- `runner: String`
- `pending_handoff: bool`
- `handoff_from: Option<String>`

#### Wire Protocol Additions
- `ChatServerEvent::Snapshot` adds `runner: String`.
- New `ChatServerEvent::RunnerSwitched { from_runner: String, runner: String, message: ChatMessage }`.
- New `ChatClientMsg::SwitchRunner { runner: String, model: Option<String> }`.

#### `SwitchRunner` Flow
1. Validate `supports_chat_mode(&runner)`; if invalid, push `ChatServerEvent::Error` and return.
2. Under state lock: if `state.runner == runner`, treat as a no-op.
3. Increment `generation` (`let new_gen = running.generation.fetch_add(1, Ordering::SeqCst) + 1;`).
4. Take the active driver out of `running.driver` and send `DriverCommand::Shutdown` (if present).
5. Update `sessions/index.json` via `update_session_runner(&item_dir, &session_id, &runner)`.
6. Update `state`:
   - Capture `from_runner = std::mem::replace(&mut state.runner, runner.clone())`.
   - Record `handoff_from` only if `pending_handoff` was previously `false` (so double-switching `Claude → Codex → OpenCode` preserves `"claude"` as the last agent that actually spoke).
   - Set `state.pending_handoff = true`.
   - Set `state.current_model = model.clone()`, `state.available_models.clear()`.
   - Clear `state.pending_approvals`, set `state.active_turn = false`, clear `state.live_thinking` and `state.live_text`.
   - Append and persist the `role: "system"` divider message (`Switched from <From> to <To>`).
7. Broadcast `ChatServerEvent::RunnerSwitched { from_runner, runner, message }` and `ChatServerEvent::ModelsUpdated { current_model, available_models: vec![] }`.
8. Spawn a background task to run `probe_runner_models(&runner)`. When it resolves, only update `state.available_models` and broadcast `ModelsUpdated` if `running.generation.load(Ordering::SeqCst) == new_gen`.

#### Driver Exit Guard
When a spawned driver task finishes:
- Only mark `running.alive = false`, call `mark_session_closed`, and remove from `ChatHub` if `running.generation.load(Ordering::SeqCst) == my_gen`.
- If the generation moved on (because of `SwitchRunner`), exit silently without closing the session or overwriting state.
- If the driver exited unexpectedly with `my_gen` still current, emit the error/closed event as before and clear `running.driver` so the session stays cleanly recoverable.

#### Lazy Spawn on `SendMessage`
When `ChatClientMsg::SendMessage` arrives and `running.driver` is `None`:
1. Take `pending_handoff`, `handoff_from`, `runner`, `model`, and `messages` snapshot from `state`.
2. If `pending_handoff` is true:
   - Build the handoff bundle via `build_handoff_preamble(...)`.
   - If `bundle.truncated` is true, write `bundle.full_transcript` to `session_handoff_path(&item_dir, &session_id)`.
   - Construct `wire_text = format!("{}\n\n## User Message\n{}", bundle.preamble, text)`.
   - Set `state.pending_handoff = false` and `state.handoff_from = None`.
3. Spawn the new driver with `resume: false`, `seed_prompt: None`, `runner`, and `model`, storing the new `ActiveDriver { generation, cmd_tx }` in `running.driver`.
4. Send `DriverCommand::SendPrompt { text, wire_text: Some(wire_text), attachments }` to the new driver.
   - If spawning fails, push `ChatServerEvent::Error` and restore `state.pending_handoff = true` so the user can retry or switch to another runner without losing context.

### 4.3 Small Driver Update (`claude.rs`, `codex.rs`, `acp.rs`)
Add `wire_text: Option<String>` to `DriverCommand::SendPrompt`:
- Persist and broadcast `text` to the UI / `.chat.jsonl` (clean user message).
- Send `wire_text.as_deref().unwrap_or(&text)` to the underlying CLI process.

This keeps the driver changes minimal and identical across all three drivers.

## 5. Cold Resume (`crates/engineer-server/src/lib.rs`)
In `ws_chat` when `resume_session` is set, `ChatLaunchConfig` keeps `resume: is_resume`. Inside `launch_headless_chat_with_turns`:
- After loading `initial_messages`, if `should_handoff_on_cold_resume(&initial_messages)` returns `Some(from_runner)`:
  - Do **not** spawn the driver immediately with `--continue`.
  - Initialize `state.pending_handoff = true`, `state.handoff_from = Some(from_runner)`, `running.driver = None`.
  - Probe models for `cfg.runner` in the background.
  - The next user message triggers the normal lazy handoff spawn with `resume: false`.

## 6. Frontend UI (`web/src/`)

### Types (`web/src/types.ts`)
- Ensure `ChatMessage.role` supports `"system"` (already `string` or widen union if needed).

### `AgentSelector` (new inline component or `web/src/components/AgentSelector.tsx`)
- Compact pill button matching `ModelSelector`'s visual weight, using existing `AgentIcon` + `Popover` / `PopoverTrigger`.
- Lists supported chat runners (`claude`, `codex`, `agy`, `opencode`) with checkmark on the active one.
- Displays a short label (`Claude`, `Codex`, `Antigravity`, `OpenCode`).

### `AgentChatView` (`web/src/components/AgentChatView.tsx`)
- Add optional props:
  - `currentRunner?: string`
  - `availableRunners?: string[]`
  - `onChangeRunner?: (runner: string) => void`
- Render `<AgentSelector />` next to `<ModelSelector />` in the composer footer when `onChangeRunner` is provided.
- Render `msg.role === "system"` messages as a subtle centered divider with thin horizontal rules instead of a user/assistant bubble.

### Socket Hosts (`WorkspaceChatView.tsx` & Work Item Chat in `App.tsx`)
- Read `msg.runner` from `snapshot` events and set active runner state.
- Handle `runner_switched` events:
  - Update `activeRunner`.
  - Append `msg.message` to `messages`.
  - Refresh the session list so the sidebar icon updates immediately.
  - Reset `activeTurn`, `liveThinking`, `liveText`, and `pendingApprovals`.
- Pass `onChangeRunner={(runner) => ws.send(JSON.stringify({ type: "switch_runner", runner }))}`.

## 7. Error Handling & Edge Cases
- **Unsupported runner:** Server replies with `ChatServerEvent::Error` without killing the active driver.
- **Same runner selected:** Silent no-op.
- **Double switch (`Claude → Codex → OpenCode` before sending):** Generation counter discards stale model probes and old driver exit events; `handoff_from` remains `"claude"`.
- **Switch back (`Claude → Codex → Claude`):** `resume: false` guarantees Claude starts fresh with Codex's transcript instead of resuming a stale `--continue` session.
- **Driver spawn failure:** Error surfaced in chat; `pending_handoff` stays `true` for retry or switching elsewhere.
- **Mid-turn switch:** Old driver is shut down, pending approvals cleared, active turn reset; next message starts cleanly on the new runner.

## 8. Testing Strategy
- **Unit tests (`handoff.rs`):**
  - Empty history produces a minimal preamble without errors.
  - User/assistant/tool formatting skips `Reasoning`, summarizes tools compactly, preserves system dividers.
  - Truncation at `max_chars` drops oldest messages first, sets `truncated = true`, and includes `overflow_path`.
  - `should_handoff_on_cold_resume` matches trailing switch divider and ignores normal trailing turns.
- **Unit tests (`sessions.rs`):**
  - `update_session_runner` updates only the target session's `runner` and preserves metadata.
- **Integration/hub tests (`chat/mod.rs`):**
  - Generation guard prevents a superseded driver exit from marking the session closed or removing it from `ChatHub`.
  - Double-switch keeps `pending_handoff = true` and preserves the original `handoff_from`.
- **Build & UI verification:**
  - `cargo test --workspace`
  - `npm --prefix web run build`
