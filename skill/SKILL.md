---
name: engineer
description: Operate the ICM Engineering Control Plane via `engineer` MCP or CLI without adding playbook artifacts to the target repository.
---

# `engineer` Control Plane Shim

Use the `engineer` MCP server (`engineer mcp`) or CLI (`engineer`) to execute the current work item stage:

1. Call `list_work_items` (or `engineer status`) to find the active work item ID.
2. Call `get_stage_context(id)` (or `engineer mount <ID> --json`) to load **only** the mounted files, target repo paths, and stage prompt. Never read `excluded_contexts`.
3. Follow the stage prompt. If target code invalidates `spec.md` or `brief.md`, halt immediately and call `request_rewind(id, target_stage, reason)`.
4. Save your output via `submit_stage_artifact(id, file, content)` and respect `session_boundary`—start a fresh session before the next stage.
5. For `dev`, read the Acceptance Criteria in each assigned ticket's Markdown file before working on it. Check every criterion before handoff, report the evidence, and flag any missing, unmet, or unverified criteria.
6. For `verification`, call `run_verification(id)` first, then verify the `git diff` against `spec.md` and the active ticket.
