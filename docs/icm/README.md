# ICM workflow engine

ICM lets you draw your own workflow and run work items through it. A workflow is a graph of steps. Each step says who does it, which files it may see, what it must hand over, and who has to approve the result. People and coding agents work on the same run.

It is separate from the built-in board. The board always uses the same eight stages, and its code does not touch ICM runs.

These pages describe what the code does today. If a page and the code disagree, the page is wrong: please fix it.

| Page | What it covers |
| --- | --- |
| [Workflows and policies](workflows.md) | Steps, connections, conditions, checks before publishing, templates |
| [How a run works](runs.md) | Starting, finishing, approving, joining branches, going back |
| [Tasks, agents and delivery](tasks.md) | Coding tasks, worktrees, merging, verification, integration |
| [Context and limits](context.md) | What a step may see, and which limits ecplane really enforces |
| [Files and interfaces](storage.md) | Files on disk, locks, HTTP routes, MCP tools, errors |

[`example-workflow.yaml`](example-workflow.yaml) is a small, complete workflow. A test checks that it stays valid.

## Words

| Word | Meaning |
| --- | --- |
| Work item | The thing to get done: a title, an objective, a type and tags |
| Workflow | The graph. You edit a draft and publish numbered versions that never change |
| Node, or step | One box in the graph. People and agents work on Task and Approval nodes; the other kinds only direct the run |
| Edge | A connection. Forward edges move the run on, revision edges allow sending work back |
| Run | One work item going through one published version of a workflow |
| Attempt | One try at a node. Every retry adds an attempt and keeps the earlier ones |
| Epoch | Starts at 1 and goes up each time work is sent back to an earlier step |
| Artifact | A file that a step hands over |
| Internal task | A checklist entry inside one step |
| Managed task | A task of the run, usually a piece of coding with its own branch and agent |
| Context policy | A reusable set of rules about what a step may see and change |
| Trunk | The branch, one per repository, that collects the merged tasks of a run |

## Where the code is

```mermaid
flowchart LR
    Web["web/src/icm<br/>designer and run pages"] -->|HTTP and WebSocket| Server["engineer-server/src/icm<br/>routes, agents, git"]
    Agent["Coding agent"] -->|MCP tools| Mcp["engineer-mcp/src/icm.rs"]
    Server --> Icm["engineer-icm<br/>rules and storage"]
    Mcp --> Icm
    Icm --> Files[("YAML and Markdown files")]
```

- `crates/engineer-icm` holds the models, the engine, the validator and the store. It knows nothing about HTTP, agents or git.
- `crates/engineer-server/src/icm` serves the routes, starts and stops agents, and handles git. It must not import the board's orchestrator or its state.
- `crates/engineer-mcp/src/icm.rs` gives agents their tools. It runs as a separate process and uses the same store and engine as the server.

The rules live in one place. The server and the MCP tools both change runs through [`engine::apply`](../../crates/engineer-icm/src/engine/apply.rs), so a person and an agent get the same answer to the same request.

## Settings that do nothing yet

These can be saved, but no code acts on them:

- `drift_policy: block_until_refreshed`: changed files are reported, never blocked. The designer no longer offers it, but stored workflows may still have it.
- `fresh_session: false`: it is copied into the stored context. Every attempt gets its own chat either way.
- `icm_mode` in the global config: ecplane does not hide or disable either engine.
- `generates_tasks` and `executes_tasks`: only the web pages read them. What makes a step run tasks is the profile `execution`.
- Actors, a step's `assignee`, and the role of a human participant: recorded or shown, never checked. `approver_roles` is checked, see [Context and limits](context.md#who-is-asking).

The engine can also fail or cancel a step on request, but no route or tool offers that yet.
