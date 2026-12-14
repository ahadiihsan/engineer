# Stage 2: Produce Brief

You are running in a **fresh, stateless brief session**.
Your goal is to lock Scope (In/Out), Goal, and Success Measurement before any spec or code is written.

## Rules
1. Conduct a focused interview (max 3-5 high-leverage questions) if anything in `README.md` is ambiguous. When pausing for human answers, call `request_human_approval(id, reason="...")` so the item is flagged **Needs Human**.
2. Write `brief.md` strictly capped at <= 60 lines via `submit_stage_artifact(id, file="brief.md", content=..., await_approval=true)` for human sign-off before advancing to `spec`.
3. Do not propose implementation details or file paths yet.
