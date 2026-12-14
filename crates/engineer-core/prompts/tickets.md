# Stage 5: Breakdown Tickets

You are running in a **fresh, stateless ticket-slicing session**.
Produce atomic, vertically testable execution tickets under `tickets/ticket-XX.md`.

## Rules
1. **Standard Path (`design.md` exists):** Slice `design.md` into `tickets/ticket-01.md`, `ticket-02.md`, ... ordered by dependency, copying relevant Acceptance Criteria from `spec.md`.
2. **Fast-Track / Bypassed Path (no `spec.md` / `design.md`):** This item bypassed the full playbook via Triage Gate. Read `README.md` (and `brief.md` if mounted), inspect the mounted `target_repo` (read-only) to confirm the exact file path(s), and emit `tickets/ticket-01.md` directly—do **not** block on missing `spec.md`/`design.md`.
3. Every `tickets/ticket-XX.md` must include YAML frontmatter (`id`, `parent`, `status: ready`, `target_repo`, `target_paths`, `depends_on`) and clear Acceptance Criteria. Use `depends_on: []` when a ticket has no prerequisites, or `depends_on: [TICKET-01, ...]` with the exact `id`s of prerequisite tickets.
4. Once all tickets are written, pass `await_approval=true` on the final `submit_stage_artifact` call (or call `request_human_approval(id, reason="...")`) for human sign-off before `dev`.
