//! Attempt-aware generic MCP tools (`icm_*`) for custom ICM workflows.
//!
//! Exposes 12 workflow-agnostic tools over stdio JSON-RPC 2.0:
//! 1. `icm_list_runs`
//! 2. `icm_get_node_context`
//! 3. `icm_read_reference`
//! 4. `icm_submit_artifact`
//! 5. `icm_update_internal_task`
//! 6. `icm_create_managed_tasks`
//! 7. `icm_update_managed_task`
//! 8. `icm_request_human_input`
//! 9. `icm_complete_node`
//! 10. `icm_request_revision`
//! 11. `icm_run_verification`
//! 12. `icm_fail_managed_task`
//! 13. `icm_propose_work_items`
//! 12. `icm_propose_work_items`
//!
//! Every mutating tool acquires the cross-process `.run.lock` (`RunFileLock`)
//! and enforces `expected_attempt`. External MCP client session and filesystem
//! isolation is honestly labeled `Advisory`.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use chrono::Utc;
use engineer_core::config::WorkspaceConfig;
use engineer_core::work_location::{branch_commit, CommitCheckout};
use engineer_icm::context::{detect_context_drift, resolve_reference_file, sha256_digest};
use engineer_icm::engine::{CompleteNodeInput, NodeAction, RunCommand, Waiver};
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    EdgeKind, EnforcementLevel, InternalTaskStatus, ManagedTask, ManagedTaskStatus, NodeExecStatus,
    RunExecutionState, TaskExecRecord, TaskExecStatus, TrunkVerification, VerificationOutcome,
};
use engineer_icm::validate::forward_ancestors;
use engineer_icm::{validate_slug, IcmStore, NewTask, TaskChanges, Workplace};
use serde_json::{json, Value};

use crate::WorkItemScope;

const RUN_LOCK_TIMEOUT_MS: u64 = 5_000;
const VERIFY_OUTPUT_MAX_CHARS: usize = 8_000;
const EXTERNAL_CLIENT_NOTE: &str = "External MCP client session isolation is Advisory; v1 cannot enforce fresh-session or OS-level filesystem isolation for external MCP clients.";

/// Returns JSON schemas for all 12 generic `icm_*` MCP tools.
pub(crate) fn tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "icm_list_runs",
            "description": "List ICM workflow runs, actionable nodes, and their current attempt numbers in the resolved workspace.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspace": { "type": "string", "description": "Optional workspace name override." }
                }
            }
        }),
        json!({
            "name": "icm_get_node_context",
            "description": "Return a node's attempt context (snapshot, input statuses, drift, enforcement labels, instructions, internal/managed tasks, and advisory session_boundary). Auto-starts a Ready node under the run lock after validating its inputs.",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "node_id"],
                "properties": {
                    "work_item_id": { "type": "string", "description": "ICM work item ID." },
                    "run_id": { "type": "string", "description": "ICM workflow run ID." },
                    "node_id": { "type": "string", "description": "Workflow node ID." },
                    "workspace": { "type": "string", "description": "Optional workspace name override." }
                }
            }
        }),
        json!({
            "name": "icm_read_reference",
            "description": "Read a single allowlisted reference file on demand for the specified node attempt, enforcing hard_exclude policies and reporting SHA-256 drift.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "node_id", "expected_attempt", "path"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "node_id": { "type": "string" },
                    "expected_attempt": { "type": "integer", "minimum": 1 },
                    "path": { "type": "string", "description": "Logical source or resolved path listed in context_snapshot.reference_files." },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_submit_artifact",
            "description": "Write an output artifact into attempts/<node_id>/attempt-<expected_attempt>/artifacts/<path> with canonical containment and attempt verification.",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "node_id", "expected_attempt", "path", "content"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "node_id": { "type": "string" },
                    "expected_attempt": { "type": "integer", "minimum": 1 },
                    "path": { "type": "string", "description": "Relative artifact path inside the attempt's artifacts directory." },
                    "content": { "type": "string" },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_update_internal_task",
            "description": "Update a node-scoped internal checklist task for the specified attempt (supports waiver_reason and waived_by when status is skipped).",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "node_id", "expected_attempt", "task_id", "status"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "node_id": { "type": "string" },
                    "expected_attempt": { "type": "integer", "minimum": 1 },
                    "task_id": { "type": "string" },
                    "status": { "type": "string", "enum": ["pending", "in_progress", "done", "skipped"] },
                    "waiver_reason": { "type": "string" },
                    "waived_by": { "type": "string" },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_create_managed_tasks",
            "description": "Create one or more run-scoped managed tasks stamped with origin_node_id, origin_attempt, origin_epoch, and task_group. Set priority, severity, order, auto_work, target scope, and depends_on carefully so the execution runner schedules them accurately.",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "node_id", "expected_attempt", "tasks"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "node_id": { "type": "string" },
                    "expected_attempt": { "type": "integer", "minimum": 1 },
                    "tasks": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "required": ["title"],
                            "properties": {
                                "id": { "type": "string", "description": "Optional stable slug ID (e.g. 't-auth-api'). Use explicit IDs when setting depends_on across tasks in the same batch." },
                                "title": { "type": "string", "description": "Concise imperative task title." },
                                "body": { "type": "string", "description": "Markdown specification with acceptance criteria, implementation notes, and verification steps." },
                                "priority": { "type": "string", "enum": ["critical", "high", "medium", "low"], "description": "Scheduling urgency (primary sort key). Default: medium." },
                                "severity": { "type": "string", "enum": ["critical", "major", "minor", "trivial"], "description": "Impact severity (tiebreaker after priority). Default: minor." },
                                "order": { "type": "integer", "minimum": 0, "description": "Optional explicit execution order within the same priority/severity; lower numbers run first and precede unordered tasks." },
                                "auto_work": { "type": "boolean", "description": "Whether the execution runner may start this task automatically once dependencies are done. Set false for tasks requiring manual trigger. Default: true." },
                                "agent_config": {
                                    "type": "object",
                                    "description": "Optional per-task coding agent override. Omit or set mode='default' to inherit workspace defaults.",
                                    "properties": {
                                        "mode": { "type": "string", "enum": ["default", "custom"] },
                                        "agent": { "type": "string", "description": "Runner ID (required when mode='custom')." },
                                        "model": { "type": "string", "description": "Optional model override for the chosen runner." },
                                        "thinking_level": { "type": "string", "description": "Optional reasoning effort level (e.g. low, medium, high)." }
                                    }
                                },
                                "executor_node_id": { "type": "string", "description": "Optional execution node ID that owns running this task." },
                                "task_group": { "type": "string", "description": "Optional routing group matching an execution node's task_group policy; defaults to the origin node's task_group." },
                                "target_repo": { "type": "string", "description": "Repository name this task modifies (required when workspace/node has multiple targets)." },
                                "target_paths": { "type": "array", "items": { "type": "string" }, "description": "Narrow allowlist of repo-relative file/glob paths this task may edit; must be a subset of the executor node's allowed paths." },
                                "depends_on": { "type": "array", "items": { "type": "string" }, "description": "Task IDs that must be Done before this task can execute. May reference existing tasks or sibling IDs in the same batch; cycles and unknown IDs are rejected." }
                            }
                        }
                    },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_update_managed_task",
            "description": "Update an existing managed task's metadata or specification while its settings are unlocked (status Open or Assigned, and no Running, AwaitingReview, Conflict, or Merged execution record). Enforces dependency integrity and executor target-scope checks.",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "task_id"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "task_id": { "type": "string", "description": "ID of the managed task to update." },
                    "title": { "type": "string", "description": "Updated imperative task title (non-empty)." },
                    "body": { "type": "string", "description": "Updated Markdown task specification." },
                    "status": { "type": "string", "enum": ["open", "assigned", "in_progress", "in_review", "blocked", "done", "cancelled"], "description": "Optional status transition. Cannot bypass ReconciliationRequired or mark coding tasks Done directly (use merge)." },
                    "priority": { "type": "string", "enum": ["critical", "high", "medium", "low"], "description": "Scheduling urgency (primary sort key)." },
                    "severity": { "type": "string", "enum": ["critical", "major", "minor", "trivial"], "description": "Impact severity (tiebreaker after priority)." },
                    "order": { "type": ["integer", "null"], "minimum": 0, "description": "Explicit execution order (lower runs first). Pass null to clear." },
                    "auto_work": { "type": "boolean", "description": "Whether the execution runner may pick up this task automatically." },
                    "agent_config": {
                        "type": "object",
                        "description": "Per-task coding agent override. Set mode='default' to clear custom overrides.",
                        "properties": {
                            "mode": { "type": "string", "enum": ["default", "custom"] },
                            "agent": { "type": "string", "description": "Runner ID (required when mode='custom')." },
                            "model": { "type": "string" },
                            "thinking_level": { "type": "string" }
                        }
                    },
                    "executor_node_id": { "type": ["string", "null"], "description": "Execution node ID owning this task. Pass empty string or null to unassign." },
                    "task_group": { "type": ["string", "null"], "description": "Routing task group. Pass empty string or null to clear." },
                    "depends_on": { "type": "array", "items": { "type": "string" }, "description": "Full replacement list of prerequisite task IDs. Validated against self-deps, unknown IDs, and cycles." },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_request_human_input",
            "description": "Record a question in decisions.md and transition a Running node attempt to WaitingHuman without fabricating decisions.",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "node_id", "expected_attempt", "question"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "node_id": { "type": "string" },
                    "expected_attempt": { "type": "integer", "minimum": 1 },
                    "question": { "type": "string", "description": "Question or decision needed from the human." },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_complete_node",
            "description": "Validate output artifacts, internal tasks, and managed tasks for the attempt, persist result.yaml, and either enter AwaitingApproval or complete and propagate forward edges.",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "node_id", "expected_attempt", "outcome"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "node_id": { "type": "string" },
                    "expected_attempt": { "type": "integer", "minimum": 1 },
                    "outcome": { "type": "string" },
                    "data": { "type": "object" },
                    "summary": { "type": "string" },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_request_revision",
            "description": "Trigger an authorized upstream revision edge, increment run.epoch, supersede target and forward descendants, and mark affected managed tasks ReconciliationRequired.",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "from_node_id", "expected_attempt", "target_node_id", "reason"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "from_node_id": { "type": "string" },
                    "expected_attempt": { "type": "integer", "minimum": 1 },
                    "target_node_id": { "type": "string" },
                    "reason": { "type": "string" },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_run_verification",
            "description": "Run the target repository's configured verify_cmd and collect git diff --stat for the specified node attempt, writing the report inside attempts/<node_id>/attempt-<expected_attempt>/artifacts/ (default: verification-report.md).",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "node_id", "expected_attempt"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "node_id": { "type": "string" },
                    "expected_attempt": { "type": "integer", "minimum": 1 },
                    "repo": { "type": "string", "description": "Optional workspace target repository name. Required when multiple repositories are authorized." },
                    "report_path": { "type": "string", "description": "Optional relative artifact path for the verification report (defaults to verification-report.md)." },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_fail_managed_task",
            "description": "Mark a managed task as failing verification, append the failure reason to the task body, reopen the task for re-implementation, and record execution_state status=failed with last_error.",
            "inputSchema": {
                "type": "object",
                "required": ["work_item_id", "run_id", "node_id", "expected_attempt", "task_id", "reason"],
                "properties": {
                    "work_item_id": { "type": "string" },
                    "run_id": { "type": "string" },
                    "node_id": { "type": "string" },
                    "expected_attempt": { "type": "integer", "minimum": 1 },
                    "task_id": { "type": "string", "description": "Managed task ID to fail and reopen." },
                    "reason": { "type": "string", "description": "Verification failure details and what must be fixed." },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "icm_propose_work_items",
            "description": "Propose one or more atomic ICM work items (bound to the workspace's applied workflow) for human review and confirmation in the UI before creating them on disk. Never writes files itself.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "required": ["items"],
                "properties": {
                    "workspace": { "type": "string" },
                    "source_summary": { "type": "string", "description": "Optional short summary of the source PRD or request." },
                    "items": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "required": ["title", "objective"],
                            "properties": {
                                "id": { "type": "string", "description": "Optional slug ID (e.g. wi-sso-login)." },
                                "title": { "type": "string" },
                                "objective": { "type": "string", "description": "Problem, motivation, and requirements in Markdown." },
                                "work_type": { "type": "string", "enum": ["feature", "issue", "product"], "description": "Work item type (default: feature)." },
                                "tags": { "type": "array", "items": { "type": "string" } },
                                "start_run": { "type": "boolean", "description": "Start a run on the workspace's applied workflow immediately upon creation (default: true)." }
                            }
                        }
                    }
                }
            }
        }),
    ]
}

/// An agent works on one work item, so it cannot reach another one's runs. Every tool is checked,
/// except for the ones that do not name a work item.
fn check_scope(
    scope: WorkItemScope<'_>,
    name: &str,
    args: &Value,
    ws_override: Option<&str>,
) -> Result<(), String> {
    if !matches!(name, "icm_list_runs" | "icm_propose_work_items") {
        scope.validate_item(req_str(args, "work_item_id")?)?;
    }
    scope.validate_workspace(ws_override)
}

/// Answers a call to one of the `icm_*` tools, and returns `None` for any other tool.
pub(crate) fn try_call_tool(
    name: &str,
    args: &Value,
    global_config_path: &Path,
    cwd: &Path,
    scope: Option<WorkItemScope<'_>>,
) -> Option<Value> {
    if !name.starts_with("icm_") {
        return None;
    }
    let ws_override = args.get("workspace").and_then(|v| v.as_str());
    let scope_check = scope.map_or(Ok(()), |scope| check_scope(scope, name, args, ws_override));
    let result = scope_check.and_then(|()| match name {
        "icm_list_runs" => handle_list_runs(ws_override, global_config_path, cwd),
        "icm_get_node_context" => {
            handle_get_node_context(args, ws_override, global_config_path, cwd)
        }
        "icm_read_reference" => handle_read_reference(args, ws_override, global_config_path, cwd),
        "icm_submit_artifact" => handle_submit_artifact(args, ws_override, global_config_path, cwd),
        "icm_update_internal_task" => {
            handle_update_internal_task(args, ws_override, global_config_path, cwd)
        }
        "icm_create_managed_tasks" => {
            handle_create_managed_tasks(args, ws_override, global_config_path, cwd)
        }
        "icm_update_managed_task" => {
            handle_update_managed_task(args, ws_override, global_config_path, cwd)
        }
        "icm_request_human_input" => {
            handle_request_human_input(args, ws_override, global_config_path, cwd)
        }
        "icm_complete_node" => handle_complete_node(args, ws_override, global_config_path, cwd),
        "icm_request_revision" => {
            handle_request_revision(args, ws_override, global_config_path, cwd)
        }
        "icm_run_verification" => {
            handle_run_verification(args, ws_override, global_config_path, cwd)
        }
        "icm_fail_managed_task" => {
            handle_fail_managed_task(args, ws_override, global_config_path, cwd)
        }
        "icm_propose_work_items" => handle_propose_work_items(args),
        unknown => Err(format!("Unknown tool: {unknown}")),
    });

    Some(match result {
        Ok(payload) => json!({
            "content": [{ "type": "text", "text": serde_json::to_string_pretty(&payload).unwrap_or_default() }],
            "isError": false
        }),
        Err(err) => json!({
            "content": [{ "type": "text", "text": err }],
            "isError": true
        }),
    })
}

// ---------------------------------------------------------------------------
// Store & resolution helpers
// ---------------------------------------------------------------------------

fn global_icm_root(global_config_path: &Path) -> PathBuf {
    global_config_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
        .join("icm")
}

fn store_for(global_config_path: &Path, ws: &WorkspaceConfig) -> IcmStore {
    IcmStore::new(global_icm_root(global_config_path), &ws.artifacts_dir)
}

/// Where a workspace keeps its files. ecplane does not control the sessions of an outside client.
fn workplace_of(ws: &WorkspaceConfig) -> Workplace {
    let targets = ws.targets.iter();
    Workplace {
        artifacts_dir: ws.artifacts_dir.clone(),
        repo_roots: targets.map(|t| (t.name.clone(), t.path.clone())).collect(),
        session_isolation: EnforcementLevel::Advisory,
    }
}

fn req_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("Missing required string argument `{key}`"))
}

fn opt_non_empty_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn string_array_arg(obj: &Value, key: &str) -> Vec<String> {
    obj.get(key)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim))
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn req_u32(args: &Value, key: &str) -> Result<u32, String> {
    let val = args
        .get(key)
        .and_then(|v| v.as_u64())
        .ok_or_else(|| format!("Missing required positive integer argument `{key}`"))?;
    let parsed = u32::try_from(val)
        .map_err(|_| format!("Argument `{key}` value {val} exceeds u32 range"))?;
    if parsed == 0 {
        return Err(format!("Argument `{key}` must be >= 1"));
    }
    Ok(parsed)
}

fn enforcement_summary() -> Value {
    json!([
        {
            "boundary": "artifact_write_containment",
            "level": "enforced",
            "label": "Enforced",
            "description": "Server and MCP enforce canonical path containment inside attempts/<n>/artifacts/."
        },
        {
            "boundary": "reference_allowlist_and_hard_exclude",
            "level": "enforced",
            "label": "Enforced",
            "description": "On-demand reference reads require snapshot allowlist membership and respect hard_exclude."
        },
        {
            "boundary": "task_write_scope_merge_gate",
            "level": "enforced",
            "label": "Enforced",
            "description": "Out-of-scope edits are flagged by task diff and unconditionally block /merge."
        },
        {
            "boundary": "fresh_agent_session",
            "level": "advisory",
            "label": "Advisory",
            "description": EXTERNAL_CLIENT_NOTE
        },
        {
            "boundary": "preventive_fs_isolation",
            "level": "advisory",
            "label": "Advisory",
            "description": "Declared in context_snapshot.yaml and prompts; v1 has no OS-level filesystem sandbox."
        },
        {
            "boundary": "local_actor_role_governance",
            "level": "advisory_local",
            "label": "AdvisoryLocal",
            "description": "Local actor/role identity is recorded for provenance; v1 has no multi-user auth server."
        }
    ])
}

// ---------------------------------------------------------------------------
// Tool handlers
// ---------------------------------------------------------------------------

fn handle_list_runs(
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let work_items = store.list_work_items().map_err(|e| e.to_string())?;

    let mut runs_out = Vec::new();
    for item in work_items {
        let runs = store.list_runs(&item.id).map_err(|e| e.to_string())?;
        for run in runs {
            let node_ids: BTreeSet<&str> =
                run.executions.iter().map(|e| e.node_id.as_str()).collect();
            let actionable_nodes: Vec<Value> = node_ids
                .into_iter()
                .filter_map(|nid| run.latest_execution(nid))
                .filter(|exec| {
                    matches!(
                        exec.status,
                        NodeExecStatus::Ready
                            | NodeExecStatus::Blocked
                            | NodeExecStatus::Running
                            | NodeExecStatus::WaitingHuman
                            | NodeExecStatus::AwaitingApproval
                    )
                })
                .map(|exec| {
                    json!({
                        "node_id": exec.node_id,
                        "attempt": exec.attempt,
                        "epoch": exec.epoch,
                        "status": exec.status,
                        "governance_state": exec.governance_state,
                        "blocked_reason": exec.blocked_reason,
                    })
                })
                .collect();

            runs_out.push(json!({
                "work_item_id": item.id,
                "work_item_title": item.title,
                "run_id": run.id,
                "workflow_id": run.workflow_id,
                "workflow_scope": run.workflow_scope,
                "workflow_version": run.workflow_version,
                "epoch": run.epoch,
                "status": run.status,
                "active_run": item.active_run_id.as_deref() == Some(run.id.as_str()),
                "actionable_nodes": actionable_nodes,
            }));
        }
    }

    Ok(json!({
        "workspace": ws.id,
        "runs": runs_out,
    }))
}

fn handle_get_node_context(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let node_id = req_str(args, "node_id")?;

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let mut open = store
        .open_run(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let node = open
        .workflow
        .node(node_id)
        .ok_or_else(|| {
            format!(
                "Node '{node_id}' not found in workflow '{}'",
                open.workflow.id
            )
        })?
        .clone();

    let latest = open
        .run
        .latest_execution(node_id)
        .ok_or_else(|| format!("Execution not found for node '{node_id}'"))?
        .clone();

    let (workplace, now) = (workplace_of(&ws), Utc::now());
    let snapshot = if latest.status == NodeExecStatus::Ready {
        open.start_node(&workplace, node_id, latest.attempt, now)
    } else {
        store.node_context(&workplace, &open.run, &node, latest.attempt, now)
    }
    .map_err(|e| e.to_string())?;

    let exec = open
        .run
        .latest_execution(node_id)
        .ok_or_else(|| format!("Execution not found for node '{node_id}'"))?;
    let context_drift = detect_context_drift(&snapshot);
    let decisions = store
        .read_decisions(work_item_id, run_id, node_id, exec.attempt)
        .map_err(|e| e.to_string())?;
    let artifacts = store
        .list_artifacts(work_item_id, run_id, node_id, exec.attempt)
        .map_err(|e| e.to_string())?;
    let task_group = node
        .task_policy
        .managed_tasks
        .as_ref()
        .and_then(|p| p.task_group.as_deref());
    let managed_tasks: Vec<&ManagedTask> = open
        .tasks
        .iter()
        .filter(|t| {
            t.meta.origin_node_id == node_id
                || t.meta.executor_node_id.as_deref() == Some(node_id)
                || (task_group.is_some() && t.meta.task_group.as_deref() == task_group)
        })
        .collect();

    let mut authorized_revisions: Vec<Value> = Vec::new();
    let mut seen_rev_targets = BTreeSet::new();
    let mut declared_rev_edges: Vec<_> = open
        .workflow
        .edges
        .iter()
        .filter(|e| e.kind == EdgeKind::Revision && e.from == node.id)
        .collect();
    declared_rev_edges.sort_by(|a, b| a.priority.cmp(&b.priority).then_with(|| a.to.cmp(&b.to)));
    for edge in declared_rev_edges {
        if seen_rev_targets.insert(edge.to.clone()) {
            authorized_revisions.push(json!({
                "target_node_id": edge.to,
                "label": edge.label,
                "source": "edge",
            }));
        }
    }
    if node.governance.allow_unlisted_ancestor_revision {
        for ancestor_id in forward_ancestors(&open.workflow, &node.id) {
            if seen_rev_targets.insert(ancestor_id.clone()) {
                authorized_revisions.push(json!({
                    "target_node_id": ancestor_id,
                    "label": Value::Null,
                    "source": "unlisted_ancestor",
                }));
            }
        }
    }

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "node_id": node.id,
        "attempt": exec.attempt,
        "epoch": exec.epoch,
        "status": exec.status,
        "governance_state": exec.governance_state,
        "blocked_reason": exec.blocked_reason,
        "context_snapshot": snapshot,
        "input_statuses": snapshot.inputs,
        "context_drift": context_drift,
        "enforcement": enforcement_summary(),
        "instructions": node.instructions,
        "instruction_constraints": snapshot.instruction_constraints,
        "internal_tasks": exec.internal_tasks,
        "managed_tasks": managed_tasks,
        "artifacts": artifacts,
        "decisions": decisions,
        "allow_unlisted_ancestor_revision": node.governance.allow_unlisted_ancestor_revision,
        "authorized_revisions": authorized_revisions,
        "session_boundary": {
            "enforcement": "Advisory",
            "snapshot_session_isolation": snapshot.session_isolation,
            "external_client_note": EXTERNAL_CLIENT_NOTE,
            "rule": "Operate strictly within mounted_files, reference_files (read on demand via icm_read_reference), and targets. Do not pull excluded_paths or hard_excluded_paths into this session."
        }
    }))
}

fn handle_read_reference(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let node_id = req_str(args, "node_id")?;
    let expected_attempt = req_u32(args, "expected_attempt")?;
    let req_path = req_str(args, "path")?;

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let run = store
        .load_run(work_item_id, run_id)
        .map_err(|e| e.to_string())?;
    run.latest_attempt(node_id, expected_attempt)
        .map_err(|e| e.to_string())?;

    let snapshot = store
        .load_context_snapshot(work_item_id, run_id, node_id, expected_attempt)
        .map_err(|e| e.to_string())?;

    let work_item_dir = store
        .work_item_dir(work_item_id)
        .map_err(|e| e.to_string())?;
    let run_dir = store
        .run_dir(work_item_id, run_id)
        .map_err(|e| e.to_string())?;
    let mut authorized_roots = vec![ws.artifacts_dir.clone(), work_item_dir, run_dir];
    authorized_roots.extend(workplace_of(&ws).repo_roots.into_values());

    let (canonical, drifted) = resolve_reference_file(&snapshot, req_path, &authorized_roots)
        .map_err(|e| e.to_string())?;
    let bytes =
        fs::read(&canonical).map_err(|source| IcmError::io(&canonical, source).to_string())?;
    let content = String::from_utf8_lossy(&bytes).into_owned();

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "node_id": node_id,
        "attempt": expected_attempt,
        "path": req_path,
        "resolved_path": canonical.to_string_lossy(),
        "drifted": drifted,
        "drift_policy": snapshot.drift_policy,
        "content": content,
    }))
}

fn handle_submit_artifact(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let node_id = req_str(args, "node_id")?;
    let expected_attempt = req_u32(args, "expected_attempt")?;
    let rel_path = req_str(args, "path")?;
    let content = req_str(args, "content")?;

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    // Loads only what this needs, so that a damaged task cannot keep a result from being stored.
    let _lock = store
        .acquire_run_lock(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let run = store
        .load_run(work_item_id, run_id)
        .map_err(|e| e.to_string())?;
    let workflow = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(|e| e.to_string())?;
    let node = workflow.required_node(node_id).map_err(|e| e.to_string())?;
    if matches!(
        node.participant,
        engineer_icm::model::ParticipantSpec::Human { .. }
    ) {
        return Err(IcmError::InvalidTransition(format!(
            "cannot write artifact '{rel_path}' on Human-owned node '{node_id}'; artifacts must be written by a human (Q&A only)"
        ))
        .to_string());
    }
    let latest = run
        .latest_attempt(node_id, expected_attempt)
        .map_err(|e| e.to_string())?;
    let status = latest.status;
    if status.is_terminal() || status == NodeExecStatus::AwaitingApproval {
        return Err(IcmError::InvalidTransition(format!(
            "cannot write artifact '{rel_path}' on shielded node '{node_id}' ({status:?}); change node status first"
        ))
        .to_string());
    }

    let bytes = content.as_bytes();
    store
        .write_artifact(
            work_item_id,
            run_id,
            node_id,
            expected_attempt,
            rel_path,
            bytes,
        )
        .map_err(|e| e.to_string())?;

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "node_id": node_id,
        "attempt": expected_attempt,
        "path": rel_path,
        "sha256": sha256_digest(bytes),
        "size_bytes": bytes.len(),
    }))
}

fn handle_update_internal_task(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let node_id = req_str(args, "node_id")?;
    let expected_attempt = req_u32(args, "expected_attempt")?;
    let task_id = req_str(args, "task_id")?;
    let status_raw = req_str(args, "status")?;
    let waiver_reason = opt_non_empty_str(args, "waiver_reason");
    let waived_by = opt_non_empty_str(args, "waived_by");

    let status = match status_raw {
        "pending" => InternalTaskStatus::Pending,
        "in_progress" => InternalTaskStatus::InProgress,
        "done" => InternalTaskStatus::Done,
        "skipped" => InternalTaskStatus::Skipped,
        other => {
            return Err(format!(
                "Invalid internal task status '{other}'; expected pending, in_progress, done, or skipped"
            ));
        }
    };

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let mut open = store
        .open_run(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let action = NodeAction::UpdateInternalTask {
        task_id: task_id.to_owned(),
        status,
        waiver: Waiver {
            reason: waiver_reason,
            waived_by,
        },
    };
    let command = RunCommand::node(node_id, expected_attempt, action);
    let applied = open.apply(command, Utc::now()).map_err(|e| e.to_string())?;
    open.commit(&applied).map_err(|e| e.to_string())?;

    let internal_tasks = open
        .run
        .latest_execution(node_id)
        .map(|e| e.internal_tasks.clone())
        .unwrap_or_default();

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "node_id": node_id,
        "attempt": expected_attempt,
        "task_id": task_id,
        "status": status,
        "internal_tasks": internal_tasks,
    }))
}

fn handle_create_managed_tasks(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let node_id = req_str(args, "node_id")?;
    let expected_attempt = req_u32(args, "expected_attempt")?;
    let raw_tasks = args
        .get("tasks")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Missing required `tasks` array".to_string())?;
    if raw_tasks.is_empty() {
        return Err("`tasks` must contain at least one managed task".to_string());
    }

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let mut open = store
        .open_run(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let latest = open
        .run
        .latest_attempt(node_id, expected_attempt)
        .map_err(|e| e.to_string())?;
    if latest.status.is_terminal() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot create managed tasks on terminal node '{node_id}' ({:?})",
            latest.status
        ))
        .to_string());
    }
    let node = open
        .workflow
        .required_node(node_id)
        .map_err(|e| e.to_string())?;
    let managed = node.task_policy.managed_tasks.as_ref();
    let default_group = managed.and_then(|policy| policy.task_group.clone());

    let new_tasks = raw_tasks
        .iter()
        .enumerate()
        .map(|(pos, raw)| {
            let task: NewTask = serde_json::from_value(without_blanks(raw))
                .map_err(|e| format!("Invalid tasks[{pos}]: {e}"))?;
            Ok(NewTask {
                task_group: task.task_group.or_else(|| default_group.clone()),
                ..task
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let created = open
        .create_tasks(
            &workplace_of(&ws),
            node_id,
            Some(expected_attempt),
            new_tasks,
            Utc::now(),
        )
        .map_err(|e| e.to_string())?;

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "node_id": node_id,
        "attempt": expected_attempt,
        "epoch": open.run.epoch,
        "created": created,
    }))
}

fn handle_update_managed_task(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let task_id = req_str(args, "task_id")?;

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let mut open = store
        .open_run(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let changes: TaskChanges =
        serde_json::from_value(args.clone()).map_err(|e| format!("Invalid task changes: {e}"))?;
    let task = open
        .change_task(&workplace_of(&ws), task_id, changes, Utc::now())
        .map_err(|e| e.to_string())?;

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "task": task,
    }))
}

/// Agents often send `null` or an empty text for what they leave out.
fn without_blanks(raw: &Value) -> Value {
    let is_blank = |value: &Value| match value {
        Value::Null => true,
        Value::String(text) => text.trim().is_empty(),
        _ => false,
    };
    match raw {
        Value::Object(fields) => {
            let filled = fields.iter().filter(|(_, value)| !is_blank(value));
            let filled = filled.map(|(key, value)| (key.clone(), without_blanks(value)));
            Value::Object(filled.collect())
        }
        Value::Array(entries) => {
            let filled = entries.iter().filter(|value| !is_blank(value));
            Value::Array(filled.map(without_blanks).collect())
        }
        other => other.clone(),
    }
}

fn handle_request_human_input(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let node_id = req_str(args, "node_id")?;
    let expected_attempt = req_u32(args, "expected_attempt")?;
    let question = req_str(args, "question")?.trim();
    if question.is_empty() {
        return Err("`question` must not be empty".to_string());
    }

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let mut open = store
        .open_run(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let now = Utc::now();
    let command = RunCommand::node(node_id, expected_attempt, NodeAction::RequestHumanInput);
    let applied = open.apply(command, now).map_err(|e| e.to_string())?;

    let entry = format!(
        "## Human Input Requested ({})\n\n{}",
        now.to_rfc3339(),
        question
    );
    store
        .append_decision(work_item_id, run_id, node_id, expected_attempt, &entry)
        .map_err(|e| e.to_string())?;
    open.commit(&applied).map_err(|e| e.to_string())?;

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "node_id": node_id,
        "attempt": expected_attempt,
        "status": NodeExecStatus::WaitingHuman,
        "run_status": open.run.status,
        "question": question,
        "session_boundary": {
            "start_new_session": true,
            "enforcement": "Advisory",
            "instruction": "Execution paused in WaitingHuman. Do not fabricate a human decision; wait for the human to respond."
        }
    }))
}

fn handle_complete_node(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let node_id = req_str(args, "node_id")?;
    let expected_attempt = req_u32(args, "expected_attempt")?;
    let outcome = req_str(args, "outcome")?.to_owned();
    let summary = args
        .get("summary")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let data = match args.get("data") {
        None | Some(Value::Null) => BTreeMap::new(),
        Some(Value::Object(map)) => map
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect::<BTreeMap<_, _>>(),
        Some(_) => return Err("Argument `data` must be a JSON object when provided".to_string()),
    };

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let mut open = store
        .open_run(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let submission = CompleteNodeInput {
        outcome,
        data,
        actor_id: Some("mcp".to_owned()),
        actor_role: None,
        summary,
    };
    let applied = open
        .complete(node_id, expected_attempt, submission, Utc::now())
        .map_err(|e| e.to_string())?;
    open.commit(&applied).map_err(|e| e.to_string())?;

    let run = &open.run;
    let newly_ready = applied.ready_nodes();
    let exec = run
        .executions
        .iter()
        .find(|e| e.node_id == node_id && e.attempt == expected_attempt)
        .ok_or_else(|| format!("Execution missing after completing node '{node_id}'"))?;
    let candidate_digest = exec.result.as_ref().map(|r| r.candidate_digest.clone());
    let status = exec.status;
    let governance_state = exec.governance_state;
    let epoch = exec.epoch;

    let instruction = if status == NodeExecStatus::AwaitingApproval {
        "Candidate result saved and node entered AwaitingApproval. Start a fresh session or pause until a human records the approval decision.".to_owned()
    } else if !newly_ready.is_empty() {
        format!(
            "Node completed. Start a FRESH session before calling icm_get_node_context for newly ready node(s): {}.",
            newly_ready.join(", ")
        )
    } else {
        format!("Node completed. Run status is now {:?}.", run.status)
    };

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "node_id": node_id,
        "attempt": expected_attempt,
        "epoch": epoch,
        "status": status,
        "governance_state": governance_state,
        "run_status": run.status,
        "candidate_digest": candidate_digest,
        "newly_ready_nodes": newly_ready,
        "session_boundary": {
            "start_new_session": true,
            "enforcement": "Advisory",
            "newly_ready_nodes": newly_ready,
            "instruction": instruction,
        }
    }))
}

fn handle_request_revision(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let from_node_id = req_str(args, "from_node_id")?;
    let expected_attempt = req_u32(args, "expected_attempt")?;
    let target_node_id = req_str(args, "target_node_id")?;
    let reason = req_str(args, "reason")?.trim();
    if reason.is_empty() {
        return Err("`reason` must not be empty".to_string());
    }

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let mut open = store
        .open_run(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let action = NodeAction::Revise {
        target_node_id: target_node_id.to_owned(),
        reason: reason.to_owned(),
        actor_id: "mcp".to_owned(),
    };
    let command = RunCommand::node(from_node_id, expected_attempt, action);
    let applied = open.apply(command, Utc::now()).map_err(|e| e.to_string())?;
    // The server owns the agents and worktrees of the voided steps and does not hear about this,
    // so they stay as they are.
    open.commit(&applied).map_err(|e| e.to_string())?;

    let run = &open.run;
    let new_attempt = applied
        .new_attempt()
        .ok_or_else(|| format!("No new attempt for node '{target_node_id}'"))?;
    let reconciled_task_ids: Vec<&str> = applied
        .changed_tasks()
        .map(|task| task.meta.id.as_str())
        .collect();

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "from_node_id": from_node_id,
        "from_attempt": expected_attempt,
        "target_node_id": target_node_id,
        "new_attempt": new_attempt,
        "epoch": run.epoch,
        "run_status": run.status,
        "reconciled_task_ids": reconciled_task_ids,
        "reconciliation_items_count": run.reconciliation_items.len(),
        "session_boundary": {
            "start_new_session": true,
            "enforcement": "Advisory",
            "instruction": format!(
                "Revision triggered to '{target_node_id}' (attempt {new_attempt}, epoch {}). Start a FRESH session and call icm_get_node_context.",
                run.epoch
            )
        }
    }))
}

fn truncate_tail(text: &str, max_chars: usize) -> String {
    let total = text.chars().count();
    if total <= max_chars {
        return text.to_owned();
    }
    let keep: String = text.chars().skip(total - max_chars).collect();
    format!("...[truncated {} chars]\n{keep}", total - max_chars)
}

/// Saves what ecplane itself saw, so finishing the step does not rest on what the
/// agent writes in its report. Without a trunk there is no merged work to check.
fn with_verification(
    execution: &RunExecutionState,
    repo: &str,
    check: TrunkVerification,
) -> RunExecutionState {
    let mut recorded = execution.clone();
    if let Some(trunk) = recorded.trunks.get_mut(repo) {
        trunk.verification = Some(check);
    }
    recorded
}

/// The commit a trunk is on now. The check runs on exactly this commit.
fn trunk_commit(repo: &Path, trunk_branch: &str) -> Result<String, String> {
    branch_commit(repo, trunk_branch)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Run trunk '{trunk_branch}' does not exist"))
}

fn handle_run_verification(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let node_id = req_str(args, "node_id")?;
    let expected_attempt = req_u32(args, "expected_attempt")?;
    let requested_repo = opt_non_empty_str(args, "repo");
    let report_path = opt_non_empty_str(args, "report_path")
        .unwrap_or_else(|| "verification-report.md".to_owned());

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    // Loads only what this needs, so that a damaged task cannot keep a result from being stored.
    let _lock = store
        .acquire_run_lock(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let run = store
        .load_run(work_item_id, run_id)
        .map_err(|e| e.to_string())?;
    let latest = run
        .latest_attempt(node_id, expected_attempt)
        .map_err(|e| e.to_string())?;
    let status = latest.status;
    if status.is_terminal() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot run verification on terminal node '{node_id}' ({status:?})"
        ))
        .to_string());
    }

    let snapshot = store
        .load_context_snapshot(work_item_id, run_id, node_id, expected_attempt)
        .ok();

    let target = if let Some(ref repo_name) = requested_repo {
        ws.targets
            .iter()
            .find(|t| t.name == *repo_name)
            .ok_or_else(|| {
                format!(
                    "Target repository '{repo_name}' not found in workspace '{}'",
                    ws.id
                )
            })?
    } else if let Some(ref snap) = snapshot {
        let non_wildcard: Vec<&str> = snap
            .targets
            .iter()
            .map(|t| t.repo.as_str())
            .filter(|r| *r != "*")
            .collect();
        if non_wildcard.len() == 1 {
            let repo_name = non_wildcard[0];
            ws.targets
                .iter()
                .find(|t| t.name == repo_name)
                .ok_or_else(|| {
                    format!(
                        "Authorized target repository '{repo_name}' not found in workspace '{}'",
                        ws.id
                    )
                })?
        } else if ws.targets.len() == 1 {
            &ws.targets[0]
        } else {
            let available: Vec<&str> = ws.targets.iter().map(|t| t.name.as_str()).collect();
            return Err(format!(
                "Specify `repo` when multiple workspace targets exist (available: {})",
                available.join(", ")
            ));
        }
    } else if ws.targets.len() == 1 {
        &ws.targets[0]
    } else {
        let available: Vec<&str> = ws.targets.iter().map(|t| t.name.as_str()).collect();
        return Err(format!(
            "Specify `repo` when multiple workspace targets exist (available: {})",
            available.join(", ")
        ));
    };

    let execution = store
        .load_execution_state(work_item_id, run_id)
        .map_err(|e| e.to_string())?;
    let trunk_opt = execution.trunks.get(&target.name);
    let commit = trunk_opt
        .map(|trunk| trunk_commit(&target.path, &trunk.trunk_branch))
        .transpose()?;
    let record = |outcome, command: Option<&str>, exit_code| {
        let Some(commit) = commit.clone() else {
            return Ok(());
        };
        let check = TrunkVerification {
            outcome,
            commit,
            command: command.map(ToOwned::to_owned),
            exit_code,
            checked_at: Utc::now(),
        };
        let recorded = with_verification(&execution, &target.name, check);
        store
            .save_execution_state(work_item_id, run_id, &recorded)
            .map_err(|e| e.to_string())
    };

    let Some(cmd) = target
        .verify_cmd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        record(VerificationOutcome::NoCommand, None, None)?;
        return Ok(json!({
            "work_item_id": work_item_id,
            "run_id": run_id,
            "node_id": node_id,
            "attempt": expected_attempt,
            "repo": target.name,
            "command": Value::Null,
            "passed": Value::Null,
            "message": "This repository has no `verify_cmd` in the workspace settings, so nothing was run. Check the work another way and say so in the report.",
        }));
    };

    // The merged work is checked on its own, without touching the user's checkout.
    let checkout = commit
        .as_deref()
        .map(|commit| CommitCheckout::create(&target.path, commit))
        .transpose()
        .map_err(|e| e.to_string())?;
    let run_dir = checkout
        .as_ref()
        .map_or(target.path.as_path(), CommitCheckout::path);

    let output = Command::new("sh")
        .arg("-c")
        .arg(cmd)
        .current_dir(run_dir)
        .output()
        .map_err(|e| format!("Failed to execute verify_cmd '{cmd}': {e}"))?;
    let exit_code = output.status.code().unwrap_or(-1);
    let passed = output.status.success();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let combined = if stderr.trim().is_empty() {
        stdout.into_owned()
    } else if stdout.trim().is_empty() {
        stderr.into_owned()
    } else {
        format!("{stdout}\n--- stderr ---\n{stderr}")
    };
    let output_excerpt = truncate_tail(combined.trim(), VERIFY_OUTPUT_MAX_CHARS);

    let (diff_label, diff_stat) = if let Some(trunk) = trunk_opt {
        let range = format!("{}...{}", trunk.base_branch, trunk.trunk_branch);
        let stat = Command::new("git")
            .args(["diff", "--stat", &range])
            .current_dir(&target.path)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
            .unwrap_or_default();
        (range, stat)
    } else {
        let stat = Command::new("git")
            .args(["diff", "--stat", "HEAD"])
            .current_dir(&target.path)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
            .unwrap_or_default();
        ("HEAD".to_owned(), stat)
    };
    drop(checkout);

    let report_md = format!(
        "# Verification Report\n\n\
         - Node: `{node_id}` (attempt {expected_attempt}, epoch {})\n\
         - Repository: `{}`\n\
         - Branch: `{}`\n\
         - Command: `{cmd}`\n\
         - Result: **{}** (exit code `{exit_code}`)\n\n\
         ## Diff Summary (`git diff --stat {diff_label}`)\n```\n{}\n```\n\n\
         ## Command Output\n```\n{}\n```\n",
        run.epoch,
        target.name,
        trunk_opt
            .map(|t| t.trunk_branch.as_str())
            .unwrap_or("(base checkout)"),
        if passed { "PASSED" } else { "FAILED" },
        if diff_stat.is_empty() {
            "(no diff)"
        } else {
            &diff_stat
        },
        if output_excerpt.is_empty() {
            "(no output)"
        } else {
            &output_excerpt
        },
    );

    record(
        if passed {
            VerificationOutcome::Passed
        } else {
            VerificationOutcome::Failed
        },
        Some(cmd),
        Some(exit_code),
    )?;

    // A submission that waits for approval keeps the documents it was made with.
    let is_submitted = status == NodeExecStatus::AwaitingApproval;
    let bytes = report_md.as_bytes();
    if !is_submitted {
        store
            .write_artifact(
                work_item_id,
                run_id,
                node_id,
                expected_attempt,
                &report_path,
                bytes,
            )
            .map_err(|e| e.to_string())?;
    }

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "node_id": node_id,
        "attempt": expected_attempt,
        "repo": target.name,
        "command": cmd,
        "passed": passed,
        "exit_code": exit_code,
        "report_path": (!is_submitted).then_some(report_path),
        "sha256": sha256_digest(bytes),
        "diff_stat": diff_stat,
        "output_excerpt": output_excerpt,
    }))
}

fn handle_fail_managed_task(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let work_item_id = req_str(args, "work_item_id")?;
    let run_id = req_str(args, "run_id")?;
    let node_id = req_str(args, "node_id")?;
    let expected_attempt = req_u32(args, "expected_attempt")?;
    let task_id = req_str(args, "task_id")?;
    let reason = req_str(args, "reason")?.trim();
    if reason.is_empty() {
        return Err("`reason` must not be empty".to_string());
    }

    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let mut open = store
        .open_run(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(|e| e.to_string())?;
    let latest = open
        .run
        .latest_attempt(node_id, expected_attempt)
        .map_err(|e| e.to_string())?;
    if latest.status.is_terminal() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot fail managed task '{task_id}' from terminal node '{node_id}' ({:?})",
            latest.status
        ))
        .to_string());
    }

    let mut task = open
        .required_task(task_id)
        .map_err(|e| e.to_string())?
        .clone();
    let mut exec_state = open.execution.clone();
    if exec_state
        .tasks
        .get(task_id)
        .is_some_and(|rec| rec.status == TaskExecStatus::Running)
    {
        return Err(IcmError::InvalidTransition(format!(
            "cannot fail managed task '{task_id}' while its agent is running"
        ))
        .to_string());
    }
    let now = Utc::now();
    task.meta.status = ManagedTaskStatus::Open;
    task.meta.updated_at = now;
    if !task.body.is_empty() && !task.body.ends_with('\n') {
        task.body.push('\n');
    }
    if !task.body.is_empty() {
        task.body.push('\n');
    }
    task.body.push_str(&format!(
        "### Verification Failed ({node_id} attempt {expected_attempt} at {})\n\n{reason}\n",
        now.to_rfc3339()
    ));
    open.save_task(&task).map_err(|e| e.to_string())?;

    let rec = exec_state
        .tasks
        .entry(task_id.to_owned())
        .or_insert_with(|| TaskExecRecord {
            task_id: task_id.to_owned(),
            status: TaskExecStatus::Failed,
            task_exec_attempt: 1,
            executor_attempt: expected_attempt,
            executor_node_id: task.meta.executor_node_id.clone(),
            repo: task.meta.target_repo.clone(),
            branch: None,
            worktree_path: None,
            dirty_worktree: false,
            existing_commits: Vec::new(),
            scope_violations: Vec::new(),
            diff_stats: None,
            last_error: None,
            updated_at: Some(now),
        });
    rec.status = TaskExecStatus::Failed;
    rec.last_error = Some(reason.to_owned());
    rec.updated_at = Some(now);
    let exec_status_out = rec.status;
    open.save_execution(exec_state).map_err(|e| e.to_string())?;

    Ok(json!({
        "work_item_id": work_item_id,
        "run_id": run_id,
        "node_id": node_id,
        "attempt": expected_attempt,
        "task_id": task_id,
        "status": task.meta.status,
        "exec_status": exec_status_out,
        "reason": reason,
    }))
}

fn handle_propose_work_items(args: &Value) -> Result<Value, String> {
    let raw_items = args
        .get("items")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Missing required `items` array".to_string())?;
    if raw_items.is_empty() {
        return Err("`items` must contain at least one proposed work item".to_string());
    }

    let mut normalized = Vec::with_capacity(raw_items.len());
    for (idx, item) in raw_items.iter().enumerate() {
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("items[{idx}].title is required"))?;
        let objective = item
            .get("objective")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("items[{idx}].objective is required"))?;
        let id = opt_non_empty_str(item, "id");
        if let Some(ref slug) = id {
            validate_slug(slug).map_err(|e| format!("items[{idx}].id invalid: {e}"))?;
        }
        let work_type = item
            .get("work_type")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_lowercase())
            .filter(|s| matches!(s.as_str(), "feature" | "issue" | "product"))
            .unwrap_or_else(|| "feature".to_owned());
        let tags = string_array_arg(item, "tags");
        let start_run = item
            .get("start_run")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);

        normalized.push(json!({
            "id": id,
            "title": title,
            "objective": objective,
            "work_type": work_type,
            "tags": tags,
            "start_run": start_run,
        }));
    }

    Ok(json!({
        "status": "awaiting_human_confirmation",
        "source_summary": opt_non_empty_str(args, "source_summary"),
        "items": normalized,
        "message": "Proposed ICM work items ready for human review. Wait for confirmation before assuming they exist on disk.",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::config::init_workspace;
    use engineer_icm::engine::start_run;
    use engineer_icm::model::{
        ArtifactContract, ContextPolicyDef, ContextSource, EdgeDef, EdgeKind, ExecutionProfile,
        GovernanceSpec, IcmWorkItem, InternalTaskTemplate, ManagedTaskPolicy, NodeContextSpec,
        NodeDef, NodeKind, ParticipantSpec, PolicyRef, PolicyScope, ResourceResolutionMode,
        TargetAccessMode, TargetAccessRule, TaskPolicy, TrunkState, WorkflowDef,
    };
    use tempfile::TempDir;

    const EXPECTED_ICM_TOOLS: &[&str] = &[
        "icm_list_runs",
        "icm_get_node_context",
        "icm_read_reference",
        "icm_submit_artifact",
        "icm_update_internal_task",
        "icm_create_managed_tasks",
        "icm_update_managed_task",
        "icm_request_human_input",
        "icm_complete_node",
        "icm_request_revision",
        "icm_run_verification",
        "icm_fail_managed_task",
        "icm_propose_work_items",
    ];

    fn call_rpc(
        global_cfg: &Path,
        cwd: &Path,
        id: u64,
        tool: &str,
        args: Value,
    ) -> (bool, Value, String) {
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {
                "name": tool,
                "arguments": args
            }
        })
        .to_string();
        let resp = crate::handle_line(&req, global_cfg, cwd).expect("JSON-RPC response");
        assert!(
            resp.error.is_none(),
            "unexpected RPC error: {:?}",
            resp.error
        );
        let result = resp.result.expect("result payload");
        let is_err = result["isError"].as_bool().expect("isError bool");
        let text = result["content"][0]["text"]
            .as_str()
            .expect("text content")
            .to_owned();
        let parsed = if is_err {
            Value::Null
        } else {
            serde_json::from_str(&text).expect("valid JSON payload")
        };
        (is_err, parsed, text)
    }

    fn setup_icm_env() -> (TempDir, PathBuf, PathBuf, WorkspaceConfig, IcmStore) {
        let tmp = TempDir::new().expect("tempdir");
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        fs::create_dir_all(&repo).expect("create repo");
        fs::write(repo.join("README.md"), "# Demo Repo Guide\n").expect("write README");
        fs::write(repo.join(".env"), "SECRET_KEY=topsecret\n").expect("write .env");

        let ws = init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg)
            .expect("init workspace");
        let store = store_for(&global_cfg, &ws);

        let policy = ContextPolicyDef {
            id: "base".into(),
            scope: PolicyScope::Workspace,
            name: "Base Policy".into(),
            description: "Allows README reference and hard-excludes .env".into(),
            version: 0,
            mount: Vec::new(),
            reference: vec![
                ContextSource::RepoFile {
                    repo: "app".into(),
                    path: "README.md".into(),
                    resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
                },
                ContextSource::RepoFile {
                    repo: "app".into(),
                    path: ".env".into(),
                    resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
                },
            ],
            exclude: Vec::new(),
            hard_exclude: vec!["**/.env".into()],
            targets: vec![TargetAccessRule {
                repo: "app".into(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: vec!["README.md".into(), "src/**".into()],
                excluded_paths: Vec::new(),
            }],
            instruction_constraints: vec!["Do not read secrets.".into()],
            updated_at: Some(Utc::now()),
        };
        store.save_policy_draft(&policy).expect("save policy");
        store
            .publish_policy(PolicyScope::Workspace, "base")
            .expect("publish policy");

        let wf = WorkflowDef {
            id: "demo-flow".into(),
            scope: PolicyScope::Workspace,
            name: "Demo Flow".into(),
            description: "Start -> Draft -> Review -> End with revision edge".into(),
            version: 0,
            nodes: vec![
                NodeDef {
                    id: "start".into(),
                    name: "Start".into(),
                    description: String::new(),
                    instructions: String::new(),
                    instruction_constraints: Vec::new(),
                    kind: NodeKind::Start,
                    context: NodeContextSpec::default(),
                    participant: ParticipantSpec::System,
                    profile: ExecutionProfile::Cognitive,
                    requires_repo: false,
                    targets: Vec::new(),
                    automation: None,
                    task_policy: TaskPolicy::default(),
                    inputs: Vec::new(),
                    outputs: Vec::new(),
                    governance: GovernanceSpec::default(),
                    board_group: None,
                    assignee: None,
                    position_x: 0.0,
                    position_y: 0.0,
                },
                NodeDef {
                    id: "draft".into(),
                    name: "Draft".into(),
                    description: String::new(),
                    instructions: "Draft the design doc.".into(),
                    instruction_constraints: Vec::new(),
                    kind: NodeKind::Task,
                    context: NodeContextSpec {
                        policy_refs: vec![PolicyRef {
                            scope: PolicyScope::Workspace,
                            id: "base".into(),
                            version: Some(1),
                        }],
                        mount: Vec::new(),
                        reference: Vec::new(),
                        exclude: Vec::new(),
                        fresh_session: true,
                        drift_policy: engineer_icm::model::DriftPolicy::WarnAndContinue,
                    },
                    participant: ParticipantSpec::HumanAgent {
                        runner: "codex".into(),
                        model: None,
                        thinking_level: None,
                        human_role: Some("lead".into()),
                    },
                    profile: ExecutionProfile::Cognitive,
                    requires_repo: false,
                    targets: Vec::new(),
                    automation: None,
                    task_policy: TaskPolicy {
                        internal_tasks: vec![InternalTaskTemplate {
                            id: "check".into(),
                            title: "Check README".into(),
                            required: true,
                            allow_waiver: false,
                        }],
                        managed_tasks: Some(ManagedTaskPolicy {
                            task_group: Some("backend".into()),
                            generates_tasks: true,
                            executes_tasks: false,
                            min_tasks_required: 0,
                            max_parallel_tasks: 1,
                            completion_rule:
                                engineer_icm::model::ManagedTaskCompletionRule::ExplicitComplete,
                        }),
                    },
                    inputs: Vec::new(),
                    outputs: vec![ArtifactContract {
                        path: "draft.md".into(),
                        required: true,
                        non_empty: true,
                        description: "Draft document".into(),
                    }],
                    governance: GovernanceSpec::default(),
                    board_group: None,
                    assignee: None,
                    position_x: 100.0,
                    position_y: 0.0,
                },
                NodeDef {
                    id: "review".into(),
                    name: "Review".into(),
                    description: String::new(),
                    instructions: "Review draft.".into(),
                    instruction_constraints: Vec::new(),
                    kind: NodeKind::Task,
                    context: NodeContextSpec::default(),
                    participant: ParticipantSpec::Human {
                        role: Some("reviewer".into()),
                    },
                    profile: ExecutionProfile::Cognitive,
                    requires_repo: false,
                    targets: Vec::new(),
                    automation: None,
                    task_policy: TaskPolicy::default(),
                    inputs: Vec::new(),
                    outputs: Vec::new(),
                    governance: GovernanceSpec::default(),
                    board_group: None,
                    assignee: None,
                    position_x: 200.0,
                    position_y: 0.0,
                },
                NodeDef {
                    id: "end".into(),
                    name: "End".into(),
                    description: String::new(),
                    instructions: String::new(),
                    instruction_constraints: Vec::new(),
                    kind: NodeKind::End,
                    context: NodeContextSpec::default(),
                    participant: ParticipantSpec::System,
                    profile: ExecutionProfile::Cognitive,
                    requires_repo: false,
                    targets: Vec::new(),
                    automation: None,
                    task_policy: TaskPolicy::default(),
                    inputs: Vec::new(),
                    outputs: Vec::new(),
                    governance: GovernanceSpec::default(),
                    board_group: None,
                    assignee: None,
                    position_x: 300.0,
                    position_y: 0.0,
                },
            ],
            edges: vec![
                EdgeDef {
                    id: "e1".into(),
                    from: "start".into(),
                    to: "draft".into(),
                    kind: EdgeKind::Forward,
                    label: None,
                    priority: 0,
                    is_default: false,
                    condition: None,
                },
                EdgeDef {
                    id: "e2".into(),
                    from: "draft".into(),
                    to: "review".into(),
                    kind: EdgeKind::Forward,
                    label: None,
                    priority: 0,
                    is_default: false,
                    condition: None,
                },
                EdgeDef {
                    id: "e3".into(),
                    from: "review".into(),
                    to: "end".into(),
                    kind: EdgeKind::Forward,
                    label: None,
                    priority: 0,
                    is_default: false,
                    condition: None,
                },
                EdgeDef {
                    id: "rev1".into(),
                    from: "review".into(),
                    to: "draft".into(),
                    kind: EdgeKind::Revision,
                    label: Some("rework".into()),
                    priority: 0,
                    is_default: false,
                    condition: None,
                },
            ],
            updated_at: Some(Utc::now()),
        };
        store.save_workflow_draft(&wf).expect("save workflow");
        let published = store
            .publish_workflow(PolicyScope::Workspace, "demo-flow")
            .expect("publish workflow");
        let pinned = store
            .resolve_pinned_policies(&published)
            .expect("pin policies");

        let now = Utc::now();
        let wi = IcmWorkItem {
            id: "wi-1".into(),
            title: "ICM MCP Test".into(),
            objective: "Verify all 9 icm_* MCP tools".into(),
            work_type: "feature".into(),
            tags: Vec::new(),
            metadata: BTreeMap::new(),
            active_run_id: Some("run-1".into()),
            created_at: now,
            updated_at: now,
        };
        store.save_work_item(&wi).expect("save work item");

        let run = start_run("run-1".into(), &wi, &published, pinned, now).expect("start run");
        let _lock = store
            .acquire_run_lock("wi-1", "run-1", 5_000)
            .expect("acquire lock");
        store.save_run(&run).expect("save run");
        drop(_lock);

        (tmp, global_cfg, repo, ws, store)
    }

    #[test]
    fn tools_list_registers_all_nine_icm_tools_alongside_legacy() {
        let (_tmp, global_cfg, repo, _ws, _store) = setup_icm_env();
        let resp = crate::handle_line(
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}"#,
            &global_cfg,
            &repo,
        )
        .expect("tools/list response");
        let tools = resp.result.expect("result")["tools"]
            .as_array()
            .expect("tools array")
            .clone();
        let names: BTreeSet<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();

        for expected in EXPECTED_ICM_TOOLS {
            assert!(
                names.contains(expected),
                "missing ICM tool '{expected}' in {names:?}"
            );
        }
        assert!(names.contains("list_work_items"));
        assert!(names.contains("get_stage_context"));
        assert_eq!(tools.len(), 27);
    }

    #[test]
    fn a_session_can_only_use_the_tools_on_its_own_work_item() {
        let (_tmp, global_cfg, repo, ws, _store) = setup_icm_env();
        let call = |item: &str, tool: &str, args: Value| {
            let scope = crate::WorkItemScope {
                item,
                workspace: Some(&ws.id),
            };
            let result = crate::call_tool(tool, &args, &global_cfg, &repo, Some(scope));
            let text = result["content"][0]["text"].as_str().unwrap().to_owned();
            (result["isError"].as_bool().unwrap(), text)
        };
        let node = json!({ "work_item_id": "wi-1", "run_id": "run-1", "node_id": "draft" });

        let names_no_work_item = ["icm_list_runs", "icm_propose_work_items"];
        for tool in EXPECTED_ICM_TOOLS {
            if names_no_work_item.contains(tool) {
                continue;
            }
            for session in ["wi-2", "__icm_intake__"] {
                let (is_err, text) = call(session, tool, node.clone());
                assert!(
                    is_err && text.contains("belongs to work item"),
                    "{tool}: {text}"
                );
            }
        }

        let (is_err, text) = call("wi-1", "icm_get_node_context", node.clone());
        assert!(!is_err, "{text}");

        let mut elsewhere = node;
        elsewhere["workspace"] = json!("another");
        let (is_err, text) = call("wi-1", "icm_get_node_context", elsewhere);
        assert!(
            is_err && text.contains("cannot override its workspace"),
            "{text}"
        );
        let (is_err, text) = call("wi-1", "icm_list_runs", json!({ "workspace": "another" }));
        assert!(
            is_err && text.contains("cannot override its workspace"),
            "{text}"
        );
        let (is_err, text) = call("wi-1", "icm_list_runs", json!({}));
        assert!(!is_err, "{text}");
    }

    #[test]
    fn full_round_trip_and_stale_attempt_and_hard_exclude_enforcement() {
        let (_tmp, global_cfg, repo, _ws, store) = setup_icm_env();

        // 1. icm_list_runs
        let (is_err, list_payload, text) =
            call_rpc(&global_cfg, &repo, 1, "icm_list_runs", json!({}));
        assert!(!is_err, "{text}");
        assert_eq!(list_payload["runs"].as_array().unwrap().len(), 1);
        assert_eq!(list_payload["runs"][0]["run_id"], "run-1");
        assert_eq!(
            list_payload["runs"][0]["actionable_nodes"][0]["node_id"],
            "draft"
        );
        assert_eq!(list_payload["runs"][0]["actionable_nodes"][0]["attempt"], 1);

        // 2. icm_get_node_context auto-starts Ready node and reports Advisory external isolation
        let (is_err, ctx_payload, text) = call_rpc(
            &global_cfg,
            &repo,
            2,
            "icm_get_node_context",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft"
            }),
        );
        assert!(!is_err, "{text}");
        assert_eq!(ctx_payload["attempt"], 1);
        assert_eq!(ctx_payload["status"], "running");
        assert_eq!(ctx_payload["instructions"], "Draft the design doc.");
        assert_eq!(ctx_payload["session_boundary"]["enforcement"], "Advisory");
        assert_eq!(
            ctx_payload["context_snapshot"]["reference_files"]
                .as_array()
                .unwrap()
                .len(),
            1
        );

        // 3. icm_read_reference allowed file succeeds and detects no drift, then detects drift
        let ref_source = ctx_payload["context_snapshot"]["reference_files"][0]["logical_source"]
            .as_str()
            .expect("logical_source")
            .to_owned();
        let (is_err, ref_payload, text) = call_rpc(
            &global_cfg,
            &repo,
            3,
            "icm_read_reference",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "path": ref_source
            }),
        );
        assert!(!is_err, "{text}");
        assert_eq!(ref_payload["drifted"], false);
        assert!(ref_payload["content"]
            .as_str()
            .unwrap()
            .contains("# Demo Repo Guide"));

        // 4. icm_read_reference rejects hard_excluded .env and unlisted files
        let (is_err, _payload, err_text) = call_rpc(
            &global_cfg,
            &repo,
            4,
            "icm_read_reference",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "path": "repo:app:.env"
            }),
        );
        assert!(is_err);
        assert!(err_text.contains("hard_exclude"), "{err_text}");

        let (is_err, _payload, err_text) = call_rpc(
            &global_cfg,
            &repo,
            40,
            "icm_read_reference",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "path": "repo:app:UNLISTED.md"
            }),
        );
        assert!(is_err);
        assert!(err_text.contains("allowlist"), "{err_text}");

        // 5. icm_request_human_input records decisions.md and transitions to WaitingHuman
        let (is_err, hi_payload, text) = call_rpc(
            &global_cfg,
            &repo,
            5,
            "icm_request_human_input",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "question": "Should v1 support export?"
            }),
        );
        assert!(!is_err, "{text}");
        assert_eq!(hi_payload["status"], "waiting_human");
        assert_eq!(hi_payload["run_status"], "waiting_human");
        let decisions = store
            .read_decisions("wi-1", "run-1", "draft", 1)
            .expect("read decisions");
        assert!(decisions.contains("Should v1 support export?"));

        // Resume node back to Running (simulating human reply) so completion succeeds.
        let mut open = store.open_run("wi-1", "run-1", 1_000).expect("open run");
        let command = RunCommand::node("draft", 1, NodeAction::SubmitHumanInput);
        let applied = open.apply(command, Utc::now()).expect("apply");
        open.commit(&applied).expect("save run");
        drop(open);

        // 6. icm_create_managed_tasks stamps origin metadata + default task_group
        let (is_err, tasks_payload, text) = call_rpc(
            &global_cfg,
            &repo,
            6,
            "icm_create_managed_tasks",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "tasks": [
                    { "id": "t-1", "title": "Implement API" }
                ]
            }),
        );
        assert!(!is_err, "{text}");
        assert_eq!(
            tasks_payload["created"][0]["meta"]["origin_node_id"],
            "draft"
        );
        assert_eq!(tasks_payload["created"][0]["meta"]["origin_attempt"], 1);
        assert_eq!(tasks_payload["created"][0]["meta"]["origin_epoch"], 1);
        assert_eq!(tasks_payload["created"][0]["meta"]["task_group"], "backend");

        // 7. icm_update_internal_task marks required checklist task done
        let (is_err, it_payload, text) = call_rpc(
            &global_cfg,
            &repo,
            7,
            "icm_update_internal_task",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "task_id": "check",
                "status": "done"
            }),
        );
        assert!(!is_err, "{text}");
        assert_eq!(it_payload["status"], "done");

        // 8. icm_submit_artifact writes artifact inside attempt dir
        let (is_err, art_payload, text) = call_rpc(
            &global_cfg,
            &repo,
            8,
            "icm_submit_artifact",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "path": "draft.md",
                "content": "# Draft v1\n"
            }),
        );
        assert!(!is_err, "{text}");
        assert_eq!(art_payload["path"], "draft.md");
        assert!(art_payload["sha256"]
            .as_str()
            .unwrap()
            .starts_with("sha256:"));

        // 9. icm_complete_node saves result.yaml, advances to review
        let (is_err, comp_payload, text) = call_rpc(
            &global_cfg,
            &repo,
            9,
            "icm_complete_node",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "outcome": "ok",
                "data": { "ready": true },
                "summary": "Draft ready for review"
            }),
        );
        assert!(!is_err, "{text}");
        assert_eq!(comp_payload["status"], "completed");
        assert_eq!(comp_payload["newly_ready_nodes"], json!(["review"]));
        assert_eq!(comp_payload["session_boundary"]["start_new_session"], true);
        let saved_result = store
            .load_node_result("wi-1", "run-1", "draft", 1)
            .expect("saved result.yaml");
        assert_eq!(saved_result.outcome, "ok");

        // 10. icm_request_revision bumps epoch, creates draft attempt 2, reconciles task t-1
        let (is_err, rev_payload, text) = call_rpc(
            &global_cfg,
            &repo,
            10,
            "icm_request_revision",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "from_node_id": "review",
                "expected_attempt": 1,
                "target_node_id": "draft",
                "reason": "Clarify error handling"
            }),
        );
        assert!(!is_err, "{text}");
        assert_eq!(rev_payload["epoch"], 2);
        assert_eq!(rev_payload["new_attempt"], 2);
        assert_eq!(rev_payload["reconciled_task_ids"], json!(["t-1"]));
        let task = store
            .load_managed_task("wi-1", "run-1", "t-1")
            .expect("load task");
        assert_eq!(task.meta.status, ManagedTaskStatus::ReconciliationRequired);

        // 11. Stale expected_attempt (1 vs current 2) returns isError=true
        for (id, tool, args) in [
            (
                11,
                "icm_submit_artifact",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1,
                    "path": "draft.md",
                    "content": "stale write"
                }),
            ),
            (
                12,
                "icm_update_internal_task",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1,
                    "task_id": "check",
                    "status": "done"
                }),
            ),
            (
                13,
                "icm_create_managed_tasks",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1,
                    "tasks": [{ "title": "Stale task" }]
                }),
            ),
            (
                14,
                "icm_request_human_input",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1,
                    "question": "Stale question?"
                }),
            ),
            (
                15,
                "icm_complete_node",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1,
                    "outcome": "ok"
                }),
            ),
            (
                16,
                "icm_request_revision",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "from_node_id": "review",
                    "expected_attempt": 99,
                    "target_node_id": "draft",
                    "reason": "stale"
                }),
            ),
            (
                17,
                "icm_read_reference",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1,
                    "path": ref_source
                }),
            ),
            (
                18,
                "icm_run_verification",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1
                }),
            ),
            (
                19,
                "icm_fail_managed_task",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1,
                    "task_id": "t-1",
                    "reason": "stale"
                }),
            ),
        ] {
            let (is_err, _payload, err_text) = call_rpc(&global_cfg, &repo, id, tool, args);
            assert!(is_err, "expected stale attempt error for {tool}");
            assert!(
                err_text.to_lowercase().contains("stale attempt"),
                "unexpected error for {tool}: {err_text}"
            );
        }
    }

    #[test]
    fn verification_results_are_recorded_by_ecplane_not_by_the_agent() {
        let (_tmp, global_cfg, repo, mut ws, store) = setup_icm_env();
        let git = |args: &[&str]| {
            let out = Command::new("git")
                .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
                .args(args)
                .current_dir(&repo)
                .output()
                .expect("git");
            assert!(
                out.status.success(),
                "{args:?}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            String::from_utf8_lossy(&out.stdout).trim().to_owned()
        };
        if !repo.join(".git").exists() {
            git(&["init", "-q", "-b", "main"]);
        }
        git(&["commit", "-q", "--allow-empty", "-m", "base"]);
        git(&["branch", "icm/trunk/run-1"]);
        let commit = git(&["rev-parse", "icm/trunk/run-1"]);
        let name = ws.targets[0].name.clone();
        let mut state = store.load_execution_state("wi-1", "run-1").expect("state");
        state.trunks.insert(
            name.clone(),
            TrunkState {
                repo: name.clone(),
                base_branch: "main".into(),
                trunk_branch: "icm/trunk/run-1".into(),
                merged_tasks: vec!["t-1".into()],
                integrated: false,
                handoff_pr_url: None,
                verification: None,
            },
        );
        store
            .save_execution_state("wi-1", "run-1", &state)
            .expect("save");
        let _ = call_rpc(
            &global_cfg,
            &repo,
            1,
            "icm_get_node_context",
            json!({ "work_item_id": "wi-1", "run_id": "run-1", "node_id": "draft" }),
        );

        for (id, command, outcome, passed) in [
            (2, Some("exit 3"), VerificationOutcome::Failed, json!(false)),
            (3, None, VerificationOutcome::NoCommand, Value::Null),
            (4, Some("true"), VerificationOutcome::Passed, json!(true)),
        ] {
            ws.targets[0].verify_cmd = command.map(ToOwned::to_owned);
            ws.save().expect("save ws");
            let (is_err, payload, err_text) = call_rpc(
                &global_cfg,
                &repo,
                id,
                "icm_run_verification",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1
                }),
            );
            assert!(!is_err, "{err_text}");
            assert_eq!(payload["passed"], passed);
            let state = store.load_execution_state("wi-1", "run-1").expect("state");
            let record = state.trunks[&name].verification.clone().expect("recorded");
            assert_eq!(record.outcome, outcome);
            assert_eq!(record.commit, commit);
            assert_eq!(record.command.as_deref(), command);
        }

        let verify = |id: u64, report_path: &str| {
            call_rpc(
                &global_cfg,
                &repo,
                id,
                "icm_run_verification",
                json!({
                    "work_item_id": "wi-1",
                    "run_id": "run-1",
                    "node_id": "draft",
                    "expected_attempt": 1,
                    "report_path": report_path
                }),
            )
        };
        let outcome = || {
            let state = store.load_execution_state("wi-1", "run-1").expect("state");
            state.trunks[&name]
                .verification
                .clone()
                .expect("recorded")
                .outcome
        };

        // A failure counts even when its report cannot be written.
        ws.targets[0].verify_cmd = Some("exit 3".to_owned());
        ws.save().expect("save ws");
        let (is_err, _, _) = verify(5, "../outside.md");
        assert!(is_err);
        assert_eq!(outcome(), VerificationOutcome::Failed);

        // While a submission waits for approval, the check can still be run, but the
        // submitted documents stay as they are.
        let mut run = store.load_run("wi-1", "run-1").expect("run");
        for exec in &mut run.executions {
            if exec.node_id == "draft" {
                exec.status = NodeExecStatus::AwaitingApproval;
            }
        }
        store.save_run(&run).expect("save run");
        ws.targets[0].verify_cmd = Some("true".to_owned());
        ws.save().expect("save ws");
        let (is_err, payload, err_text) = verify(6, "late-report.md");
        assert!(!is_err, "{err_text}");
        assert_eq!(payload["report_path"], Value::Null);
        assert_eq!(outcome(), VerificationOutcome::Passed);
        assert!(store
            .read_artifact("wi-1", "run-1", "draft", 1, "late-report.md")
            .is_err());
    }

    #[test]
    fn node_context_lists_authorized_revisions_and_new_tools_work() {
        let (_tmp, global_cfg, repo, mut ws, store) = setup_icm_env();

        // Configure a passing verify_cmd on the target repo for icm_run_verification.
        ws.targets[0].verify_cmd = Some("echo verify-ok".to_owned());
        ws.save().expect("save ws config");

        // 1. icm_get_node_context returns authorized_revisions on `review` after advancing `draft`.
        let (is_err, ctx_draft, err_text) = call_rpc(
            &global_cfg,
            &repo,
            1,
            "icm_get_node_context",
            json!({ "work_item_id": "wi-1", "run_id": "run-1", "node_id": "draft" }),
        );
        assert!(!is_err, "get draft context failed: {err_text}");
        assert_eq!(ctx_draft["authorized_revisions"], json!([]));

        // Create managed task t-verify and run verification (passing).
        let (is_err, _, err_text) = call_rpc(
            &global_cfg,
            &repo,
            2,
            "icm_create_managed_tasks",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "tasks": [{ "id": "t-verify", "title": "Fix bug", "executor_node_id": "draft" }]
            }),
        );
        assert!(!is_err, "create task failed: {err_text}");

        let (is_err, verify_ok, err_text) = call_rpc(
            &global_cfg,
            &repo,
            3,
            "icm_run_verification",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1
            }),
        );
        assert!(!is_err, "run verification failed: {err_text}");
        assert_eq!(verify_ok["passed"], true);
        assert_eq!(verify_ok["exit_code"], 0);
        assert_eq!(verify_ok["report_path"], "verification-report.md");
        assert!(verify_ok["output_excerpt"]
            .as_str()
            .unwrap_or("")
            .contains("verify-ok"));

        // Failing verify_cmd still writes report and returns passed: false with isError: false.
        ws.targets[0].verify_cmd = Some("echo boom >&2; exit 2".to_owned());
        ws.save().expect("save ws config");
        let (is_err, verify_fail, err_text) = call_rpc(
            &global_cfg,
            &repo,
            4,
            "icm_run_verification",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "report_path": "fail-report.md"
            }),
        );
        assert!(
            !is_err,
            "failing verify_cmd should return payload: {err_text}"
        );
        assert_eq!(verify_fail["passed"], false);
        assert_eq!(verify_fail["exit_code"], 2);
        assert_eq!(verify_fail["report_path"], "fail-report.md");

        // icm_fail_managed_task reopens task, appends note, and records exec_status=failed.
        let (is_err, fail_payload, err_text) = call_rpc(
            &global_cfg,
            &repo,
            5,
            "icm_fail_managed_task",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "task_id": "t-verify",
                "reason": "Integration test failed"
            }),
        );
        assert!(!is_err, "fail managed task failed: {err_text}");
        assert_eq!(fail_payload["status"], "open");
        assert_eq!(fail_payload["exec_status"], "failed");
        let task = store
            .load_managed_task("wi-1", "run-1", "t-verify")
            .expect("load task");
        assert_eq!(task.meta.status, ManagedTaskStatus::Open);
        assert!(task.body.contains("Integration test failed"));
        let exec_state = store
            .load_execution_state("wi-1", "run-1")
            .expect("load exec state");
        assert_eq!(exec_state.tasks["t-verify"].status, TaskExecStatus::Failed);
        assert_eq!(
            exec_state.tasks["t-verify"].last_error.as_deref(),
            Some("Integration test failed")
        );

        // A task whose agent is working cannot be put back in the queue under it.
        let mut running = exec_state.clone();
        running.tasks.get_mut("t-verify").expect("record").status = TaskExecStatus::Running;
        store
            .save_execution_state("wi-1", "run-1", &running)
            .expect("save running");
        let (is_err, _, err_text) = call_rpc(
            &global_cfg,
            &repo,
            60,
            "icm_fail_managed_task",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "task_id": "t-verify",
                "reason": "again"
            }),
        );
        assert!(is_err && err_text.contains("running"), "{err_text}");

        // Complete draft to enter review and verify authorized_revisions includes `draft`.
        let _ = call_rpc(
            &global_cfg,
            &repo,
            6,
            "icm_submit_artifact",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "path": "draft.md",
                "content": "# Draft"
            }),
        );
        let _ = call_rpc(
            &global_cfg,
            &repo,
            7,
            "icm_update_internal_task",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "task_id": "check",
                "status": "done"
            }),
        );
        let (is_err, _, err_text) = call_rpc(
            &global_cfg,
            &repo,
            8,
            "icm_complete_node",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "outcome": "done"
            }),
        );
        assert!(!is_err, "complete draft failed: {err_text}");

        let (is_err, ctx_review, err_text) = call_rpc(
            &global_cfg,
            &repo,
            9,
            "icm_get_node_context",
            json!({ "work_item_id": "wi-1", "run_id": "run-1", "node_id": "review" }),
        );
        assert!(!is_err, "get review context failed: {err_text}");
        let revs = ctx_review["authorized_revisions"]
            .as_array()
            .expect("revisions array");
        assert!(revs
            .iter()
            .any(|r| r["target_node_id"] == "draft" && r["source"] == "edge"));
    }

    #[test]
    fn results_can_be_handed_in_while_a_task_file_is_damaged() {
        let (_tmp, global_cfg, repo, _ws, store) = setup_icm_env();
        let tasks = store.run_dir("wi-1", "run-1").expect("dir").join("tasks");
        fs::create_dir_all(&tasks).expect("tasks dir");
        fs::write(tasks.join("t-1.md"), "---\nid: [\n---\n").expect("damage");
        assert!(store.list_managed_tasks("wi-1", "run-1").is_err());
        let args = json!({
            "work_item_id": "wi-1", "run_id": "run-1", "node_id": "draft", "expected_attempt": 1,
            "path": "notes.md", "content": "Done",
        });
        for tool in ["icm_submit_artifact", "icm_run_verification"] {
            let (is_err, _, err_text) = call_rpc(&global_cfg, &repo, 1, tool, args.clone());
            assert!(!is_err, "{tool}: {err_text}");
        }
    }

    #[test]
    fn what_an_agent_leaves_blank_counts_as_left_out_when_it_creates_a_task() {
        let (_tmp, global_cfg, repo, _ws, _store) = setup_icm_env();
        let create = |task: Value| {
            let args = json!({
                "work_item_id": "wi-1", "run_id": "run-1", "node_id": "draft",
                "expected_attempt": 1, "tasks": [task],
            });
            call_rpc(&global_cfg, &repo, 1, "icm_create_managed_tasks", args)
        };
        let blanks = json!({
            "title": "Write it down", "id": null, "body": null, "priority": null, "order": null,
            "auto_work": null, "agent_config": null, "executor_node_id": "", "target_repo": " ",
            "target_paths": [""], "depends_on": null,
        });
        let (is_err, created, err_text) = create(blanks);
        assert!(!is_err, "{err_text}");
        let meta = &created["created"][0]["meta"];
        assert_eq!(meta["priority"], "medium");
        assert_eq!(meta["auto_work"], true);
        assert!(meta.get("target_repo").is_none(), "{meta}");

        let (is_err, _, err_text) = create(json!({ "title": "T", "priority": "urgent" }));
        assert!(is_err && err_text.contains("urgent"), "{err_text}");
        assert!(create(json!({ "title": "  " })).0);
    }

    #[test]
    fn update_managed_task_validates_fields_deps_and_locks() {
        let (_tmp, global_cfg, repo, _ws, store) = setup_icm_env();

        // Create two sibling tasks with explicit IDs and dependency.
        let (is_err, _, err_text) = call_rpc(
            &global_cfg,
            &repo,
            1,
            "icm_create_managed_tasks",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "node_id": "draft",
                "expected_attempt": 1,
                "tasks": [
                    {
                        "id": "t-a",
                        "title": "Task A",
                        "priority": "high",
                        "severity": "major",
                        "order": 1,
                        "auto_work": true
                    },
                    {
                        "id": "t-b",
                        "title": "Task B",
                        "depends_on": ["t-a"]
                    }
                ]
            }),
        );
        assert!(!is_err, "create tasks failed: {err_text}");

        // Update unlocked task t-a with custom agent_config and clear order with null.
        let (is_err, updated, err_text) = call_rpc(
            &global_cfg,
            &repo,
            2,
            "icm_update_managed_task",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "task_id": "t-a",
                "severity": "critical",
                "order": null,
                "auto_work": false,
                "agent_config": {
                    "mode": "custom",
                    "agent": "codex",
                    "model": "gpt-5",
                    "thinking_level": "high"
                }
            }),
        );
        assert!(!is_err, "update t-a failed: {err_text}");
        assert_eq!(updated["task"]["meta"]["severity"], "critical");
        assert!(updated["task"]["meta"].get("order").is_none());
        assert_eq!(updated["task"]["meta"]["auto_work"], false);
        assert_eq!(updated["task"]["meta"]["agent_config"]["mode"], "custom");
        assert_eq!(updated["task"]["meta"]["agent_config"]["agent"], "codex");

        // Reject cyclic dependency when updating t-a to depend on t-b.
        let (is_err, _, err_text) = call_rpc(
            &global_cfg,
            &repo,
            3,
            "icm_update_managed_task",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "task_id": "t-a",
                "depends_on": ["t-b"]
            }),
        );
        assert!(
            is_err && err_text.contains("circular"),
            "expected cycle error, got: {err_text}"
        );

        // Reject custom agent_config missing agent.
        let (is_err, _, err_text) = call_rpc(
            &global_cfg,
            &repo,
            4,
            "icm_update_managed_task",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "task_id": "t-a",
                "agent_config": { "mode": "custom" }
            }),
        );
        assert!(is_err, "expected empty custom agent error, got: {err_text}");

        // Lock settings once task moves to InProgress.
        let mut t_a = store
            .load_managed_task("wi-1", "run-1", "t-a")
            .expect("load t-a");
        t_a.meta.status = ManagedTaskStatus::InProgress;
        store
            .save_managed_task("wi-1", "run-1", &t_a)
            .expect("save t-a");

        let (is_err, _, err_text) = call_rpc(
            &global_cfg,
            &repo,
            5,
            "icm_update_managed_task",
            json!({
                "work_item_id": "wi-1",
                "run_id": "run-1",
                "task_id": "t-a",
                "priority": "low"
            }),
        );
        assert!(
            is_err && err_text.contains("cannot modify"),
            "expected lock error, got: {err_text}"
        );
    }
}
