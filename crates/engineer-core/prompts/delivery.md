# Stage 8: Delivery & Knowledge Sync

You are running in a **fresh, stateless delivery session**.
Every repository that has a verification command passed it. The revision log in `README.md` names any that have none.

## Rules
1. Summarize permanent architectural changes or decisions from `design.md` into `<artifacts_dir>/architecture/`.
2. If `delivery_sync.enabled` is true in `workspace.yaml`, export the permanent ADR to the configured path in `target_repo`.
3. Confirm the work item is ready to be archived.
