//! A step reads the documents of earlier steps that it names as inputs, and no others.

use std::fs;
use std::path::PathBuf;

use engineer_icm::context::{resolve_inputs, resolve_reference_file, sha256_digest};
use engineer_icm::error::IcmError;
use engineer_icm::model::{ContextSnapshot, InputResolutionStatus, NodeDef, WorkflowRun};
use serde_json::json;
use tempfile::TempDir;

struct Plan {
    _tmp: TempDir,
    run_dir: PathBuf,
    document: PathBuf,
}

/// The folder of a run in which the step `plan` wrote `plan.md`, and a note that nobody asked for.
fn finished_plan() -> Plan {
    let tmp = TempDir::new().expect("tmp");
    let run_dir = fs::canonicalize(tmp.path()).expect("run folder");
    let artifacts = run_dir.join("attempts/plan/attempt-1/artifacts");
    fs::create_dir_all(&artifacts).expect("artifacts");
    fs::write(artifacts.join("notes.md"), "Not for others").expect("note");
    let document = artifacts.join("plan.md");
    fs::write(&document, "Join the names").expect("plan");
    Plan {
        _tmp: tmp,
        run_dir,
        document,
    }
}

/// What the step `build` was given when it started, with `plan.md` as its input.
fn context(plan: &Plan, status: &str, hard_excluded: &[&str]) -> ContextSnapshot {
    serde_json::from_value(json!({
        "node_id": "build",
        "attempt": 1,
        "epoch": 1,
        "fresh_session": true,
        "session_isolation": "enforced",
        "hard_excluded_paths": hard_excluded,
        "inputs": [{
            "node_id": "plan",
            "path": "plan.md",
            "required": true,
            "status": status,
            "producer_attempt": 1,
            "producer_epoch": 1,
            "resolved_path": plan.document,
            "sha256": sha256_digest(b"Join the names"),
        }],
        "resolved_at": "2026-12-26T08:00:00Z",
    }))
    .expect("context")
}

fn read(plan: &Plan, context: &ContextSnapshot, name: &str) -> Result<(PathBuf, bool), IcmError> {
    resolve_reference_file(context, name, std::slice::from_ref(&plan.run_dir))
}

#[test]
fn an_input_can_be_read_by_its_name_or_its_path() {
    let plan = finished_plan();
    let context = context(&plan, "resolved", &[]);
    let expected = (plan.document.clone(), false);

    let path = plan.document.to_string_lossy();
    for name in ["artifact:plan:plan.md", path.as_ref()] {
        assert_eq!(read(&plan, &context, name).expect(name), expected);
    }
}

#[test]
fn a_document_that_changed_since_the_start_is_reported() {
    let plan = finished_plan();
    let context = context(&plan, "resolved", &[]);
    fs::write(&plan.document, "Something else").expect("change");

    let (_, has_changed) = read(&plan, &context, "artifact:plan:plan.md").expect("read");
    assert!(has_changed);
}

#[test]
fn nothing_else_of_an_earlier_step_can_be_read() {
    let plan = finished_plan();
    let context = context(&plan, "resolved", &[]);
    let note = plan.document.with_file_name("notes.md");

    for name in [
        "artifact:plan:notes.md",
        "artifact:other:plan.md",
        note.to_str().expect("path"),
    ] {
        let refused = read(&plan, &context, name);
        assert!(
            matches!(refused, Err(IcmError::ScopeViolation(_))),
            "{name}: {refused:?}"
        );
    }
}

#[test]
fn an_input_that_is_not_approved_or_excluded_cannot_be_read() {
    let plan = finished_plan();
    for context in [
        context(&plan, "unapproved", &[]),
        context(&plan, "excluded_by_policy", &[]),
        context(&plan, "superseded", &[]),
        context(&plan, "resolved", &["plan.md"]),
    ] {
        let refused = read(&plan, &context, "artifact:plan:plan.md");
        assert!(
            matches!(refused, Err(IcmError::ScopeViolation(_))),
            "{refused:?}"
        );
    }
}

/// How `document` of the finished step `plan` is resolved for a step that names it as its input.
fn resolved(plan: &Plan, document: &str, excluded: &str) -> [InputResolutionStatus; 2] {
    let now = "2026-12-26T08:00:00Z";
    let node: NodeDef = serde_json::from_value(json!({
        "id": "build", "name": "Build", "kind": { "type": "task" },
        "participant": { "kind": "system" }, "profile": "cognitive", "requires_repo": false,
        "inputs": [{ "node_id": "plan", "path": document }],
    }))
    .expect("step");
    let run: WorkflowRun = serde_json::from_value(json!({
        "id": "run-1", "work_item_id": "wi-1", "workflow_id": "w", "workflow_scope": "workspace",
        "workflow_version": 1, "epoch": 1, "created_at": now, "updated_at": now,
        "executions": [{ "node_id": "plan", "attempt": 1, "epoch": 1, "status": "completed" }],
    }))
    .expect("run");
    let excluded = [excluded.to_owned()];
    [(&excluded[..], &[][..]), (&[][..], &excluded[..])].map(|(soft, hard)| {
        resolve_inputs(&node, &run, &plan.run_dir, soft, hard).expect("inputs")[0].status
    })
}

#[test]
fn an_input_is_excluded_however_the_policy_spells_it() {
    let plan = finished_plan();
    for spelling in ["plan.md", "plan/plan.md", "artifact:plan:plan.md"] {
        assert_eq!(
            resolved(&plan, "plan.md", spelling),
            [InputResolutionStatus::ExcludedByPolicy; 2],
            "{spelling}"
        );
    }
    assert_eq!(
        resolved(&plan, "plan.md", "artifact:other:plan.md"),
        [InputResolutionStatus::Resolved; 2]
    );
}

#[cfg(unix)]
#[test]
fn a_link_does_not_lead_around_an_exclusion() {
    let plan = finished_plan();
    let link = plan.document.with_file_name("link.md");
    std::os::unix::fs::symlink("notes.md", link).expect("link");
    for spelling in ["notes.md", "plan/notes.md", "artifact:plan:notes.md"] {
        assert_eq!(
            resolved(&plan, "link.md", spelling),
            [InputResolutionStatus::ExcludedByPolicy; 2],
            "{spelling}"
        );
    }
}
