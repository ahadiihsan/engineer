use crate::error::{EngineerError, Result};
use crate::state::{append_revision_log, sync_artifact_index, Gate, Stage, WorkItem};

fn stage_rank(stage: Stage) -> u8 {
    match stage {
        Stage::Triage => 0,
        Stage::Brief => 1,
        Stage::Spec => 2,
        Stage::Design => 3,
        Stage::Tickets => 4,
        Stage::Dev => 5,
        Stage::Verification => 6,
        Stage::Delivery => 7,
    }
}

/// Halts the current stage, writes `rewind-request.md`, and sets `gate: rewind_required`.
pub fn request_rewind(item: &mut WorkItem, target_stage: Stage, reason: &str) -> Result<()> {
    if item.readme.meta.draft {
        return Err(EngineerError::InvalidTransition(
            "cannot request rewind on a draft work item".to_string(),
        ));
    }
    let current = item.readme.meta.stage;
    if stage_rank(target_stage) >= stage_rank(current) {
        return Err(EngineerError::InvalidTransition(format!(
            "cannot rewind from `{current}` to `{target_stage}` (target must precede current stage)"
        )));
    }
    let rewind_path = item.dir.join("rewind-request.md");

    let target_doc = match target_stage {
        Stage::Brief => "brief.md",
        Stage::Spec => "spec.md",
        Stage::Design => "design.md",
        Stage::Tickets => "tickets/*.md",
        _ => "README.md",
    };

    let content = format!(
        "# Rewind Request: {} -> {}\n\n## Reason\n{}\n\n## Proposed Patch\n```diff\n- (describe lines to remove in {})\n+ (describe lines to add in {})\n```\n",
        current,
        target_stage,
        reason,
        target_doc,
        target_doc
    );

    crate::config::write_atomic(&rewind_path, content.as_bytes())?;

    item.readme.meta.gate = Gate::RewindRequired;
    item.readme.meta.rewind_target = Some(target_stage);
    sync_artifact_index(item);
    append_revision_log(
        &mut item.readme.body,
        &format!("[{current} -> rewind]"),
        reason,
    );
    item.save_readme()
}

/// Resolves an active `rewind-request.md` by applying the rewind or overriding it.
pub fn resolve_rewind(item: &mut WorkItem, apply: bool) -> Result<Stage> {
    if item.readme.meta.gate != Gate::RewindRequired {
        return Err(EngineerError::InvalidTransition(
            "no active rewind request (gate is not `rewind_required`)".to_string(),
        ));
    }

    let target = item.readme.meta.rewind_target.ok_or_else(|| {
        EngineerError::InvalidTransition("`rewind_target` is missing in README.md".to_string())
    })?;

    let rewind_path = item.dir.join("rewind-request.md");
    if apply {
        let mut log_note = "Approved upstream rewind.".to_string();
        if rewind_path.exists() {
            let evidence_dir = item.dir.join(crate::state::EVIDENCE_DIR);
            std::fs::create_dir_all(&evidence_dir).map_err(|source| EngineerError::Io {
                path: evidence_dir.clone(),
                source,
            })?;
            let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
            let mut archive_name = format!("rewind-{target}-{stamp}.md");
            let mut archive_path = evidence_dir.join(&archive_name);
            let mut counter = 2u32;
            while archive_path.exists() {
                archive_name = format!("rewind-{target}-{stamp}-{counter}.md");
                archive_path = evidence_dir.join(&archive_name);
                counter += 1;
            }
            std::fs::rename(&rewind_path, &archive_path).map_err(|source| EngineerError::Io {
                path: archive_path.clone(),
                source,
            })?;
            log_note = format!(
                "Approved upstream rewind. Archived request to `{}/{}`.",
                crate::state::EVIDENCE_DIR,
                archive_name
            );
        }
        item.readme.meta.stage = target;
        append_revision_log(
            &mut item.readme.body,
            &format!("[rewind -> {target}]"),
            &log_note,
        );
    } else {
        if rewind_path.exists() {
            std::fs::remove_file(&rewind_path).map_err(|source| EngineerError::Io {
                path: rewind_path,
                source,
            })?;
        }
        append_revision_log(
            &mut item.readme.body,
            "[rewind -> override]",
            "Kept original upstream artifact.",
        );
    }

    item.readme.meta.gate = Gate::Pending;
    item.readme.meta.rewind_target = None;
    sync_artifact_index(item);
    item.save_readme()?;

    Ok(item.readme.meta.stage)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::init_workspace;
    use crate::state::{create_work_item, WorkType};
    use tempfile::TempDir;

    #[test]
    fn resolve_rewind_archives_request_into_evidence_on_apply() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "api", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "FEAT-5", "Rewind test", WorkType::Feature).unwrap();
        item.readme.meta.stage = Stage::Design;
        item.save_readme().unwrap();

        request_rewind(&mut item, Stage::Spec, "Missing enum value").unwrap();
        assert_eq!(item.readme.meta.gate, Gate::RewindRequired);
        assert!(item.dir.join("rewind-request.md").exists());

        let new_stage = resolve_rewind(&mut item, true).unwrap();
        assert_eq!(new_stage, Stage::Spec);
        assert_eq!(item.readme.meta.gate, Gate::Pending);
        assert_eq!(item.readme.meta.rewind_target, None);
        assert!(!item.dir.join("rewind-request.md").exists());

        let evidence = crate::state::list_evidence_files(&item);
        assert_eq!(evidence.len(), 1);
        assert!(evidence[0].starts_with("evidence/rewind-spec-"));
        let archived = std::fs::read_to_string(item.dir.join(&evidence[0])).unwrap();
        assert!(archived.contains("Missing enum value"));
        assert!(item.readme.body.contains(&evidence[0]));
    }

    #[test]
    fn resolve_rewind_deletes_request_on_override() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "api", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "FEAT-6", "Override test", WorkType::Feature).unwrap();
        item.readme.meta.stage = Stage::Design;
        item.save_readme().unwrap();

        request_rewind(&mut item, Stage::Spec, "False alarm").unwrap();
        let new_stage = resolve_rewind(&mut item, false).unwrap();
        assert_eq!(new_stage, Stage::Design);
        assert_eq!(item.readme.meta.gate, Gate::Pending);
        assert!(!item.dir.join("rewind-request.md").exists());
        assert!(crate::state::list_evidence_files(&item).is_empty());
    }
}
