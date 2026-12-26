# Files and interfaces

Back to the [overview](README.md). Code: [`crates/engineer-icm/src/store`](../../crates/engineer-icm/src/store).

There is no database. Everything is YAML or Markdown that you can read, compare and back up.

## Files

Global definitions are in the `icm` folder next to the global config, normally `~/.engineer/icm`. The definitions and runs of a workspace are in `<artifacts folder>/icm`. Which workflow a workspace uses is part of its settings, and the worktrees of tasks are in the repositories.

```text
icm/
├── workflows/<id>/draft.yaml, v1.yaml, v2.yaml, …
├── context-policies/<id>/draft.yaml, v1.yaml, …
├── actors.yaml                          workspace only
└── work-items/<item>/                   workspace only
    ├── work_item.yaml
    └── runs/<run>/
        ├── run.yaml                     attempts, edges, approvals, state
        ├── execution_state.yaml         task agents, trunks, verification
        ├── tasks/<task>.md              settings on top, description below
        └── attempts/<node>/attempt-<n>/
            ├── context_snapshot.yaml    what the attempt was given
            ├── inputs/                  captured copies
            ├── artifacts/               what it handed over
            ├── decisions.md             questions and answers
            └── result.yaml              outcome, data, digest
```

The folder of a run also holds its chats, its lock file and worktrees that were set aside. Chats for planning new work items are in `icm/intake-sessions`.

## Writing safely

- A file is written to a temporary file and then renamed, so a crash leaves the old or the new version, never half of one.
- A run is changed under an operating system lock on `.run.lock`. The system releases it if the process dies. The file itself stays, and that is normal.
- Inside the server, a second lock per run keeps requests in order.
- A change saves tasks first, then the result, and `run.yaml` last. If ecplane dies in between, the run is still in its old state and the step can be done again.

Change a run through [`IcmStore::open_run`](../../crates/engineer-icm/src/store/open_run.rs). It takes the lock and loads everything the engine needs. Do not edit the files of a run while ecplane is running.

## HTTP routes

All routes need the same sign-in as the rest of ecplane. Paths in the second and third table start with `/api/icm/workspaces/{workspace}`.

Definitions, in `handlers_definitions.rs`:

| Route | Methods |
| --- | --- |
| `/api/icm/workflows` | GET, POST |
| `/api/icm/workflows/from-template` | POST |
| `/api/icm/workflows/{scope}/{id}/draft` | GET, PUT |
| `/api/icm/workflows/{scope}/{id}/validate` | POST |
| `/api/icm/workflows/{scope}/{id}/publish` | POST |
| `/api/icm/workflows/{scope}/{id}/versions/{version}` | GET |
| `/api/icm/policies` | GET, POST |
| `/api/icm/policies/{scope}/{id}/draft` | GET, PUT |
| `/api/icm/policies/{scope}/{id}/publish` | POST |
| `/api/icm/policies/preview` | POST |
| `/api/icm/workflow-assignments` | GET |
| `/api/icm/workflow-assignments/global` | PUT |

Workspaces and runs, in `handlers_definitions.rs`, `handlers_batch.rs`, `handlers_runtime_ext.rs` and `handlers_runs.rs`:

| Route | Methods |
| --- | --- |
| `/workflow-assignment` | PUT |
| `/actors` | GET, PUT |
| `/board` | GET |
| `/catalog` | GET |
| `/intake/chat` | WebSocket |
| `/work-items` | GET, POST |
| `/work-items/batch` | POST |
| `/work-items/{work_item_id}` | PATCH |
| `/work-items/{work_item_id}/runs` | POST |
| `/runs/{run_id}` | GET |
| `/runs/{run_id}/sessions` | GET |
| `/runs/{run_id}/reconciliations/{item_id}/resolve` | POST |
| `/runs/{run_id}/nodes/{node_id}/context` | GET |
| `/runs/{run_id}/nodes/{node_id}/references/{*path}` | GET |
| `/runs/{run_id}/nodes/{node_id}/artifacts/{*path}` | GET, PUT |
| `/runs/{run_id}/nodes/{node_id}/chat` | WebSocket |
| `/runs/{run_id}/nodes/{node_id}/start` | POST |
| `/runs/{run_id}/nodes/{node_id}/human-input` | POST |
| `/runs/{run_id}/nodes/{node_id}/internal-tasks/{task_id}` | PATCH |
| `/runs/{run_id}/nodes/{node_id}/complete` | POST |
| `/runs/{run_id}/nodes/{node_id}/approve` | POST |
| `/runs/{run_id}/nodes/{node_id}/retry` | POST |
| `/runs/{run_id}/nodes/{node_id}/reopen` | POST |
| `/runs/{run_id}/nodes/{node_id}/revision` | POST |
| `/runs/{run_id}/nodes/{node_id}/run-automation` | POST |

Tasks and delivery, in `handlers_tasks.rs` and `handlers_runtime_ext.rs`:

| Route | Methods |
| --- | --- |
| `/runs/{run_id}/tasks` | GET, POST |
| `/runs/{run_id}/tasks/{task_id}` | PATCH |
| `/runs/{run_id}/tasks/{task_id}/chat` | WebSocket |
| `/runs/{run_id}/tasks/{task_id}/execute` | POST |
| `/runs/{run_id}/tasks/{task_id}/diff` | GET |
| `/runs/{run_id}/tasks/{task_id}/merge` | POST |
| `/runs/{run_id}/tasks/{task_id}/reconcile` | POST |
| `/runs/{run_id}/tasks/{task_id}/revise-scope` | POST |
| `/runs/{run_id}/execution/start` | POST |
| `/runs/{run_id}/execution/stop` | POST |
| `/runs/{run_id}/trunks/{repo}/check` | POST |
| `/runs/{run_id}/trunks/{repo}/integrate` | POST |

## Errors

| Status | Error |
| --- | --- |
| 400 | `InvalidId`, `InvalidPath`, `ValidationFailed` |
| 403 | `ScopeViolation` |
| 404 | `NotFound` |
| 409 | `InvalidTransition`, `ContractViolation`, `InputBlocked`, `StaleAttempt`, `LockBusy` |
| 500 | `Io`, `Yaml`, `Json` |

Two answers differ from the table. A merge that is refused because of its scope is a 409, and a role that may not approve gets a 403.

A 409 means that the run is not in a state that allows the request. The message says why: something may be missing, or somebody else changed the run. Load the run again before you retry.

## MCP tools

| Tool | What it does |
| --- | --- |
| `icm_list_runs` | Lists runs and the steps that can be worked on |
| `icm_get_node_context` | Returns the context, tasks and decisions of a step. Starts the step if it is ready |
| `icm_read_reference` | Reads one of the step's reference files, or a document of an earlier step that it builds on |
| `icm_submit_artifact` | Writes an artifact |
| `icm_update_internal_task` | Updates a checklist entry |
| `icm_create_managed_tasks` | Creates tasks, all or none |
| `icm_update_managed_task` | Changes a task whose settings are not locked |
| `icm_fail_managed_task` | Marks a task that is not merged yet as failed and opens it again, with a reason |
| `icm_request_human_input` | Asks a person a question |
| `icm_complete_node` | Finishes a step |
| `icm_request_revision` | Sends work back to an earlier step |
| `icm_run_verification` | Checks a trunk and records the result |
| `icm_propose_work_items` | Proposes work items. A person confirms them on the page |

An agent that ecplane starts for a work item can only read and change that work item with these tools. `icm_list_runs` still lists all runs of the workspace, and `icm_propose_work_items` can propose new items. There is no ICM tool for approving a step, merging a task or integrating a trunk. People do that on the page.
