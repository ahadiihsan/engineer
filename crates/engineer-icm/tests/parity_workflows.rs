//! Behavioral acceptance suite for ICM starter templates (`builtin_parity`,
//! `product_prd`, `fullstack_parallel`) exercising real `IcmStore`, context
//! snapshots, artifact lineage, governance digest invalidation, explicit joins,
//! triage bypasses, and post-rewind side-effect reconciliation.

use std::collections::BTreeMap;
use std::path::PathBuf;

use chrono::{DateTime, Utc};
use serde_json::json;
use tempfile::TempDir;

use engineer_icm::context::{
    resolve_context_snapshot, sha256_digest, validate_task_target_subset, ResolveContextInput,
};
use engineer_icm::engine::evaluator::{evaluate_condition, EvalContext};
use engineer_icm::engine::runtime::{
    approve_node, complete_node, compute_candidate_digest, fail_node, request_human_input,
    request_revision, resolve_reconciliation, retry_node, start_node, start_run,
    submit_human_input, CompleteNodeInput,
};
use engineer_icm::model::{
    ApprovalDecision, ApprovalRecord, AuthorityEnforcement, ContextPolicyDef, EnforcementLevel,
    GovernanceState, IcmWorkItem, InputResolutionStatus, ManagedTask, ManagedTaskMeta,
    ManagedTaskPriority, ManagedTaskStatus, NodeExecStatus, NodeKind, PolicyScope,
    RunExecutionState, RunStatus, TargetAccessMode, TrunkState, WorkflowDef, WorkflowRun,
};
use engineer_icm::templates::{get_template, list_template_ids, WorkflowTemplateBundle};
use engineer_icm::{has_errors, validate_workflow_with_policies, IcmError, IcmStore};

fn ts(offset_secs: i64) -> DateTime<Utc> {
    let base: DateTime<Utc> = "2026-12-19T12:00:00Z".parse().expect("valid timestamp");
    base + chrono::Duration::seconds(offset_secs)
}

struct TestEnv {
    _dir: TempDir,
    store: IcmStore,
    artifacts_dir: PathBuf,
}

impl TestEnv {
    fn new() -> Self {
        let dir = TempDir::new().expect("tempdir");
        let global_root = dir.path().join("global-icm");
        let artifacts_dir = dir.path().join("workspace-artifacts");
        std::fs::create_dir_all(&artifacts_dir).expect("create artifacts dir");
        let store = IcmStore::new(global_root, &artifacts_dir);
        Self {
            _dir: dir,
            store,
            artifacts_dir,
        }
    }

    fn publish_bundle(&self, template_id: &str) -> (WorkflowDef, Vec<ContextPolicyDef>) {
        let bundle: WorkflowTemplateBundle =
            get_template(template_id).expect("template must exist");
        let mut published_policies = Vec::new();
        for pol in &bundle.policies {
            self.store
                .save_policy_draft(pol)
                .expect("save policy draft");
            let published = self
                .store
                .publish_policy(pol.scope, &pol.id)
                .expect("publish policy");
            published_policies.push(published);
        }
        self.store
            .save_workflow_draft(&bundle.workflow)
            .expect("save workflow draft");
        let published_wf = self
            .store
            .publish_workflow(bundle.workflow.scope, &bundle.workflow.id)
            .expect("publish workflow");
        (published_wf, published_policies)
    }

    fn create_work_item(&self, id: &str, work_type: &str) -> IcmWorkItem {
        let item = IcmWorkItem {
            id: id.to_owned(),
            title: format!("Work item {id}"),
            objective: format!("Exercise {work_type} workflow"),
            work_type: work_type.to_owned(),
            tags: vec!["icm".to_owned()],
            metadata: BTreeMap::new(),
            active_run_id: None,
            created_at: ts(0),
            updated_at: ts(0),
        };
        self.store.save_work_item(&item).expect("save work item");
        item
    }

    fn start_workflow_run(
        &self,
        run_id: &str,
        item: &mut IcmWorkItem,
        wf: &WorkflowDef,
    ) -> WorkflowRun {
        let pinned = self
            .store
            .resolve_pinned_policies(wf)
            .expect("resolve pinned policies");
        let run = start_run(run_id.to_owned(), item, wf, pinned, ts(1)).expect("start run");
        item.active_run_id = Some(run_id.to_owned());
        self.store.save_work_item(item).expect("update work item");
        let _lock = self
            .store
            .acquire_run_lock(&item.id, run_id, 500)
            .expect("acquire run lock");
        self.store.save_run(&run).expect("save run");
        run
    }

    fn start_node_with_snapshot(
        &self,
        run: &mut WorkflowRun,
        wf: &WorkflowDef,
        node_id: &str,
        expected_attempt: u32,
        now: DateTime<Utc>,
    ) -> engineer_icm::model::ContextSnapshot {
        let node = wf.node(node_id).expect("node exists");
        let policies: Vec<ContextPolicyDef> = node
            .context
            .policy_refs
            .iter()
            .map(|pref| {
                self.store
                    .resolve_policy_ref(pref)
                    .expect("resolve policy ref")
            })
            .collect();
        let work_item_dir = self
            .store
            .work_item_dir(&run.work_item_id)
            .expect("work item dir");
        let run_dir = self
            .store
            .run_dir(&run.work_item_id, &run.id)
            .expect("run dir");
        let repo_roots = BTreeMap::new();
        let snapshot = resolve_context_snapshot(ResolveContextInput {
            node,
            attempt: expected_attempt,
            epoch: run.epoch,
            run,
            policies: &policies,
            artifacts_dir: &self.artifacts_dir,
            work_item_dir: &work_item_dir,
            run_dir: &run_dir,
            repo_roots: &repo_roots,
            session_isolation: EnforcementLevel::Enforced,
            now,
        })
        .expect("resolve context snapshot");
        self.store
            .save_context_snapshot(
                &run.work_item_id,
                &run.id,
                node_id,
                expected_attempt,
                &snapshot,
            )
            .expect("save context snapshot");
        start_node(run, wf, node_id, expected_attempt, &snapshot.inputs, now).expect("start node");
        self.store.save_run(run).expect("save run");
        snapshot
    }

    fn write_artifact(
        &self,
        run: &WorkflowRun,
        node_id: &str,
        attempt: u32,
        rel_path: &str,
        content: &str,
    ) {
        self.store
            .write_artifact(
                &run.work_item_id,
                &run.id,
                node_id,
                attempt,
                rel_path,
                content.as_bytes(),
            )
            .expect("write artifact");
    }

    fn artifact_digests(
        &self,
        run: &WorkflowRun,
        node_id: &str,
        attempt: u32,
    ) -> BTreeMap<String, String> {
        let paths = self
            .store
            .list_artifacts(&run.work_item_id, &run.id, node_id, attempt)
            .expect("list artifacts");
        let mut map = BTreeMap::new();
        for rel in paths {
            let bytes = self
                .store
                .read_artifact(&run.work_item_id, &run.id, node_id, attempt, &rel)
                .expect("read artifact");
            map.insert(rel, sha256_digest(&bytes));
        }
        map
    }

    fn complete_node_from_disk(
        &self,
        run: &mut WorkflowRun,
        wf: &WorkflowDef,
        work_item: &IcmWorkItem,
        tasks: &[ManagedTask],
        step: CompleteStep<'_>,
    ) -> engineer_icm::Result<Vec<String>> {
        let digests = self.artifact_digests(run, step.node_id, step.attempt);
        let res = complete_node(
            run,
            wf,
            work_item,
            tasks,
            step.node_id,
            step.attempt,
            CompleteNodeInput {
                outcome: step.outcome.to_owned(),
                data: step.data,
                actor_id: Some("tester".to_owned()),
                actor_role: Some("tech_lead".to_owned()),
                summary: format!("completed {} attempt {}", step.node_id, step.attempt),
            },
            &digests,
            step.now,
        )?;
        if let Some(exec) = run.latest_execution(step.node_id) {
            if let Some(node_res) = &exec.result {
                self.store
                    .save_node_result(
                        &run.work_item_id,
                        &run.id,
                        step.node_id,
                        step.attempt,
                        node_res,
                    )
                    .expect("save node result");
            }
        }
        self.store.save_run(run).expect("save run");
        Ok(res)
    }

    fn approve_node_from_disk(
        &self,
        run: &mut WorkflowRun,
        wf: &WorkflowDef,
        work_item: &IcmWorkItem,
        tasks: &[ManagedTask],
        step: ApproveStep<'_>,
    ) -> engineer_icm::Result<Vec<String>> {
        let current_digests = self.artifact_digests(run, step.node_id, step.attempt);
        let record = ApprovalRecord {
            attempt: step.attempt,
            candidate_digest: step.expected_digest.to_owned(),
            authority_enforcement: AuthorityEnforcement::AdvisoryLocal,
            actor_id: "alice".to_owned(),
            actor_role: "tech_lead".to_owned(),
            decision: step.decision,
            comment: "reviewed".to_owned(),
            decided_at: step.now,
        };
        let known: std::collections::BTreeSet<String> = run
            .executions
            .iter()
            .filter(|e| e.status == NodeExecStatus::Completed)
            .filter_map(|e| {
                e.result.as_ref().map(|r| {
                    r.artifact_digests
                        .keys()
                        .map(|p| format!("{}/{}", e.node_id, p))
                        .collect::<Vec<_>>()
                })
            })
            .flatten()
            .chain(
                current_digests
                    .keys()
                    .map(|p| format!("{}/{p}", step.node_id)),
            )
            .collect();
        let artifact_exists = |key: &str| known.contains(key);
        let newly_ready = approve_node(
            run,
            wf,
            work_item,
            tasks,
            step.node_id,
            step.attempt,
            step.expected_digest,
            &current_digests,
            record,
            &artifact_exists,
            step.now,
        )?;
        self.store.save_run(run).expect("save run");
        Ok(newly_ready)
    }

    fn make_task(&self, run: &WorkflowRun, spec: NewTaskSpec<'_>) -> ManagedTask {
        let task = ManagedTask {
            meta: ManagedTaskMeta {
                id: spec.id.to_owned(),
                title: format!("Task {}", spec.id),
                status: spec.status,
                priority: ManagedTaskPriority::High,
                severity: engineer_icm::model::ManagedTaskSeverity::Minor,
                order: None,
                auto_work: true,
                agent_config: engineer_icm::model::ManagedTaskAgentConfig::default(),
                origin_node_id: spec.origin_node_id.to_owned(),
                origin_attempt: spec.origin_attempt,
                origin_epoch: run.epoch,
                executor_node_id: spec.executor_node_id.map(str::to_owned),
                task_group: spec.task_group.map(str::to_owned),
                target_repo: Some("core".to_owned()),
                target_paths: spec.target_paths.into_iter().map(str::to_owned).collect(),
                depends_on: Vec::new(),
                retained_in_epoch: None,
                scope_exceptions: Vec::new(),
                created_at: ts(10),
                updated_at: ts(10),
            },
            body: format!("Implement {}", spec.id),
        };
        self.store
            .save_managed_task(&run.work_item_id, &run.id, &task)
            .expect("save task");
        task
    }
}

struct CompleteStep<'a> {
    node_id: &'a str,
    attempt: u32,
    outcome: &'a str,
    data: BTreeMap<String, serde_json::Value>,
    now: DateTime<Utc>,
}

struct ApproveStep<'a> {
    node_id: &'a str,
    attempt: u32,
    expected_digest: &'a str,
    decision: ApprovalDecision,
    now: DateTime<Utc>,
}

struct NewTaskSpec<'a> {
    id: &'a str,
    origin_node_id: &'a str,
    origin_attempt: u32,
    executor_node_id: Option<&'a str>,
    task_group: Option<&'a str>,
    target_paths: Vec<&'a str>,
    status: ManagedTaskStatus,
}

fn latest_status(run: &WorkflowRun, node_id: &str) -> NodeExecStatus {
    run.latest_execution(node_id)
        .expect("node execution exists")
        .status
}

fn latest_attempt(run: &WorkflowRun, node_id: &str) -> u32 {
    run.latest_execution(node_id)
        .expect("node execution exists")
        .attempt
}

fn latest_digest(run: &WorkflowRun, node_id: &str) -> String {
    run.latest_execution(node_id)
        .and_then(|e| e.result.as_ref())
        .expect("node result exists")
        .candidate_digest
        .clone()
}

// ============================================================================
// 1. Starter templates validate with 0 errors / 0 warnings and publish cleanly
// ============================================================================

#[test]
fn all_starter_templates_validate_and_publish_cleanly() {
    let ids = list_template_ids();
    assert_eq!(
        ids,
        &["builtin_parity", "product_prd", "fullstack_parallel"]
    );
    assert!(get_template("does_not_exist").is_none());

    let env = TestEnv::new();

    for &id in ids {
        let bundle = get_template(id).expect("template exists");
        assert_eq!(bundle.workflow.id, id);

        let issues = validate_workflow_with_policies(&bundle.workflow, |pref| {
            bundle
                .policies
                .iter()
                .find(|p| p.scope == pref.scope && p.id == pref.id)
                .cloned()
        });
        assert!(
            !has_errors(&issues),
            "template '{id}' has validation errors: {issues:?}"
        );
        assert!(
            issues.is_empty(),
            "template '{id}' expected 0 warnings/errors, got: {issues:?}"
        );

        let (published_wf, published_policies) = env.publish_bundle(id);
        assert_eq!(published_wf.version, 1);
        assert!(published_policies.iter().all(|p| p.version == 1));
        assert_eq!(published_wf.scope, PolicyScope::Global);

        let pinned = env
            .store
            .resolve_pinned_policies(&published_wf)
            .expect("pinned policies resolve");
        assert_eq!(pinned.len(), published_policies.len());
    }

    // Verify explicit convergence: no non-Join node in builtin_parity has >1 incoming forward edge.
    let parity = get_template("builtin_parity").expect("builtin_parity");
    for node in &parity.workflow.nodes {
        if !matches!(node.kind, NodeKind::Join { .. }) {
            let incoming = parity.workflow.incoming_forward_edges(&node.id).len();
            assert!(
                incoming <= 1,
                "non-Join node '{}' has implicit convergence ({incoming} incoming edges)",
                node.id
            );
        }
    }

    // Verify product_prd has zero repository targets and zero managed tasks.
    let prd = get_template("product_prd").expect("product_prd");
    assert!(prd.policies.iter().all(|p| p.targets.is_empty()));
    for node in &prd.workflow.nodes {
        assert!(
            !node.requires_repo,
            "product_prd node '{}' must not require repo",
            node.id
        );
        assert!(
            node.targets.is_empty(),
            "product_prd node '{}' must have no targets",
            node.id
        );
        assert!(
            node.task_policy.managed_tasks.is_none(),
            "product_prd node '{}' must have no managed tasks",
            node.id
        );
    }

    // Verify fullstack_parallel has disjoint backend/frontend task groups.
    let fs_tpl = get_template("fullstack_parallel").expect("fullstack_parallel");
    let be_group = fs_tpl
        .workflow
        .node("backend_dev")
        .and_then(|n| n.task_policy.managed_tasks.as_ref())
        .and_then(|m| m.task_group.as_deref());
    let fe_group = fs_tpl
        .workflow
        .node("frontend_dev")
        .and_then(|n| n.task_policy.managed_tasks.as_ref())
        .and_then(|m| m.task_group.as_deref());
    assert_eq!(be_group, Some("backend"));
    assert_eq!(fe_group, Some("frontend"));
}

// ============================================================================
// 2. builtin_parity feature happy path + design -> spec rewind reconciliation
// ============================================================================

#[test]
fn builtin_parity_feature_happy_path_and_design_to_spec_rewind() {
    let env = TestEnv::new();
    let (wf, _) = env.publish_bundle("builtin_parity");
    let mut item = env.create_work_item("WI-FEAT-1", "feature");
    let mut run = env.start_workflow_run("run-1", &mut item, &wf);

    // Feature bypasses triage and enters brief directly.
    assert_eq!(run.epoch, 1);
    assert_eq!(latest_status(&run, "triage"), NodeExecStatus::Skipped);
    assert_eq!(latest_status(&run, "brief"), NodeExecStatus::Ready);

    // Brief (approval required; also confirms approval preserves NodeResult).
    env.start_node_with_snapshot(&mut run, &wf, "brief", 1, ts(10));
    env.write_artifact(&run, "brief", 1, "brief.md", "# Brief\nBuild ICM.");
    let mut brief_data = BTreeMap::new();
    brief_data.insert("priority".to_owned(), json!("p0"));
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "brief",
            attempt: 1,
            outcome: "brief_ready",
            data: brief_data,
            now: ts(11),
        },
    )
    .expect("complete brief");
    assert_eq!(
        latest_status(&run, "brief"),
        NodeExecStatus::AwaitingApproval
    );
    let brief_digest = latest_digest(&run, "brief");
    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        ApproveStep {
            node_id: "brief",
            attempt: 1,
            expected_digest: &brief_digest,
            decision: ApprovalDecision::Approved,
            now: ts(12),
        },
    )
    .expect("approve brief");
    let brief_res = run
        .latest_execution("brief")
        .unwrap()
        .result
        .as_ref()
        .unwrap();
    assert_eq!(brief_res.outcome, "brief_ready");
    assert_eq!(brief_res.data.get("priority"), Some(&json!("p0")));
    assert_eq!(
        run.latest_execution("brief").unwrap().governance_state,
        GovernanceState::Approved
    );

    // Spec (attempt 1).
    env.start_node_with_snapshot(&mut run, &wf, "spec", 1, ts(20));
    env.write_artifact(&run, "spec", 1, "spec.md", "# Spec v1\nInitial spec.");
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "spec",
            attempt: 1,
            outcome: "spec_ready",
            data: BTreeMap::new(),
            now: ts(21),
        },
    )
    .expect("complete spec v1");
    let spec1_digest = latest_digest(&run, "spec");
    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        ApproveStep {
            node_id: "spec",
            attempt: 1,
            expected_digest: &spec1_digest,
            decision: ApprovalDecision::Approved,
            now: ts(22),
        },
    )
    .expect("approve spec v1");

    // Design (attempt 1).
    env.start_node_with_snapshot(&mut run, &wf, "design", 1, ts(30));
    env.write_artifact(
        &run,
        "design",
        1,
        "design.md",
        "# Design v1\nInitial design.",
    );
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "design",
            attempt: 1,
            outcome: "design_ready",
            data: BTreeMap::new(),
            now: ts(31),
        },
    )
    .expect("complete design v1");
    let design1_digest = latest_digest(&run, "design");
    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        ApproveStep {
            node_id: "design",
            attempt: 1,
            expected_digest: &design1_digest,
            decision: ApprovalDecision::Approved,
            now: ts(32),
        },
    )
    .expect("approve design v1");

    // Tickets (attempt 1) creates managed task T-001.
    env.start_node_with_snapshot(&mut run, &wf, "tickets", 1, ts(40));
    let mut t1 = env.make_task(
        &run,
        NewTaskSpec {
            id: "T-001",
            origin_node_id: "tickets",
            origin_attempt: 1,
            executor_node_id: Some("dev"),
            task_group: None,
            target_paths: vec!["crates/lib.rs"],
            status: ManagedTaskStatus::Open,
        },
    );
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[t1.clone()],
        CompleteStep {
            node_id: "tickets",
            attempt: 1,
            outcome: "planned",
            data: BTreeMap::new(),
            now: ts(41),
        },
    )
    .expect("complete tickets v1");

    // Dev (attempt 1) finishes T-001 and merges it into trunk 'core'.
    env.start_node_with_snapshot(&mut run, &wf, "dev", 1, ts(50));
    t1.meta.status = ManagedTaskStatus::Done;
    env.store
        .save_managed_task(&run.work_item_id, &run.id, &t1)
        .expect("save t1 done");
    let mut trunks = BTreeMap::new();
    trunks.insert(
        "core".to_owned(),
        TrunkState {
            repo: "core".to_owned(),
            base_branch: "main".to_owned(),
            trunk_branch: "icm/trunk/run-1".to_owned(),
            merged_tasks: vec!["T-001".to_owned()],
            integrated: false,
            handoff_pr_url: None,
            verification: None,
        },
    );
    let exec_state = RunExecutionState {
        active: true,
        trunks,
        tasks: BTreeMap::new(),
    };
    env.store
        .save_execution_state(&run.work_item_id, &run.id, &exec_state)
        .expect("save exec state");
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[t1.clone()],
        CompleteStep {
            node_id: "dev",
            attempt: 1,
            outcome: "dev_done",
            data: BTreeMap::new(),
            now: ts(51),
        },
    )
    .expect("complete dev v1");
    assert_eq!(latest_status(&run, "verification"), NodeExecStatus::Ready);

    // Rewind from design -> spec (authorized revision edge).
    let mut tasks = vec![t1];
    let new_spec_attempt = request_revision(
        &mut run,
        &wf,
        &mut tasks,
        &exec_state,
        "design",
        1,
        "spec",
        "Missing edge case for rewind".to_owned(),
        "alice".to_owned(),
        ts(60),
    )
    .expect("request revision design -> spec");
    env.store.save_run(&run).expect("save run after rewind");
    env.store
        .save_managed_task(&run.work_item_id, &run.id, &tasks[0])
        .expect("save reconciled task");

    assert_eq!(run.epoch, 2);
    assert_eq!(new_spec_attempt, 2);
    // Unaffected ancestor brief remains Completed + Approved.
    assert_eq!(latest_status(&run, "brief"), NodeExecStatus::Completed);
    assert_eq!(
        run.latest_execution("brief").unwrap().governance_state,
        GovernanceState::Approved
    );
    // Superseded downstream nodes.
    for sup_id in [
        "design",
        "tickets_join",
        "tickets",
        "dev_join",
        "dev",
        "verification",
    ] {
        assert_eq!(
            latest_status(&run, sup_id),
            NodeExecStatus::Superseded,
            "expected '{sup_id}' to be Superseded after rewind"
        );
    }
    // Stale attempt 1 on spec must be rejected.
    let stale_err =
        start_node(&mut run, &wf, "spec", 1, &[], ts(61)).expect_err("stale attempt rejected");
    assert!(
        matches!(stale_err, IcmError::StaleAttempt { ref node_id, expected: 1, current: 2 } if node_id == "spec"),
        "unexpected error: {stale_err:?}"
    );
    // T-001 must be ReconciliationRequired.
    assert_eq!(
        tasks[0].meta.status,
        ManagedTaskStatus::ReconciliationRequired
    );
    // Merged trunk commit recorded as unresolved ReconciliationItem.
    assert_eq!(run.reconciliation_items.len(), 1);
    assert!(!run.reconciliation_items[0].resolved);
    let rec_id = run.reconciliation_items[0].id.clone();

    // Epoch 2 forward completion: spec -> design -> tickets -> dev -> verification -> delivery -> end.
    env.start_node_with_snapshot(&mut run, &wf, "spec", 2, ts(70));
    env.write_artifact(
        &run,
        "spec",
        2,
        "spec.md",
        "# Spec v2\nIncludes rewind rules.",
    );
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &tasks,
        CompleteStep {
            node_id: "spec",
            attempt: 2,
            outcome: "spec_ready",
            data: BTreeMap::new(),
            now: ts(71),
        },
    )
    .expect("complete spec v2");
    let spec2_digest = latest_digest(&run, "spec");
    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &tasks,
        ApproveStep {
            node_id: "spec",
            attempt: 2,
            expected_digest: &spec2_digest,
            decision: ApprovalDecision::Approved,
            now: ts(72),
        },
    )
    .expect("approve spec v2");

    assert_eq!(latest_attempt(&run, "design"), 2);
    env.start_node_with_snapshot(&mut run, &wf, "design", 2, ts(80));
    env.write_artifact(&run, "design", 2, "design.md", "# Design v2\nUpdated.");
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &tasks,
        CompleteStep {
            node_id: "design",
            attempt: 2,
            outcome: "design_ready",
            data: BTreeMap::new(),
            now: ts(81),
        },
    )
    .expect("complete design v2");
    let design2_digest = latest_digest(&run, "design");
    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &tasks,
        ApproveStep {
            node_id: "design",
            attempt: 2,
            expected_digest: &design2_digest,
            decision: ApprovalDecision::Approved,
            now: ts(82),
        },
    )
    .expect("approve design v2");

    assert_eq!(latest_attempt(&run, "tickets"), 2);
    env.start_node_with_snapshot(&mut run, &wf, "tickets", 2, ts(90));
    let t2 = env.make_task(
        &run,
        NewTaskSpec {
            id: "T-002",
            origin_node_id: "tickets",
            origin_attempt: 2,
            executor_node_id: Some("dev"),
            task_group: None,
            target_paths: vec!["crates/rewind.rs"],
            status: ManagedTaskStatus::Open,
        },
    );
    tasks.push(t2);
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &tasks,
        CompleteStep {
            node_id: "tickets",
            attempt: 2,
            outcome: "planned",
            data: BTreeMap::new(),
            now: ts(91),
        },
    )
    .expect("complete tickets v2");

    assert_eq!(latest_attempt(&run, "dev"), 2);
    env.start_node_with_snapshot(&mut run, &wf, "dev", 2, ts(100));
    tasks[0].meta.status = ManagedTaskStatus::Done;
    tasks[1].meta.status = ManagedTaskStatus::Done;
    env.store
        .save_managed_task(&run.work_item_id, &run.id, &tasks[0])
        .unwrap();
    env.store
        .save_managed_task(&run.work_item_id, &run.id, &tasks[1])
        .unwrap();
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &tasks,
        CompleteStep {
            node_id: "dev",
            attempt: 2,
            outcome: "dev_done",
            data: BTreeMap::new(),
            now: ts(101),
        },
    )
    .expect("complete dev v2");

    assert_eq!(latest_attempt(&run, "verification"), 2);
    env.start_node_with_snapshot(&mut run, &wf, "verification", 2, ts(110));
    env.write_artifact(
        &run,
        "verification",
        2,
        "verification-report.md",
        "# Verification\nAll green.",
    );
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &tasks,
        CompleteStep {
            node_id: "verification",
            attempt: 2,
            outcome: "verified",
            data: BTreeMap::new(),
            now: ts(111),
        },
    )
    .expect("complete verification v2");

    // Verify delivery edge condition enforces trunks.all_integrated directly.
    let delivery_edge = wf
        .edges
        .iter()
        .find(|e| e.id == "e_delivery_end")
        .expect("delivery edge");
    let delivery_cond = delivery_edge
        .condition
        .as_ref()
        .expect("delivery condition");
    let has_record = |k: &str| k == "delivery/delivery-record.md";
    let unintegrated_ctx = EvalContext {
        work_item: &item,
        result: None,
        governance_state: GovernanceState::NotRequired,
        tasks: &tasks,
        trunks: Some(&exec_state.trunks),
        artifact_exists: &has_record,
    };
    assert!(!evaluate_condition(delivery_cond, &unintegrated_ctx));

    let mut integrated_trunks = exec_state.trunks.clone();
    integrated_trunks.get_mut("core").unwrap().integrated = true;
    let integrated_ctx = EvalContext {
        work_item: &item,
        result: None,
        governance_state: GovernanceState::NotRequired,
        tasks: &tasks,
        trunks: Some(&integrated_trunks),
        artifact_exists: &has_record,
    };
    assert!(evaluate_condition(delivery_cond, &integrated_ctx));

    // Complete delivery with delivery-record.md.
    let del_attempt = latest_attempt(&run, "delivery");
    env.start_node_with_snapshot(&mut run, &wf, "delivery", del_attempt, ts(120));
    env.write_artifact(
        &run,
        "delivery",
        del_attempt,
        "delivery-record.md",
        "# Delivery\nIntegrated core trunk.",
    );
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &tasks,
        CompleteStep {
            node_id: "delivery",
            attempt: del_attempt,
            outcome: "delivered",
            data: BTreeMap::new(),
            now: ts(121),
        },
    )
    .expect("complete delivery");

    assert_eq!(latest_status(&run, "end"), NodeExecStatus::Completed);
    // Unresolved ReconciliationItem MUST block RunStatus::Completed!
    assert_eq!(run.status, RunStatus::WaitingHuman);

    // Resolving reconciliation unblocks completion.
    resolve_reconciliation(
        &mut run,
        &rec_id,
        "alice",
        "Verified T-001 matches updated spec v2".to_owned(),
        ts(130),
    )
    .expect("resolve reconciliation");
    engineer_icm::engine::runtime::recompute_run_status(&mut run, &wf);
    env.store.save_run(&run).expect("save completed run");

    let reloaded = env.store.load_run(&item.id, &run.id).expect("reload run");
    assert_eq!(reloaded.status, RunStatus::Completed);
    assert_eq!(reloaded.epoch, 2);
}

#[test]
fn builtin_parity_issue_triage_plan_skips_brief_and_feeds_spec() {
    let env = TestEnv::new();
    let (wf, _) = env.publish_bundle("builtin_parity");
    let mut item = env.create_work_item("WI-ISS-PLAN", "issue");
    let mut run = env.start_workflow_run("run-iss-plan", &mut item, &wf);
    assert_eq!(latest_status(&run, "triage"), NodeExecStatus::Ready);

    env.start_node_with_snapshot(&mut run, &wf, "triage", 1, ts(10));
    env.write_artifact(
        &run,
        "triage",
        1,
        "brief.md",
        "# Triage Brief\nRoot cause and scope.",
    );
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "triage",
            attempt: 1,
            outcome: "plan",
            data: BTreeMap::new(),
            now: ts(11),
        },
    )
    .expect("triage plan completes");

    assert_eq!(latest_status(&run, "brief"), NodeExecStatus::Skipped);
    assert_eq!(latest_status(&run, "spec_join"), NodeExecStatus::Completed);
    assert_eq!(latest_status(&run, "spec"), NodeExecStatus::Ready);

    // Spec resolves triage/brief.md while brief/brief.md is skipped cleanly.
    let spec_snap = env.start_node_with_snapshot(&mut run, &wf, "spec", 1, ts(20));
    assert!(spec_snap.inputs.iter().any(|ri| ri.node_id == "triage"
        && ri.path == "brief.md"
        && ri.status == InputResolutionStatus::Resolved));
    assert!(spec_snap.inputs.iter().any(|ri| ri.node_id == "brief"
        && ri.path == "brief.md"
        && ri.status == InputResolutionStatus::ProducerNotActivated));
}

#[test]
fn builtin_parity_spec_and_design_can_revise_brief() {
    let env = TestEnv::new();
    let (wf, _) = env.publish_bundle("builtin_parity");
    let mut item = env.create_work_item("WI-FEAT-REV", "feature");
    let mut run = env.start_workflow_run("run-feat-rev", &mut item, &wf);
    let exec_state = RunExecutionState {
        active: true,
        trunks: BTreeMap::new(),
        tasks: BTreeMap::new(),
    };

    env.start_node_with_snapshot(&mut run, &wf, "brief", 1, ts(10));
    env.write_artifact(&run, "brief", 1, "brief.md", "# Brief v1");
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "brief",
            attempt: 1,
            outcome: "brief_ready",
            data: BTreeMap::new(),
            now: ts(11),
        },
    )
    .unwrap();
    let brief1 = latest_digest(&run, "brief");
    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        ApproveStep {
            node_id: "brief",
            attempt: 1,
            expected_digest: &brief1,
            decision: ApprovalDecision::Approved,
            now: ts(12),
        },
    )
    .unwrap();

    env.start_node_with_snapshot(&mut run, &wf, "spec", 1, ts(20));
    env.write_artifact(&run, "spec", 1, "spec.md", "# Spec v1");
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "spec",
            attempt: 1,
            outcome: "spec_ready",
            data: BTreeMap::new(),
            now: ts(21),
        },
    )
    .unwrap();

    // spec -> brief rewind
    let mut tasks = Vec::new();
    let brief_attempt = request_revision(
        &mut run,
        &wf,
        &mut tasks,
        &exec_state,
        "spec",
        1,
        "brief",
        "Scope unclear".to_owned(),
        "alice".to_owned(),
        ts(25),
    )
    .expect("spec -> brief revision allowed");
    assert_eq!(brief_attempt, 2);
    assert_eq!(latest_status(&run, "spec_join"), NodeExecStatus::Superseded);
    assert_eq!(latest_status(&run, "spec"), NodeExecStatus::Superseded);

    // Re-run brief -> spec -> design, then test design -> brief rewind.
    env.start_node_with_snapshot(&mut run, &wf, "brief", 2, ts(30));
    env.write_artifact(&run, "brief", 2, "brief.md", "# Brief v2");
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "brief",
            attempt: 2,
            outcome: "brief_ready",
            data: BTreeMap::new(),
            now: ts(31),
        },
    )
    .unwrap();
    let brief2 = latest_digest(&run, "brief");
    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        ApproveStep {
            node_id: "brief",
            attempt: 2,
            expected_digest: &brief2,
            decision: ApprovalDecision::Approved,
            now: ts(32),
        },
    )
    .unwrap();

    env.start_node_with_snapshot(&mut run, &wf, "spec", 2, ts(40));
    env.write_artifact(&run, "spec", 2, "spec.md", "# Spec v2");
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "spec",
            attempt: 2,
            outcome: "spec_ready",
            data: BTreeMap::new(),
            now: ts(41),
        },
    )
    .unwrap();
    let spec2 = latest_digest(&run, "spec");
    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        ApproveStep {
            node_id: "spec",
            attempt: 2,
            expected_digest: &spec2,
            decision: ApprovalDecision::Approved,
            now: ts(42),
        },
    )
    .unwrap();

    let design_attempt = latest_attempt(&run, "design");
    env.start_node_with_snapshot(&mut run, &wf, "design", design_attempt, ts(50));
    env.write_artifact(&run, "design", design_attempt, "design.md", "# Design v1");
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "design",
            attempt: design_attempt,
            outcome: "design_ready",
            data: BTreeMap::new(),
            now: ts(51),
        },
    )
    .unwrap();

    let brief_attempt_3 = request_revision(
        &mut run,
        &wf,
        &mut tasks,
        &exec_state,
        "design",
        design_attempt,
        "brief",
        "Architecture conflicts with brief goal".to_owned(),
        "alice".to_owned(),
        ts(55),
    )
    .expect("design -> brief revision allowed");
    assert_eq!(brief_attempt_3, 3);
    assert_eq!(latest_status(&run, "spec_join"), NodeExecStatus::Superseded);
    assert_eq!(latest_status(&run, "spec"), NodeExecStatus::Superseded);
    assert_eq!(latest_status(&run, "design"), NodeExecStatus::Superseded);
}

// ============================================================================
// 3. builtin_parity issue triage bypass (with 0 tasks and with existing tasks)
// ============================================================================

#[test]
fn builtin_parity_issue_triage_bypass_without_and_with_existing_tasks() {
    let env = TestEnv::new();
    let (wf, _) = env.publish_bundle("builtin_parity");

    // Case A: issue bypass with tasks.count == 0 -> jumps to tickets_join -> tickets.
    let mut item_a = env.create_work_item("WI-ISS-A", "issue");
    let mut run_a = env.start_workflow_run("run-a", &mut item_a, &wf);
    assert_eq!(latest_status(&run_a, "triage"), NodeExecStatus::Ready);

    env.start_node_with_snapshot(&mut run_a, &wf, "triage", 1, ts(10));
    env.complete_node_from_disk(
        &mut run_a,
        &wf,
        &item_a,
        &[],
        CompleteStep {
            node_id: "triage",
            attempt: 1,
            outcome: "bypass",
            data: BTreeMap::new(),
            now: ts(11),
        },
    )
    .expect("triage bypass no tasks");
    for skipped in ["brief", "spec_join", "spec", "design"] {
        assert_eq!(
            latest_status(&run_a, skipped),
            NodeExecStatus::Skipped,
            "expected {skipped} skipped"
        );
    }
    assert_eq!(
        latest_status(&run_a, "tickets_join"),
        NodeExecStatus::Completed
    );
    assert_eq!(latest_status(&run_a, "tickets"), NodeExecStatus::Ready);

    env.start_node_with_snapshot(&mut run_a, &wf, "tickets", 1, ts(20));
    let mut ta = env.make_task(
        &run_a,
        NewTaskSpec {
            id: "T-A1",
            origin_node_id: "tickets",
            origin_attempt: 1,
            executor_node_id: Some("dev"),
            task_group: None,
            target_paths: vec!["src/fix.rs"],
            status: ManagedTaskStatus::Open,
        },
    );
    env.complete_node_from_disk(
        &mut run_a,
        &wf,
        &item_a,
        &[ta.clone()],
        CompleteStep {
            node_id: "tickets",
            attempt: 1,
            outcome: "planned",
            data: BTreeMap::new(),
            now: ts(21),
        },
    )
    .expect("complete tickets");
    env.start_node_with_snapshot(&mut run_a, &wf, "dev", 1, ts(30));
    ta.meta.status = ManagedTaskStatus::Done;
    env.complete_node_from_disk(
        &mut run_a,
        &wf,
        &item_a,
        &[ta],
        CompleteStep {
            node_id: "dev",
            attempt: 1,
            outcome: "done",
            data: BTreeMap::new(),
            now: ts(31),
        },
    )
    .expect("complete dev");
    env.start_node_with_snapshot(&mut run_a, &wf, "verification", 1, ts(40));
    env.write_artifact(
        &run_a,
        "verification",
        1,
        "verification-report.md",
        "Issue fixed.",
    );
    env.complete_node_from_disk(
        &mut run_a,
        &wf,
        &item_a,
        &[],
        CompleteStep {
            node_id: "verification",
            attempt: 1,
            outcome: "verified",
            data: BTreeMap::new(),
            now: ts(41),
        },
    )
    .expect("complete verification");
    env.start_node_with_snapshot(&mut run_a, &wf, "delivery", 1, ts(50));
    env.write_artifact(
        &run_a,
        "delivery",
        1,
        "delivery-record.md",
        "Delivered fix.",
    );
    env.complete_node_from_disk(
        &mut run_a,
        &wf,
        &item_a,
        &[],
        CompleteStep {
            node_id: "delivery",
            attempt: 1,
            outcome: "delivered",
            data: BTreeMap::new(),
            now: ts(51),
        },
    )
    .expect("complete delivery");
    assert_eq!(run_a.status, RunStatus::Completed);

    // Case B: issue bypass with tasks.count > 0 -> jumps straight to dev_join -> dev.
    let mut item_b = env.create_work_item("WI-ISS-B", "issue");
    let mut run_b = env.start_workflow_run("run-b", &mut item_b, &wf);
    let mut tb = env.make_task(
        &run_b,
        NewTaskSpec {
            id: "T-B1",
            origin_node_id: "triage",
            origin_attempt: 1,
            executor_node_id: Some("dev"),
            task_group: None,
            target_paths: vec!["src/hotfix.rs"],
            status: ManagedTaskStatus::Open,
        },
    );

    env.start_node_with_snapshot(&mut run_b, &wf, "triage", 1, ts(10));
    env.complete_node_from_disk(
        &mut run_b,
        &wf,
        &item_b,
        &[tb.clone()],
        CompleteStep {
            node_id: "triage",
            attempt: 1,
            outcome: "bypass",
            data: BTreeMap::new(),
            now: ts(11),
        },
    )
    .expect("triage bypass with tasks");
    for skipped in [
        "brief",
        "spec_join",
        "spec",
        "design",
        "tickets_join",
        "tickets",
    ] {
        assert_eq!(
            latest_status(&run_b, skipped),
            NodeExecStatus::Skipped,
            "expected {skipped} skipped"
        );
    }
    assert_eq!(latest_status(&run_b, "dev_join"), NodeExecStatus::Completed);
    assert_eq!(latest_status(&run_b, "dev"), NodeExecStatus::Ready);

    env.start_node_with_snapshot(&mut run_b, &wf, "dev", 1, ts(20));
    tb.meta.status = ManagedTaskStatus::Done;
    env.complete_node_from_disk(
        &mut run_b,
        &wf,
        &item_b,
        &[tb],
        CompleteStep {
            node_id: "dev",
            attempt: 1,
            outcome: "done",
            data: BTreeMap::new(),
            now: ts(21),
        },
    )
    .expect("complete dev");
    env.start_node_with_snapshot(&mut run_b, &wf, "verification", 1, ts(30));
    env.write_artifact(
        &run_b,
        "verification",
        1,
        "verification-report.md",
        "Hotfix verified.",
    );
    env.complete_node_from_disk(
        &mut run_b,
        &wf,
        &item_b,
        &[],
        CompleteStep {
            node_id: "verification",
            attempt: 1,
            outcome: "verified",
            data: BTreeMap::new(),
            now: ts(31),
        },
    )
    .expect("complete verification");
    env.start_node_with_snapshot(&mut run_b, &wf, "delivery", 1, ts(40));
    env.write_artifact(
        &run_b,
        "delivery",
        1,
        "delivery-record.md",
        "Delivered hotfix.",
    );
    env.complete_node_from_disk(
        &mut run_b,
        &wf,
        &item_b,
        &[],
        CompleteStep {
            node_id: "delivery",
            attempt: 1,
            outcome: "delivered",
            data: BTreeMap::new(),
            now: ts(41),
        },
    )
    .expect("complete delivery");
    assert_eq!(run_b.status, RunStatus::Completed);
}

// ============================================================================
// 4. product_prd non-coding workflow, parallel join, HumanAgent decisions.md
// ============================================================================

#[test]
fn product_prd_non_coding_parallel_join_and_human_collaboration() {
    let env = TestEnv::new();
    let (wf, _) = env.publish_bundle("product_prd");
    let mut item = env.create_work_item("WI-PRD-1", "product");
    let mut run = env.start_workflow_run("run-prd", &mut item, &wf);

    // Discovery (Human, zero repo targets).
    let disc_snap = env.start_node_with_snapshot(&mut run, &wf, "discovery", 1, ts(10));
    assert!(disc_snap.targets.is_empty());
    env.write_artifact(
        &run,
        "discovery",
        1,
        "product/discovery-notes.md",
        "# Discovery\nUsers need templates.",
    );
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "discovery",
            attempt: 1,
            outcome: "done",
            data: BTreeMap::new(),
            now: ts(11),
        },
    )
    .expect("complete discovery");

    // PRD Draft (Agent, zero repo targets).
    let prd_snap = env.start_node_with_snapshot(&mut run, &wf, "prd_draft", 1, ts(20));
    assert!(prd_snap.targets.is_empty());
    env.write_artifact(
        &run,
        "prd_draft",
        1,
        "product/prd.md",
        "# PRD\nTemplate marketplace.",
    );
    let mut prd_data = BTreeMap::new();
    prd_data.insert("scope_size".to_owned(), json!("medium"));
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "prd_draft",
            attempt: 1,
            outcome: "drafted",
            data: prd_data,
            now: ts(21),
        },
    )
    .expect("complete prd_draft");

    // Parallel Split activates both ux_review and eng_feasibility.
    assert_eq!(
        latest_status(&run, "review_split"),
        NodeExecStatus::Completed
    );
    assert_eq!(latest_status(&run, "ux_review"), NodeExecStatus::Ready);
    assert_eq!(
        latest_status(&run, "eng_feasibility"),
        NodeExecStatus::Ready
    );

    // HumanAgent collaboration on eng_feasibility: WaitingHuman -> decisions.md -> Running.
    let eng_snap = env.start_node_with_snapshot(&mut run, &wf, "eng_feasibility", 1, ts(30));
    assert!(eng_snap.targets.is_empty());
    request_human_input(&mut run, "eng_feasibility", 1, ts(31)).expect("request human input");
    assert_eq!(
        latest_status(&run, "eng_feasibility"),
        NodeExecStatus::WaitingHuman
    );
    assert_eq!(run.status, RunStatus::WaitingHuman);

    env.store
        .append_decision(
            &item.id,
            &run.id,
            "eng_feasibility",
            1,
            "## Q: Include external plugin API?\nA: Defer to v2.",
        )
        .expect("append decision");
    submit_human_input(&mut run, "eng_feasibility", 1, ts(32)).expect("submit human input");
    assert_eq!(
        latest_status(&run, "eng_feasibility"),
        NodeExecStatus::Running
    );
    assert_eq!(run.status, RunStatus::Active);
    let decisions = env
        .store
        .read_decisions(&item.id, &run.id, "eng_feasibility", 1)
        .expect("read decisions");
    assert!(decisions.contains("Defer to v2."));

    env.write_artifact(
        &run,
        "eng_feasibility",
        1,
        "product/feasibility.md",
        "# Feasibility\nFeasible in v1.",
    );
    let mut eng_data = BTreeMap::new();
    eng_data.insert("risk".to_owned(), json!("low"));
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "eng_feasibility",
            attempt: 1,
            outcome: "feasible",
            data: eng_data,
            now: ts(33),
        },
    )
    .expect("complete eng_feasibility");
    // AllActivated join waits for ux_review.
    assert_eq!(latest_status(&run, "review_join"), NodeExecStatus::Pending);

    // Complete UX review -> join fires -> final_approval Ready.
    let ux_snap = env.start_node_with_snapshot(&mut run, &wf, "ux_review", 1, ts(40));
    assert!(ux_snap.targets.is_empty());
    env.write_artifact(
        &run,
        "ux_review",
        1,
        "product/ux-review.md",
        "# UX Review\nApproved flow.",
    );
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "ux_review",
            attempt: 1,
            outcome: "ux_ok",
            data: BTreeMap::new(),
            now: ts(41),
        },
    )
    .expect("complete ux_review");
    assert_eq!(
        latest_status(&run, "review_join"),
        NodeExecStatus::Completed
    );
    assert_eq!(latest_status(&run, "final_approval"), NodeExecStatus::Ready);

    // Dedicated Approval node transitions directly to AwaitingApproval on start_node.
    env.start_node_with_snapshot(&mut run, &wf, "final_approval", 1, ts(50));
    assert_eq!(
        latest_status(&run, "final_approval"),
        NodeExecStatus::AwaitingApproval
    );
    let approval_digest = compute_candidate_digest("", &BTreeMap::new(), &BTreeMap::new());
    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        ApproveStep {
            node_id: "final_approval",
            attempt: 1,
            expected_digest: &approval_digest,
            decision: ApprovalDecision::Approved,
            now: ts(51),
        },
    )
    .expect("approve final_approval");

    assert_eq!(
        run.latest_execution("final_approval")
            .unwrap()
            .governance_state,
        GovernanceState::Approved
    );
    // Upstream NodeResults remain untouched.
    let eng_res = run
        .latest_execution("eng_feasibility")
        .unwrap()
        .result
        .as_ref()
        .unwrap();
    assert_eq!(eng_res.outcome, "feasible");
    assert_eq!(eng_res.data.get("risk"), Some(&json!("low")));
    let prd_res = run
        .latest_execution("prd_draft")
        .unwrap()
        .result
        .as_ref()
        .unwrap();
    assert_eq!(prd_res.outcome, "drafted");
    assert_eq!(prd_res.data.get("scope_size"), Some(&json!("medium")));
    assert_eq!(run.status, RunStatus::Completed);
    assert!(env
        .store
        .list_managed_tasks(&item.id, &run.id)
        .unwrap()
        .is_empty());
}

// ============================================================================
// 5. fullstack_parallel disjoint task_groups + approval digest invalidation
// ============================================================================

#[test]
fn fullstack_parallel_disjoint_task_groups_and_approval_digest_invalidation() {
    let env = TestEnv::new();
    let (wf, _) = env.publish_bundle("fullstack_parallel");
    let mut item = env.create_work_item("WI-FS-1", "feature");
    let mut run = env.start_workflow_run("run-fs", &mut item, &wf);

    // Planning requires >= 2 managed tasks.
    env.start_node_with_snapshot(&mut run, &wf, "planning", 1, ts(10));
    env.write_artifact(
        &run,
        "planning",
        1,
        "plan.md",
        "# Fullstack Plan\nAPI + UI.",
    );
    let mut be_task = env.make_task(
        &run,
        NewTaskSpec {
            id: "T-BE-1",
            origin_node_id: "planning",
            origin_attempt: 1,
            executor_node_id: Some("backend_dev"),
            task_group: Some("backend"),
            target_paths: vec!["crates/api/routes.rs"],
            status: ManagedTaskStatus::Open,
        },
    );
    let err_min = env
        .complete_node_from_disk(
            &mut run,
            &wf,
            &item,
            &[be_task.clone()],
            CompleteStep {
                node_id: "planning",
                attempt: 1,
                outcome: "planned",
                data: BTreeMap::new(),
                now: ts(11),
            },
        )
        .expect_err("1 task must fail min_tasks_required=2");
    assert!(
        matches!(err_min, IcmError::ContractViolation(_)),
        "unexpected error: {err_min:?}"
    );

    let mut fe_task = env.make_task(
        &run,
        NewTaskSpec {
            id: "T-FE-1",
            origin_node_id: "planning",
            origin_attempt: 1,
            executor_node_id: Some("frontend_dev"),
            task_group: Some("frontend"),
            target_paths: vec!["web/src/View.tsx"],
            status: ManagedTaskStatus::Open,
        },
    );
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[be_task.clone(), fe_task.clone()],
        CompleteStep {
            node_id: "planning",
            attempt: 1,
            outcome: "planned",
            data: BTreeMap::new(),
            now: ts(12),
        },
    )
    .expect("complete planning with 2 tasks");

    assert_eq!(latest_status(&run, "backend_dev"), NodeExecStatus::Ready);
    assert_eq!(latest_status(&run, "frontend_dev"), NodeExecStatus::Ready);

    // Snapshot target scopes are disjoint ReadWrite rules.
    let be_snap = env.start_node_with_snapshot(&mut run, &wf, "backend_dev", 1, ts(20));
    let fe_snap = env.start_node_with_snapshot(&mut run, &wf, "frontend_dev", 1, ts(20));
    assert_eq!(be_snap.targets[0].mode, TargetAccessMode::ReadWrite);
    assert_eq!(be_snap.targets[0].allowed_paths, vec!["crates"]);
    assert_eq!(fe_snap.targets[0].mode, TargetAccessMode::ReadWrite);
    assert_eq!(fe_snap.targets[0].allowed_paths, vec!["web"]);

    assert!(
        validate_task_target_subset(&be_snap.targets, "core", &be_task.meta.target_paths).is_ok()
    );
    assert!(
        validate_task_target_subset(&be_snap.targets, "core", &fe_task.meta.target_paths).is_err()
    );
    assert!(
        validate_task_target_subset(&fe_snap.targets, "core", &fe_task.meta.target_paths).is_ok()
    );
    assert!(
        validate_task_target_subset(&fe_snap.targets, "core", &be_task.meta.target_paths).is_err()
    );

    // Completing backend_dev while frontend task is still Open succeeds because task_groups are disjoint.
    be_task.meta.status = ManagedTaskStatus::Done;
    env.store
        .save_managed_task(&run.work_item_id, &run.id, &be_task)
        .unwrap();
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[be_task.clone(), fe_task.clone()],
        CompleteStep {
            node_id: "backend_dev",
            attempt: 1,
            outcome: "backend_done",
            data: BTreeMap::new(),
            now: ts(25),
        },
    )
    .expect("backend_dev completes independently of frontend task");
    assert_eq!(latest_status(&run, "exec_join"), NodeExecStatus::Pending);

    // frontend_dev cannot complete while T-FE-1 is still Open.
    let err_fe = env
        .complete_node_from_disk(
            &mut run,
            &wf,
            &item,
            &[be_task.clone(), fe_task.clone()],
            CompleteStep {
                node_id: "frontend_dev",
                attempt: 1,
                outcome: "frontend_done",
                data: BTreeMap::new(),
                now: ts(26),
            },
        )
        .expect_err("frontend_dev must reject Open task");
    assert!(
        matches!(err_fe, IcmError::ContractViolation(_)),
        "unexpected error: {err_fe:?}"
    );

    fe_task.meta.status = ManagedTaskStatus::Done;
    env.store
        .save_managed_task(&run.work_item_id, &run.id, &fe_task)
        .unwrap();
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[be_task, fe_task],
        CompleteStep {
            node_id: "frontend_dev",
            attempt: 1,
            outcome: "frontend_done",
            data: BTreeMap::new(),
            now: ts(27),
        },
    )
    .expect("complete frontend_dev");
    assert_eq!(latest_status(&run, "exec_join"), NodeExecStatus::Completed);
    assert_eq!(latest_status(&run, "qa_review"), NodeExecStatus::Ready);

    // QA Review approval digest invalidation when qa/report.md is edited after submission.
    let qa_snap = env.start_node_with_snapshot(&mut run, &wf, "qa_review", 1, ts(30));
    assert_eq!(qa_snap.targets[0].mode, TargetAccessMode::ReadOnly);
    env.write_artifact(
        &run,
        "qa_review",
        1,
        "qa/report.md",
        "# QA Report\n42 tests passed.",
    );
    let mut qa_data1 = BTreeMap::new();
    qa_data1.insert("tests".to_owned(), json!(42));
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "qa_review",
            attempt: 1,
            outcome: "qa_passed",
            data: qa_data1,
            now: ts(31),
        },
    )
    .expect("submit qa_review attempt 1");
    assert_eq!(
        latest_status(&run, "qa_review"),
        NodeExecStatus::AwaitingApproval
    );
    let stale_digest = latest_digest(&run, "qa_review");

    // Mutate artifact on disk after submission!
    env.write_artifact(
        &run,
        "qa_review",
        1,
        "qa/report.md",
        "# QA Report\nTAMPERED after submit.",
    );
    let err_digest = env
        .approve_node_from_disk(
            &mut run,
            &wf,
            &item,
            &[],
            ApproveStep {
                node_id: "qa_review",
                attempt: 1,
                expected_digest: &stale_digest,
                decision: ApprovalDecision::Approved,
                now: ts(32),
            },
        )
        .expect_err("mutated artifact must invalidate approval candidate_digest");
    assert!(
        matches!(err_digest, IcmError::ContractViolation(_)),
        "expected ContractViolation for stale digest, got: {err_digest:?}"
    );

    // Fail and retry same epoch -> attempt 2 -> re-submit -> approve -> Completed.
    fail_node(
        &mut run,
        &wf,
        "qa_review",
        1,
        "Artifact edited after submission; re-submit".to_owned(),
        ts(33),
    )
    .expect("fail stale qa_review");
    let retry_attempt = retry_node(&mut run, &wf, "qa_review", 1, ts(34)).expect("retry qa_review");
    assert_eq!(retry_attempt, 2);
    assert_eq!(run.epoch, 1);

    env.start_node_with_snapshot(&mut run, &wf, "qa_review", 2, ts(35));
    env.write_artifact(
        &run,
        "qa_review",
        2,
        "qa/report.md",
        "# QA Report v2\n44 tests passed.",
    );
    let mut qa_data2 = BTreeMap::new();
    qa_data2.insert("tests".to_owned(), json!(44));
    env.complete_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        CompleteStep {
            node_id: "qa_review",
            attempt: 2,
            outcome: "qa_passed",
            data: qa_data2,
            now: ts(36),
        },
    )
    .expect("submit qa_review attempt 2");
    let fresh_digest = latest_digest(&run, "qa_review");
    assert_ne!(fresh_digest, stale_digest);

    env.approve_node_from_disk(
        &mut run,
        &wf,
        &item,
        &[],
        ApproveStep {
            node_id: "qa_review",
            attempt: 2,
            expected_digest: &fresh_digest,
            decision: ApprovalDecision::Approved,
            now: ts(37),
        },
    )
    .expect("approve qa_review attempt 2");

    let qa_exec = run.latest_execution("qa_review").unwrap();
    assert_eq!(qa_exec.governance_state, GovernanceState::Approved);
    assert_eq!(qa_exec.result.as_ref().unwrap().outcome, "qa_passed");
    assert_eq!(
        qa_exec.result.as_ref().unwrap().data.get("tests"),
        Some(&json!(44))
    );
    assert_eq!(run.status, RunStatus::Completed);
}
