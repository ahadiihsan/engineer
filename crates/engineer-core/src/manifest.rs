use std::path::PathBuf;

use serde::Serialize;

use crate::config::{TargetRepo, WorkspaceConfig};
use crate::error::Result;
use crate::playbook::{resolve_prompt, PromptSource};
use crate::sessions::list_attachments;
use crate::state::{list_evidence_files, Gate, Stage, WorkItem};

/// Target repository scope mounted for the current stage.
#[derive(Debug, Clone, Serialize)]
pub struct TargetMount {
    pub name: String,
    pub path: PathBuf,
    pub base_branch: String,
    pub read_only: bool,
    pub target_paths: Vec<String>,
}

/// Deterministic ICM context manifest for a single stateless stage execution.
#[derive(Debug, Clone, Serialize)]
pub struct ContextManifest {
    pub work_item_id: String,
    pub stage: Stage,
    pub gate: Gate,
    pub active_ticket: Option<String>,
    pub mounted_files: Vec<PathBuf>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reference_files: Vec<PathBuf>,
    pub excluded_contexts: Vec<String>,
    pub targets: Vec<TargetMount>,
    pub prompt_source: PromptSource,
    pub prompt: String,
}

/// Builds the strictly bounded ICM Context Manifest for `item`'s current stage.
pub fn build_context_manifest(ws: &WorkspaceConfig, item: &WorkItem) -> Result<ContextManifest> {
    let stage = item.readme.meta.stage;
    let gate = item.readme.meta.gate;
    let active_ticket = item.readme.meta.active_ticket.clone();

    let mut mounted_files = Vec::new();
    let mut reference_files = Vec::new();
    let mut excluded_contexts = vec!["other active-work/* folders".to_string()];
    let mut targets = Vec::new();

    match stage {
        Stage::Triage => {
            push_if_exists(&mut mounted_files, item.readme_path());
            push_if_exists(&mut mounted_files, item.dir.join("inquiry.md"));
            push_evidence_files(&mut mounted_files, item);
            push_attachment_files(&mut mounted_files, item);
            excluded_contexts.push("raw unbounded logs > 15k tokens".to_string());
            targets = read_only_targets(&ws.targets);
        }
        Stage::Brief => {
            push_if_exists(&mut mounted_files, item.readme_path());
            push_if_exists(&mut mounted_files, item.dir.join("inquiry.md"));
            push_if_exists(&mut mounted_files, item.dir.join("brief.md"));
            push_evidence_files(&mut mounted_files, item);
            push_attachment_files(&mut mounted_files, item);
            push_if_exists(
                &mut mounted_files,
                ws.artifacts_dir.join("architecture/index.md"),
            );
            excluded_contexts.push("target_repo implementation files".to_string());
        }
        Stage::Spec => {
            push_if_exists(&mut mounted_files, item.readme_path());
            push_if_exists(&mut mounted_files, item.dir.join("brief.md"));
            push_evidence_files(&mut mounted_files, item);
            push_attachment_files(&mut mounted_files, item);
            push_if_exists(&mut reference_files, item.dir.join("inquiry.md"));
            excluded_contexts.push("raw logs & interview transcripts".to_string());
        }
        Stage::Design => {
            push_if_exists(&mut mounted_files, item.readme_path());
            push_if_exists(&mut mounted_files, item.dir.join("spec.md"));
            push_evidence_files(&mut mounted_files, item);
            push_attachment_files(&mut mounted_files, item);
            push_if_exists(&mut reference_files, item.dir.join("inquiry.md"));
            push_if_exists(&mut reference_files, item.dir.join("brief.md"));
            excluded_contexts.push("raw interview transcripts".to_string());
            targets = read_only_targets(&ws.targets);
        }
        Stage::Tickets => {
            push_if_exists(&mut mounted_files, item.readme_path());
            let spec_path = item.dir.join("spec.md");
            let design_path = item.dir.join("design.md");
            if design_path.exists() {
                push_if_exists(&mut mounted_files, spec_path);
                mounted_files.push(design_path);
                push_evidence_files(&mut mounted_files, item);
                push_attachment_files(&mut mounted_files, item);
                excluded_contexts.push("brief.md & raw logs".to_string());
            } else {
                // Fast-tracked (bypassed) path: no spec/design exists, so mount brief.md if present.
                push_if_exists(&mut mounted_files, item.dir.join("brief.md"));
                push_evidence_files(&mut mounted_files, item);
                push_attachment_files(&mut mounted_files, item);
                excluded_contexts.push("raw logs".to_string());
            }
            targets = read_only_targets(&ws.targets);
        }
        Stage::Dev => {
            if let Some(ticket_name) = &active_ticket {
                let ticket_path = item.dir.join("tickets").join(ticket_name);
                push_if_exists(&mut mounted_files, ticket_path.clone());
                if let Ok(tickets) = item.load_tickets() {
                    if let Some((_, doc)) = tickets.iter().find(|(n, _)| n == ticket_name) {
                        if let Ok(target) = ws.target(&doc.meta.target_repo) {
                            targets.push(TargetMount {
                                name: target.name.clone(),
                                path: target.path.clone(),
                                base_branch: target.base_branch.clone(),
                                read_only: false,
                                target_paths: doc.meta.target_paths.clone(),
                            });
                        }
                    }
                }
            }
            push_if_exists(&mut mounted_files, item.dir.join("design.md"));
            excluded_contexts.push("brief.md, spec.md, and sibling tickets/*".to_string());
        }
        Stage::Verification => {
            push_if_exists(&mut mounted_files, item.dir.join("spec.md"));
            push_if_exists(&mut mounted_files, item.dir.join("design.md"));
            if let Some(ticket_name) = &active_ticket {
                push_if_exists(
                    &mut mounted_files,
                    item.dir.join("tickets").join(ticket_name),
                );
            }
            push_if_exists(&mut mounted_files, item.dir.join("verification-report.md"));
            excluded_contexts.push("brief.md & sibling tickets/*".to_string());
            targets = read_only_targets(&ws.targets);
        }
        Stage::Delivery => {
            push_if_exists(&mut mounted_files, item.readme_path());
            push_if_exists(&mut mounted_files, item.dir.join("design.md"));
            excluded_contexts.push("raw logs & intermediate diffs".to_string());
        }
    }

    let (prompt, prompt_source) = resolve_prompt(ws, stage)?;

    Ok(ContextManifest {
        work_item_id: item.readme.meta.id.clone(),
        stage,
        gate,
        active_ticket,
        mounted_files,
        reference_files,
        excluded_contexts,
        targets,
        prompt_source,
        prompt,
    })
}

fn push_if_exists(out: &mut Vec<PathBuf>, path: PathBuf) {
    if path.exists() {
        out.push(path);
    }
}

fn push_evidence_files(out: &mut Vec<PathBuf>, item: &WorkItem) {
    for rel in list_evidence_files(item) {
        out.push(item.dir.join(rel));
    }
}

fn push_attachment_files(out: &mut Vec<PathBuf>, item: &WorkItem) {
    for att in list_attachments(&item.dir) {
        out.push(att.path);
    }
}

fn read_only_targets(targets: &[TargetRepo]) -> Vec<TargetMount> {
    targets
        .iter()
        .map(|t| TargetMount {
            name: t.name.clone(),
            path: t.path.clone(),
            base_branch: t.base_branch.clone(),
            read_only: true,
            target_paths: Vec::new(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::init_workspace;
    use crate::state::{create_work_item, WorkType};
    use tempfile::TempDir;

    #[test]
    fn dev_stage_isolates_brief_and_spec() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "api", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "FEAT-2", "Auth", WorkType::Feature).unwrap();
        std::fs::write(item.dir.join("brief.md"), "# Brief\n").unwrap();
        std::fs::write(item.dir.join("spec.md"), "# Spec\n").unwrap();
        std::fs::write(item.dir.join("design.md"), "# Design\n").unwrap();
        std::fs::create_dir_all(item.dir.join("tickets")).unwrap();
        std::fs::write(
            item.dir.join("tickets/ticket-01.md"),
            "---\nid: T-1\nparent: FEAT-2\nstatus: ready\ntarget_repo: api\ntarget_paths:\n  - src/lib.rs\n---\n# T-1\n",
        )
        .unwrap();

        item.readme.meta.stage = Stage::Dev;
        item.readme.meta.active_ticket = Some("ticket-01.md".to_string());
        item.save_readme().unwrap();

        let manifest = build_context_manifest(&ws, &item).unwrap();
        assert!(!manifest
            .mounted_files
            .iter()
            .any(|p| p.ends_with("brief.md")));
        assert!(!manifest
            .mounted_files
            .iter()
            .any(|p| p.ends_with("spec.md")));
        assert!(manifest
            .mounted_files
            .iter()
            .any(|p| p.ends_with("ticket-01.md")));
        assert_eq!(manifest.targets.len(), 1);
        assert!(!manifest.targets[0].read_only);
    }

    #[test]
    fn triage_evidence_is_mounted_across_triage_and_planning_stages() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "api", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "BUG-3", "500 on login", WorkType::Issue).unwrap();
        std::fs::create_dir_all(item.dir.join("evidence")).unwrap();
        std::fs::write(item.dir.join("evidence/01-logs.md"), "# Logs\n").unwrap();
        std::fs::write(item.dir.join("brief.md"), "# Brief\n").unwrap();
        std::fs::write(item.dir.join("spec.md"), "# Spec\n").unwrap();

        for stage in [
            Stage::Triage,
            Stage::Brief,
            Stage::Spec,
            Stage::Design,
            Stage::Tickets,
        ] {
            item.readme.meta.stage = stage;
            let manifest = build_context_manifest(&ws, &item).unwrap();
            assert!(
                manifest
                    .mounted_files
                    .iter()
                    .any(|p| p.ends_with("evidence/01-logs.md")),
                "expected evidence/01-logs.md mounted in stage {stage}"
            );
        }
    }

    #[test]
    fn spec_and_design_expose_upstream_artifacts_as_reference_files() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "api", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "FEAT-9", "Payments", WorkType::Feature).unwrap();
        std::fs::write(item.dir.join("inquiry.md"), "# Inquiry\n").unwrap();
        std::fs::write(item.dir.join("brief.md"), "# Brief\n").unwrap();
        std::fs::write(item.dir.join("spec.md"), "# Spec\n").unwrap();

        item.readme.meta.stage = Stage::Spec;
        let spec_manifest = build_context_manifest(&ws, &item).unwrap();
        assert!(spec_manifest
            .mounted_files
            .iter()
            .any(|p| p.ends_with("brief.md")));
        assert!(!spec_manifest
            .mounted_files
            .iter()
            .any(|p| p.ends_with("inquiry.md")));
        assert!(spec_manifest
            .reference_files
            .iter()
            .any(|p| p.ends_with("inquiry.md")));

        item.readme.meta.stage = Stage::Design;
        let design_manifest = build_context_manifest(&ws, &item).unwrap();
        assert!(design_manifest
            .mounted_files
            .iter()
            .any(|p| p.ends_with("spec.md")));
        assert!(!design_manifest
            .mounted_files
            .iter()
            .any(|p| p.ends_with("inquiry.md")));
        assert!(!design_manifest
            .mounted_files
            .iter()
            .any(|p| p.ends_with("brief.md")));
        assert!(design_manifest
            .reference_files
            .iter()
            .any(|p| p.ends_with("inquiry.md")));
        assert!(design_manifest
            .reference_files
            .iter()
            .any(|p| p.ends_with("brief.md")));

        item.readme.meta.stage = Stage::Dev;
        let dev_manifest = build_context_manifest(&ws, &item).unwrap();
        assert!(dev_manifest.reference_files.is_empty());
    }
}
