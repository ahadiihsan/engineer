# Context and limits

Back to the [overview](README.md). Code: [`context.rs`](../../crates/engineer-icm/src/context.rs).

Agents do better work with less to read. A step therefore names what it needs, and ecplane works that out once per attempt.

## What a step gets

| Kind | Meaning |
| --- | --- |
| Mounted files | The agent is told to read these |
| Documents of earlier steps | The step's [inputs](workflows.md). The agent is told to read them, and whether a person approved or rejected them. Coding tasks get the same list as the step that runs them |
| Reference files | The agent sees the names and asks for a file when it needs it |
| Excluded paths | Left out of both lists. Tasks may not change them, and an input that is excluded blocks the step |
| Hard-excluded paths | The same, but only a policy can set them, and they are checked again whenever a file is read by name |
| Targets | Repositories, each `read_only` or `read_write`, with allowed and excluded paths |
| Constraints | Rules added to the instructions |

A file can come from the work item, an artifact of an earlier step, a repository, the workspace's artifacts folder, or a note written into the workflow.

These rules come from context policies and from the step itself. When they disagree:

- Exclusions add up, and an exclusion always wins over a mount or a reference.
- A file that is both mounted and referenced is mounted.
- `read_only` wins over `read_write`. A `cognitive` step is always read-only.
- Allowed paths must satisfy every rule that sets them. If nothing is left, the step is refused.
- A step without targets gets no repository.

## Snapshots

Starting an attempt stores its context in `context_snapshot.yaml`, with a SHA-256 digest of every file. Later attempts get their own snapshot, so you can always see what an attempt was given.

With `live_with_hash_check`, the default, a file is read where it is, and ecplane reports if it has changed since the start. With `captured_copy`, the attempt gets its own copy, and that copy is what is checked. Changes are reported on the page and in the MCP answers. They do not stop the work.

Every path is resolved, including symbolic links, and must stay inside the folder it belongs to.

## What is enforced

Some limits are checked by ecplane. Others are instructions that an agent is expected to follow. The product labels them the same way.

| Limit | Level |
| --- | --- |
| Artifacts are only written inside the folder of their attempt | Enforced |
| Files are only served by name if they are among the step's reference files or usable inputs, and never from hard-excluded paths | Enforced |
| A task with changes outside its paths cannot be merged | Enforced, at the merge |
| Commands for an old attempt are refused | Enforced |
| A person can only approve what they saw | Enforced, by the digest |
| Each attempt in ecplane starts in its own chat | Enforced |
| A client that ecplane did not start uses a new session per attempt | Advisory |
| An agent reads and writes only the listed files | Advisory |

**There is no file system sandbox.** An agent has the access that its own tool gives it on your machine. The scope check protects the trunk from a change; it does not prevent the change in the worktree. Only run agents that you would also run by hand.

## Who is asking

ecplane is a local tool without user accounts. Approvals, scope changes, revisions and resolved reconciliation items record who did them. Merging, integrating and reconciling a task ask for a name but do not keep it, except when a merge also finishes the step. Nothing proves who is asking. `approver_roles` refuses a decision that states a different role, which prevents mistakes, not misuse. Approval records say `advisory_local` for this reason.

## Who may write artifacts

- A `human` step refuses artifacts sent through the MCP tools. The report of `icm_run_verification` is the one exception.
- An `agent` step refuses edits made by a person on the page.
- A `human_agent` step takes both.
- Nobody can change artifacts while a step waits for approval or after it has ended.
