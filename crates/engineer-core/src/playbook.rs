use std::path::PathBuf;

use crate::config::WorkspaceConfig;
use crate::error::{EngineerError, Result};
use crate::state::Stage;

/// Source of a resolved stage prompt.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PromptSource {
    Embedded,
    Ejected(PathBuf),
}

/// Returns the compiled-in workspace intake prompt for splitting raw PRDs into atomic work items.
pub fn intake_prompt() -> &'static str {
    include_str!("../prompts/intake.md")
}

/// Returns the compiled-in general workspace prompt (board-aware Engineer chat).
pub fn workspace_prompt() -> &'static str {
    include_str!("../prompts/workspace.md")
}

/// Returns the compiled-in default prompt for a stage.
pub fn default_prompt(stage: Stage) -> &'static str {
    match stage {
        Stage::Triage => include_str!("../prompts/triage.md"),
        Stage::Brief => include_str!("../prompts/brief.md"),
        Stage::Spec => include_str!("../prompts/spec.md"),
        Stage::Design => include_str!("../prompts/design.md"),
        Stage::Tickets => include_str!("../prompts/tickets.md"),
        Stage::Dev => include_str!("../prompts/dev.md"),
        Stage::Verification => include_str!("../prompts/verify.md"),
        Stage::Delivery => include_str!("../prompts/delivery.md"),
    }
}

/// Resolves the prompt for `stage`, preferring `<artifacts_dir>/playbook/<stage>.md` if ejected.
pub fn resolve_prompt(ws: &WorkspaceConfig, stage: Stage) -> Result<(String, PromptSource)> {
    let override_path = ws.playbook_dir().join(format!("{}.md", stage.as_str()));
    if override_path.exists() {
        let content =
            std::fs::read_to_string(&override_path).map_err(|source| EngineerError::Io {
                path: override_path.clone(),
                source,
            })?;
        return Ok((content, PromptSource::Ejected(override_path)));
    }
    Ok((default_prompt(stage).to_string(), PromptSource::Embedded))
}

/// Writes default playbook markdown files into `<artifacts_dir>/playbook/` for customization.
pub fn eject_playbooks(
    ws: &WorkspaceConfig,
    stage: Option<Stage>,
    force: bool,
) -> Result<Vec<PathBuf>> {
    let dir = ws.playbook_dir();
    std::fs::create_dir_all(&dir).map_err(|source| EngineerError::Io {
        path: dir.clone(),
        source,
    })?;

    let stages: Vec<Stage> = match stage {
        Some(s) => vec![s],
        None => vec![
            Stage::Triage,
            Stage::Brief,
            Stage::Spec,
            Stage::Design,
            Stage::Tickets,
            Stage::Dev,
            Stage::Verification,
            Stage::Delivery,
        ],
    };

    let mut written = Vec::new();
    for s in stages {
        let path = dir.join(format!("{}.md", s.as_str()));
        if path.exists() && !force {
            continue;
        }
        std::fs::write(&path, default_prompt(s)).map_err(|source| EngineerError::Io {
            path: path.clone(),
            source,
        })?;
        written.push(path);
    }

    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::init_workspace;
    use tempfile::TempDir;

    #[test]
    fn uses_embedded_by_default_and_ejected_when_present() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();

        let (_, src) = resolve_prompt(&ws, Stage::Spec).unwrap();
        assert_eq!(src, PromptSource::Embedded);

        let ejected = eject_playbooks(&ws, Some(Stage::Spec), false).unwrap();
        assert_eq!(ejected.len(), 1);

        std::fs::write(&ejected[0], "# Custom Spec\n").unwrap();
        let (content, src) = resolve_prompt(&ws, Stage::Spec).unwrap();
        assert_eq!(content, "# Custom Spec\n");
        assert!(matches!(src, PromptSource::Ejected(_)));
    }
}
