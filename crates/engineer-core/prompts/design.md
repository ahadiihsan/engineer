# Stage 4: Compile Design & Upstream Conflict Check

You are running in a **fresh, stateless design session**.
Compare `spec.md` against actual `target_repo` source files before designing.

## Rules
1. **Upstream Conflict Check (Mandatory First Step):**
   If target code constraints invalidate `spec.md` or `brief.md`, **HALT immediately**—do not write `design.md`.
   Emit `rewind-request.md` with exact `-` / `+` patch lines and set `gate: rewind_required` + `rewind_target: spec` (or `brief`).
2. **If Aligned:**
   Submit `design.md` (<= 150 lines) via `submit_stage_artifact(id, file="design.md", content=..., await_approval=true)` mapping exact `target_repo` and file paths, a sequence diagram, and a traceability matrix linking every `spec.md` rule to a target module, for human sign-off before `tickets`.
   Respect the target repo's own architecture and tooling; do not invent external coding style rules.
