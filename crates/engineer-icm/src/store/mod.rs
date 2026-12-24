//! Filesystem persistence layer for ICM definitions, policies, actors, runs, artifacts,
//! managed tasks, and standalone execution runner state.

pub mod definitions;
pub mod fs;
mod node_context;
mod open_run;
mod run_tasks;
pub mod runs;

use std::path::{Path, PathBuf};

pub use definitions::{PolicySummary, WorkflowSummary};
pub use fs::{
    atomic_write, format_markdown_frontmatter, load_yaml, parse_markdown_frontmatter, save_yaml,
    RunFileLock,
};
pub use node_context::Workplace;
pub use open_run::OpenRun;
pub use run_tasks::{NewTask, TaskChanges};

/// Atomic YAML/Markdown store rooted at a global ICM library and a workspace `artifacts_dir/icm`.
#[derive(Debug, Clone)]
pub struct IcmStore {
    global_root: PathBuf,
    workspace_root: PathBuf,
}

impl IcmStore {
    /// Creates a store using `global_root` (e.g. `~/.engineer/icm`) and
    /// `workspace_artifacts_dir.join("icm")`.
    pub fn new(
        global_root: impl Into<PathBuf>,
        workspace_artifacts_dir: impl Into<PathBuf>,
    ) -> Self {
        Self {
            global_root: global_root.into(),
            workspace_root: workspace_artifacts_dir.into().join("icm"),
        }
    }

    /// Returns the global ICM root directory.
    pub fn global_root(&self) -> &Path {
        &self.global_root
    }

    /// Returns the workspace ICM root directory (`<artifacts_dir>/icm`).
    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::fs as std_fs;
    use std::sync::{Arc, Barrier};
    use std::thread;

    use chrono::{DateTime, Utc};
    use tempfile::TempDir;

    use crate::error::IcmError;
    use crate::model::{
        ActorDirectory, ActorProfile, AuthorityEnforcement, ContextPolicyDef, ContextSnapshot,
        DriftPolicy, EdgeDef, EdgeKind, EnforcementLevel, ExecutionProfile, GovernanceSpec,
        IcmWorkItem, ManagedTask, ManagedTaskMeta, ManagedTaskPriority, ManagedTaskStatus,
        NodeContextSpec, NodeDef, NodeKind, ParticipantSpec, PinnedPolicyRef, PolicyRef,
        PolicyScope, RunExecutionState, RunStatus, TaskExecRecord, TaskExecStatus, TrunkState,
        WorkflowDef, WorkflowRun,
    };

    fn ts(s: &str) -> DateTime<Utc> {
        s.parse().expect("valid timestamp")
    }

    fn make_store() -> (TempDir, IcmStore) {
        let dir = TempDir::new().expect("tempdir");
        let global_root = dir.path().join("global-icm");
        let ws_artifacts = dir.path().join("workspace-artifacts");
        let store = IcmStore::new(global_root, ws_artifacts);
        (dir, store)
    }

    fn sample_policy(scope: PolicyScope, id: &str, name: &str) -> ContextPolicyDef {
        ContextPolicyDef {
            id: id.into(),
            scope,
            name: name.into(),
            description: format!("Policy {name}"),
            version: 0,
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            hard_exclude: vec!["**/.env".into()],
            targets: Vec::new(),
            instruction_constraints: Vec::new(),
            updated_at: Some(ts("2026-12-19T00:00:00Z")),
        }
    }

    fn minimal_node(id: &str, kind: NodeKind, policy_refs: Vec<PolicyRef>) -> NodeDef {
        NodeDef {
            id: id.into(),
            name: id.into(),
            description: String::new(),
            instructions: String::new(),
            instruction_constraints: Vec::new(),
            kind,
            context: NodeContextSpec {
                policy_refs,
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::System,
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: Default::default(),
            inputs: Vec::new(),
            outputs: Vec::new(),
            governance: GovernanceSpec::default(),
            board_group: None,
            assignee: None,
            position_x: 0.0,
            position_y: 0.0,
        }
    }

    fn sample_workflow(scope: PolicyScope, id: &str, policy_refs: Vec<PolicyRef>) -> WorkflowDef {
        WorkflowDef {
            id: id.into(),
            scope,
            name: format!("Workflow {id}"),
            description: "Test workflow".into(),
            version: 0,
            nodes: vec![
                minimal_node("start", NodeKind::Start, Vec::new()),
                minimal_node("draft", NodeKind::Task, policy_refs),
                minimal_node("end", NodeKind::End, Vec::new()),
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
                    to: "end".into(),
                    kind: EdgeKind::Forward,
                    label: None,
                    priority: 0,
                    is_default: false,
                    condition: None,
                },
            ],
            updated_at: Some(ts("2026-12-19T00:00:00Z")),
        }
    }

    #[test]
    fn atomic_write_creates_parents_replaces_cleanly_and_leaves_no_temp_files() {
        let dir = TempDir::new().expect("tempdir");
        let target = dir.path().join("nested/dir/state.yaml");

        atomic_write(&target, b"first: 1\n").expect("first write");
        assert_eq!(std_fs::read_to_string(&target).expect("read"), "first: 1\n");

        atomic_write(&target, b"second: 2\n").expect("overwrite");
        assert_eq!(
            std_fs::read_to_string(&target).expect("read"),
            "second: 2\n"
        );

        let parent_entries: Vec<String> = std_fs::read_dir(target.parent().expect("parent"))
            .expect("read_dir")
            .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(parent_entries, vec!["state.yaml"]);
    }

    #[test]
    fn run_file_lock_enforces_mutual_exclusion_times_out_and_releases_on_drop() {
        let dir = TempDir::new().expect("tempdir");
        let run_dir = dir.path().join("run-1");

        let lock = RunFileLock::acquire(&run_dir, 200).expect("acquire lock");
        let lock_contents = std_fs::read_to_string(lock.path()).expect("read lockfile");
        assert!(lock_contents.contains(&format!("pid={}", std::process::id())));
        assert!(lock_contents.contains("acquired_at="));

        let err = RunFileLock::acquire(&run_dir, 40).expect_err("second acquire must fail");
        assert!(
            matches!(err, IcmError::LockBusy(_)),
            "unexpected err: {err:?}"
        );

        let lock_path = lock.path().to_path_buf();
        drop(lock);

        // Re-acquiring succeeds immediately after Drop.
        let lock2 = RunFileLock::acquire(&run_dir, 100).expect("re-acquire lock");
        assert_eq!(lock2.path(), lock_path);
    }

    #[test]
    fn run_file_lock_waiter_acquires_after_holder_drops() {
        let dir = TempDir::new().expect("tempdir");
        let run_dir = dir.path().join("run-contend");
        let lock = RunFileLock::acquire(&run_dir, 100).expect("initial lock");

        let barrier = Arc::new(Barrier::new(2));
        let waiter_barrier = Arc::clone(&barrier);
        let waiter_dir = run_dir.clone();

        let handle = thread::spawn(move || {
            waiter_barrier.wait();
            let acquired = RunFileLock::acquire(&waiter_dir, 500).expect("waiter acquires lock");
            assert!(acquired.path().exists());
        });

        barrier.wait();
        thread::sleep(std::time::Duration::from_millis(30));
        drop(lock);

        handle.join().expect("waiter thread finished");
        RunFileLock::acquire(&run_dir, 0).expect("free once the waiter is done");
    }

    #[test]
    fn run_file_lock_ignores_a_lockfile_nobody_holds() {
        let dir = TempDir::new().expect("tempdir");
        let run_dir = dir.path().join("run-crashed");
        std_fs::create_dir_all(&run_dir).expect("run dir");
        std_fs::write(
            run_dir.join(".run.lock"),
            "pid=1\nacquired_at=2026-12-19T00:00:00+00:00\npadding from a longer record\n",
        )
        .expect("leftover lockfile");

        let lock = RunFileLock::acquire(&run_dir, 0).expect("leftover file is not a lock");
        let contents = std_fs::read_to_string(lock.path()).expect("read lockfile");
        assert!(contents.contains(&format!("pid={}", std::process::id())));
        assert!(!contents.contains("padding"), "old record is replaced");
    }

    const LOCK_CHILD_ENV: &str = "ENGINEER_ICM_TEST_LOCK_DIR";

    /// Not a test by itself: the process `run_file_lock_is_released_when_holder_is_killed` kills.
    #[test]
    #[ignore = "helper process for run_file_lock_is_released_when_holder_is_killed"]
    fn run_file_lock_child_holds_until_killed() {
        let Ok(run_dir) = std::env::var(LOCK_CHILD_ENV) else {
            return;
        };
        let _lock = RunFileLock::acquire(std::path::Path::new(&run_dir), 0).expect("child lock");
        thread::sleep(std::time::Duration::from_secs(30));
    }

    #[test]
    fn run_file_lock_is_released_when_holder_is_killed() {
        let dir = TempDir::new().expect("tempdir");
        let run_dir = dir.path().join("run-killed");
        let mut child = std::process::Command::new(std::env::current_exe().expect("test binary"))
            .args(["run_file_lock_child_holds_until_killed", "--ignored"])
            .env(LOCK_CHILD_ENV, &run_dir)
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("spawn child");

        let child_pid = format!("pid={}\n", child.id());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !std_fs::read_to_string(run_dir.join(".run.lock"))
            .is_ok_and(|text| text.contains(&child_pid))
        {
            assert!(std::time::Instant::now() < deadline, "child never locked");
            thread::sleep(std::time::Duration::from_millis(10));
        }
        let while_held = RunFileLock::acquire(&run_dir, 20);
        child.kill().expect("kill child");
        child.wait().expect("reap child");

        assert!(
            matches!(while_held, Err(IcmError::LockBusy(_))),
            "another process holds the lock: {while_held:?}"
        );
        RunFileLock::acquire(&run_dir, 0).expect("lock died with its holder");
    }

    #[test]
    fn create_work_item_lets_exactly_one_concurrent_caller_win() {
        let dir = TempDir::new().expect("tempdir");
        let store = IcmStore::new(dir.path().join("global"), dir.path().join("workspace"));
        let barrier = Barrier::new(8);
        let winners: Vec<String> = thread::scope(|scope| {
            let callers: Vec<_> = (0..8)
                .map(|n| {
                    let (store, barrier) = (&store, &barrier);
                    scope.spawn(move || {
                        let item = IcmWorkItem {
                            id: "WI-1".into(),
                            title: format!("caller {n}"),
                            objective: String::new(),
                            work_type: "feature".into(),
                            tags: Vec::new(),
                            metadata: BTreeMap::new(),
                            active_run_id: None,
                            created_at: ts("2026-12-19T00:00:00Z"),
                            updated_at: ts("2026-12-19T00:00:00Z"),
                        };
                        barrier.wait();
                        store.create_work_item(&item).ok().map(|()| item.title)
                    })
                })
                .collect();
            callers
                .into_iter()
                .filter_map(|caller| caller.join().expect("caller thread"))
                .collect()
        });

        assert_eq!(winners.len(), 1);
        let saved = store.load_work_item("WI-1").expect("saved item");
        assert_eq!(saved.title, winners[0]);
    }

    #[test]
    fn definitions_draft_publish_and_policy_pinning_support_exact_latest_and_scopes() {
        let (_dir, store) = make_store();

        // Publish v1 and v2 of policy "shared" in Global scope, and v1 in Workspace scope.
        let mut g_pol = sample_policy(PolicyScope::Global, "shared", "Global Shared v1");
        store.save_policy_draft(&g_pol).expect("save global draft");
        let g_v1 = store
            .publish_policy(PolicyScope::Global, "shared")
            .expect("publish global v1");
        assert_eq!(g_v1.version, 1);

        g_pol.name = "Global Shared v2".into();
        store
            .save_policy_draft(&g_pol)
            .expect("save global draft v2");
        let g_v2 = store
            .publish_policy(PolicyScope::Global, "shared")
            .expect("publish global v2");
        assert_eq!(g_v2.version, 2);

        let w_pol = sample_policy(PolicyScope::Workspace, "shared", "Workspace Shared v1");
        store.save_policy_draft(&w_pol).expect("save ws draft");
        let w_v1 = store
            .publish_policy(PolicyScope::Workspace, "shared")
            .expect("publish ws v1");
        assert_eq!(w_v1.version, 1);

        assert_eq!(
            store
                .latest_policy_version(PolicyScope::Global, "shared")
                .expect("latest global"),
            Some(2)
        );
        assert_eq!(
            store
                .latest_policy_version(PolicyScope::Workspace, "shared")
                .expect("latest ws"),
            Some(1)
        );
        assert_eq!(
            store
                .load_policy_version(PolicyScope::Global, "shared", 1)
                .expect("load g v1")
                .name,
            "Global Shared v1"
        );
        assert_eq!(
            store
                .load_policy_version(PolicyScope::Global, "shared", 2)
                .expect("load g v2")
                .name,
            "Global Shared v2"
        );

        let policies = store.list_policies().expect("list policies");
        assert_eq!(policies.len(), 2);
        assert_eq!(policies[0].scope, PolicyScope::Global);
        assert_eq!(policies[0].versions, vec![1, 2]);
        assert_eq!(policies[1].scope, PolicyScope::Workspace);
        assert_eq!(policies[1].versions, vec![1]);

        // Workflow referencing exact Global v1, latest Global (None -> v2), and latest Workspace (None -> v1).
        let wf = sample_workflow(
            PolicyScope::Workspace,
            "my_flow",
            vec![
                PolicyRef {
                    scope: PolicyScope::Global,
                    id: "shared".into(),
                    version: Some(1),
                },
                PolicyRef {
                    scope: PolicyScope::Global,
                    id: "shared".into(),
                    version: None,
                },
                PolicyRef {
                    scope: PolicyScope::Workspace,
                    id: "shared".into(),
                    version: None,
                },
            ],
        );
        store.save_workflow_draft(&wf).expect("save wf draft");
        let published_wf = store
            .publish_workflow(PolicyScope::Workspace, "my_flow")
            .expect("publish wf v1");
        assert_eq!(published_wf.version, 1);
        assert_eq!(
            store
                .latest_workflow_version(PolicyScope::Workspace, "my_flow")
                .expect("latest wf"),
            Some(1)
        );
        assert_eq!(
            store
                .load_workflow_version(PolicyScope::Workspace, "my_flow", 1)
                .expect("load wf v1")
                .version,
            1
        );

        let pinned = store
            .resolve_pinned_policies(&published_wf)
            .expect("resolve pinned policies");
        assert_eq!(pinned.len(), 3);
        assert_eq!(
            pinned.get("global:shared@1"),
            Some(&PinnedPolicyRef {
                scope: PolicyScope::Global,
                id: "shared".into(),
                version: 1,
            })
        );
        assert_eq!(
            pinned.get("global:shared@2"),
            Some(&PinnedPolicyRef {
                scope: PolicyScope::Global,
                id: "shared".into(),
                version: 2,
            })
        );
        assert_eq!(
            pinned.get("workspace:shared@1"),
            Some(&PinnedPolicyRef {
                scope: PolicyScope::Workspace,
                id: "shared".into(),
                version: 1,
            })
        );

        // Missing explicit version must fail rather than falling back to latest.
        let bad_wf = sample_workflow(
            PolicyScope::Workspace,
            "missing_pol_wf",
            vec![PolicyRef {
                scope: PolicyScope::Global,
                id: "shared".into(),
                version: Some(99),
            }],
        );
        store.save_workflow_draft(&bad_wf).expect("save bad wf");
        assert!(matches!(
            store.publish_workflow(PolicyScope::Workspace, "missing_pol_wf"),
            Err(IcmError::ValidationFailed(_))
        ));
        assert!(matches!(
            store.resolve_pinned_policies(&bad_wf),
            Err(IcmError::NotFound(_))
        ));

        // Invalid workflow (no End node) fails publish_workflow.
        let mut invalid_wf = sample_workflow(PolicyScope::Workspace, "no_end", Vec::new());
        invalid_wf.nodes.retain(|n| n.kind != NodeKind::End);
        store
            .save_workflow_draft(&invalid_wf)
            .expect("save invalid wf");
        assert!(matches!(
            store.publish_workflow(PolicyScope::Workspace, "no_end"),
            Err(IcmError::ValidationFailed(_))
        ));

        let workflows = store.list_workflows().expect("list workflows");
        assert_eq!(workflows.len(), 3);
    }

    #[test]
    fn actors_work_items_runs_snapshots_results_decisions_tasks_and_exec_state_round_trip() {
        let (_dir, store) = make_store();

        // Actors default when missing, then round-trip.
        assert_eq!(
            store.load_actors().expect("default actors"),
            ActorDirectory::default()
        );
        let actors = ActorDirectory {
            enforcement: AuthorityEnforcement::AdvisoryLocal,
            actors: vec![ActorProfile {
                id: "alice".into(),
                name: "Alice".into(),
                roles: vec!["reviewer".into()],
                description: "Lead reviewer".into(),
            }],
        };
        store.save_actors(&actors).expect("save actors");
        assert_eq!(store.load_actors().expect("load actors"), actors);

        // Work item round-trip.
        let item = IcmWorkItem {
            id: "WI-001".into(),
            title: "Build ICM store".into(),
            objective: "Persist all ICM artifacts safely".into(),
            work_type: "feature".into(),
            tags: vec!["icm".into()],
            metadata: BTreeMap::new(),
            active_run_id: Some("run-1".into()),
            created_at: ts("2026-12-19T00:00:00Z"),
            updated_at: ts("2026-12-19T00:00:00Z"),
        };
        store.save_work_item(&item).expect("save work item");
        assert_eq!(
            store.load_work_item("WI-001").expect("load work item"),
            item
        );
        assert_eq!(
            store.list_work_items().expect("list work items"),
            vec![item]
        );

        // Run round-trip.
        let run = WorkflowRun {
            id: "run-1".into(),
            work_item_id: "WI-001".into(),
            workflow_id: "my_flow".into(),
            workflow_scope: PolicyScope::Workspace,
            workflow_version: 1,
            epoch: 1,
            status: RunStatus::Active,
            pinned_policies: BTreeMap::new(),
            executions: Vec::new(),
            edge_states: BTreeMap::new(),
            revisions: Vec::new(),
            reconciliation_items: Vec::new(),
            created_at: ts("2026-12-19T00:00:00Z"),
            updated_at: ts("2026-12-19T00:00:00Z"),
        };
        let _lock = store
            .acquire_run_lock("WI-001", "run-1", 100)
            .expect("acquire run lock");
        store.save_run(&run).expect("save run");
        assert_eq!(store.load_run("WI-001", "run-1").expect("load run"), run);
        assert_eq!(store.list_runs("WI-001").expect("list runs"), vec![run]);

        // Context snapshot & node result round-trip.
        let snapshot = ContextSnapshot {
            node_id: "draft".into(),
            attempt: 1,
            epoch: 1,
            fresh_session: true,
            session_isolation: EnforcementLevel::Enforced,
            drift_policy: DriftPolicy::WarnAndContinue,
            artifact_write_enforcement: EnforcementLevel::Enforced,
            reference_allowlist_enforcement: EnforcementLevel::Enforced,
            fs_isolation_enforcement: EnforcementLevel::Advisory,
            policy_keys: vec!["workspace:shared@1".into()],
            mounted_files: Vec::new(),
            reference_files: Vec::new(),
            excluded_paths: Vec::new(),
            hard_excluded_paths: vec!["**/.env".into()],
            targets: Vec::new(),
            instruction_constraints: Vec::new(),
            inputs: Vec::new(),
            resolved_at: ts("2026-12-19T00:00:00Z"),
        };
        store
            .save_context_snapshot("WI-001", "run-1", "draft", 1, &snapshot)
            .expect("save snapshot");
        assert_eq!(
            store
                .load_context_snapshot("WI-001", "run-1", "draft", 1)
                .expect("load snapshot"),
            snapshot
        );

        let result = crate::model::NodeResult {
            outcome: "ok".into(),
            data: BTreeMap::new(),
            artifact_digests: BTreeMap::new(),
            candidate_digest: "sha256:abc".into(),
            actor_id: Some("alice".into()),
            actor_role: Some("reviewer".into()),
            summary: "Looks good".into(),
            completed_at: ts("2026-12-19T00:10:00Z"),
        };
        store
            .save_node_result("WI-001", "run-1", "draft", 1, &result)
            .expect("save result");
        assert_eq!(
            store
                .load_node_result("WI-001", "run-1", "draft", 1)
                .expect("load result"),
            result
        );

        // Artifacts write/read/list round-trip.
        store
            .write_artifact("WI-001", "run-1", "draft", 1, "spec.md", b"# Spec\n")
            .expect("write spec");
        store
            .write_artifact("WI-001", "run-1", "draft", 1, "notes/a.txt", b"alpha")
            .expect("write note");
        assert_eq!(
            store
                .read_artifact("WI-001", "run-1", "draft", 1, "spec.md")
                .expect("read spec"),
            b"# Spec\n"
        );
        assert_eq!(
            store
                .list_artifacts("WI-001", "run-1", "draft", 1)
                .expect("list artifacts"),
            vec!["notes/a.txt", "spec.md"]
        );

        // Decisions append/read round-trip.
        assert_eq!(
            store
                .read_decisions("WI-001", "run-1", "draft", 1)
                .expect("empty decisions"),
            ""
        );
        store
            .append_decision("WI-001", "run-1", "draft", 1, "## Q1\nUse YAML.")
            .expect("append decision 1");
        store
            .append_decision("WI-001", "run-1", "draft", 1, "## Q2\nAtomic rename.")
            .expect("append decision 2");
        let decisions = store
            .read_decisions("WI-001", "run-1", "draft", 1)
            .expect("read decisions");
        assert!(decisions.contains("## Q1\nUse YAML."));
        assert!(decisions.contains("\n\n## Q2\nAtomic rename.\n"));

        // Managed tasks Markdown frontmatter round-trip (including horizontal rule in body).
        let task_low = ManagedTask {
            meta: ManagedTaskMeta {
                id: "T-002".into(),
                title: "Low priority".into(),
                status: ManagedTaskStatus::Open,
                priority: ManagedTaskPriority::Low,
                severity: crate::model::ManagedTaskSeverity::Minor,
                order: None,
                auto_work: true,
                agent_config: crate::model::ManagedTaskAgentConfig::default(),
                origin_node_id: "draft".into(),
                origin_attempt: 1,
                origin_epoch: 1,
                executor_node_id: None,
                task_group: Some("backend".into()),
                target_repo: None,
                target_paths: vec!["src/lib.rs".into()],
                depends_on: Vec::new(),
                retained_in_epoch: None,
                scope_exceptions: Vec::new(),
                created_at: ts("2026-12-19T00:00:00Z"),
                updated_at: ts("2026-12-19T00:00:00Z"),
            },
            body: "Details\n\n---\n\nFooter\n".into(),
        };
        let task_high = ManagedTask {
            meta: ManagedTaskMeta {
                id: "T-001".into(),
                title: "High priority".into(),
                priority: ManagedTaskPriority::High,
                ..task_low.meta.clone()
            },
            body: "Urgent task".into(),
        };
        store
            .save_managed_task("WI-001", "run-1", &task_low)
            .expect("save low task");
        store
            .save_managed_task("WI-001", "run-1", &task_high)
            .expect("save high task");
        assert_eq!(
            store
                .load_managed_task("WI-001", "run-1", "T-002")
                .expect("load low task"),
            task_low
        );
        let listed_tasks = store
            .list_managed_tasks("WI-001", "run-1")
            .expect("list tasks");
        assert_eq!(listed_tasks, vec![task_high, task_low]);

        // Execution state round-trip (defaults when absent).
        assert_eq!(
            store
                .load_execution_state("WI-001", "run-1")
                .expect("default exec state"),
            RunExecutionState::default()
        );
        let mut trunks = BTreeMap::new();
        trunks.insert(
            "core".into(),
            TrunkState {
                repo: "core".into(),
                base_branch: "main".into(),
                trunk_branch: "icm/trunk/run-1".into(),
                merged_tasks: vec!["T-001".into()],
                integrated: false,
                handoff_pr_url: None,
                verification: None,
            },
        );
        let mut tasks_exec = BTreeMap::new();
        tasks_exec.insert(
            "T-001".into(),
            TaskExecRecord {
                task_id: "T-001".into(),
                status: TaskExecStatus::Running,
                task_exec_attempt: 1,
                executor_attempt: 1,
                executor_node_id: Some("backend_dev".into()),
                repo: Some("core".into()),
                branch: Some("icm/task/T-001".into()),
                worktree_path: None,
                dirty_worktree: false,
                existing_commits: Vec::new(),
                scope_violations: Vec::new(),
                diff_stats: None,
                last_error: None,
                updated_at: Some(ts("2026-12-19T00:05:00Z")),
            },
        );
        let exec_state = RunExecutionState {
            active: true,
            trunks,
            tasks: tasks_exec,
        };
        store
            .save_execution_state("WI-001", "run-1", &exec_state)
            .expect("save exec state");
        assert_eq!(
            store
                .load_execution_state("WI-001", "run-1")
                .expect("load exec state"),
            exec_state
        );
    }

    #[test]
    fn write_artifact_rejects_path_traversal_and_invalid_identifiers() {
        let (_dir, store) = make_store();

        for bad in [
            "../escape.md",
            "sub/../../escape.md",
            "/etc/passwd",
            "a\\b.md",
            "",
        ] {
            assert!(
                matches!(
                    store.write_artifact("WI-001", "run-1", "draft", 1, bad, b"nope"),
                    Err(IcmError::InvalidPath(_))
                ),
                "expected InvalidPath for {bad:?}"
            );
        }

        assert!(matches!(
            store.write_artifact("../bad", "run-1", "draft", 1, "ok.md", b"nope"),
            Err(IcmError::InvalidId(_))
        ));
        assert!(matches!(
            store.write_artifact("WI-001", "run-1", "draft", 0, "ok.md", b"nope"),
            Err(IcmError::InvalidId(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn write_and_read_artifact_reject_symlink_escape() {
        use std::os::unix::fs::symlink;

        let (dir, store) = make_store();
        let outside = dir.path().join("outside");
        std_fs::create_dir_all(&outside).expect("create outside");
        let secret = outside.join("secret.md");
        std_fs::write(&secret, b"secret").expect("write secret");

        let attempt_dir = store
            .attempt_dir("WI-001", "run-1", "draft", 1)
            .expect("attempt dir");
        let artifacts_dir = attempt_dir.join("artifacts");
        std_fs::create_dir_all(&artifacts_dir).expect("create artifacts dir");

        // File symlink escape.
        symlink(&secret, artifacts_dir.join("escape_file.md")).expect("file symlink");
        assert!(matches!(
            store.write_artifact("WI-001", "run-1", "draft", 1, "escape_file.md", b"pwned"),
            Err(IcmError::ScopeViolation(_))
        ));
        assert!(matches!(
            store.read_artifact("WI-001", "run-1", "draft", 1, "escape_file.md"),
            Err(IcmError::ScopeViolation(_))
        ));

        // Directory symlink escape for a non-existent child file.
        symlink(&outside, artifacts_dir.join("escape_dir")).expect("dir symlink");
        assert!(matches!(
            store.write_artifact("WI-001", "run-1", "draft", 1, "escape_dir/new.md", b"pwned"),
            Err(IcmError::ScopeViolation(_))
        ));

        // Secret file outside the store must remain untouched.
        assert_eq!(std_fs::read(&secret).expect("read secret"), b"secret");
        assert!(!outside.join("new.md").exists());

        // Symlinked artifacts/ directory itself escaping run_dir.
        let attempt2 = store
            .attempt_dir("WI-001", "run-1", "draft", 2)
            .expect("attempt 2 dir");
        std_fs::create_dir_all(&attempt2).expect("create attempt 2");
        symlink(&outside, attempt2.join("artifacts")).expect("artifacts symlink");
        assert!(matches!(
            store.write_artifact("WI-001", "run-1", "draft", 2, "evil.md", b"pwned"),
            Err(IcmError::ScopeViolation(_))
        ));
        assert!(!outside.join("evil.md").exists());
    }

    #[test]
    fn frontmatter_parser_rejects_malformed_input() {
        assert!(matches!(
            parse_markdown_frontmatter::<ManagedTaskMeta>("no frontmatter here"),
            Err(IcmError::ValidationFailed(_))
        ));
        assert!(matches!(
            parse_markdown_frontmatter::<ManagedTaskMeta>("---\nid: T-1\n"),
            Err(IcmError::ValidationFailed(_))
        ));
    }
}
