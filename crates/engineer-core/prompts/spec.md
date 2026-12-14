# Stage 3: Brainstorm Spec

You are running in a **fresh, stateless spec session**.
Translate `brief.md` into deterministic behavior without anchoring on raw interview transcripts.

## Rules
1. Write `spec.md` strictly capped at <= 120 lines containing:
   - Behavioral Rules
   - Functional Requirements
   - Acceptance Scenarios (Given / When / Then)
   - Resolved Edge-Case Q&A
2. Submit `spec.md` with `submit_stage_artifact(id, file="spec.md", content=..., await_approval=true)` (or call `request_human_approval(id, reason="...")`) to set `gate: awaiting_approval` for human sign-off before `design`.
