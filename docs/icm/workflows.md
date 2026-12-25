# Workflows and policies

Back to the [overview](README.md). Models: [`crates/engineer-icm/src/model`](../../crates/engineer-icm/src/model). Validator: [`validate.rs`](../../crates/engineer-icm/src/validate.rs).

## Node kinds

| Kind | What it does |
| --- | --- |
| `start` | Where a run begins. Exactly one |
| `end` | Where a run finishes. At least one |
| `task` | Work for a person, an agent, or both |
| `approval` | A decision by a person, without work of its own |
| `decision` | Follows one outgoing edge |
| `split` | Follows every outgoing edge that matches, side by side |
| `join` | Brings branches together again |

Only `task` and `approval` nodes are worked on. The others complete by themselves.

## What a step defines

| Part | Fields | Notes |
| --- | --- | --- |
| Instructions | `instructions`, `instruction_constraints` | Given to the agent |
| Participant | `participant` | `human`, `agent`, `human_agent` or `system`. The kinds with an agent name a runner, and optionally a model and thinking level |
| Profile | `profile`, `requires_repo`, `targets`, `automation` | See below |
| Context | `context` | Policies, extra files, exclusions. See [Context and limits](context.md) |
| Inputs | `inputs` | Artifacts of earlier steps |
| Outputs | `outputs` | Artifacts this step hands over. `required` and `non_empty` are on by default |
| Tasks | `task_policy` | A checklist (`internal_tasks`) and rules for [managed tasks](tasks.md) |
| Governance | `governance` | `approval_required`, `approver_roles`, `allow_unlisted_ancestor_revision` |
| Display | `board_group`, `assignee`, `position_x`, `position_y` | For the board and the designer |

The profile decides what a step can do with repositories:

- `cognitive`: reads only. Rules that would allow writing are reduced to reading.
- `execution`: runs managed tasks that change code.
- `automation`: runs one fixed command, either a repository's verification command (`verify_target`) or a command from a short built-in list (`allowed_command`). Someone starts the step and then its command. The output becomes an artifact, and the step is finished with the outcome `pass` or `fail`, by the same rules as any other step. The command runs in the normal checkout of the repository, not on the trunk of the run, so it does not count for `trunks.all_verified`.

An input can be stricter or looser than "the file must be there":

| Field | Default | Effect |
| --- | --- | --- |
| `required` | `true` | The step cannot start without it |
| `require_approved` | `false` | The producing step must have been approved |
| `allow_if_branch_not_taken` | `false` | It may be missing if the run never went through the producing step |
| `allow_rejected_evidence` | `false` | Output of a rejected step may be used |

## Edges and conditions

Forward edges may carry a condition, a priority and `is_default`. Edges are tried from the lowest priority number to the highest, then by ID. [How a run works](runs.md#choosing-the-way-on) explains which ones a run follows.

A condition is `always`, `compare`, `artifact_exists`, or a combination with `all`, `any` and `not`. `compare` can read:

| Field | Value |
| --- | --- |
| `work_item.work_type`, `work_item.tags`, `work_item.metadata.<key>` | From the work item |
| `result.outcome`, `result.data.<key>` | From the step that just finished. Decisions and splits pass it on, joins do not |
| `governance.decision` | `approved`, `rejected`, `revision_requested`, `pending` or `not_required` |
| `tasks.count`, `tasks.done_count`, `tasks.open_count`, `tasks.has_open` | All managed tasks of the run. Open means neither done nor cancelled |
| `trunks.all_integrated` | Every trunk reached its base branch or was handed over as a pull request |
| `trunks.all_verified` | No trunk with merged work is unchecked or failed its check |

The operators are `eq`, `neq`, `in`, `not_in`, `gt`, `gte`, `lt`, `lte`, `contains`, `exists` and `not_exists`. If a field is missing, every operator except `not_exists` answers no. This includes `neq` and `not_in`. Take care with `not`: it turns that no into a yes. Combine it with `exists` if the field can be missing.

## Drafts and versions

Workflows and policies are either `global` or belong to one workspace. You edit a draft and publish it as version 1, 2, 3 and so on. A published version is never overwritten.

A run remembers the exact version of its workflow and of every policy in it. Publishing again does not change runs that have already started.

A workspace uses its own assigned workflow, or else the global default. The assignment cannot be changed while work items affected by it are in the middle of a run.

## Checks before publishing

Errors block publishing. Warnings do not.

| Code | Problem |
| --- | --- |
| `INVALID_ID`, `DUPLICATE_ID` | An ID is malformed or used twice |
| `NO_START_NODE`, `MULTIPLE_START_NODES`, `NO_END_NODE` | Wrong number of start or end nodes |
| `DANGLING_EDGE` | An edge points to a node that does not exist |
| `FORWARD_CYCLE` | Forward edges form a loop. Use a revision edge to go back |
| `UNREACHABLE_NODE` | No way leads there from the start |
| `IMPLICIT_CONVERGENCE_NOT_ALLOWED` | Several edges lead into a node that is not a join |
| `INVALID_JOIN` | A join with fewer than two branches, or an impossible quorum |
| `INVALID_REVISION_TARGET` | A revision edge does not lead to an earlier step |
| `DECISION_NO_OUTGOING`, `MULTIPLE_DEFAULT_EDGES` | A decision with no way on, or with two defaults |
| `DECISION_MISSING_FALLBACK` | Warning: a decision could match nothing |
| `MISSING_POLICY` | A policy has no published version, or not the one asked for |
| `EXECUTION_MISSING_TARGET_POLICY` | An execution step needs a repository, but no rule names one |
| `INVALID_INPUT_PRODUCER` | An input comes from a step that is not an earlier one. Warning: it comes from a branch that may be skipped |
| `INVALID_PARTICIPANT_FOR_KIND` | An approval without a person. Warning: a routing node with a participant other than `system` |

IDs use ASCII letters, digits, `-` and `_`, start with a letter or digit, and have at most 128 characters.

## Templates

| ID | Shape |
| --- | --- |
| `builtin_parity` | The eight board stages, from triage to delivery. Delivery only starts from a verified trunk |
| `product_prd` | Discovery, a PRD draft, UX and engineering reviews side by side, final approval. No code |
| `fullstack_parallel` | Planning, then backend and frontend side by side, then QA with approval |

They are defined in [`crates/engineer-icm/src/templates`](../../crates/engineer-icm/src/templates).
