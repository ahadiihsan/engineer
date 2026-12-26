# Tasks, agents and delivery

Back to the [overview](README.md). Code: [`crates/engineer-server/src/icm`](../../crates/engineer-server/src/icm).

## Managed tasks

A planning step creates tasks, and an `execution` step works through them. Every task belongs to one step, its owner. The owner decides what the task may write, starts its agent, and waits for it under the `all_done` rule. When work is sent back to the owner, the task has to be reconciled. It is, in this order:

1. the step named in the task's `executor_node_id`;
2. the only execution step with the same `task_group`. If several share the group, it is the one of them that created the task;
3. the step that created the task.

A task that several steps could run is refused when it is created, until it names its step.

A step without the `execution` profile, such as a review, runs no tasks. With a `task_group` and the `all_done` rule, it waits for the tasks of that group.

Tasks created through the MCP tools get the group of the step that creates them, unless they name another.

A task has a description, a repository, allowed paths, a priority, a severity, and the tasks it depends on. Its repository and paths must lie within what its execution step may write. Several tasks sent together are created all or none. Unknown and circular dependencies are refused.

The settings of a task can be changed while it is open or assigned, and after its agent stopped or failed. They are locked while an agent works on it, while its result waits for review, during a merge conflict, and in every other state.

## From start to merge

```mermaid
flowchart LR
    Open["Open task"] --> Agent["Agent works in<br/>its own worktree"]
    Agent -->|turn finished| Review["Awaiting review"]
    Agent -->|stopped| Interrupted
    Agent -->|error| Failed
    Interrupted --> Agent
    Failed --> Agent
    Review -->|more instructions| Agent
    Review -->|merge| Merged["Merged into the run's trunk"]
    Review -->|merge| Conflict
    Conflict --> Agent
```

Once execution is started for a step, ecplane starts every task that is ready: open or assigned, marked `auto_work`, valid in the current epoch, and with all dependencies done. It keeps to the step's `max_parallel_tasks`. Tasks are ordered by priority, severity, explicit order, then ID. When an agent finishes, the next task that is ready takes its place.

This goes on while at least one agent of the step is running. Once none is, for example because everything waits for review, start execution again after merging. A person can also start a single task, even when the limit is reached.

| What | Name |
| --- | --- |
| Trunk of a run | `icm/trunk/<run>` |
| Branch of a task | `icm/<run>/<task>` |
| Worktree of a task | `<repository>/.icm-worktrees/<run>/<task>` |

The worktree folder is added to the repository's local exclude file, which is never committed.

A finished turn is a proposal, not a completed task. A person looks at the diff and merges. The committed work of an agent that stopped or failed can be merged too. Merging is refused if:

- no agent has worked on the task, or it is done, cancelled or waiting to be reconciled;
- the agent is still running, or the merge names an older attempt;
- a changed file is outside the allowed paths, or excluded;
- the worktree has uncommitted changes, or commits that are not on the task's branch;
- it conflicts with the trunk, or the trunk is checked out somewhere.

If a task needs more paths, a person can widen its scope within the limits of the step. The reason is kept with the task.

Merging happens in a temporary worktree, so your own checkout is not touched. The strategy is the one of the workspace unless the request names another. Afterwards, the task's worktree is removed, but never by force.

## When a step with tasks is finished

`min_tasks_required` counts tasks created by this attempt or retained in this epoch. The completion rule is one of:

- `all_done`: every task that is not cancelled is done. At least one has to be done, unless `allow_zero_done` is set. After the last merge, the step finishes by itself if its other requirements are met.
- `explicit_complete`: somebody finishes the step.

## Which agent does the work

A task uses the first of these that is set: what was asked for when starting it, the task's own agent, the workspace default. A model or thinking level only comes from a source that is about the same agent. The step can set how hard its task agents think, but not which agent they are.

The chat of a step uses what was asked for, then what that chat used before, then the step's participant, then the workspace default.

Task agents may edit files in their worktree without asking.

Claude and Codex may also use some of ecplane's own tools without asking, in every approval mode ([`lookups.rs`](../../crates/engineer-server/src/chat/lookups.rs)). They change nothing:

- list the runs of their workspace;
- propose work items, which only a person can create;
- read the assignment and the documents of their own step.

Asking for the assignment of a step that has not started yet would start it, so that needs a permission. So does everything about another step, run or workspace, and every tool that changes something. The other agents describe a request in their own words, so ecplane always asks for them.

## Keeping agents and runs together

Agents change runs through the MCP tools, in another process. The server therefore does not wait to be told. It remembers the agents it started, compares them with the run on disk every second, and stops those whose work was called off. An agent that sent its own step back may finish its answer, for up to five minutes.

Whenever ecplane loads a whole run to change it, it also repairs the records ([`settle.rs`](../../crates/engineer-server/src/icm/settle.rs)):

- a task marked as running without an agent becomes interrupted;
- the worktree of a task that needs reconciling moves to `.icm-quarantine`, so nothing in it is lost.

After a restart, tasks that were running are interrupted. No agent starts again by itself. Starting execution puts stopped tasks back in the queue, and they continue in the same worktree.

## Verification

The check of a repository is its `verify_cmd`, "Check command" in the workspace settings. It runs on the trunk, in a separate checkout of that exact commit. The command must therefore also install what it needs, for example `npm ci && npm test`. ecplane records the result itself, so `trunks.all_verified` does not depend on what an agent writes in its report.

A check starts in one of three ways:

- By itself, once every task in the repository is merged or cancelled. If more is merged later, it runs again. The workspace setting "Run the check automatically" (`dev_execution.check_automatically`, on by default) turns this off.
- When a person presses "Run check".
- When an agent calls `icm_run_verification`. It can also do so from a step that is finished; the step's documents do not change then.

Good to know:

- Work can be merged while a check runs. ecplane then checks the new code before it shows a result.
- If ecplane stops during a check, there is no result. The check starts again when somebody opens the run.
- A check ends after 60 minutes and counts as failed. The last 8,000 characters of the output are kept and shown.
- Merging another task clears the result, so the trunk counts as not checked again.
- Without a `verify_cmd`, nothing is run. The page says so, and it does not count as a failure.
- If the run has no trunk for the repository yet, `icm_run_verification` runs the command in your own checkout and records nothing.

By default the check only informs. The page shows next to the integrate button whether it is running, passed, failed or did not run yet. It is outdated when the trunk was changed outside ecplane, or the command was changed, since. A person can integrate anyway. There are two ways to insist on it:

- The workspace setting "Require a passing check before integrating" (`dev_execution.require_passing_check`, off by default). Both ways to integrate are then refused unless the check passed on the trunk's current commit. A repository without a `verify_cmd` cannot be integrated while the setting is on.
- `trunks.all_verified` on the edge before delivery, as `builtin_parity` does. That keeps the workflow from reaching delivery, whatever the setting says.

## Integration

A person brings a trunk to its base branch in one of two ways:

- `merge`: ecplane merges it. If the base branch is checked out somewhere, that checkout must be clean, and its files are updated.
- `pr_export`: ecplane records the address of a pull request that you opened. It does not create one. The trunk counts as integrated from then on.

Merging another task into the trunk afterwards marks it as not integrated again.
