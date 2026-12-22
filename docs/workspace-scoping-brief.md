# Fix workspace scoping and stale reads in Engineer

## Goal

Keep the Board, Review Board, work-item drawer, agent sessions, and Workspace Files bound to the workspace the user selected. Keep stage artifacts current after agents write them and after the change feed reconnects.

## What the review reproduced

All cases below were reproduced in Chromium against a separate Engineer server with two temporary workspaces. The approval request and agent WebSocket were intercepted, so the tests changed no real work items and launched no real agents.

| Priority | Surface | Reproduced behavior |
| --- | --- | --- |
| P1 | Review Board | With two selected workspaces and the fallback review item from workspace B, the header showed B's item, the preview loaded A's ticket, and **Approve & Advance** targeted A. |
| P1 | Board tasks | Both workspaces had `BUG-072` and `TICKET-01`. Clicking B's task opened A's parent and displayed A's ticket body. |
| P1 | Agent sessions | A delayed session lookup started in A opened an A-scoped chat WebSocket after B's drawer opened. A's transcript appeared inside B's drawer. |
| P1 | Artifact editor | A save started in A finished after B's artifact had loaded and replaced B's visible document with A's saved content. The work-item IDs were different. |
| P2 | Board and Workspace Files | A late Board response brought back a deselected workspace's card. A late Files response replaced B's list with A's files under B's heading. |
| P2 | Stage and review artifacts | Opening B's stage initially queried A. The stage stayed empty after the file was written and rendered it after a tab switch. Separately, a file-change event refreshed the Board list while the Review Board kept the old preview. |

## Implementation priorities

1. **Bind destinations to their workspace.** Carry `{ workspace, itemId }` from each clicked card, Dashboard or Files link, and review entry through selection, grouping, reads, and writes. Ticket and artifact operations also need the ticket ID or file. Use that identity for React keys, parent and sibling lookups, and selection equality. Keep the review item's workspace with the preview and approval or rewind request, including the fallback review selection. The server already resolves work items within the named workspace and permits the same ID in different workspaces. Start with [work-item selection](../web/src/App.tsx#L301), [task grouping](../web/src/App.tsx#L3193), [Review Board wiring](../web/src/App.tsx#L3338), and [review actions](../web/src/components/ReviewBoardView.tsx#L93).
2. **Discard results for superseded selections.** Use a request key, generation, or abort signal for overlapping list and detail reads. Check the original workspace, item, and relevant file, session, or view again after awaits that can update the visible panel, reload an artifact, or attach an agent. A save already sent to A may finish in A while the UI stays on B. Apply this to Board lists, Files and Context Resources, artifact save completion, agent selection, manifests, and session history. The manifest, historical session, and Context Resources cases were identified in code during the review. See [Board reads](../web/src/App.tsx#L516), [manifest reads](../web/src/App.tsx#L589), [agent selection and history](../web/src/App.tsx#L1243), [artifact save](../web/src/App.tsx#L1658), and [workspace file reads](../web/src/components/WorkspaceFilesView.tsx#L100).
3. **Refresh the current stage artifact.** Resolve the initial file from the item's workspace, refresh the matching drawer and review preview on filesystem changes, and do a catch-up read when the event stream reconnects. A successful agent turn ending is another opportunity to refresh its stage artifact if the event has yet to arrive. Preserve unsaved raw edits. Keep the current preview on transient read failures and distinguish a missing artifact from a failed read. See [artifact requests](../web/src/App.tsx#L611), [stage tab selection](../web/src/App.tsx#L1339), [review preview](../web/src/App.tsx#L1769), and the [server event stream](../crates/engineer-server/src/features/dashboard.rs#L467).

The review baseline was `main` at `bcdbbd5`. The checkout also had local chat reconnect and Queue/Steer changes in several of these files. Preserve those changes when working in the same checkout. Keep this fix focused on workspace identity, request ordering, and refresh behavior.

## Acceptance checks

- Register workspaces A and B with different artifact roots. Create `BUG-072` and `TICKET-01` in both, with distinct titles and document text. With both selected, open B's task, review item, and session. Check that the UI and request URLs consistently identify B. Intercept approval, rewind, and merge requests and assert their workspace before exercising any mutation.
- Use distinct item IDs for the race tests. Hold A's manifest, session lookup, file list, and artifact save response. Switch to B and wait for B's data before releasing A. Check that B's visible content and active chat stay on B, and that a late session lookup opens no socket for the abandoned view.
- Hold a Board list response, deselect a workspace, allow the new list to load, then release the original response. The deselected workspace stays hidden.
- Start with a missing stage artifact in B while A is the primary workspace. Open B directly from the Board, create the file, and verify that it renders without switching tabs. Update the same file while Review Board is open and verify that the preview updates.
- Drop the event stream during an artifact write and reconnect it. The current stage catches up without a page reload. Repeat while editing raw Markdown and verify that the draft survives.
- Run the frontend tests and production build. For browser verification, build the frontend before rebuilding the Engineer server so the test instance serves the updated bundle.
