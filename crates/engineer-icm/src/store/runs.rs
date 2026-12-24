//! Work item, run, attempt, artifact, `decisions.md`, managed task, and execution state storage.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::error::{IcmError, Result};
use crate::model::{
    ContextSnapshot, IcmWorkItem, ManagedTask, ManagedTaskMeta, NodeResult, RunExecutionState,
    WorkflowRun,
};
use crate::paths::{sanitize_relative_path, validate_slug, verify_canonical_containment};
use crate::store::fs::{
    atomic_write, format_markdown_frontmatter, load_yaml, parse_markdown_frontmatter,
    read_bytes_not_found, read_to_string_not_found, save_yaml, save_yaml_new, RunFileLock,
};
use crate::store::IcmStore;

const WORK_ITEMS_DIR: &str = "work-items";
const WORK_ITEM_FILE: &str = "work_item.yaml";
const RUNS_DIR: &str = "runs";
const RUN_FILE: &str = "run.yaml";
const EXECUTION_STATE_FILE: &str = "execution_state.yaml";
const TASKS_DIR: &str = "tasks";
const ATTEMPTS_DIR: &str = "attempts";
const CONTEXT_SNAPSHOT_FILE: &str = "context_snapshot.yaml";
const RESULT_FILE: &str = "result.yaml";
const DECISIONS_FILE: &str = "decisions.md";
const ARTIFACTS_DIR: &str = "artifacts";

impl IcmStore {
    /// Returns `<workspace_root>/work-items/<work_item_id>`.
    pub fn work_item_dir(&self, work_item_id: &str) -> Result<PathBuf> {
        validate_slug(work_item_id)?;
        Ok(self
            .workspace_root()
            .join(WORK_ITEMS_DIR)
            .join(work_item_id))
    }

    /// Returns `<workspace_root>/work-items/<work_item_id>/runs/<run_id>`.
    pub fn run_dir(&self, work_item_id: &str, run_id: &str) -> Result<PathBuf> {
        validate_slug(run_id)?;
        Ok(self
            .work_item_dir(work_item_id)?
            .join(RUNS_DIR)
            .join(run_id))
    }

    /// Returns `<run_dir>/attempts/<node_id>/attempt-<attempt>`.
    pub fn attempt_dir(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
    ) -> Result<PathBuf> {
        validate_slug(node_id)?;
        if attempt == 0 {
            return Err(IcmError::InvalidId("attempt number must be >= 1".into()));
        }
        Ok(self
            .run_dir(work_item_id, run_id)?
            .join(ATTEMPTS_DIR)
            .join(node_id)
            .join(format!("attempt-{attempt}")))
    }

    /// Acquires the cross-process exclusive `.run.lock` for the specified run.
    pub fn acquire_run_lock(
        &self,
        work_item_id: &str,
        run_id: &str,
        timeout_ms: u64,
    ) -> Result<RunFileLock> {
        let dir = self.run_dir(work_item_id, run_id)?;
        RunFileLock::acquire(&dir, timeout_ms)
    }

    /// The IDs of all work items, including those whose files cannot be read.
    pub fn work_item_ids(&self) -> Result<Vec<String>> {
        slug_folders(&self.workspace_root().join(WORK_ITEMS_DIR))
    }

    /// The IDs of all runs of a work item, including those whose files cannot be read.
    pub fn run_ids(&self, work_item_id: &str) -> Result<Vec<String>> {
        slug_folders(&self.work_item_dir(work_item_id)?.join(RUNS_DIR))
    }

    /// Lists all persisted work items sorted by `id`.
    pub fn list_work_items(&self) -> Result<Vec<IcmWorkItem>> {
        let root = self.workspace_root().join(WORK_ITEMS_DIR);
        let entries = match fs::read_dir(&root) {
            Ok(entries) => entries,
            Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(source) => return Err(IcmError::io(&root, source)),
        };

        let mut items: Vec<IcmWorkItem> = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|source| IcmError::io(&root, source))?;
            let path = entry.path().join(WORK_ITEM_FILE);
            if path.is_file() {
                items.push(load_yaml(&path)?);
            }
        }
        items.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(items)
    }

    /// Loads a work item by ID.
    pub fn load_work_item(&self, work_item_id: &str) -> Result<IcmWorkItem> {
        let path = self.work_item_dir(work_item_id)?.join(WORK_ITEM_FILE);
        load_yaml(&path)
    }

    /// Saves a new work item, failing if one with the same ID already exists, even when two
    /// callers create it at the same moment.
    pub fn create_work_item(&self, item: &IcmWorkItem) -> Result<()> {
        let path = self.work_item_dir(&item.id)?.join(WORK_ITEM_FILE);
        save_yaml_new(&path, item).map_err(|err| match err {
            IcmError::InvalidTransition(_) => {
                IcmError::InvalidTransition(format!("ICM work item '{}' already exists", item.id))
            }
            other => other,
        })
    }

    /// Atomically saves a work item to `work_item.yaml`.
    pub fn save_work_item(&self, item: &IcmWorkItem) -> Result<()> {
        let path = self.work_item_dir(&item.id)?.join(WORK_ITEM_FILE);
        save_yaml(&path, item)
    }

    /// Lists all persisted runs for a work item sorted by `id`.
    pub fn list_runs(&self, work_item_id: &str) -> Result<Vec<WorkflowRun>> {
        let root = self.work_item_dir(work_item_id)?.join(RUNS_DIR);
        let entries = match fs::read_dir(&root) {
            Ok(entries) => entries,
            Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(source) => return Err(IcmError::io(&root, source)),
        };

        let mut runs: Vec<WorkflowRun> = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|source| IcmError::io(&root, source))?;
            let path = entry.path().join(RUN_FILE);
            if path.is_file() {
                runs.push(load_yaml(&path)?);
            }
        }
        runs.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(runs)
    }

    /// Loads a workflow run by `(work_item_id, run_id)`.
    pub fn load_run(&self, work_item_id: &str, run_id: &str) -> Result<WorkflowRun> {
        let path = self.run_dir(work_item_id, run_id)?.join(RUN_FILE);
        load_yaml(&path)
    }

    /// Atomically saves a workflow run to `run.yaml`.
    pub fn save_run(&self, run: &WorkflowRun) -> Result<()> {
        let path = self.run_dir(&run.work_item_id, &run.id)?.join(RUN_FILE);
        save_yaml(&path, run)
    }

    /// Atomically saves an attempt's frozen `context_snapshot.yaml`.
    pub fn save_context_snapshot(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
        snapshot: &ContextSnapshot,
    ) -> Result<()> {
        let path = self
            .attempt_dir(work_item_id, run_id, node_id, attempt)?
            .join(CONTEXT_SNAPSHOT_FILE);
        save_yaml(&path, snapshot)
    }

    /// Loads an attempt's frozen `context_snapshot.yaml`.
    pub fn load_context_snapshot(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
    ) -> Result<ContextSnapshot> {
        let path = self
            .attempt_dir(work_item_id, run_id, node_id, attempt)?
            .join(CONTEXT_SNAPSHOT_FILE);
        load_yaml(&path)
    }

    /// Atomically saves an attempt's `result.yaml`.
    pub fn save_node_result(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
        result: &NodeResult,
    ) -> Result<()> {
        let path = self
            .attempt_dir(work_item_id, run_id, node_id, attempt)?
            .join(RESULT_FILE);
        save_yaml(&path, result)
    }

    /// Loads an attempt's `result.yaml`.
    pub fn load_node_result(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
    ) -> Result<NodeResult> {
        let path = self
            .attempt_dir(work_item_id, run_id, node_id, attempt)?
            .join(RESULT_FILE);
        load_yaml(&path)
    }

    /// Atomically writes an artifact inside `attempts/<node_id>/attempt-<attempt>/artifacts/<rel_path>`.
    ///
    /// Performs both lexical path sanitization and canonical root containment verification
    /// against both the attempt's `artifacts/` directory and the owning `run_dir` to reject
    /// path traversal and symlink escapes.
    pub fn write_artifact(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
        rel_path: &str,
        bytes: &[u8],
    ) -> Result<PathBuf> {
        let rel = sanitize_relative_path(rel_path)?;
        let run_dir = self.run_dir(work_item_id, run_id)?;
        let attempt_dir = self.attempt_dir(work_item_id, run_id, node_id, attempt)?;
        let artifacts_root = attempt_dir.join(ARTIFACTS_DIR);

        fs::create_dir_all(&run_dir).map_err(|source| IcmError::io(&run_dir, source))?;
        let _ = verify_canonical_containment(&run_dir, &artifacts_root)?;

        fs::create_dir_all(&artifacts_root)
            .map_err(|source| IcmError::io(&artifacts_root, source))?;
        let _ = verify_canonical_containment(&run_dir, &artifacts_root)?;

        let dest = verify_canonical_containment(&artifacts_root, &artifacts_root.join(&rel))?;
        let _ = verify_canonical_containment(&run_dir, &dest)?;

        atomic_write(&dest, bytes)?;
        Ok(dest)
    }

    /// Reads an artifact from `attempts/<node_id>/attempt-<attempt>/artifacts/<rel_path>`,
    /// enforcing lexical and canonical containment.
    pub fn read_artifact(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
        rel_path: &str,
    ) -> Result<Vec<u8>> {
        let rel = sanitize_relative_path(rel_path)?;
        let run_dir = self.run_dir(work_item_id, run_id)?;
        let artifacts_root = self
            .attempt_dir(work_item_id, run_id, node_id, attempt)?
            .join(ARTIFACTS_DIR);

        if !run_dir.exists() || !artifacts_root.exists() {
            return Err(IcmError::NotFound(format!(
                "artifact '{rel_path}' not found for node '{node_id}' attempt {attempt}"
            )));
        }

        let _ = verify_canonical_containment(&run_dir, &artifacts_root)?;
        let dest = verify_canonical_containment(&artifacts_root, &artifacts_root.join(&rel))?;
        let _ = verify_canonical_containment(&run_dir, &dest)?;

        read_bytes_not_found(&dest)
    }

    /// Lists all regular artifact files under `attempts/<node_id>/attempt-<attempt>/artifacts/`
    /// as sorted forward-slash relative paths.
    pub fn list_artifacts(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
    ) -> Result<Vec<String>> {
        let run_dir = self.run_dir(work_item_id, run_id)?;
        let artifacts_root = self
            .attempt_dir(work_item_id, run_id, node_id, attempt)?
            .join(ARTIFACTS_DIR);

        if !artifacts_root.exists() {
            return Ok(Vec::new());
        }

        let canon_root = verify_canonical_containment(&run_dir, &artifacts_root)?;
        let mut out = Vec::new();
        collect_regular_files(&canon_root, &canon_root, &mut out)?;
        out.sort();
        Ok(out)
    }

    /// Appends a Markdown entry to `attempts/<node_id>/attempt-<attempt>/decisions.md` atomically.
    pub fn append_decision(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
        entry: &str,
    ) -> Result<()> {
        let run_dir = self.run_dir(work_item_id, run_id)?;
        let attempt_dir = self.attempt_dir(work_item_id, run_id, node_id, attempt)?;
        let decisions_path = attempt_dir.join(DECISIONS_FILE);

        fs::create_dir_all(&run_dir).map_err(|source| IcmError::io(&run_dir, source))?;
        let verified_path = verify_canonical_containment(&run_dir, &decisions_path)?;

        let mut content = match read_to_string_not_found(&verified_path) {
            Ok(existing) => existing,
            Err(IcmError::NotFound(_)) => String::new(),
            Err(err) => return Err(err),
        };

        if !content.is_empty() && !content.ends_with('\n') {
            content.push('\n');
        }
        if !content.is_empty() && !content.ends_with("\n\n") {
            content.push('\n');
        }
        content.push_str(entry);
        if !entry.is_empty() && !entry.ends_with('\n') {
            content.push('\n');
        }

        atomic_write(&verified_path, content.as_bytes())
    }

    /// Reads `attempts/<node_id>/attempt-<attempt>/decisions.md`, returning an empty string if absent.
    pub fn read_decisions(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
    ) -> Result<String> {
        let run_dir = self.run_dir(work_item_id, run_id)?;
        let decisions_path = self
            .attempt_dir(work_item_id, run_id, node_id, attempt)?
            .join(DECISIONS_FILE);

        if !run_dir.exists() {
            return Ok(String::new());
        }
        let verified_path = verify_canonical_containment(&run_dir, &decisions_path)?;

        match read_to_string_not_found(&verified_path) {
            Ok(content) => Ok(content),
            Err(IcmError::NotFound(_)) => Ok(String::new()),
            Err(err) => Err(err),
        }
    }

    /// Atomically saves a managed task as `tasks/<task_id>.md` with YAML frontmatter.
    pub fn save_managed_task(
        &self,
        work_item_id: &str,
        run_id: &str,
        task: &ManagedTask,
    ) -> Result<()> {
        validate_slug(&task.meta.id)?;
        let path = self
            .run_dir(work_item_id, run_id)?
            .join(TASKS_DIR)
            .join(format!("{}.md", task.meta.id));
        let rendered = format_markdown_frontmatter(&task.meta, &task.body)?;
        atomic_write(&path, rendered.as_bytes())
    }

    /// Loads a managed task from `tasks/<task_id>.md`.
    pub fn load_managed_task(
        &self,
        work_item_id: &str,
        run_id: &str,
        task_id: &str,
    ) -> Result<ManagedTask> {
        validate_slug(task_id)?;
        let path = self
            .run_dir(work_item_id, run_id)?
            .join(TASKS_DIR)
            .join(format!("{task_id}.md"));
        let content = read_to_string_not_found(&path)?;
        let (meta, body): (ManagedTaskMeta, String) = parse_markdown_frontmatter(&content)?;
        Ok(ManagedTask { meta, body })
    }

    /// Lists all managed tasks for a run sorted by priority rank then task ID.
    pub fn list_managed_tasks(&self, work_item_id: &str, run_id: &str) -> Result<Vec<ManagedTask>> {
        let dir = self.run_dir(work_item_id, run_id)?.join(TASKS_DIR);
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(source) => return Err(IcmError::io(&dir, source)),
        };

        let mut tasks = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|source| IcmError::io(&dir, source))?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("md") || !path.is_file() {
                continue;
            }
            let content = read_to_string_not_found(&path)?;
            let (meta, body): (ManagedTaskMeta, String) = parse_markdown_frontmatter(&content)?;
            tasks.push(ManagedTask { meta, body });
        }
        tasks.sort_by(|a, b| {
            a.meta
                .priority
                .rank()
                .cmp(&b.meta.priority.rank())
                .then_with(|| a.meta.id.cmp(&b.meta.id))
        });
        Ok(tasks)
    }

    /// Loads `execution_state.yaml` for a run, returning [`RunExecutionState::default`] if absent.
    pub fn load_execution_state(
        &self,
        work_item_id: &str,
        run_id: &str,
    ) -> Result<RunExecutionState> {
        let path = self
            .run_dir(work_item_id, run_id)?
            .join(EXECUTION_STATE_FILE);
        match load_yaml(&path) {
            Ok(state) => Ok(state),
            Err(IcmError::NotFound(_)) => Ok(RunExecutionState::default()),
            Err(err) => Err(err),
        }
    }

    /// Atomically saves `execution_state.yaml` for a run.
    pub fn save_execution_state(
        &self,
        work_item_id: &str,
        run_id: &str,
        state: &RunExecutionState,
    ) -> Result<()> {
        let path = self
            .run_dir(work_item_id, run_id)?
            .join(EXECUTION_STATE_FILE);
        save_yaml(&path, state)
    }
}

fn collect_regular_files(root: &Path, dir: &Path, out: &mut Vec<String>) -> Result<()> {
    let entries = fs::read_dir(dir).map_err(|source| IcmError::io(dir, source))?;
    for entry in entries {
        let entry = entry.map_err(|source| IcmError::io(dir, source))?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|source| IcmError::io(&path, source))?;
        let ft = meta.file_type();
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            collect_regular_files(root, &path, out)?;
        } else if ft.is_file() {
            let rel = path.strip_prefix(root).map_err(|_| {
                IcmError::ScopeViolation(format!(
                    "artifact '{}' escaped root '{}'",
                    path.display(),
                    root.display()
                ))
            })?;
            let rel_str = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            out.push(rel_str);
        }
    }
    Ok(())
}

/// The names of the folders in `root` that can be IDs, sorted. None if `root` does not exist.
fn slug_folders(root: &Path) -> Result<Vec<String>> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(source) => return Err(IcmError::io(root, source)),
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|source| IcmError::io(root, source))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.path().is_dir() && validate_slug(&name).is_ok() {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}
