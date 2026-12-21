# Unified chat activity for Codex phases 1 and 2

[GitHub issue #77 and protocol reference](https://github.com/ahadiihsan/engineer/issues/77) · Baseline `31a9075` · 2026-12-21

**Checkpoint** — Phases 1 and 2 are implemented locally. Automated tests and shared transcript previews passed. User testing confirmed sub-agents and all listed cases except 5 and 6. See the live findings below. See the handoff below.

## Outcome and boundaries

A user in workspace chat or work-item chat can see what is running, which operation needs attention, what changed, and how the turn ended. If a child fails to start and the parent submits its brief, both outcomes remain visible after reload.

Build one shared activity model, history path, state reducer and renderer. Deliver phases 1 and 2 for Codex. Route existing Claude and ACP tool activity through the same interface, preserving their current capabilities. Estimated effort is 40–63 engineering hours including testing. Reassess after the first end-to-end slice.

Defer phase 3 (search, images, hooks, quota, goals, compaction and other secondary indicators), new Claude/ACP capabilities, and the underlying Codex thread lookup bug. Keep existing safety and approval policies. No new database or transport is planned.

## Source map

| Area | Current behavior and integration point |
| --- | --- |
| Rust protocol | `crates/engineer-server/src/chat/protocol.rs` defines chat blocks, snapshots, live events, approvals and turn state. Mirror additive changes in `web/src/types.ts`. |
| Session and history | `crates/engineer-server/src/chat/mod.rs` owns ChatEmitter, JSONL history, stderr handling and end-of-turn Git summaries. Check snapshot subscription and reconnect in `chat/transport.rs`. |
| Provider adapters | Under `crates/engineer-server/src/chat/drivers/`, `codex.rs` currently handles three tool item types and clears the active turn on completion. Preserve tool IDs, citations and attachments in `claude.rs` and `acp.rs`. |
| Frontend | `web/src/App.tsx` and `web/src/components/WorkspaceChatView.tsx` process overlapping event streams. Extract activity handling into a shared pure reducer. Both render `web/src/components/AgentChatView.tsx`. |

## Shared contract

- Normalize provider events in Rust. Use a session-scoped turn identity, a stable activity ID and a monotonic revision. Include kind, state, title, timing, optional parent ID, and typed details. Scope native IDs by runner instance and thread. For providers without turn IDs, allocate a stable local ID at turn start.
- Separate **session availability**, **turn outcome**, **operation status** and **child status**. A retry keeps the turn open. A tool failure does not finish the turn. An idle session retains its last outcome. Only the matching parent turn can release the composer or advance its queue.
- Send activity updates over the existing WebSocket. Include active activity and revisions in snapshots. Merge by ID, ignore stale updates, and avoid mutating another session after navigation. Subscribe and reconcile snapshots without losing events in between.
- Persist finalized summaries as chat blocks in the existing JSONL history. Preserve ordering with a stable first-seen position. Fold repeated IDs on replay. Never append one message per chunk. Keep old tool blocks readable and avoid rendering both legacy and normalized rows for one call.
- Bound output buffers and batch live updates. Mark truncation, preserve exit status and prefer final snapshots over accumulated deltas. Keep terminal stdin, credentials and raw private reasoning out of activity history. Preserve citation and attachment handling.
- Group routine updates in compact expandable rows. Keep failures visible when collapsed. Use text plus icons, keyboard-accessible toggles and stable expansion state. Preserve scroll position while reading earlier messages.

## Implementation order

### 1. Shared foundation and first vertical slice

- [x] Capture sanitized fixtures for old history, one tool completing, duplicate completion, interrupted connection and runner switch. Confirm the installed protocol with `codex app-server generate-ts --out <temporary-directory>`. Issue #77 records CLI 0.179.0. The original failure occurred on 0.177.4, so tolerate missing fields.
- [x] Add the Rust activity types, emitter, replay logic and matching TypeScript types. Implement the shared reducer and one generic tool row. Wire both chat views before adding specialized cards.
- [x] Pass existing Codex, Claude and ACP tool starts/results through that path. Retain provider-specific parsing in drivers. Check output, errors, citations and images against existing behavior.

**Exit check** — One command appears once while running, after completion, after a reconnect and after reopening saved history in both views. Old sessions still render.

### 2. Phase 1 — reliable execution and approvals

- [x] Handle `turn/started`, `thread/status/changed`, `error.willRetry` and `turn/completed`. Read the final status and error. Distinguish waiting for input, waiting for approval, retrying, interrupted, failed and completed. Keep buffers scoped to the originating thread, turn and item.
- [x] Reconcile `serverRequest/resolved` with both driver request tracking and pending UI cards. An external resolution clears the matching request without sending another response or inferring consent. Handle automatic review progress and strict review requirements.
- [x] Surface actionable warnings, model reroutes and authentication recovery. Prefer structured outcomes over stderr text matching. Keep unmatched diagnostics inspectable, deduplicate repeated reports and surface process exit or transport failure even without a final event.

**Exit check** — Replay retry then success, terminal failure, interruption, stale child completion, external approval resolution and process death. Verify the correct composer, queue, pending cards and persisted outcome for each.

### 3. Phase 2 — delegated work

- [x] Dispatch `item/started` and `item/completed` by item type. Track `collabAgentToolCall` by operation ID, joining `receiverThreadIds` and `agentsStates` with `subAgentActivity.agentThreadId`. Count distinct children. A wait, message or follow-up updates the existing child.
- [x] Render one expandable group per parent turn with counts, task, status, elapsed time and available result or error. Preserve a failed spawn without a receiver as a failed attempt. Never invent a child or infer successful completion from a successful spawn.
- [x] Keep a fallback summary when older providers omit child lifecycle events. Treat observations as partial when no result arrives.

**Exit check** — Interleave two children, finish them in reverse order, replay a duplicate event, then fail another spawn with no receiver. The group shows two children and one failed attempt. The parent can still succeed.

### 4. Phase 2 — plans, output and changes

- [x] Replace checklist state on `turn/plan/updated`. Stream `item/plan/delta` into a separate prose block and reconcile the final plan item. Steps reflect agent state and do not imply user controls.
- [x] Stream command and file output deltas and MCP progress into existing tool rows. Show terminal interaction without echoing input. Reconcile final output, duration, exit code and errors.
- [x] Replace aggregate diff on `turn/diff/updated` and file previews on `item/fileChange/patchUpdated`. Reconcile with the existing Git snapshot at turn end. Show one summary per scope, avoid double-counting and preserve the Git fallback for missing provider diffs.

**Exit check** — Repeated plan and patch snapshots replace earlier versions. Large output stays bounded. Final output and file counts appear once, including after reload.

### 5. Verification and handoff

- [x] Run Rust protocol, driver, emitter and history tests with `cargo test -p engineer-server`. Run `cargo fmt --all -- --check`. In `web/`, run `npm test` and `npm run build`. Record pre-existing failures separately.
- [ ] Exercise both views with deterministic event replay. Check desktop and narrow layouts, keyboard expansion, long content, navigation mid-turn, reconnect, reload, old history, unknown events and runner switches.
- [ ] Verify a successful live Codex delegation and a controlled failed-spawn case. Record CLI version, which events arrived and screenshots. Distinguish fixture results from live observations. If live spawning fails upstream, document the gap.
- [ ] Smoke-test existing Claude and ACP flows where available. Review the diff for accidental secrets, duplicated rows and unrelated changes. Update the handoff and issue with verified results.

## Handoff

| Field | Current state |
| --- | --- |
| Last completed | Steps 1–4 implemented locally. Step 5 automated checks and shared component browser checks finished. |
| Next action | Retest cases 5 and 6 in a fresh Codex chat after restarting the local server with the rebuilt binary. Keep #77 open until the outstanding verification is complete. |
| Architecture | Shared tool calls and results keep their existing wire format. Both views use `web/src/utils/chatActivity.ts`. Rust emits revisioned `activity_updated` messages for richer activity. `chat/activity.rs` folds JSONL revisions. `chat/drivers/codex_activity.rs` translates Codex events. |
| Verification | 179 server tests and 28 web tests passed. Rust formatting, TypeScript and production build passed. Cargo warned about existing redundant package metadata and Vite reported large chunks. |
| Limits | The browser harness mounted the shared AgentChatView with synthetic activity. User testing confirmed live Codex delegation. Independent live checks of both routes and Claude/ACP remain open. |

### What was exercised

- A shell fixture drove the Codex stdio loop through initialization, a resolved input request, a live command, a stray child completion, an unsuccessful spawn, an unfinished tool and three distinct parent outcomes. Tests read the saved history back and checked the parent status.
- A lagging subscriber missed updates, reconnected with revision 50 and received revision 51. Replay yielded one final record. Additional tests cover duplicate snapshots, two concurrent children, UTF-8 output truncation, plan replacement and patch reconciliation.
- Chromium rendered the shared transcript in [desktop dark mode](screenshots/chat-activity-desktop.png) and [mobile light mode](screenshots/chat-activity-mobile.png). These are fixture previews. Failed requests are counted separately from known children.

### Implementation decisions

- Preserve existing tool blocks for citations, attachments, handoffs and older sessions. Codex tool IDs include thread and turn. Claude and ACP keep their existing identifiers and use the common frontend reducer.
- Batch Codex activity updates at 80 ms. Keep up to 32 KiB of recent output plus a truncation marker. Save initial and final activity revisions and exclude transient tool progress. An abrupt host crash may leave only the initial revision.
- Reconcile the provider patch with the next Git summary in the same user turn. Reset that association on a new user message or runner switch. Show the provider patch on its own when no Git summary exists.
- Unmatched Codex stderr errors remain accessible as expandable diagnostics. A failure emitted only to stderr has no reliable child ID and cannot establish that a child started. No change was made to Codex's thread lookup.

### User verification on 2026-12-21

The user confirmed sub-agent spawning and indicators, plus manual cases 1–4 and 7–13. The two exceptions were investigated in workspace chat on Codex CLI 0.179.0.

- **5 — Interactive questions, initial finding.** The first async call failed argument validation. The corrected call succeeded. The rollout contains an `AgentMessage` with `delivery: "async"` and a `questions` array of title and options, followed by a separate text answer repeating the question. The original driver consumed only the text of this message. The existing `item/tool/requestUserInput` handler covers a different, blocking flow. An async response belongs in a follow-up message, without resolving a nonexistent approval.
- **6 — Checklist, live verification pending.** The model reported that `update_plan` was unavailable and wrote numbered steps in chat. No `turn/plan/updated` notification was observed. Plain text is expected in this case. The original test exercised the text fallback.

### Cases 5 and 6 follow-up

- Async questions now persist as structured question blocks. A card offers options and custom input. Submission uses the normal follow-up path after turn completion. A user message or runner switch retires previous cards. Read-only transcripts retain the question text. Exact question echoes in the same turn are suppressed. Existing text-only records are unchanged.
- ECPlane launches Codex with `-c tools.update_plan.enabled=true`. This is scoped to that app-server process. Codex CLI 0.179.0 advertised the checklist tool only when enabled in an isolated local probe. The installed app-server emitted `turn/plan/updated` and structured asynchronous questions with a local fixture supplying the model responses. This does not guarantee a live model will choose either tool.
- The driver replay covered plan delivery, question persistence and duplicate suppression. In [Chromium preview](screenshots/chat-question-plan.png), selecting React and submitting produced a single ordinary reply. The server and web suites, production web build and local CLI build passed. The existing running server was left undisturbed.
