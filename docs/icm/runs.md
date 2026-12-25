# How a run works

Back to the [overview](README.md). Code: [`crates/engineer-icm/src/engine`](../../crates/engineer-icm/src/engine).

## One way to change a run

`engine::apply` takes a run, the facts it may read, and one command. It returns a new run and a list of effects, such as a step that is now ready or a task that has to be saved. It never changes the run it was given, and it does no file work itself.

Two rules hold:

1. **A command on a step names an attempt.** If that is no longer the latest attempt of the node, it is refused. An old page or a slow agent cannot change newer work. The only other command resolves a reconciliation item.
2. **A run that is not over always has a next action.** A command that would leave nobody able to do anything is refused. [`next_actions`](../../crates/engineer-icm/src/engine/next_actions.rs) lists what can be done: start, finish, answer, decide, retry, or resolve a reconciliation.

The test [`run_always_has_a_next_action.rs`](../../crates/engineer-icm/tests/run_always_has_a_next_action.rs) checks the second rule on thousands of random workflows. After changing the engine, search longer:

```sh
ICM_RANDOM_RUNS=1..200000 cargo test --release -p engineer-icm --test run_always_has_a_next_action
```

## The life of a step

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> ready: the run arrives
    pending --> skipped: another way was taken
    ready --> running: start
    ready --> blocked: inputs missing
    ready --> awaiting_approval: start an approval node
    blocked --> running: start again
    blocked --> awaiting_approval: start an approval node again
    running --> waiting_human: a question
    waiting_human --> running: an answer
    running --> awaiting_approval: finish, approval needed
    running --> completed: finish
    awaiting_approval --> completed: approve or reject
    awaiting_approval --> failed: reject, no way on
    completed --> [*]
```

The diagram leaves out how a step is [done again](#doing-work-again), and two more states: `superseded`, when a newer attempt replaced this one, and `cancelled`, when a join no longer needed the step.

**Starting** checks the inputs. If a required one is missing, excluded, outdated, not approved or rejected, the step becomes `blocked` and says why. If a mounted or reference file does not exist, starting is refused and the step stays as it was. Starting also stores the [context](context.md) of the attempt.

**Finishing** checks the contract of the step:

- every required output exists and is not empty, unless its contract allows that;
- every required internal task is done, or skipped with a reason and a name where the template allows a waiver;
- the rules for [managed tasks](tasks.md#when-a-step-with-tasks-is-finished) are met;
- the run could still reach an end afterwards. If not, the refusal names the conditions that are not met. For a step that needs approval, this is checked at the decision.

The result records an outcome, optional data, and a digest over the outcome, the data and all artifacts.

## Approving

A step with `approval_required` waits after it is finished. The decision is tied to the attempt and the digest that the approver saw. If a file has changed since then, the approval is refused and the step has to be submitted again.

- **Approve** checks the contract once more, then the run moves on.
- **Reject** completes the step as rejected. The run only follows edges whose condition reads `governance.decision` and that hold for a rejection but not for an approval or an open decision. Without such an edge, the step fails.
- **Request a revision** records the decision and sends the work back, see below.

A decision never changes the outcome or data that was submitted.

## Choosing the way on

| Node | Edges it follows |
| --- | --- |
| Start, Split | Every edge that matches |
| Decision | The first match that is not the default, otherwise the default. With neither, it fails with `NO_MATCHING_OUTGOING_EDGE` |
| Task, Approval, Join | Every edge that matches and is not a default, otherwise the defaults |

An edge without a condition always matches. A split right after a rejected step follows the rule for rejections above. Steps that no path leads to any more are skipped.

## Joins

| Policy | Continues when |
| --- | --- |
| `all_activated` | Every branch the run took has succeeded |
| `any` | One branch has succeeded |
| `quorum` | `count` branches have succeeded |

Branches the run never took do not count. If it took none of them, or fewer than a quorum needs, the join is skipped too. A join fails when failed branches make its policy impossible. For `all_activated`, one failed branch is enough, once the others have ended.

`any` and `quorum` can set `cancel_remaining`. The join then gives up the branches it no longer needs, but only steps that lead nowhere else. If a later change means the join does need them, they come back. A join also waits for work that somebody asked to have redone.

## Doing work again

| Command | For | Epoch | What happens |
| --- | --- | --- | --- |
| Retry | A failed or blocked step | Same | New attempt of this step. Joins that failed because of it open again |
| Reopen | A completed step, while nothing after it has started | Same | New attempt; the old one is superseded |
| Revise | Sending work back to an earlier Task or Approval step | Plus one | New attempt there. Everything after it is superseded and done again |

Revising needs a revision edge, or `allow_unlisted_ancestor_revision` on the step that sends the work back.

A revision can affect tasks that already exist. Every task that was created by, belongs to or ran in a step to be done again becomes `reconciliation_required`, unless it was cancelled. Its agent is stopped and its worktree is set aside. Then somebody decides:

- **Retain**: still wanted, with the work it has. The task belongs to the new epoch. It stays done if it was merged before, and is open again otherwise. Once every merged task of a step is retained, the step finishes by itself, by the same rules as after the last merge. A step that was itself sent back stays open, because somebody expects a change in it.
- **Rework**: do it again. The task is open again. If it was merged before, the new work starts from the trunk, and the old branch is kept with `-merged-1` (or the next free number) after its name.
- **Cancel**: no longer wanted.

Sending work back is the only way to open a merged task again. An agent that finds a mistake in merged work has to request a revision too. A cancelled task whose work was merged stays cancelled; changing that work takes a new task.

If such a task was already merged, its commits are still on the trunk, whatever is decided. The run gets one reconciliation item for it and cannot complete while that is open:

- Retain and Rework settle the item together with the task. The exception is Rework in a step that the run already went on without: the item stays, because nothing else would hold the run.
- Cancel leaves the item open, because nobody takes care of that code any more. A person leaves it on the trunk or has it taken out with a new task, and then resolves the item. Cancelling a task later, while it is being done again, asks the same.

Sending the run back again does not ask twice about the same task.

## The state of a run

`active`, `waiting_human`, `completed`, `failed` or `cancelled`. It is worked out from the latest attempts and never set by hand. A run is completed once an end is reached, nothing is left to do, and every reconciliation item is resolved. Branches that a join went on without do not hold it up.
