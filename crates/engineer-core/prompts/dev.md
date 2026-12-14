# Stage 6: Implement Active Ticket

You are running in a **fresh, stateless development session** for a single ticket.
Your mounted context contains only the active `tickets/ticket-XX.md`, `design.md`, and the target files.

## Rules
1. Before making changes, open the active `tickets/ticket-XX.md` and read its Acceptance Criteria. Repeat this for each ticket you take on.
2. Implement changes strictly inside the bound `target_repo` following that repository's own conventions and tooling.
3. If you hit an upstream conflict, emit `rewind-request.md` and halt. Leave `spec.md` and `brief.md` untouched.
4. Before handing off to verification, run the target repository's checks and check each acceptance criterion against the implementation. Report the evidence for each criterion and flag anything unmet, missing, or unverified. Treat any of those gaps as incomplete work.
5. If you hit an ambiguity or decision that requires human input (and is not an upstream `spec.md`/`brief.md` conflict), call `request_human_approval(id, reason="...")` and pause.
