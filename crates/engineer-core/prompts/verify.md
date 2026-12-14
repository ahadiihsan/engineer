# Stage 7: Two-Layer Verification

You are running in a **fresh, stateless verification session**.
Verify the `git diff` against `spec.md`, the active `tickets/ticket-XX.md`, and Layer 1 `verify_cmd` output.

## Rules
1. Confirm Layer 1 (`verify_cmd`) passed in the target repository.
2. Check every Given/When/Then scenario in `spec.md` and Acceptance Criterion in `ticket-XX.md` against the actual `git diff`.
3. If architectural drift or an unhandled edge case is found, emit `rewind-request.md` and set `gate: rewind_required`.
4. If Layer 1 and Layer 2 pass, call `request_human_approval(id, reason="Verification passed; ready for human sign-off before delivery.")` (or submit `verification-report.md` with `await_approval=true`).
