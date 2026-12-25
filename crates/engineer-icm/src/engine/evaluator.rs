//! Deterministic [`ConditionExpr`] evaluator for forward edge routing.
//!
//! Supported field namespaces:
//! - `work_item.work_type` (`string`)
//! - `work_item.tags` (`array<string>`)
//! - `work_item.metadata.<k>` (JSON value from `IcmWorkItem::metadata`)
//! - `result.outcome` (`string`, absent when `ctx.result` is `None`)
//! - `result.data.<k>` (JSON value from `NodeResult::data`, absent when `ctx.result` is `None`)
//! - `governance.decision` (`"approved" | "rejected" | "revision_requested" | "pending" | "not_required"`)
//! - `tasks.count` (`u64`)
//! - `tasks.done_count` (`u64`)
//! - `tasks.open_count` (`u64` — excludes `Done` and `Cancelled`)
//! - `tasks.has_open` (`bool` — `true` iff `tasks.open_count > 0`)
//! - `trunks.all_integrated` (`bool` — `true` when `trunks` is `None`, empty, or every trunk has
//!   `integrated || handoff_pr_url.is_some()`)
//! - `trunks.all_verified` (`bool` — `true` when every trunk with merged tasks has a recorded
//!   check that did not fail; a repository without a verification command counts as checked)
//!
//! Missing-field semantics:
//! - `ConditionOp::Exists` returns `false`; `ConditionOp::NotExists` returns `true`.
//! - `ConditionOp::Neq` and `ConditionOp::NotIn` return `false` when the field is missing
//!   (or when `value` is `None`) so missing data never accidentally satisfies a negated guard.
//! - All other comparison operators return `false` when the field is missing.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use serde_json::{Number, Value};

use crate::model::{
    ConditionExpr, ConditionOp, GovernanceState, IcmWorkItem, ManagedTask, ManagedTaskStatus,
    NodeResult, TrunkState,
};

/// Read-only snapshot supplied to [`evaluate_condition`].
pub struct EvalContext<'a> {
    pub work_item: &'a IcmWorkItem,
    pub result: Option<&'a NodeResult>,
    pub governance_state: GovernanceState,
    pub tasks: &'a [ManagedTask],
    pub trunks: Option<&'a BTreeMap<String, TrunkState>>,
    /// Predicate invoked with `"{node_id}/{path}"` for [`ConditionExpr::ArtifactExists`].
    pub artifact_exists: &'a dyn Fn(&str) -> bool,
}

/// Deterministically evaluates a [`ConditionExpr`] against `ctx`.
pub fn evaluate_condition(expr: &ConditionExpr, ctx: &EvalContext<'_>) -> bool {
    match expr {
        ConditionExpr::Always => true,
        ConditionExpr::ArtifactExists { node_id, path } => {
            let key = format!("{node_id}/{path}");
            (ctx.artifact_exists)(&key)
        }
        ConditionExpr::All { conditions } => conditions.iter().all(|c| evaluate_condition(c, ctx)),
        ConditionExpr::Any { conditions } => conditions.iter().any(|c| evaluate_condition(c, ctx)),
        ConditionExpr::Not { condition } => !evaluate_condition(condition, ctx),
        ConditionExpr::Compare { field, op, value } => {
            let actual = resolve_field(field, ctx);
            evaluate_op(actual.as_ref(), *op, value.as_ref())
        }
    }
}

fn governance_decision_str(state: GovernanceState) -> &'static str {
    match state {
        GovernanceState::Approved => "approved",
        GovernanceState::Rejected => "rejected",
        GovernanceState::RevisionRequested => "revision_requested",
        GovernanceState::Pending => "pending",
        GovernanceState::NotRequired => "not_required",
    }
}

fn count_open_tasks(tasks: &[ManagedTask]) -> usize {
    tasks
        .iter()
        .filter(|t| {
            !matches!(
                t.meta.status,
                ManagedTaskStatus::Done | ManagedTaskStatus::Cancelled
            )
        })
        .count()
}

fn resolve_field(field: &str, ctx: &EvalContext<'_>) -> Option<Value> {
    match field {
        "work_item.work_type" => Some(Value::String(ctx.work_item.work_type.clone())),
        "work_item.tags" => Some(Value::Array(
            ctx.work_item
                .tags
                .iter()
                .cloned()
                .map(Value::String)
                .collect(),
        )),
        "result.outcome" => ctx.result.map(|r| Value::String(r.outcome.clone())),
        "governance.decision" => Some(Value::String(
            governance_decision_str(ctx.governance_state).to_owned(),
        )),
        "tasks.count" => Some(Value::from(ctx.tasks.len())),
        "tasks.done_count" => {
            let done = ctx
                .tasks
                .iter()
                .filter(|t| t.meta.status == ManagedTaskStatus::Done)
                .count();
            Some(Value::from(done))
        }
        "tasks.open_count" => Some(Value::from(count_open_tasks(ctx.tasks))),
        "tasks.has_open" => Some(Value::Bool(count_open_tasks(ctx.tasks) > 0)),
        "trunks.all_integrated" => Some(Value::Bool(all_trunks(ctx, TrunkState::is_delivered))),
        "trunks.all_verified" => Some(Value::Bool(all_trunks(ctx, TrunkState::is_verified))),
        _ => {
            if let Some(key) = field.strip_prefix("work_item.metadata.") {
                if key.is_empty() {
                    return None;
                }
                return ctx.work_item.metadata.get(key).cloned();
            }
            if let Some(key) = field.strip_prefix("result.data.") {
                if key.is_empty() {
                    return None;
                }
                return ctx.result.and_then(|r| r.data.get(key).cloned());
            }
            None
        }
    }
}

fn evaluate_op(actual: Option<&Value>, op: ConditionOp, expected: Option<&Value>) -> bool {
    match op {
        ConditionOp::Exists => actual.is_some(),
        ConditionOp::NotExists => actual.is_none(),
        ConditionOp::Eq => matches!((actual, expected), (Some(a), Some(e)) if a == e),
        // Missing fields deterministically return false rather than matching Neq/NotIn.
        ConditionOp::Neq => matches!((actual, expected), (Some(a), Some(e)) if a != e),
        ConditionOp::In => match (actual, expected) {
            (Some(a), Some(Value::Array(items))) => items.iter().any(|item| item == a),
            _ => false,
        },
        ConditionOp::NotIn => match (actual, expected) {
            (Some(a), Some(Value::Array(items))) => !items.iter().any(|item| item == a),
            _ => false,
        },
        ConditionOp::Contains => match (actual, expected) {
            (Some(Value::Array(items)), Some(needle)) => items.iter().any(|item| item == needle),
            (Some(Value::String(haystack)), Some(Value::String(needle))) => {
                haystack.contains(needle.as_str())
            }
            _ => false,
        },
        ConditionOp::Gt => {
            matches!(
                compare_opt_values(actual, expected),
                Some(Ordering::Greater)
            )
        }
        ConditionOp::Gte => matches!(
            compare_opt_values(actual, expected),
            Some(Ordering::Greater | Ordering::Equal)
        ),
        ConditionOp::Lt => matches!(compare_opt_values(actual, expected), Some(Ordering::Less)),
        ConditionOp::Lte => matches!(
            compare_opt_values(actual, expected),
            Some(Ordering::Less | Ordering::Equal)
        ),
    }
}

fn compare_opt_values(actual: Option<&Value>, expected: Option<&Value>) -> Option<Ordering> {
    match (actual?, expected?) {
        (Value::Number(a), Value::Number(b)) => compare_json_numbers(a, b),
        (Value::String(a), Value::String(b)) => Some(a.cmp(b)),
        _ => None,
    }
}

fn compare_json_numbers(a: &Number, b: &Number) -> Option<Ordering> {
    if let (Some(ai), Some(bi)) = (a.as_i64(), b.as_i64()) {
        return Some(ai.cmp(&bi));
    }
    if let (Some(au), Some(bu)) = (a.as_u64(), b.as_u64()) {
        return Some(au.cmp(&bu));
    }
    if let (Some(ai), Some(bu)) = (a.as_i64(), b.as_u64()) {
        return match u64::try_from(ai) {
            Ok(au) => Some(au.cmp(&bu)),
            Err(_) => Some(Ordering::Less),
        };
    }
    if let (Some(au), Some(bi)) = (a.as_u64(), b.as_i64()) {
        return match u64::try_from(bi) {
            Ok(bu) => Some(au.cmp(&bu)),
            Err(_) => Some(Ordering::Greater),
        };
    }
    a.as_f64()?.partial_cmp(&b.as_f64()?)
}

fn all_trunks(ctx: &EvalContext<'_>, meets: fn(&TrunkState) -> bool) -> bool {
    ctx.trunks.is_none_or(|trunks| trunks.values().all(meets))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{DateTime, Utc};
    use serde_json::json;

    use crate::model::{
        ManagedTaskMeta, ManagedTaskPriority, TrunkVerification, VerificationOutcome,
    };

    fn ts() -> DateTime<Utc> {
        "2026-12-19T00:00:00Z".parse().expect("valid timestamp")
    }

    fn sample_work_item() -> IcmWorkItem {
        let mut metadata = BTreeMap::new();
        metadata.insert("priority".into(), json!(2));
        metadata.insert("score".into(), json!(8.5));
        metadata.insert("tier".into(), json!("gold"));
        metadata.insert("flag".into(), json!(true));
        metadata.insert("components".into(), json!(["api", "ui"]));
        metadata.insert("big_neg".into(), json!(-5));
        metadata.insert("big_pos".into(), json!(u64::MAX));
        IcmWorkItem {
            id: "WI-1".into(),
            title: "Test item".into(),
            objective: String::new(),
            work_type: "feature".into(),
            tags: vec!["icm".into(), "backend".into()],
            metadata,
            active_run_id: Some("run-1".into()),
            created_at: ts(),
            updated_at: ts(),
        }
    }

    fn sample_result() -> NodeResult {
        let mut data = BTreeMap::new();
        data.insert("severity".into(), json!("high"));
        data.insert("error_count".into(), json!(3));
        data.insert("labels".into(), json!(["regression", "urgent"]));
        data.insert("summary".into(), json!("found 3 failing checks"));
        NodeResult {
            outcome: "needs_review".into(),
            data,
            artifact_digests: BTreeMap::new(),
            candidate_digest: "sha256:abc".into(),
            actor_id: Some("agent".into()),
            actor_role: None,
            summary: String::new(),
            completed_at: ts(),
        }
    }

    fn make_task(id: &str, status: ManagedTaskStatus) -> ManagedTask {
        ManagedTask {
            meta: ManagedTaskMeta {
                id: id.into(),
                title: format!("Task {id}"),
                status,
                priority: ManagedTaskPriority::Medium,
                severity: crate::model::ManagedTaskSeverity::Minor,
                order: None,
                auto_work: true,
                agent_config: crate::model::ManagedTaskAgentConfig::default(),
                origin_node_id: "plan".into(),
                origin_attempt: 1,
                origin_epoch: 1,
                executor_node_id: None,
                task_group: None,
                target_repo: None,
                target_paths: vec![],
                depends_on: vec![],
                retained_in_epoch: None,
                scope_exceptions: vec![],
                created_at: ts(),
                updated_at: ts(),
            },
            body: String::new(),
        }
    }

    fn make_ctx<'a>(
        work_item: &'a IcmWorkItem,
        result: Option<&'a NodeResult>,
        governance_state: GovernanceState,
        tasks: &'a [ManagedTask],
        trunks: Option<&'a BTreeMap<String, TrunkState>>,
        artifact_exists: &'a dyn Fn(&str) -> bool,
    ) -> EvalContext<'a> {
        EvalContext {
            work_item,
            result,
            governance_state,
            tasks,
            trunks,
            artifact_exists,
        }
    }

    fn cmp(field: &str, op: ConditionOp, value: Option<Value>) -> ConditionExpr {
        ConditionExpr::Compare {
            field: field.into(),
            op,
            value,
        }
    }

    #[test]
    fn always_all_any_not_and_artifact_exists() {
        let wi = sample_work_item();
        let exists = |path: &str| path == "spec/spec.md";
        let ctx = make_ctx(&wi, None, GovernanceState::NotRequired, &[], None, &exists);

        assert!(evaluate_condition(&ConditionExpr::Always, &ctx));
        assert!(evaluate_condition(
            &ConditionExpr::All { conditions: vec![] },
            &ctx
        ));
        assert!(!evaluate_condition(
            &ConditionExpr::Any { conditions: vec![] },
            &ctx
        ));

        assert!(evaluate_condition(
            &ConditionExpr::ArtifactExists {
                node_id: "spec".into(),
                path: "spec.md".into(),
            },
            &ctx
        ));
        assert!(!evaluate_condition(
            &ConditionExpr::ArtifactExists {
                node_id: "spec".into(),
                path: "missing.md".into(),
            },
            &ctx
        ));

        assert!(evaluate_condition(
            &ConditionExpr::All {
                conditions: vec![
                    ConditionExpr::Always,
                    cmp(
                        "work_item.work_type",
                        ConditionOp::Eq,
                        Some(json!("feature"))
                    ),
                ],
            },
            &ctx
        ));
        assert!(!evaluate_condition(
            &ConditionExpr::All {
                conditions: vec![
                    ConditionExpr::Always,
                    cmp("work_item.work_type", ConditionOp::Eq, Some(json!("bug"))),
                ],
            },
            &ctx
        ));
        assert!(evaluate_condition(
            &ConditionExpr::Any {
                conditions: vec![
                    cmp("work_item.work_type", ConditionOp::Eq, Some(json!("bug"))),
                    ConditionExpr::ArtifactExists {
                        node_id: "spec".into(),
                        path: "spec.md".into(),
                    },
                ],
            },
            &ctx
        ));
        assert!(!evaluate_condition(
            &ConditionExpr::Not {
                condition: Box::new(ConditionExpr::Always),
            },
            &ctx
        ));
    }

    #[test]
    fn governance_decision_all_states_independent_of_result() {
        let wi = sample_work_item();
        let res = sample_result();
        let no_artifacts = |_: &str| false;

        let cases = [
            (GovernanceState::Approved, "approved"),
            (GovernanceState::Rejected, "rejected"),
            (GovernanceState::RevisionRequested, "revision_requested"),
            (GovernanceState::Pending, "pending"),
            (GovernanceState::NotRequired, "not_required"),
        ];

        for (state, expected) in cases {
            let ctx = make_ctx(&wi, Some(&res), state, &[], None, &no_artifacts);
            assert!(evaluate_condition(
                &cmp(
                    "governance.decision",
                    ConditionOp::Eq,
                    Some(json!(expected))
                ),
                &ctx
            ));
            // Result outcome remains intact regardless of governance state.
            assert!(evaluate_condition(
                &cmp(
                    "result.outcome",
                    ConditionOp::Eq,
                    Some(json!("needs_review"))
                ),
                &ctx
            ));
            for (_, other) in cases {
                if other != expected {
                    assert!(!evaluate_condition(
                        &cmp("governance.decision", ConditionOp::Eq, Some(json!(other))),
                        &ctx
                    ));
                    assert!(evaluate_condition(
                        &cmp("governance.decision", ConditionOp::Neq, Some(json!(other))),
                        &ctx
                    ));
                }
            }
        }
    }

    #[test]
    fn work_item_and_result_namespaces() {
        let wi = sample_work_item();
        let res = sample_result();
        let no_artifacts = |_: &str| false;

        let ctx = make_ctx(
            &wi,
            Some(&res),
            GovernanceState::Approved,
            &[],
            None,
            &no_artifacts,
        );
        assert!(evaluate_condition(
            &cmp(
                "work_item.work_type",
                ConditionOp::Eq,
                Some(json!("feature"))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp("work_item.tags", ConditionOp::Contains, Some(json!("icm"))),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.tags",
                ConditionOp::Contains,
                Some(json!("mobile"))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.tier",
                ConditionOp::Eq,
                Some(json!("gold"))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.components",
                ConditionOp::Contains,
                Some(json!("api"))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "result.outcome",
                ConditionOp::Eq,
                Some(json!("needs_review"))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp("result.data.severity", ConditionOp::Eq, Some(json!("high"))),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp("result.data.error_count", ConditionOp::Eq, Some(json!(3))),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "result.data.labels",
                ConditionOp::Contains,
                Some(json!("urgent"))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "result.data.summary",
                ConditionOp::Contains,
                Some(json!("failing checks"))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp("work_item.metadata.", ConditionOp::Exists, None),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp("result.data.", ConditionOp::Exists, None),
            &ctx
        ));

        // When result is absent, result.* fields resolve to None.
        let ctx_no_res = make_ctx(
            &wi,
            None,
            GovernanceState::Pending,
            &[],
            None,
            &no_artifacts,
        );
        assert!(evaluate_condition(
            &cmp("result.outcome", ConditionOp::NotExists, None),
            &ctx_no_res
        ));
        assert!(!evaluate_condition(
            &cmp("result.outcome", ConditionOp::Exists, None),
            &ctx_no_res
        ));
        assert!(!evaluate_condition(
            &cmp("result.data.severity", ConditionOp::Neq, Some(json!("low"))),
            &ctx_no_res
        ));
    }

    #[test]
    fn tasks_namespace_counts_and_open_definition() {
        let wi = sample_work_item();
        let no_artifacts = |_: &str| false;

        let empty_ctx = make_ctx(
            &wi,
            None,
            GovernanceState::NotRequired,
            &[],
            None,
            &no_artifacts,
        );
        assert!(evaluate_condition(
            &cmp("tasks.count", ConditionOp::Eq, Some(json!(0))),
            &empty_ctx
        ));
        assert!(evaluate_condition(
            &cmp("tasks.done_count", ConditionOp::Eq, Some(json!(0))),
            &empty_ctx
        ));
        assert!(evaluate_condition(
            &cmp("tasks.open_count", ConditionOp::Eq, Some(json!(0))),
            &empty_ctx
        ));
        assert!(evaluate_condition(
            &cmp("tasks.has_open", ConditionOp::Eq, Some(json!(false))),
            &empty_ctx
        ));

        let tasks = vec![
            make_task("T-1", ManagedTaskStatus::Open),
            make_task("T-2", ManagedTaskStatus::Assigned),
            make_task("T-3", ManagedTaskStatus::InProgress),
            make_task("T-4", ManagedTaskStatus::InReview),
            make_task("T-5", ManagedTaskStatus::Blocked),
            make_task("T-6", ManagedTaskStatus::ReconciliationRequired),
            make_task("T-7", ManagedTaskStatus::Done),
            make_task("T-8", ManagedTaskStatus::Done),
            make_task("T-9", ManagedTaskStatus::Cancelled),
        ];
        let ctx = make_ctx(
            &wi,
            None,
            GovernanceState::NotRequired,
            &tasks,
            None,
            &no_artifacts,
        );
        assert!(evaluate_condition(
            &cmp("tasks.count", ConditionOp::Eq, Some(json!(9))),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp("tasks.done_count", ConditionOp::Eq, Some(json!(2))),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp("tasks.open_count", ConditionOp::Eq, Some(json!(6))),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp("tasks.has_open", ConditionOp::Eq, Some(json!(true))),
            &ctx
        ));

        let terminal_only = vec![
            make_task("T-1", ManagedTaskStatus::Done),
            make_task("T-2", ManagedTaskStatus::Cancelled),
        ];
        let terminal_ctx = make_ctx(
            &wi,
            None,
            GovernanceState::NotRequired,
            &terminal_only,
            None,
            &no_artifacts,
        );
        assert!(evaluate_condition(
            &cmp("tasks.count", ConditionOp::Eq, Some(json!(2))),
            &terminal_ctx
        ));
        assert!(evaluate_condition(
            &cmp("tasks.done_count", ConditionOp::Eq, Some(json!(1))),
            &terminal_ctx
        ));
        assert!(evaluate_condition(
            &cmp("tasks.open_count", ConditionOp::Eq, Some(json!(0))),
            &terminal_ctx
        ));
        assert!(evaluate_condition(
            &cmp("tasks.has_open", ConditionOp::Eq, Some(json!(false))),
            &terminal_ctx
        ));
    }

    #[test]
    fn trunks_all_integrated_semantics() {
        let wi = sample_work_item();
        let no_artifacts = |_: &str| false;

        // None -> true
        let ctx_none = make_ctx(
            &wi,
            None,
            GovernanceState::NotRequired,
            &[],
            None,
            &no_artifacts,
        );
        assert!(evaluate_condition(
            &cmp("trunks.all_integrated", ConditionOp::Eq, Some(json!(true))),
            &ctx_none
        ));

        // Empty map -> true
        let empty = BTreeMap::new();
        let ctx_empty = make_ctx(
            &wi,
            None,
            GovernanceState::NotRequired,
            &[],
            Some(&empty),
            &no_artifacts,
        );
        assert!(evaluate_condition(
            &cmp("trunks.all_integrated", ConditionOp::Eq, Some(json!(true))),
            &ctx_empty
        ));

        // All integrated or with handoff PR -> true
        let mut ok_trunks = BTreeMap::new();
        ok_trunks.insert(
            "api".into(),
            TrunkState {
                repo: "api".into(),
                base_branch: "main".into(),
                trunk_branch: "icm/trunk/r1".into(),
                merged_tasks: vec!["T-1".into()],
                integrated: true,
                handoff_pr_url: None,
                verification: None,
            },
        );
        ok_trunks.insert(
            "web".into(),
            TrunkState {
                repo: "web".into(),
                base_branch: "main".into(),
                trunk_branch: "icm/trunk/r1".into(),
                merged_tasks: vec!["T-2".into()],
                integrated: false,
                handoff_pr_url: Some("https://example.invalid/pr/1".into()),
                verification: None,
            },
        );
        let ctx_ok = make_ctx(
            &wi,
            None,
            GovernanceState::NotRequired,
            &[],
            Some(&ok_trunks),
            &no_artifacts,
        );
        assert!(evaluate_condition(
            &cmp("trunks.all_integrated", ConditionOp::Eq, Some(json!(true))),
            &ctx_ok
        ));

        // One trunk neither integrated nor handed off -> false
        let mut pending_trunks = ok_trunks;
        pending_trunks.insert(
            "worker".into(),
            TrunkState {
                repo: "worker".into(),
                base_branch: "main".into(),
                trunk_branch: "icm/trunk/r1".into(),
                merged_tasks: vec!["T-3".into()],
                integrated: false,
                handoff_pr_url: None,
                verification: None,
            },
        );
        let ctx_pending = make_ctx(
            &wi,
            None,
            GovernanceState::NotRequired,
            &[],
            Some(&pending_trunks),
            &no_artifacts,
        );
        assert!(evaluate_condition(
            &cmp("trunks.all_integrated", ConditionOp::Eq, Some(json!(false))),
            &ctx_pending
        ));
    }

    #[test]
    fn trunks_are_verified_once_every_trunk_with_work_has_an_acceptable_check() {
        let wi = sample_work_item();
        let no_artifacts = |_: &str| false;
        let trunk = |merged: &[&str], outcome: Option<VerificationOutcome>| TrunkState {
            repo: "api".into(),
            base_branch: "main".into(),
            trunk_branch: "icm/trunk/r1".into(),
            merged_tasks: merged.iter().map(ToString::to_string).collect(),
            integrated: false,
            handoff_pr_url: None,
            verification: outcome.map(|outcome| TrunkVerification {
                outcome,
                commit: "abc".into(),
                command: None,
                exit_code: None,
                output: None,
                checked_at: chrono::DateTime::UNIX_EPOCH,
            }),
        };
        for (merged, outcome, expected) in [
            (&["T-1"][..], Some(VerificationOutcome::Passed), true),
            (&["T-1"][..], Some(VerificationOutcome::NoCommand), true),
            (&["T-1"][..], Some(VerificationOutcome::Failed), false),
            (&["T-1"][..], None, false),
            // Nothing was merged, so there is nothing to verify.
            (&[][..], None, true),
        ] {
            let trunks = BTreeMap::from([
                ("api".to_owned(), trunk(merged, outcome)),
                (
                    "web".to_owned(),
                    trunk(&["T-2"], Some(VerificationOutcome::Passed)),
                ),
            ]);
            let ctx = make_ctx(
                &wi,
                None,
                GovernanceState::NotRequired,
                &[],
                Some(&trunks),
                &no_artifacts,
            );
            assert_eq!(
                evaluate_condition(
                    &cmp("trunks.all_verified", ConditionOp::Eq, Some(json!(true))),
                    &ctx
                ),
                expected,
                "{merged:?} {outcome:?}"
            );
        }
    }

    #[test]
    fn all_comparison_operators_and_missing_field_rules() {
        let wi = sample_work_item();
        let res = sample_result();
        let no_artifacts = |_: &str| false;
        let ctx = make_ctx(
            &wi,
            Some(&res),
            GovernanceState::Approved,
            &[],
            None,
            &no_artifacts,
        );

        // Eq / Neq
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Eq,
                Some(json!(2))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp("work_item.metadata.priority", ConditionOp::Eq, None),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Neq,
                Some(json!(3))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Neq,
                Some(json!(2))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp("work_item.metadata.priority", ConditionOp::Neq, None),
            &ctx
        ));
        // Missing field must return false for Neq and NotIn.
        assert!(!evaluate_condition(
            &cmp(
                "work_item.metadata.missing",
                ConditionOp::Neq,
                Some(json!("x"))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp("unknown.field", ConditionOp::Neq, Some(json!("x"))),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.metadata.missing",
                ConditionOp::NotIn,
                Some(json!(["x"]))
            ),
            &ctx
        ));

        // Exists / NotExists
        assert!(evaluate_condition(
            &cmp("work_item.metadata.tier", ConditionOp::Exists, None),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp("work_item.metadata.tier", ConditionOp::NotExists, None),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp("work_item.metadata.missing", ConditionOp::Exists, None),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp("work_item.metadata.missing", ConditionOp::NotExists, None),
            &ctx
        ));

        // In / NotIn
        assert!(evaluate_condition(
            &cmp(
                "work_item.work_type",
                ConditionOp::In,
                Some(json!(["feature", "spike"]))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp("work_item.work_type", ConditionOp::In, Some(json!(["bug"]))),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.work_type",
                ConditionOp::In,
                Some(json!("feature"))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.work_type",
                ConditionOp::NotIn,
                Some(json!(["bug", "chore"]))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.work_type",
                ConditionOp::NotIn,
                Some(json!(["feature", "bug"]))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.work_type",
                ConditionOp::NotIn,
                Some(json!("bug"))
            ),
            &ctx
        ));

        // Numeric comparisons (int, float, mixed, negative vs u64::MAX)
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Gt,
                Some(json!(1))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Gt,
                Some(json!(2))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Gte,
                Some(json!(2))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Lt,
                Some(json!(3))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Lt,
                Some(json!(2))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Lte,
                Some(json!(2))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp("work_item.metadata.score", ConditionOp::Gt, Some(json!(8))),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.score",
                ConditionOp::Lt,
                Some(json!(9.0))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.big_neg",
                ConditionOp::Lt,
                Some(json!(u64::MAX))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.big_pos",
                ConditionOp::Gt,
                Some(json!(-1))
            ),
            &ctx
        ));
        // Exact u64 comparison above 2^53 precision threshold.
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.big_pos",
                ConditionOp::Gt,
                Some(json!(u64::MAX - 1))
            ),
            &ctx
        ));

        // String ordering
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.tier",
                ConditionOp::Gt,
                Some(json!("bronze"))
            ),
            &ctx
        ));
        assert!(evaluate_condition(
            &cmp(
                "work_item.metadata.tier",
                ConditionOp::Lt,
                Some(json!("platinum"))
            ),
            &ctx
        ));

        // Non-orderable / mismatched types return false
        assert!(!evaluate_condition(
            &cmp(
                "work_item.metadata.flag",
                ConditionOp::Gt,
                Some(json!(false))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Gt,
                Some(json!("1"))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp(
                "work_item.metadata.missing",
                ConditionOp::Lt,
                Some(json!(10))
            ),
            &ctx
        ));

        // Contains type mismatch returns false
        assert!(!evaluate_condition(
            &cmp(
                "work_item.metadata.priority",
                ConditionOp::Contains,
                Some(json!(2))
            ),
            &ctx
        ));
        assert!(!evaluate_condition(
            &cmp("work_item.work_type", ConditionOp::Contains, Some(json!(1))),
            &ctx
        ));
    }

    #[test]
    fn compound_routing_expression() {
        let wi = sample_work_item();
        let res = sample_result();
        let tasks = vec![make_task("T-1", ManagedTaskStatus::Done)];
        let mut trunks = BTreeMap::new();
        trunks.insert(
            "api".into(),
            TrunkState {
                repo: "api".into(),
                base_branch: "main".into(),
                trunk_branch: "icm/trunk/r1".into(),
                merged_tasks: vec!["T-1".into()],
                integrated: true,
                handoff_pr_url: None,
                verification: None,
            },
        );
        let artifacts = |k: &str| k == "delivery/delivery-record.md";
        let ctx = make_ctx(
            &wi,
            Some(&res),
            GovernanceState::Approved,
            &tasks,
            Some(&trunks),
            &artifacts,
        );

        let ready_to_deliver = ConditionExpr::All {
            conditions: vec![
                cmp(
                    "governance.decision",
                    ConditionOp::Eq,
                    Some(json!("approved")),
                ),
                cmp("tasks.has_open", ConditionOp::Eq, Some(json!(false))),
                cmp("trunks.all_integrated", ConditionOp::Eq, Some(json!(true))),
                ConditionExpr::ArtifactExists {
                    node_id: "delivery".into(),
                    path: "delivery-record.md".into(),
                },
            ],
        };
        assert!(evaluate_condition(&ready_to_deliver, &ctx));
    }
}
