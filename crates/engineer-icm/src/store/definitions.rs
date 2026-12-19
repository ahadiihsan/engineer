//! Global and workspace workflow/policy draft & immutable version storage, plus `actors.yaml`.

use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::error::{IcmError, Result};
use crate::model::{
    ActorDirectory, ContextPolicyDef, PinnedPolicyRef, PolicyRef, PolicyScope, WorkflowDef,
};
use crate::paths::validate_slug;
use crate::store::fs::{load_yaml, save_yaml, save_yaml_new};
use crate::store::IcmStore;
use crate::validate::{has_errors, validate_workflow_with_policies};

const WORKFLOWS_DIR: &str = "workflows";
const POLICIES_DIR: &str = "context-policies";
const DRAFT_FILE: &str = "draft.yaml";
const ACTORS_FILE: &str = "actors.yaml";

/// Summary metadata for a stored workflow definition across drafts and published versions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowSummary {
    pub id: String,
    pub scope: PolicyScope,
    pub name: String,
    pub description: String,
    pub has_draft: bool,
    pub latest_version: Option<u32>,
    pub versions: Vec<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<DateTime<Utc>>,
}

/// Summary metadata for a stored context policy across drafts and published versions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PolicySummary {
    pub id: String,
    pub scope: PolicyScope,
    pub name: String,
    pub description: String,
    pub has_draft: bool,
    pub latest_version: Option<u32>,
    pub versions: Vec<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<DateTime<Utc>>,
}

impl IcmStore {
    fn scope_root(&self, scope: PolicyScope) -> &Path {
        match scope {
            PolicyScope::Global => self.global_root(),
            PolicyScope::Workspace => self.workspace_root(),
        }
    }

    fn workflow_dir(&self, scope: PolicyScope, id: &str) -> Result<PathBuf> {
        validate_slug(id)?;
        Ok(self.scope_root(scope).join(WORKFLOWS_DIR).join(id))
    }

    fn policy_dir(&self, scope: PolicyScope, id: &str) -> Result<PathBuf> {
        validate_slug(id)?;
        Ok(self.scope_root(scope).join(POLICIES_DIR).join(id))
    }

    /// Lists all workflows stored under both `Global` and `Workspace` scopes.
    pub fn list_workflows(&self) -> Result<Vec<WorkflowSummary>> {
        let mut summaries = Vec::new();
        for scope in [PolicyScope::Global, PolicyScope::Workspace] {
            let root = self.scope_root(scope).join(WORKFLOWS_DIR);
            for (id, dir) in list_slug_subdirs(&root)? {
                let draft_path = dir.join(DRAFT_FILE);
                let has_draft = draft_path.is_file();
                let versions = list_published_versions(&dir)?;
                if !has_draft && versions.is_empty() {
                    continue;
                }
                let latest_version = versions.last().copied();
                let meta_source: WorkflowDef = if has_draft {
                    load_yaml(&draft_path)?
                } else if let Some(v) = latest_version {
                    load_yaml(&dir.join(format!("v{v}.yaml")))?
                } else {
                    continue;
                };
                summaries.push(WorkflowSummary {
                    id,
                    scope,
                    name: meta_source.name,
                    description: meta_source.description,
                    has_draft,
                    latest_version,
                    versions,
                    updated_at: meta_source.updated_at,
                });
            }
        }
        summaries.sort_by(|a, b| a.scope.cmp(&b.scope).then_with(|| a.id.cmp(&b.id)));
        Ok(summaries)
    }

    /// Loads the mutable draft of a workflow definition.
    pub fn load_workflow_draft(&self, scope: PolicyScope, id: &str) -> Result<WorkflowDef> {
        let path = self.workflow_dir(scope, id)?.join(DRAFT_FILE);
        load_yaml(&path)
    }

    /// Atomically saves a workflow draft under `<scope>/workflows/<id>/draft.yaml`.
    pub fn save_workflow_draft(&self, wf: &WorkflowDef) -> Result<()> {
        let path = self.workflow_dir(wf.scope, &wf.id)?.join(DRAFT_FILE);
        save_yaml(&path, wf)
    }

    /// Validates a workflow draft against attached policies and publishes it as immutable `v<N>.yaml`.
    pub fn publish_workflow(&self, scope: PolicyScope, id: &str) -> Result<WorkflowDef> {
        let dir = self.workflow_dir(scope, id)?;
        let mut draft = self.load_workflow_draft(scope, id)?;
        if draft.id != id {
            return Err(IcmError::ValidationFailed(format!(
                "workflow draft id '{}' does not match target id '{id}'",
                draft.id
            )));
        }
        draft.scope = scope;

        let issues = validate_workflow_with_policies(&draft, |pref| {
            self.resolve_policy_ref(pref).ok()
        });
        if has_errors(&issues) {
            let details: Vec<String> = issues
                .iter()
                .filter(|i| i.severity == crate::validate::IssueSeverity::Error)
                .map(|i| format!("{}: {}", i.code, i.message))
                .collect();
            return Err(IcmError::ValidationFailed(format!(
                "cannot publish workflow '{scope}:{id}': {}",
                details.join("; ")
            )));
        }

        let versions = list_published_versions(&dir)?;
        let next_version = versions.last().copied().unwrap_or(0) + 1;
        draft.version = next_version;
        draft.updated_at = Some(Utc::now());

        let version_path = dir.join(format!("v{next_version}.yaml"));
        save_yaml_new(&version_path, &draft)?;
        Ok(draft)
    }

    /// Loads an immutable published workflow version `v<version>.yaml`.
    pub fn load_workflow_version(
        &self,
        scope: PolicyScope,
        id: &str,
        version: u32,
    ) -> Result<WorkflowDef> {
        let dir = self.workflow_dir(scope, id)?;
        if version == 0 {
            return Err(IcmError::NotFound(format!(
                "workflow '{scope}:{id}@0' does not exist"
            )));
        }
        load_yaml(&dir.join(format!("v{version}.yaml")))
    }

    /// Returns the highest published version number for a workflow, if any.
    pub fn latest_workflow_version(&self, scope: PolicyScope, id: &str) -> Result<Option<u32>> {
        let dir = self.workflow_dir(scope, id)?;
        Ok(list_published_versions(&dir)?.last().copied())
    }

    /// Lists all context policies stored under both `Global` and `Workspace` scopes.
    pub fn list_policies(&self) -> Result<Vec<PolicySummary>> {
        let mut summaries = Vec::new();
        for scope in [PolicyScope::Global, PolicyScope::Workspace] {
            let root = self.scope_root(scope).join(POLICIES_DIR);
            for (id, dir) in list_slug_subdirs(&root)? {
                let draft_path = dir.join(DRAFT_FILE);
                let has_draft = draft_path.is_file();
                let versions = list_published_versions(&dir)?;
                if !has_draft && versions.is_empty() {
                    continue;
                }
                let latest_version = versions.last().copied();
                let meta_source: ContextPolicyDef = if has_draft {
                    load_yaml(&draft_path)?
                } else if let Some(v) = latest_version {
                    load_yaml(&dir.join(format!("v{v}.yaml")))?
                } else {
                    continue;
                };
                summaries.push(PolicySummary {
                    id,
                    scope,
                    name: meta_source.name,
                    description: meta_source.description,
                    has_draft,
                    latest_version,
                    versions,
                    updated_at: meta_source.updated_at,
                });
            }
        }
        summaries.sort_by(|a, b| a.scope.cmp(&b.scope).then_with(|| a.id.cmp(&b.id)));
        Ok(summaries)
    }

    /// Loads the mutable draft of a context policy definition.
    pub fn load_policy_draft(&self, scope: PolicyScope, id: &str) -> Result<ContextPolicyDef> {
        let path = self.policy_dir(scope, id)?.join(DRAFT_FILE);
        load_yaml(&path)
    }

    /// Atomically saves a context policy draft under `<scope>/context-policies/<id>/draft.yaml`.
    pub fn save_policy_draft(&self, policy: &ContextPolicyDef) -> Result<()> {
        let path = self.policy_dir(policy.scope, &policy.id)?.join(DRAFT_FILE);
        save_yaml(&path, policy)
    }

    /// Publishes a context policy draft as immutable `v<N>.yaml`.
    pub fn publish_policy(&self, scope: PolicyScope, id: &str) -> Result<ContextPolicyDef> {
        let dir = self.policy_dir(scope, id)?;
        let mut draft = self.load_policy_draft(scope, id)?;
        if draft.id != id {
            return Err(IcmError::ValidationFailed(format!(
                "policy draft id '{}' does not match target id '{id}'",
                draft.id
            )));
        }
        draft.scope = scope;

        let versions = list_published_versions(&dir)?;
        let next_version = versions.last().copied().unwrap_or(0) + 1;
        draft.version = next_version;
        draft.updated_at = Some(Utc::now());

        let version_path = dir.join(format!("v{next_version}.yaml"));
        save_yaml_new(&version_path, &draft)?;
        Ok(draft)
    }

    /// Loads an immutable published context policy version `v<version>.yaml`.
    pub fn load_policy_version(
        &self,
        scope: PolicyScope,
        id: &str,
        version: u32,
    ) -> Result<ContextPolicyDef> {
        let dir = self.policy_dir(scope, id)?;
        if version == 0 {
            return Err(IcmError::NotFound(format!(
                "context policy '{scope}:{id}@0' does not exist"
            )));
        }
        load_yaml(&dir.join(format!("v{version}.yaml")))
    }

    /// Returns the highest published version number for a context policy, if any.
    pub fn latest_policy_version(&self, scope: PolicyScope, id: &str) -> Result<Option<u32>> {
        let dir = self.policy_dir(scope, id)?;
        Ok(list_published_versions(&dir)?.last().copied())
    }

    /// Resolves a single [`PolicyRef`], honoring an explicit version or picking the latest published version.
    pub fn resolve_policy_ref(&self, pref: &PolicyRef) -> Result<ContextPolicyDef> {
        let version = match pref.version {
            Some(v) => v,
            None => self
                .latest_policy_version(pref.scope, &pref.id)?
                .ok_or_else(|| {
                    IcmError::NotFound(format!(
                        "no published version found for context policy '{}:{}'",
                        pref.scope, pref.id
                    ))
                })?,
        };
        self.load_policy_version(pref.scope, &pref.id, version)
    }

    /// Resolves and pins every [`PolicyRef`] referenced by nodes in `wf`.
    ///
    /// Explicit `PolicyRef.version: Some(v)` pins exact version `v` (failing if missing);
    /// `None` resolves the latest published version. Keys use [`PinnedPolicyRef::key`]
    /// (`"{scope}:{id}@{version}"`) so identical IDs across scopes or multiple explicit
    /// versions never collide.
    pub fn resolve_pinned_policies(
        &self,
        wf: &WorkflowDef,
    ) -> Result<BTreeMap<String, PinnedPolicyRef>> {
        let mut pinned = BTreeMap::new();
        for node in &wf.nodes {
            for pref in &node.context.policy_refs {
                let policy = self.resolve_policy_ref(pref)?;
                let entry = PinnedPolicyRef {
                    scope: policy.scope,
                    id: policy.id,
                    version: policy.version,
                };
                pinned.insert(entry.key(), entry);
            }
        }
        Ok(pinned)
    }

    /// Loads workspace-scoped `actors.yaml`, returning [`ActorDirectory::default`] if absent.
    pub fn load_actors(&self) -> Result<ActorDirectory> {
        let path = self.workspace_root().join(ACTORS_FILE);
        match load_yaml(&path) {
            Ok(dir) => Ok(dir),
            Err(IcmError::NotFound(_)) => Ok(ActorDirectory::default()),
            Err(err) => Err(err),
        }
    }

    /// Atomically saves workspace-scoped `actors.yaml`.
    pub fn save_actors(&self, dir: &ActorDirectory) -> Result<()> {
        let path = self.workspace_root().join(ACTORS_FILE);
        save_yaml(&path, dir)
    }
}

fn list_slug_subdirs(root: &Path) -> Result<Vec<(String, PathBuf)>> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(source) => return Err(IcmError::io(root, source)),
    };

    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|source| IcmError::io(root, source))?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if validate_slug(name).is_ok() {
            out.push((name.to_string(), path));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

fn list_published_versions(dir: &Path) -> Result<Vec<u32>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(source) => return Err(IcmError::io(dir, source)),
    };

    let mut versions = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|source| IcmError::io(dir, source))?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if let Some(version) = parse_version_filename(&name) {
            versions.push(version);
        }
    }
    versions.sort_unstable();
    Ok(versions)
}

fn parse_version_filename(name: &str) -> Option<u32> {
    let num_str = name.strip_prefix('v')?.strip_suffix(".yaml")?;
    if num_str.is_empty() || !num_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let version: u32 = num_str.parse().ok()?;
    if version == 0 || version.to_string() != num_str {
        return None;
    }
    Some(version)
}
