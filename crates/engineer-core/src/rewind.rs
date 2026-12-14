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
    if rewind_path.exists() {
        std::fs::remove_file(&rewind_path).map_err(|source| EngineerError::Io {
            path: rewind_path,
            source,
        })?;
    }

    if apply {
        item.readme.meta.stage = target;
        append_revision_log(
            &mut item.readme.body,
            &format!("[rewind -> {target}]"),
            "Approved upstream rewind.",
        );
    } else {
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
