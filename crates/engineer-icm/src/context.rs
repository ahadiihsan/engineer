//! Context policy composition, canonical containment checks, input resolution,
//! on-demand reference retrieval, and drift detection.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use chrono::{DateTime, Utc};
use sha2::{Digest, Sha256};

use crate::error::{IcmError, Result};
use crate::model::{
    artifact_source, CancelReason, ContextPolicyDef, ContextSnapshot, ContextSource,
    EnforcementLevel, ExecutionProfile, GovernanceState, InputResolutionStatus, NodeDef,
    NodeExecStatus, PinnedPolicyRef, ResolvedFile, ResolvedInput, ResolvedTarget,
    ResourceResolutionMode, TargetAccessMode, TargetAccessRule, WorkflowRun,
};
use crate::paths::{sanitize_relative_path, validate_slug, verify_canonical_containment};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Inputs required to materialize a frozen [`ContextSnapshot`] for a node attempt.
#[derive(Debug, Clone)]
pub struct ResolveContextInput<'a> {
    pub node: &'a NodeDef,
    pub attempt: u32,
    pub epoch: u32,
    pub run: &'a WorkflowRun,
    pub policies: &'a [ContextPolicyDef],
    pub artifacts_dir: &'a Path,
    pub work_item_dir: &'a Path,
    pub run_dir: &'a Path,
    pub repo_roots: &'a BTreeMap<String, PathBuf>,
    pub session_isolation: EnforcementLevel,
    pub now: DateTime<Utc>,
}

/// Computes a deterministic SHA-256 digest formatted as `"sha256:<lowercase-hex>"`.
pub fn sha256_digest(bytes: &[u8]) -> String {
    let hash = Sha256::digest(bytes);
    let mut out = String::with_capacity(7 + hash.len() * 2);
    out.push_str("sha256:");
    for byte in hash {
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Resolves a node attempt's frozen [`ContextSnapshot`] from pinned policies, node-local
/// context overrides, canonical filesystem roots, and upstream artifact lineage.
///
/// Precedence and enforcement invariants:
/// - `hard_exclude` (union across all attached policies) is immutable and cannot be
///   overridden by node-local `mount` or `reference`.
/// - `exclude` (union of policies and node-local excludes) filters both `mount` and `reference`.
/// - `mount` wins over `reference` when both list the same non-excluded logical source.
/// - `ExecutionProfile::Cognitive` unconditionally clamps all targets to `ReadOnly`.
/// - `ReadOnly` wins over `ReadWrite` across matching rules; non-empty `allowed_paths`
///   intersect (an empty intersection is rejected with [`IcmError::ScopeViolation`]);
///   empty `targets` grants zero repository access.
/// - Every resolved file path is verified via [`verify_canonical_containment`].
pub fn resolve_context_snapshot(input: ResolveContextInput<'_>) -> Result<ContextSnapshot> {
    validate_slug(&input.node.id)?;

    let policy_keys: Vec<String> = input
        .policies
        .iter()
        .map(|p| {
            PinnedPolicyRef {
                scope: p.scope,
                id: p.id.clone(),
                version: p.version,
            }
            .key()
        })
        .collect();

    let hard_excluded_paths = collect_sorted_unique(
        input
            .policies
            .iter()
            .flat_map(|p| p.hard_exclude.iter().map(|s| normalize_pattern(s))),
    );

    let excluded_paths = collect_sorted_unique(
        input
            .policies
            .iter()
            .flat_map(|p| p.exclude.iter())
            .chain(input.node.context.exclude.iter())
            .map(|s| normalize_pattern(s)),
    );

    let instruction_constraints = collect_ordered_unique(
        input
            .policies
            .iter()
            .flat_map(|p| p.instruction_constraints.iter())
            .chain(input.node.instruction_constraints.iter())
            .cloned(),
    );

    let targets = compose_targets(
        input.node.profile,
        input.policies,
        &input.node.targets,
        &excluded_paths,
        &hard_excluded_paths,
    )?;

    let attempt_inputs_dir = input
        .run_dir
        .join("attempts")
        .join(&input.node.id)
        .join(format!("attempt-{}", input.attempt))
        .join("inputs");

    // Mount sources: union of attached policies + node-local mounts.
    let mount_sources: Vec<&ContextSource> = input
        .policies
        .iter()
        .flat_map(|p| p.mount.iter())
        .chain(input.node.context.mount.iter())
        .collect();

    let mut mounted_by_key: BTreeMap<String, ResolvedFile> = BTreeMap::new();
    for source in mount_sources {
        let Some(resolved) = resolve_source(
            source,
            &input,
            &targets,
            &excluded_paths,
            &hard_excluded_paths,
            &attempt_inputs_dir,
        )?
        else {
            continue;
        };
        insert_resolved_file(&mut mounted_by_key, resolved);
    }

    // Reference sources: mount wins over reference when both list the same non-excluded source.
    let ref_sources: Vec<&ContextSource> = input
        .policies
        .iter()
        .flat_map(|p| p.reference.iter())
        .chain(input.node.context.reference.iter())
        .collect();

    let mut ref_by_key: BTreeMap<String, ResolvedFile> = BTreeMap::new();
    for source in ref_sources {
        let Some(resolved) = resolve_source(
            source,
            &input,
            &targets,
            &excluded_paths,
            &hard_excluded_paths,
            &attempt_inputs_dir,
        )?
        else {
            continue;
        };
        if mounted_by_key.contains_key(&resolved.logical_source) {
            continue;
        }
        insert_resolved_file(&mut ref_by_key, resolved);
    }

    let inputs = resolve_inputs(
        input.node,
        input.run,
        input.run_dir,
        &excluded_paths,
        &hard_excluded_paths,
    )?;

    Ok(ContextSnapshot {
        node_id: input.node.id.clone(),
        attempt: input.attempt,
        epoch: input.epoch,
        fresh_session: input.node.context.fresh_session,
        session_isolation: input.session_isolation,
        drift_policy: input.node.context.drift_policy,
        artifact_write_enforcement: EnforcementLevel::Enforced,
        reference_allowlist_enforcement: EnforcementLevel::Enforced,
        fs_isolation_enforcement: EnforcementLevel::Advisory,
        policy_keys,
        mounted_files: mounted_by_key.into_values().collect(),
        reference_files: ref_by_key.into_values().collect(),
        excluded_paths,
        hard_excluded_paths,
        targets,
        instruction_constraints,
        inputs,
        resolved_at: input.now,
    })
}

/// Resolves all declared [`crate::model::ArtifactRef`] inputs for `node` against `run`,
/// distinguishing all 8 [`InputResolutionStatus`] variants:
/// `Resolved`, `MissingRequired`, `MissingOptional`, `ExcludedByPolicy`, `Superseded`,
/// `ProducerNotActivated`, `Unapproved`, and `RejectedProducer`.
pub fn resolve_inputs(
    node: &NodeDef,
    run: &WorkflowRun,
    run_dir: &Path,
    excluded_paths: &[String],
    hard_excluded_paths: &[String],
) -> Result<Vec<ResolvedInput>> {
    let mut results = Vec::with_capacity(node.inputs.len());

    for art in &node.inputs {
        let rel = sanitize_relative_path(&art.path)?;
        let rel_str = path_to_slash(&rel);
        let qualified = format!("{}/{}", art.node_id, rel_str);

        if is_artifact_excluded(&art.node_id, &rel_str, hard_excluded_paths)
            || is_artifact_excluded(&art.node_id, &rel_str, excluded_paths)
        {
            results.push(ResolvedInput {
                node_id: art.node_id.clone(),
                path: art.path.clone(),
                required: art.required,
                status: InputResolutionStatus::ExcludedByPolicy,
                producer_attempt: None,
                producer_epoch: None,
                resolved_path: None,
                sha256: None,
                message: Some(format!("input '{qualified}' is excluded by context policy")),
            });
            continue;
        }

        let Some(latest) = run.latest_execution(&art.node_id) else {
            results.push(ResolvedInput {
                node_id: art.node_id.clone(),
                path: art.path.clone(),
                required: art.required,
                status: InputResolutionStatus::ProducerNotActivated,
                producer_attempt: None,
                producer_epoch: None,
                resolved_path: None,
                sha256: None,
                message: Some(format!("producer node '{}' has no execution", art.node_id)),
            });
            continue;
        };

        let has_superseded = run
            .executions
            .iter()
            .any(|e| e.node_id == art.node_id && e.status == NodeExecStatus::Superseded);

        match latest.status {
            NodeExecStatus::Superseded => {
                results.push(ResolvedInput {
                    node_id: art.node_id.clone(),
                    path: art.path.clone(),
                    required: art.required,
                    status: InputResolutionStatus::Superseded,
                    producer_attempt: Some(latest.attempt),
                    producer_epoch: Some(latest.epoch),
                    resolved_path: None,
                    sha256: None,
                    message: Some(format!(
                        "producer node '{}' attempt {} was superseded",
                        art.node_id, latest.attempt
                    )),
                });
            }
            NodeExecStatus::Pending | NodeExecStatus::Skipped => {
                results.push(ResolvedInput {
                    node_id: art.node_id.clone(),
                    path: art.path.clone(),
                    required: art.required,
                    status: InputResolutionStatus::ProducerNotActivated,
                    producer_attempt: Some(latest.attempt),
                    producer_epoch: Some(latest.epoch),
                    resolved_path: None,
                    sha256: None,
                    message: Some(format!(
                        "producer node '{}' is {:?}",
                        art.node_id, latest.status
                    )),
                });
            }
            NodeExecStatus::AwaitingApproval => {
                results.push(ResolvedInput {
                    node_id: art.node_id.clone(),
                    path: art.path.clone(),
                    required: art.required,
                    status: InputResolutionStatus::Unapproved,
                    producer_attempt: Some(latest.attempt),
                    producer_epoch: Some(latest.epoch),
                    resolved_path: None,
                    sha256: None,
                    message: Some(format!(
                        "producer node '{}' attempt {} is awaiting approval",
                        art.node_id, latest.attempt
                    )),
                });
            }
            NodeExecStatus::Ready
            | NodeExecStatus::Blocked
            | NodeExecStatus::Running
            | NodeExecStatus::WaitingHuman => {
                let status = if has_superseded {
                    InputResolutionStatus::Superseded
                } else {
                    InputResolutionStatus::ProducerNotActivated
                };
                results.push(ResolvedInput {
                    node_id: art.node_id.clone(),
                    path: art.path.clone(),
                    required: art.required,
                    status,
                    producer_attempt: Some(latest.attempt),
                    producer_epoch: Some(latest.epoch),
                    resolved_path: None,
                    sha256: None,
                    message: Some(format!(
                        "producer node '{}' attempt {} is {:?} (not yet completed)",
                        art.node_id, latest.attempt, latest.status
                    )),
                });
            }
            NodeExecStatus::Failed => {
                let status = missing_status(art.required);
                results.push(ResolvedInput {
                    node_id: art.node_id.clone(),
                    path: art.path.clone(),
                    required: art.required,
                    status,
                    producer_attempt: Some(latest.attempt),
                    producer_epoch: Some(latest.epoch),
                    resolved_path: None,
                    sha256: None,
                    message: Some(format!(
                        "producer node '{}' attempt {} failed",
                        art.node_id, latest.attempt
                    )),
                });
            }
            NodeExecStatus::Cancelled => {
                let status = match latest.cancel_reason {
                    Some(CancelReason::Superseded) => InputResolutionStatus::Superseded,
                    Some(CancelReason::JoinSatisfied) => {
                        InputResolutionStatus::ProducerNotActivated
                    }
                    _ => missing_status(art.required),
                };
                results.push(ResolvedInput {
                    node_id: art.node_id.clone(),
                    path: art.path.clone(),
                    required: art.required,
                    status,
                    producer_attempt: Some(latest.attempt),
                    producer_epoch: Some(latest.epoch),
                    resolved_path: None,
                    sha256: None,
                    message: Some(format!(
                        "producer node '{}' attempt {} was cancelled ({:?})",
                        art.node_id, latest.attempt, latest.cancel_reason
                    )),
                });
            }
            NodeExecStatus::Completed => {
                if latest.governance_state == GovernanceState::Rejected
                    && !art.allow_rejected_evidence
                {
                    results.push(ResolvedInput {
                        node_id: art.node_id.clone(),
                        path: art.path.clone(),
                        required: art.required,
                        status: InputResolutionStatus::RejectedProducer,
                        producer_attempt: Some(latest.attempt),
                        producer_epoch: Some(latest.epoch),
                        resolved_path: None,
                        sha256: None,
                        message: Some(format!(
                            "producer node '{}' attempt {} was rejected and allow_rejected_evidence is false",
                            art.node_id, latest.attempt
                        )),
                    });
                    continue;
                }

                if art.require_approved
                    && latest.governance_state != GovernanceState::Approved
                    && !(latest.governance_state == GovernanceState::Rejected
                        && art.allow_rejected_evidence)
                {
                    results.push(ResolvedInput {
                        node_id: art.node_id.clone(),
                        path: art.path.clone(),
                        required: art.required,
                        status: InputResolutionStatus::Unapproved,
                        producer_attempt: Some(latest.attempt),
                        producer_epoch: Some(latest.epoch),
                        resolved_path: None,
                        sha256: None,
                        message: Some(format!(
                            "producer node '{}' attempt {} requires approval (governance={:?})",
                            art.node_id, latest.attempt, latest.governance_state
                        )),
                    });
                    continue;
                }

                let artifact_root = run_dir
                    .join("attempts")
                    .join(&art.node_id)
                    .join(format!("attempt-{}", latest.attempt))
                    .join("artifacts");

                if !artifact_root.exists() {
                    results.push(ResolvedInput {
                        node_id: art.node_id.clone(),
                        path: art.path.clone(),
                        required: art.required,
                        status: missing_status(art.required),
                        producer_attempt: Some(latest.attempt),
                        producer_epoch: Some(latest.epoch),
                        resolved_path: None,
                        sha256: None,
                        message: Some(format!(
                            "artifact directory missing for producer '{}' attempt {}",
                            art.node_id, latest.attempt
                        )),
                    });
                    continue;
                }

                let candidate = artifact_root.join(&rel);
                let canon_artifact_root = fs::canonicalize(&artifact_root)
                    .map_err(|source| IcmError::io(&artifact_root, source))?;
                let canon_artifact = verify_canonical_containment(&artifact_root, &candidate)?;
                let _ = verify_canonical_containment(run_dir, &canon_artifact)?;

                if let Ok(rel_within) = canon_artifact.strip_prefix(&canon_artifact_root) {
                    let rel_within_str = path_to_slash(rel_within);
                    if is_artifact_excluded(&art.node_id, &rel_within_str, hard_excluded_paths)
                        || is_artifact_excluded(&art.node_id, &rel_within_str, excluded_paths)
                    {
                        results.push(ResolvedInput {
                            node_id: art.node_id.clone(),
                            path: art.path.clone(),
                            required: art.required,
                            status: InputResolutionStatus::ExcludedByPolicy,
                            producer_attempt: Some(latest.attempt),
                            producer_epoch: Some(latest.epoch),
                            resolved_path: None,
                            sha256: None,
                            message: Some(format!(
                                "input '{qualified}' resolves to excluded path '{rel_within_str}'"
                            )),
                        });
                        continue;
                    }
                }

                if canon_artifact.is_file() {
                    let bytes = fs::read(&canon_artifact)
                        .map_err(|source| IcmError::io(&canon_artifact, source))?;
                    let digest = sha256_digest(&bytes);
                    results.push(ResolvedInput {
                        node_id: art.node_id.clone(),
                        path: art.path.clone(),
                        required: art.required,
                        status: InputResolutionStatus::Resolved,
                        producer_attempt: Some(latest.attempt),
                        producer_epoch: Some(latest.epoch),
                        resolved_path: Some(canon_artifact.to_string_lossy().into_owned()),
                        sha256: Some(digest),
                        message: None,
                    });
                } else {
                    results.push(ResolvedInput {
                        node_id: art.node_id.clone(),
                        path: art.path.clone(),
                        required: art.required,
                        status: missing_status(art.required),
                        producer_attempt: Some(latest.attempt),
                        producer_epoch: Some(latest.epoch),
                        resolved_path: None,
                        sha256: None,
                        message: Some(format!(
                            "artifact '{}' not found for producer '{}' attempt {}",
                            art.path, art.node_id, latest.attempt
                        )),
                    });
                }
            }
        }
    }

    Ok(results)
}

/// A file that an attempt may ask for.
struct ReadableFile<'a> {
    logical_source: Cow<'a, str>,
    resolved_path: &'a str,
    captured_path: Option<&'a str>,
    /// Where it is read from: the attempt's own copy, if it was given one.
    location: &'a str,
    sha256: &'a str,
}

impl<'a> ReadableFile<'a> {
    fn reference(file: &'a ResolvedFile) -> Self {
        let captured_path = file.captured_path.as_deref();
        Self {
            logical_source: Cow::Borrowed(&file.logical_source),
            resolved_path: &file.resolved_path,
            captured_path,
            location: match file.resolution_mode {
                ResourceResolutionMode::CapturedCopy => {
                    captured_path.unwrap_or(&file.resolved_path)
                }
                ResourceResolutionMode::LiveWithHashCheck => &file.resolved_path,
            },
            sha256: &file.sha256,
        }
    }

    /// A finished step cannot change its documents, so the attempt has no copy of them.
    fn earlier_document(input: &'a ResolvedInput) -> Option<Self> {
        let path = input.resolved_path.as_deref()?;
        Some(Self {
            logical_source: Cow::Owned(input.logical_source()),
            resolved_path: path,
            captured_path: None,
            location: path,
            sha256: input.sha256.as_deref()?,
        })
    }

    fn is_called(&self, name: &str) -> bool {
        self.logical_source == name
            || self.resolved_path == name
            || self.captured_path == Some(name)
    }
}

fn readable_files(snapshot: &ContextSnapshot) -> impl Iterator<Item = ReadableFile<'_>> {
    let references = snapshot.reference_files.iter();
    let documents = snapshot.earlier_documents();
    references
        .map(ReadableFile::reference)
        .chain(documents.filter_map(ReadableFile::earlier_document))
}

/// Validates and resolves an on-demand file request against the snapshot's `reference_files` and
/// usable `inputs`, `hard_excluded_paths`, `authorized_roots`, and SHA-256 digest.
///
/// Returns `(canonical_path, drifted)` where `drifted` is `true` if the current file's
/// SHA-256 differs from the snapshot digest.
pub fn resolve_reference_file(
    snapshot: &ContextSnapshot,
    requested_path: &str,
    authorized_roots: &[PathBuf],
) -> Result<(PathBuf, bool)> {
    if requested_path.trim().is_empty() || requested_path.contains('\0') {
        return Err(IcmError::InvalidPath(
            "reference path must be non-empty and contain no NUL bytes".into(),
        ));
    }
    if requested_path.contains('\\') || requested_path.split('/').any(|seg| seg == "..") {
        return Err(IcmError::ScopeViolation(format!(
            "reference path '{requested_path}' contains forbidden traversal characters"
        )));
    }

    let req_for_exclude = extract_logical_rel_path(requested_path).unwrap_or(requested_path);
    if is_excluded_by_any(req_for_exclude, &snapshot.hard_excluded_paths)
        || is_excluded_by_any(requested_path, &snapshot.hard_excluded_paths)
    {
        return Err(IcmError::ScopeViolation(format!(
            "reference path '{requested_path}' is blocked by hard_exclude policy"
        )));
    }

    let Some(entry) = readable_files(snapshot).find(|file| file.is_called(requested_path)) else {
        return Err(IcmError::ScopeViolation(format!(
            "reference path '{requested_path}' is not in snapshot reference allowlist"
        )));
    };

    if let Some(rel) = extract_logical_rel_path(&entry.logical_source) {
        if is_excluded_by_any(rel, &snapshot.hard_excluded_paths) {
            return Err(IcmError::ScopeViolation(format!(
                "reference '{}' is blocked by hard_exclude policy",
                entry.logical_source
            )));
        }
    }

    let target_path = Path::new(entry.location);
    let (canon_root, canonical) = verify_contained_in_any_root(authorized_roots, target_path)?;
    if let Ok(rel_within_root) = canonical.strip_prefix(&canon_root) {
        let rel_str = path_to_slash(rel_within_root);
        if is_excluded_by_any(&rel_str, &snapshot.hard_excluded_paths) {
            return Err(IcmError::ScopeViolation(format!(
                "reference '{}' resolves to hard-excluded path '{rel_str}'",
                entry.logical_source
            )));
        }
    }
    if !canonical.is_file() {
        return Err(IcmError::NotFound(format!(
            "reference file '{}' does not exist",
            canonical.display()
        )));
    }

    let bytes = fs::read(&canonical).map_err(|source| IcmError::io(&canonical, source))?;
    let current_sha = sha256_digest(&bytes);
    let drifted = current_sha != entry.sha256;

    Ok((canonical, drifted))
}

/// Checks all files recorded in `snapshot` and returns the logical sources whose
/// current on-disk SHA-256 differs from the snapshot digest (or that are unreadable/missing).
///
/// For `CapturedCopy` entries, drift is checked against the immutable captured copy
/// rather than the original live path.
pub fn detect_context_drift(snapshot: &ContextSnapshot) -> Vec<String> {
    let mut drifted = BTreeSet::new();

    for entry in snapshot
        .mounted_files
        .iter()
        .chain(snapshot.reference_files.iter())
    {
        let check_path = match entry.resolution_mode {
            ResourceResolutionMode::LiveWithHashCheck => entry.resolved_path.as_str(),
            ResourceResolutionMode::CapturedCopy => entry
                .captured_path
                .as_deref()
                .unwrap_or(entry.resolved_path.as_str()),
        };

        let current_matches = fs::read(check_path)
            .ok()
            .map(|bytes| sha256_digest(&bytes) == entry.sha256)
            .unwrap_or(false);

        if !current_matches {
            drifted.insert(entry.logical_source.clone());
        }
    }

    drifted.into_iter().collect()
}

/// Verifies that a managed task's target repository and paths are a strict subset of
/// the owning node's resolved `ReadWrite` target permissions.
pub fn validate_task_target_subset(
    node_targets: &[ResolvedTarget],
    task_repo: &str,
    task_paths: &[String],
) -> Result<()> {
    let target = find_matching_target(node_targets, task_repo).ok_or_else(|| {
        IcmError::ScopeViolation(format!(
            "task repo '{task_repo}' is not authorized in node targets"
        ))
    })?;

    if target.mode != TargetAccessMode::ReadWrite {
        return Err(IcmError::ScopeViolation(format!(
            "task repo '{task_repo}' is {:?} in node targets; ReadWrite is required",
            target.mode
        )));
    }

    for raw_path in task_paths {
        let rel = sanitize_relative_path(raw_path).map_err(|_| {
            IcmError::ScopeViolation(format!(
                "task path '{raw_path}' for repo '{task_repo}' is invalid or escapes repo root"
            ))
        })?;
        let rel_str = path_to_slash(&rel);

        if is_excluded_by_any(&rel_str, &target.excluded_paths) {
            return Err(IcmError::ScopeViolation(format!(
                "task path '{rel_str}' in repo '{task_repo}' is excluded by policy"
            )));
        }

        if !target.allowed_paths.is_empty()
            && !target
                .allowed_paths
                .iter()
                .any(|allowed| path_matches_allowed(allowed, &rel_str))
        {
            return Err(IcmError::ScopeViolation(format!(
                "task path '{rel_str}' in repo '{task_repo}' is outside node allowed_paths {:?}",
                target.allowed_paths
            )));
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Internal helpers: target composition
// ---------------------------------------------------------------------------

fn compose_targets(
    profile: ExecutionProfile,
    policies: &[ContextPolicyDef],
    node_targets: &[TargetAccessRule],
    excluded_paths: &[String],
    hard_excluded_paths: &[String],
) -> Result<Vec<ResolvedTarget>> {
    let all_rules: Vec<&TargetAccessRule> = policies
        .iter()
        .flat_map(|p| p.targets.iter())
        .chain(node_targets.iter())
        .collect();

    if all_rules.is_empty() {
        return Ok(Vec::new());
    }

    let repo_keys: BTreeSet<String> = all_rules.iter().map(|r| r.repo.clone()).collect();
    let mut resolved = Vec::with_capacity(repo_keys.len());

    for repo in repo_keys {
        let matching: Vec<&TargetAccessRule> = all_rules
            .iter()
            .copied()
            .filter(|r| r.repo == repo || (repo != "*" && r.repo == "*"))
            .collect();

        // ReadOnly always wins over ReadWrite.
        let mut mode = if matching
            .iter()
            .any(|r| r.mode == TargetAccessMode::ReadOnly)
        {
            TargetAccessMode::ReadOnly
        } else {
            TargetAccessMode::ReadWrite
        };

        let clamped_by_profile =
            profile == ExecutionProfile::Cognitive && mode == TargetAccessMode::ReadWrite;
        if profile == ExecutionProfile::Cognitive {
            mode = TargetAccessMode::ReadOnly;
        }

        // Intersect all non-empty allowed_paths lists.
        let mut effective_allowed: Option<Vec<String>> = None;
        for rule in &matching {
            if rule.allowed_paths.is_empty() {
                continue;
            }
            let normalized =
                collect_sorted_unique(rule.allowed_paths.iter().map(|p| normalize_pattern(p)));
            effective_allowed = match effective_allowed {
                None => Some(normalized),
                Some(current) => {
                    let intersected = intersect_allowed_paths(&current, &normalized);
                    if intersected.is_empty() {
                        return Err(IcmError::ScopeViolation(format!(
                            "conflicting allowed_paths for repo '{repo}' have an empty intersection"
                        )));
                    }
                    Some(intersected)
                }
            };
        }

        let effective_excluded = collect_sorted_unique(
            matching
                .iter()
                .flat_map(|r| r.excluded_paths.iter().map(|p| normalize_pattern(p)))
                .chain(excluded_paths.iter().cloned())
                .chain(hard_excluded_paths.iter().cloned()),
        );

        resolved.push(ResolvedTarget {
            repo,
            mode,
            allowed_paths: effective_allowed.unwrap_or_default(),
            excluded_paths: effective_excluded,
            clamped_by_profile,
            enforcement: EnforcementLevel::Advisory,
        });
    }

    Ok(resolved)
}

fn find_matching_target<'a>(
    targets: &'a [ResolvedTarget],
    repo: &str,
) -> Option<&'a ResolvedTarget> {
    targets
        .iter()
        .find(|t| t.repo == repo)
        .or_else(|| targets.iter().find(|t| t.repo == "*"))
}

fn intersect_allowed_paths(a: &[String], b: &[String]) -> Vec<String> {
    let mut out = BTreeSet::new();
    for pa in a {
        for pb in b {
            if pa == pb || is_wildcard_all(pb) || path_matches_allowed(pb, pa) {
                out.insert(pa.clone());
            } else if is_wildcard_all(pa) || path_matches_allowed(pa, pb) {
                out.insert(pb.clone());
            }
        }
    }
    out.into_iter().collect()
}

// ---------------------------------------------------------------------------
// Internal helpers: source resolution & capture
// ---------------------------------------------------------------------------

fn resolve_source(
    source: &ContextSource,
    input: &ResolveContextInput<'_>,
    targets: &[ResolvedTarget],
    excluded_paths: &[String],
    hard_excluded_paths: &[String],
    attempt_inputs_dir: &Path,
) -> Result<Option<ResolvedFile>> {
    let mode = source.resolution_mode();

    match source {
        ContextSource::InlineNote { name, content, .. } => {
            let safe_name = sanitize_relative_path(name)?;
            let safe_str = path_to_slash(&safe_name);
            let logical = format!("inline:{safe_str}");
            if is_excluded_by_any(&safe_str, hard_excluded_paths)
                || is_excluded_by_any(&logical, hard_excluded_paths)
                || is_excluded_by_any(&safe_str, excluded_paths)
                || is_excluded_by_any(&logical, excluded_paths)
            {
                return Ok(None);
            }

            let copy_rel = PathBuf::from("inline").join(&safe_name);
            let dest = write_captured_copy(
                attempt_inputs_dir,
                input.run_dir,
                &copy_rel,
                content.as_bytes(),
            )?;
            let dest_str = dest.to_string_lossy().into_owned();
            let bytes = content.as_bytes();

            Ok(Some(ResolvedFile {
                logical_source: logical,
                resolved_path: dest_str.clone(),
                resolution_mode: mode,
                captured_path: Some(dest_str),
                sha256: sha256_digest(bytes),
                size_bytes: bytes.len() as u64,
                enforcement: EnforcementLevel::Enforced,
            }))
        }
        ContextSource::WorkspaceFile { path, .. } => {
            let rel = sanitize_relative_path(path)?;
            let rel_str = path_to_slash(&rel);
            let logical = format!("workspace:{rel_str}");
            if is_excluded_by_any(&rel_str, hard_excluded_paths)
                || is_excluded_by_any(&logical, hard_excluded_paths)
                || is_excluded_by_any(&rel_str, excluded_paths)
                || is_excluded_by_any(&logical, excluded_paths)
            {
                return Ok(None);
            }

            let canon =
                verify_canonical_containment(input.artifacts_dir, &input.artifacts_dir.join(&rel))?;
            let resolved_rel = canonical_relative_path(input.artifacts_dir, &canon)?;
            let resolved_logical = format!("workspace:{resolved_rel}");
            if is_excluded_by_any(&resolved_rel, hard_excluded_paths)
                || is_excluded_by_any(&resolved_logical, hard_excluded_paths)
                || is_excluded_by_any(&resolved_rel, excluded_paths)
                || is_excluded_by_any(&resolved_logical, excluded_paths)
            {
                return Ok(None);
            }

            let copy_rel = PathBuf::from("workspace").join(&rel);
            build_resolved_file(
                logical,
                canon,
                mode,
                &copy_rel,
                attempt_inputs_dir,
                input.run_dir,
                false,
            )
            .map(Some)
        }
        ContextSource::WorkItemFile { path, .. } => {
            let rel = sanitize_relative_path(path)?;
            let rel_str = path_to_slash(&rel);
            let logical = format!("work_item:{rel_str}");
            if is_excluded_by_any(&rel_str, hard_excluded_paths)
                || is_excluded_by_any(&logical, hard_excluded_paths)
                || is_excluded_by_any(&rel_str, excluded_paths)
                || is_excluded_by_any(&logical, excluded_paths)
            {
                return Ok(None);
            }

            let canon =
                verify_canonical_containment(input.work_item_dir, &input.work_item_dir.join(&rel))?;
            let resolved_rel = canonical_relative_path(input.work_item_dir, &canon)?;
            let resolved_logical = format!("work_item:{resolved_rel}");
            if is_excluded_by_any(&resolved_rel, hard_excluded_paths)
                || is_excluded_by_any(&resolved_logical, hard_excluded_paths)
                || is_excluded_by_any(&resolved_rel, excluded_paths)
                || is_excluded_by_any(&resolved_logical, excluded_paths)
            {
                return Ok(None);
            }

            let copy_rel = PathBuf::from("work_item").join(&rel);
            build_resolved_file(
                logical,
                canon,
                mode,
                &copy_rel,
                attempt_inputs_dir,
                input.run_dir,
                false,
            )
            .map(Some)
        }
        ContextSource::NodeArtifact { node_id, path, .. } => {
            validate_slug(node_id)?;
            let rel = sanitize_relative_path(path)?;
            let rel_str = path_to_slash(&rel);
            let logical = artifact_source(node_id, &rel_str);
            if is_artifact_excluded(node_id, &rel_str, hard_excluded_paths)
                || is_artifact_excluded(node_id, &rel_str, excluded_paths)
            {
                return Ok(None);
            }

            let Some(producer) = input.run.latest_execution(node_id) else {
                return Err(IcmError::NotFound(format!(
                    "producer node '{node_id}' has no execution for context source '{logical}'"
                )));
            };
            if producer.status != NodeExecStatus::Completed {
                return Err(IcmError::InputBlocked(format!(
                    "producer node '{node_id}' attempt {} is {:?}, not Completed",
                    producer.attempt, producer.status
                )));
            }
            let artifact_root = input
                .run_dir
                .join("attempts")
                .join(node_id)
                .join(format!("attempt-{}", producer.attempt))
                .join("artifacts");
            let canon = verify_canonical_containment(&artifact_root, &artifact_root.join(&rel))?;
            let _ = verify_canonical_containment(input.run_dir, &canon)?;
            let resolved_rel = canonical_relative_path(&artifact_root, &canon)?;
            if is_artifact_excluded(node_id, &resolved_rel, hard_excluded_paths)
                || is_artifact_excluded(node_id, &resolved_rel, excluded_paths)
            {
                return Ok(None);
            }

            let copy_rel = PathBuf::from("artifacts").join(node_id).join(&rel);
            build_resolved_file(
                logical,
                canon,
                mode,
                &copy_rel,
                attempt_inputs_dir,
                input.run_dir,
                true,
            )
            .map(Some)
        }
        ContextSource::RepoFile { repo, path, .. } => {
            let rel = sanitize_relative_path(path)?;
            let rel_str = path_to_slash(&rel);
            let logical = format!("repo:{repo}:{rel_str}");
            if is_excluded_by_any(&rel_str, hard_excluded_paths)
                || is_excluded_by_any(&logical, hard_excluded_paths)
                || is_excluded_by_any(&rel_str, excluded_paths)
                || is_excluded_by_any(&logical, excluded_paths)
            {
                return Ok(None);
            }

            let target = find_matching_target(targets, repo).ok_or_else(|| {
                IcmError::ScopeViolation(format!(
                    "repo '{repo}' is not authorized by context target rules for source '{logical}'"
                ))
            })?;
            if is_excluded_by_any(&rel_str, &target.excluded_paths) {
                return Ok(None);
            }
            if !target.allowed_paths.is_empty()
                && !target
                    .allowed_paths
                    .iter()
                    .any(|allowed| path_matches_allowed(allowed, &rel_str))
            {
                return Err(IcmError::ScopeViolation(format!(
                    "repo source '{logical}' is outside allowed_paths {:?}",
                    target.allowed_paths
                )));
            }

            let repo_root = input.repo_roots.get(repo).ok_or_else(|| {
                IcmError::NotFound(format!("repo root for '{repo}' is not configured"))
            })?;
            let canon = verify_canonical_containment(repo_root, &repo_root.join(&rel))?;
            let resolved_rel = canonical_relative_path(repo_root, &canon)?;
            let resolved_logical = format!("repo:{repo}:{resolved_rel}");
            if is_excluded_by_any(&resolved_rel, hard_excluded_paths)
                || is_excluded_by_any(&resolved_logical, hard_excluded_paths)
                || is_excluded_by_any(&resolved_rel, excluded_paths)
                || is_excluded_by_any(&resolved_logical, excluded_paths)
                || is_excluded_by_any(&resolved_rel, &target.excluded_paths)
            {
                return Ok(None);
            }
            if !target.allowed_paths.is_empty()
                && !target
                    .allowed_paths
                    .iter()
                    .any(|allowed| path_matches_allowed(allowed, &resolved_rel))
            {
                return Err(IcmError::ScopeViolation(format!(
                    "repo source '{logical}' resolves to '{resolved_rel}' outside allowed_paths {:?}",
                    target.allowed_paths
                )));
            }

            let copy_rel = PathBuf::from("repo").join(repo).join(&rel);
            build_resolved_file(
                logical,
                canon,
                mode,
                &copy_rel,
                attempt_inputs_dir,
                input.run_dir,
                false,
            )
            .map(Some)
        }
    }
}

fn build_resolved_file(
    logical_source: String,
    canon_source: PathBuf,
    resolution_mode: ResourceResolutionMode,
    copy_rel: &Path,
    attempt_inputs_dir: &Path,
    run_dir: &Path,
    managed_by_icm: bool,
) -> Result<ResolvedFile> {
    if !canon_source.is_file() {
        return Err(IcmError::NotFound(format!(
            "context source '{logical_source}' not found at '{}'",
            canon_source.display()
        )));
    }

    let bytes = fs::read(&canon_source).map_err(|source| IcmError::io(&canon_source, source))?;
    let sha256 = sha256_digest(&bytes);
    let size_bytes = bytes.len() as u64;

    let (captured_path, enforcement) = match resolution_mode {
        ResourceResolutionMode::CapturedCopy => {
            let dest = write_captured_copy(attempt_inputs_dir, run_dir, copy_rel, &bytes)?;
            (
                Some(dest.to_string_lossy().into_owned()),
                EnforcementLevel::Enforced,
            )
        }
        ResourceResolutionMode::LiveWithHashCheck => (
            None,
            if managed_by_icm {
                EnforcementLevel::Enforced
            } else {
                EnforcementLevel::Advisory
            },
        ),
    };

    Ok(ResolvedFile {
        logical_source,
        resolved_path: canon_source.to_string_lossy().into_owned(),
        resolution_mode,
        captured_path,
        sha256,
        size_bytes,
        enforcement,
    })
}

fn insert_resolved_file(map: &mut BTreeMap<String, ResolvedFile>, file: ResolvedFile) {
    let key = file.logical_source.clone();
    match map.get(&key) {
        Some(existing)
            if existing.resolution_mode == ResourceResolutionMode::CapturedCopy
                && file.resolution_mode == ResourceResolutionMode::LiveWithHashCheck => {}
        _ => {
            map.insert(key, file);
        }
    }
}

fn write_captured_copy(
    attempt_inputs_dir: &Path,
    run_dir: &Path,
    rel: &Path,
    bytes: &[u8],
) -> Result<PathBuf> {
    fs::create_dir_all(attempt_inputs_dir)
        .map_err(|source| IcmError::io(attempt_inputs_dir, source))?;

    let dest_candidate = attempt_inputs_dir.join(rel);
    let dest = verify_canonical_containment(attempt_inputs_dir, &dest_candidate)?;
    let _ = verify_canonical_containment(run_dir, &dest)?;

    let parent = dest.parent().ok_or_else(|| {
        IcmError::InvalidPath(format!(
            "captured copy path '{}' has no parent directory",
            dest.display()
        ))
    })?;
    fs::create_dir_all(parent).map_err(|source| IcmError::io(parent, source))?;

    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = dest.file_name().and_then(|n| n.to_str()).unwrap_or("input");
    let tmp = parent.join(format!(".{file_name}.tmp.{pid}.{seq}"));

    let write_res = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(IcmError::io(&tmp, err));
    }

    if let Err(err) = fs::rename(&tmp, &dest) {
        let _ = fs::remove_file(&tmp);
        return Err(IcmError::io(&dest, err));
    }

    verify_canonical_containment(attempt_inputs_dir, &dest)
}

fn verify_contained_in_any_root(
    authorized_roots: &[PathBuf],
    target: &Path,
) -> Result<(PathBuf, PathBuf)> {
    if authorized_roots.is_empty() {
        return Err(IcmError::ScopeViolation(format!(
            "no authorized roots provided to verify '{}'",
            target.display()
        )));
    }

    let mut last_err = None;
    for root in authorized_roots {
        match verify_canonical_containment(root, target) {
            Ok(canon) => {
                let canon_root =
                    fs::canonicalize(root).map_err(|source| IcmError::io(root, source))?;
                return Ok((canon_root, canon));
            }
            Err(err) => last_err = Some(err),
        }
    }

    Err(last_err.unwrap_or_else(|| {
        IcmError::ScopeViolation(format!(
            "path '{}' is outside all authorized roots",
            target.display()
        ))
    }))
}

// ---------------------------------------------------------------------------
// Internal helpers: path normalization & pattern matching
// ---------------------------------------------------------------------------

fn missing_status(required: bool) -> InputResolutionStatus {
    if required {
        InputResolutionStatus::MissingRequired
    } else {
        InputResolutionStatus::MissingOptional
    }
}

fn canonical_relative_path(root: &Path, canon_target: &Path) -> Result<String> {
    let canon_root = fs::canonicalize(root).map_err(|source| IcmError::io(root, source))?;
    let rel = canon_target.strip_prefix(&canon_root).map_err(|_| {
        IcmError::ScopeViolation(format!(
            "path '{}' escapes authorized root '{}'",
            canon_target.display(),
            canon_root.display()
        ))
    })?;
    Ok(path_to_slash(rel))
}

fn path_to_slash(path: &Path) -> String {
    path.components()
        .filter_map(|c| c.as_os_str().to_str())
        .collect::<Vec<_>>()
        .join("/")
}

fn normalize_pattern(raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    let stripped = trimmed
        .strip_prefix("./")
        .unwrap_or(&trimmed)
        .trim_end_matches('/');
    stripped
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect::<Vec<_>>()
        .join("/")
}

fn is_wildcard_all(pattern: &str) -> bool {
    matches!(pattern, "*" | "**")
}

fn extract_logical_rel_path(s: &str) -> Option<&str> {
    if let Some(rest) = s.strip_prefix("workspace:") {
        Some(rest)
    } else if let Some(rest) = s.strip_prefix("work_item:") {
        Some(rest)
    } else if let Some(rest) = s.strip_prefix("inline:") {
        Some(rest)
    } else if let Some(rest) = s.strip_prefix("repo:") {
        rest.split_once(':').map(|(_, path)| path)
    } else if let Some(rest) = s.strip_prefix("artifact:") {
        rest.split_once(':').map(|(_, path)| path)
    } else {
        None
    }
}

fn is_excluded_by_any(candidate: &str, patterns: &[String]) -> bool {
    let norm = normalize_pattern(candidate);
    patterns.iter().any(|p| path_matches_exclude(p, &norm))
}

/// A pattern can name an artifact by its path, as `step/path`, or as `artifact:step:path`.
fn is_artifact_excluded(node_id: &str, path: &str, patterns: &[String]) -> bool {
    is_excluded_by_any(path, patterns)
        || is_excluded_by_any(&format!("{node_id}/{path}"), patterns)
        || is_excluded_by_any(&artifact_source(node_id, path), patterns)
}

fn path_matches_exclude(raw_pattern: &str, candidate: &str) -> bool {
    let pattern = normalize_pattern(raw_pattern);
    if pattern.is_empty() {
        return false;
    }
    if is_wildcard_all(&pattern) {
        return true;
    }

    let pat_segs: Vec<&str> = pattern.split('/').collect();
    let cand_segs: Vec<&str> = candidate.split('/').collect();

    if pat_segs.len() == 1 {
        let single = pat_segs[0];
        if single.contains('*') || single.contains('?') {
            return cand_segs.iter().any(|seg| segment_glob_match(single, seg));
        }
        return cand_segs.contains(&single);
    }

    // Multi-segment pattern: match full path, directory prefix, or glob.
    if cand_segs.len() >= pat_segs.len()
        && cand_segs[..pat_segs.len()]
            .iter()
            .zip(pat_segs.iter())
            .all(|(c, p)| segment_glob_match(p, c))
    {
        return true;
    }
    segments_glob_match(&pat_segs, &cand_segs)
}

fn path_matches_allowed(raw_pattern: &str, candidate: &str) -> bool {
    let pattern = normalize_pattern(raw_pattern);
    if pattern.is_empty() {
        return false;
    }
    if is_wildcard_all(&pattern) {
        return true;
    }

    let pat_segs: Vec<&str> = pattern.split('/').collect();
    let cand_segs: Vec<&str> = candidate.split('/').collect();

    // Non-glob directory/file prefix anchored at repo root.
    if !pattern.contains('*') && !pattern.contains('?') {
        return cand_segs.len() >= pat_segs.len() && cand_segs[..pat_segs.len()] == pat_segs[..];
    }

    segments_glob_match(&pat_segs, &cand_segs)
}

fn segments_glob_match(pattern: &[&str], path: &[&str]) -> bool {
    match (pattern.first(), path.first()) {
        (None, None) => true,
        (Some(&"**"), _) => {
            // '**' matches zero segments OR consumes one segment and retries.
            segments_glob_match(&pattern[1..], path)
                || (!path.is_empty() && segments_glob_match(pattern, &path[1..]))
        }
        (Some(p), Some(s)) => {
            segment_glob_match(p, s) && segments_glob_match(&pattern[1..], &path[1..])
        }
        _ => false,
    }
}

fn segment_glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_idx = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }

    pi == p.len()
}

fn collect_sorted_unique(iter: impl IntoIterator<Item = String>) -> Vec<String> {
    let set: BTreeSet<String> = iter.into_iter().filter(|s| !s.is_empty()).collect();
    set.into_iter().collect()
}

fn collect_ordered_unique(iter: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for item in iter {
        if !item.is_empty() && seen.insert(item.clone()) {
            out.push(item);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        ArtifactRef, DriftPolicy, NodeContextSpec, NodeExecution, NodeKind, PolicyScope, RunStatus,
    };
    use tempfile::TempDir;

    fn t0() -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-12-19T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc)
    }

    fn base_node(id: &str) -> NodeDef {
        NodeDef {
            id: id.into(),
            name: id.into(),
            description: String::new(),
            instructions: String::new(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec::default(),
            participant: Default::default(),
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: Default::default(),
            inputs: Vec::new(),
            outputs: Vec::new(),
            governance: Default::default(),
            board_group: None,
            assignee: None,
            position_x: 0.0,
            position_y: 0.0,
        }
    }

    fn base_policy(id: &str, scope: PolicyScope) -> ContextPolicyDef {
        ContextPolicyDef {
            id: id.into(),
            scope,
            name: id.into(),
            description: String::new(),
            version: 1,
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            hard_exclude: Vec::new(),
            targets: Vec::new(),
            instruction_constraints: Vec::new(),
            updated_at: Some(t0()),
        }
    }

    fn base_run() -> WorkflowRun {
        WorkflowRun {
            id: "run-1".into(),
            work_item_id: "wi-1".into(),
            workflow_id: "wf-1".into(),
            workflow_scope: PolicyScope::Workspace,
            workflow_version: 1,
            epoch: 1,
            status: RunStatus::Active,
            pinned_policies: BTreeMap::new(),
            executions: Vec::new(),
            edge_states: BTreeMap::new(),
            revisions: Vec::new(),
            reconciliation_items: Vec::new(),
            created_at: t0(),
            updated_at: t0(),
        }
    }

    fn execution(
        node_id: &str,
        attempt: u32,
        epoch: u32,
        status: NodeExecStatus,
        governance_state: GovernanceState,
    ) -> NodeExecution {
        NodeExecution {
            node_id: node_id.into(),
            attempt,
            epoch,
            status,
            cancel_reason: None,
            blocked_reason: None,
            governance_state,
            internal_tasks: Vec::new(),
            result: None,
            approvals: Vec::new(),
            revision_reason: None,
            started_at: Some(t0()),
            completed_at: if status.is_terminal() {
                Some(t0())
            } else {
                None
            },
        }
    }

    struct TestDirs {
        _tmp: TempDir,
        artifacts_dir: PathBuf,
        work_item_dir: PathBuf,
        run_dir: PathBuf,
        repo_dir: PathBuf,
        outside_dir: PathBuf,
    }

    impl TestDirs {
        fn new() -> Self {
            let tmp = TempDir::new().unwrap();
            let artifacts_dir = tmp.path().join("artifacts");
            let work_item_dir = artifacts_dir.join("icm/work-items/wi-1");
            let run_dir = work_item_dir.join("runs/run-1");
            let repo_dir = tmp.path().join("repo-app");
            let outside_dir = tmp.path().join("outside");
            for d in [
                &artifacts_dir,
                &work_item_dir,
                &run_dir,
                &repo_dir,
                &outside_dir,
            ] {
                fs::create_dir_all(d).unwrap();
            }
            Self {
                _tmp: tmp,
                artifacts_dir,
                work_item_dir,
                run_dir,
                repo_dir,
                outside_dir,
            }
        }

        fn repo_roots(&self) -> BTreeMap<String, PathBuf> {
            let mut m = BTreeMap::new();
            m.insert("app".into(), self.repo_dir.clone());
            m
        }
    }

    #[test]
    fn hard_exclude_cannot_be_overridden_by_mount_or_reference() {
        let dirs = TestDirs::new();
        fs::create_dir_all(dirs.work_item_dir.join("secrets")).unwrap();
        fs::write(dirs.work_item_dir.join("secrets/api.key"), "super-secret").unwrap();
        fs::write(dirs.work_item_dir.join("brief.md"), "public brief").unwrap();

        let mut policy = base_policy("security", PolicyScope::Global);
        policy.hard_exclude = vec!["secrets/".into(), "*.pem".into()];
        policy.exclude = vec!["tmp/".into()];

        fs::write(dirs.work_item_dir.join("cert.pem"), "pem-data").unwrap();
        fs::create_dir_all(dirs.work_item_dir.join("tmp")).unwrap();
        fs::write(dirs.work_item_dir.join("tmp/scratch.md"), "scratch").unwrap();

        let mut node = base_node("draft");
        node.context.mount = vec![
            ContextSource::WorkItemFile {
                path: "secrets/api.key".into(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
            },
            ContextSource::WorkItemFile {
                path: "cert.pem".into(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
            },
            ContextSource::WorkItemFile {
                path: "tmp/scratch.md".into(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
            },
            ContextSource::WorkItemFile {
                path: "brief.md".into(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
            },
        ];
        node.context.reference = vec![ContextSource::WorkItemFile {
            path: "secrets/api.key".into(),
            resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
        }];

        let run = base_run();
        let snap = resolve_context_snapshot(ResolveContextInput {
            node: &node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[policy],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &BTreeMap::new(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap();

        assert_eq!(snap.mounted_files.len(), 1);
        assert_eq!(snap.mounted_files[0].logical_source, "work_item:brief.md");
        assert!(snap.reference_files.is_empty());
        assert_eq!(snap.hard_excluded_paths, vec!["*.pem", "secrets"]);
        assert_eq!(snap.excluded_paths, vec!["tmp"]);
        assert_eq!(snap.artifact_write_enforcement, EnforcementLevel::Enforced);
        assert_eq!(
            snap.reference_allowlist_enforcement,
            EnforcementLevel::Enforced
        );
        assert_eq!(snap.fs_isolation_enforcement, EnforcementLevel::Advisory);
        assert_eq!(snap.session_isolation, EnforcementLevel::Enforced);
        assert_eq!(snap.policy_keys, vec!["global:security@1"]);
    }

    #[test]
    fn mount_wins_over_reference_for_same_source() {
        let dirs = TestDirs::new();
        fs::write(dirs.work_item_dir.join("brief.md"), "brief").unwrap();
        fs::write(dirs.work_item_dir.join("appendix.md"), "appendix").unwrap();

        let mut node = base_node("draft");
        node.context.mount = vec![ContextSource::WorkItemFile {
            path: "brief.md".into(),
            resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
        }];
        node.context.reference = vec![
            ContextSource::WorkItemFile {
                path: "brief.md".into(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
            },
            ContextSource::WorkItemFile {
                path: "appendix.md".into(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
            },
        ];

        let run = base_run();
        let snap = resolve_context_snapshot(ResolveContextInput {
            node: &node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &BTreeMap::new(),
            session_isolation: EnforcementLevel::Advisory,
            now: t0(),
        })
        .unwrap();

        assert_eq!(snap.mounted_files.len(), 1);
        assert_eq!(snap.mounted_files[0].logical_source, "work_item:brief.md");
        assert_eq!(snap.reference_files.len(), 1);
        assert_eq!(
            snap.reference_files[0].logical_source,
            "work_item:appendix.md"
        );
        assert_eq!(snap.session_isolation, EnforcementLevel::Advisory);
    }

    #[test]
    fn readonly_wins_and_cognitive_clamps_to_readonly() {
        let dirs = TestDirs::new();
        let mut p1 = base_policy("ro", PolicyScope::Global);
        p1.targets = vec![TargetAccessRule {
            repo: "app".into(),
            mode: TargetAccessMode::ReadOnly,
            allowed_paths: vec!["src/".into(), "tests/".into()],
            excluded_paths: vec!["src/gen/".into()],
        }];

        let mut p2 = base_policy("rw", PolicyScope::Workspace);
        p2.targets = vec![TargetAccessRule {
            repo: "app".into(),
            mode: TargetAccessMode::ReadWrite,
            allowed_paths: vec!["src/api/".into(), "docs/".into()],
            excluded_paths: vec![],
        }];

        let mut exec_node = base_node("impl");
        exec_node.profile = ExecutionProfile::Execution;
        exec_node.requires_repo = true;
        exec_node.targets = vec![TargetAccessRule {
            repo: "app".into(),
            mode: TargetAccessMode::ReadWrite,
            allowed_paths: vec![],
            excluded_paths: vec![],
        }];

        let run = base_run();
        let exec_snap = resolve_context_snapshot(ResolveContextInput {
            node: &exec_node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[p1.clone(), p2.clone()],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &dirs.repo_roots(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap();

        assert_eq!(exec_snap.targets.len(), 1);
        assert_eq!(exec_snap.targets[0].mode, TargetAccessMode::ReadOnly);
        assert!(!exec_snap.targets[0].clamped_by_profile);
        assert_eq!(exec_snap.targets[0].allowed_paths, vec!["src/api"]);
        assert_eq!(exec_snap.targets[0].excluded_paths, vec!["src/gen"]);
        assert_eq!(exec_snap.targets[0].enforcement, EnforcementLevel::Advisory);

        // Cognitive clamps ReadWrite -> ReadOnly even with no ReadOnly policy.
        let mut cog_node = base_node("think");
        cog_node.profile = ExecutionProfile::Cognitive;
        cog_node.targets = vec![TargetAccessRule {
            repo: "app".into(),
            mode: TargetAccessMode::ReadWrite,
            allowed_paths: vec!["src/".into()],
            excluded_paths: vec![],
        }];

        let cog_snap = resolve_context_snapshot(ResolveContextInput {
            node: &cog_node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &dirs.repo_roots(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap();

        assert_eq!(cog_snap.targets.len(), 1);
        assert_eq!(cog_snap.targets[0].mode, TargetAccessMode::ReadOnly);
        assert!(cog_snap.targets[0].clamped_by_profile);
    }

    #[test]
    fn empty_targets_grants_zero_repo_access_and_disjoint_allowed_paths_rejected() {
        let dirs = TestDirs::new();
        fs::write(dirs.repo_dir.join("README.md"), "repo").unwrap();

        let mut node = base_node("no-repo");
        node.context.mount = vec![ContextSource::RepoFile {
            repo: "app".into(),
            path: "README.md".into(),
            resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
        }];

        let run = base_run();
        let err = resolve_context_snapshot(ResolveContextInput {
            node: &node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &dirs.repo_roots(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));

        // Disjoint non-empty allowed_paths must fail rather than widening to empty [].
        let mut p1 = base_policy("backend", PolicyScope::Workspace);
        p1.targets = vec![TargetAccessRule {
            repo: "app".into(),
            mode: TargetAccessMode::ReadWrite,
            allowed_paths: vec!["crates/api/".into()],
            excluded_paths: vec![],
        }];
        let mut p2 = base_policy("frontend", PolicyScope::Workspace);
        p2.targets = vec![TargetAccessRule {
            repo: "app".into(),
            mode: TargetAccessMode::ReadWrite,
            allowed_paths: vec!["web/src/".into()],
            excluded_paths: vec![],
        }];

        let mut exec_node = base_node("impl");
        exec_node.profile = ExecutionProfile::Execution;
        let err = resolve_context_snapshot(ResolveContextInput {
            node: &exec_node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[p1, p2],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &dirs.repo_roots(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));
    }

    #[cfg(unix)]
    #[test]
    fn symlink_escape_rejected_in_mount_and_reference_and_inputs() {
        use std::os::unix::fs::symlink;

        let dirs = TestDirs::new();
        let secret = dirs.outside_dir.join("secret.txt");
        fs::write(&secret, "top-secret").unwrap();
        let escape_link = dirs.work_item_dir.join("escape.md");
        symlink(&secret, &escape_link).unwrap();

        let mut node = base_node("draft");
        node.context.mount = vec![ContextSource::WorkItemFile {
            path: "escape.md".into(),
            resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
        }];

        let run = base_run();
        let err = resolve_context_snapshot(ResolveContextInput {
            node: &node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &BTreeMap::new(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));

        // Also test symlink escape inside producer artifact directory during resolve_inputs.
        let prod_art_dir = dirs.run_dir.join("attempts/spec/attempt-1/artifacts");
        fs::create_dir_all(&prod_art_dir).unwrap();
        symlink(&secret, prod_art_dir.join("spec.md")).unwrap();

        let mut consumer = base_node("design");
        consumer.inputs = vec![ArtifactRef {
            node_id: "spec".into(),
            path: "spec.md".into(),
            required: true,
            require_approved: false,
            allow_if_branch_not_taken: false,
            allow_rejected_evidence: false,
        }];

        let mut run_with_prod = base_run();
        run_with_prod.executions.push(execution(
            "spec",
            1,
            1,
            NodeExecStatus::Completed,
            GovernanceState::NotRequired,
        ));

        let err = resolve_inputs(&consumer, &run_with_prod, &dirs.run_dir, &[], &[]).unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));
    }

    #[cfg(unix)]
    #[test]
    fn internal_symlink_cannot_bypass_hard_exclude_exclude_or_allowed_paths_in_resolve_source() {
        use std::os::unix::fs::symlink;

        let dirs = TestDirs::new();

        // WorkItemFile internal symlink: public.md -> secrets/api.key (hard_exclude + CapturedCopy)
        let wi_secrets = dirs.work_item_dir.join("secrets");
        fs::create_dir_all(&wi_secrets).unwrap();
        fs::write(wi_secrets.join("api.key"), "super-secret").unwrap();
        symlink(
            wi_secrets.join("api.key"),
            dirs.work_item_dir.join("public.md"),
        )
        .unwrap();

        // WorkspaceFile internal symlink: ws_public.md -> tmp/scratch.md (exclude)
        let ws_tmp = dirs.artifacts_dir.join("tmp");
        fs::create_dir_all(&ws_tmp).unwrap();
        fs::write(ws_tmp.join("scratch.md"), "excluded-scratch").unwrap();
        symlink(
            ws_tmp.join("scratch.md"),
            dirs.artifacts_dir.join("ws_public.md"),
        )
        .unwrap();

        // NodeArtifact internal symlink: out.md -> secrets/key.txt (hard_exclude)
        let prod_art_dir = dirs.run_dir.join("attempts/spec/attempt-1/artifacts");
        fs::create_dir_all(prod_art_dir.join("secrets")).unwrap();
        fs::write(prod_art_dir.join("secrets/key.txt"), "artifact-secret").unwrap();
        symlink(
            prod_art_dir.join("secrets/key.txt"),
            prod_art_dir.join("out.md"),
        )
        .unwrap();

        // RepoFile internal symlink: src/link_secret.rs -> secrets/prod.key (hard_exclude)
        fs::create_dir_all(dirs.repo_dir.join("src")).unwrap();
        fs::create_dir_all(dirs.repo_dir.join("secrets")).unwrap();
        fs::create_dir_all(dirs.repo_dir.join("other")).unwrap();
        fs::write(dirs.repo_dir.join("secrets/prod.key"), "prod-secret").unwrap();
        fs::write(dirs.repo_dir.join("other/private.rs"), "private-code").unwrap();
        symlink(
            dirs.repo_dir.join("secrets/prod.key"),
            dirs.repo_dir.join("src/link_secret.rs"),
        )
        .unwrap();
        symlink(
            dirs.repo_dir.join("other/private.rs"),
            dirs.repo_dir.join("src/link_outside_allowed.rs"),
        )
        .unwrap();

        let mut policy = base_policy("sec", PolicyScope::Global);
        policy.hard_exclude = vec!["secrets/".into()];
        policy.exclude = vec!["tmp/".into()];

        let mut run = base_run();
        run.executions.push(execution(
            "spec",
            1,
            1,
            NodeExecStatus::Completed,
            GovernanceState::NotRequired,
        ));

        let mut node = base_node("draft");
        node.profile = ExecutionProfile::Execution;
        node.targets = vec![TargetAccessRule {
            repo: "app".into(),
            mode: TargetAccessMode::ReadOnly,
            allowed_paths: vec!["src/".into()],
            excluded_paths: vec![],
        }];
        node.context.mount = vec![
            ContextSource::WorkItemFile {
                path: "public.md".into(),
                resolution_mode: ResourceResolutionMode::CapturedCopy,
            },
            ContextSource::WorkspaceFile {
                path: "ws_public.md".into(),
                resolution_mode: ResourceResolutionMode::CapturedCopy,
            },
            ContextSource::NodeArtifact {
                node_id: "spec".into(),
                path: "out.md".into(),
                resolution_mode: ResourceResolutionMode::CapturedCopy,
            },
            ContextSource::RepoFile {
                repo: "app".into(),
                path: "src/link_secret.rs".into(),
                resolution_mode: ResourceResolutionMode::CapturedCopy,
            },
        ];

        let snap = resolve_context_snapshot(ResolveContextInput {
            node: &node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: std::slice::from_ref(&policy),
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &dirs.repo_roots(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap();

        assert!(
            snap.mounted_files.is_empty(),
            "expected all excluded symlink targets to be filtered out, got {:?}",
            snap.mounted_files
        );
        let inputs_dir = dirs.run_dir.join("attempts/draft/attempt-1/inputs");
        assert!(
            !inputs_dir.exists(),
            "excluded symlink targets must never be CapturedCopy'd into attempt inputs/"
        );

        // RepoFile internal symlink escaping allowed_paths must fail with ScopeViolation.
        node.context.mount = vec![ContextSource::RepoFile {
            repo: "app".into(),
            path: "src/link_outside_allowed.rs".into(),
            resolution_mode: ResourceResolutionMode::CapturedCopy,
        }];
        let err = resolve_context_snapshot(ResolveContextInput {
            node: &node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[policy],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &dirs.repo_roots(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));
        assert!(!inputs_dir.exists());
    }

    #[test]
    fn captured_copy_persists_immutable_bytes_and_live_detects_drift() {
        let dirs = TestDirs::new();
        let captured_src = dirs.work_item_dir.join("frozen.md");
        let live_src = dirs.work_item_dir.join("live.md");
        fs::write(&captured_src, "v1-frozen").unwrap();
        fs::write(&live_src, "v1-live").unwrap();

        let mut node = base_node("draft");
        node.context.drift_policy = DriftPolicy::BlockUntilRefreshed;
        node.context.mount = vec![
            ContextSource::WorkItemFile {
                path: "frozen.md".into(),
                resolution_mode: ResourceResolutionMode::CapturedCopy,
            },
            ContextSource::WorkItemFile {
                path: "live.md".into(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
            },
        ];

        let run = base_run();
        let snap = resolve_context_snapshot(ResolveContextInput {
            node: &node,
            attempt: 2,
            epoch: 1,
            run: &run,
            policies: &[],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &BTreeMap::new(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap();

        assert_eq!(snap.drift_policy, DriftPolicy::BlockUntilRefreshed);
        assert!(detect_context_drift(&snap).is_empty());

        let frozen_entry = snap
            .mounted_files
            .iter()
            .find(|f| f.logical_source == "work_item:frozen.md")
            .unwrap();
        let cap_path = PathBuf::from(frozen_entry.captured_path.as_ref().unwrap());
        assert!(cap_path.starts_with(fs::canonicalize(&dirs.run_dir).unwrap()));
        assert!(cap_path.to_string_lossy().contains("attempt-2/inputs"));
        assert_eq!(frozen_entry.enforcement, EnforcementLevel::Enforced);
        assert_eq!(fs::read_to_string(&cap_path).unwrap(), "v1-frozen");

        let live_entry = snap
            .mounted_files
            .iter()
            .find(|f| f.logical_source == "work_item:live.md")
            .unwrap();
        assert!(live_entry.captured_path.is_none());
        assert_eq!(live_entry.enforcement, EnforcementLevel::Advisory);

        // Mutate both live source files on disk.
        fs::write(&captured_src, "v2-modified").unwrap();
        fs::write(&live_src, "v2-modified").unwrap();

        // Captured copy stays intact and does NOT drift; live source DOES drift.
        assert_eq!(fs::read_to_string(&cap_path).unwrap(), "v1-frozen");
        let drifted = detect_context_drift(&snap);
        assert_eq!(drifted, vec!["work_item:live.md"]);
    }

    #[test]
    fn resolve_inputs_distinguishes_all_eight_statuses() {
        let dirs = TestDirs::new();

        // Producer 'ok' completed with approved governance + artifact.
        let ok_dir = dirs.run_dir.join("attempts/ok/attempt-1/artifacts");
        fs::create_dir_all(&ok_dir).unwrap();
        fs::write(ok_dir.join("brief.md"), "brief content").unwrap();

        // Producer 'rejected' completed with Rejected governance + artifact.
        let rej_dir = dirs.run_dir.join("attempts/rejected/attempt-1/artifacts");
        fs::create_dir_all(&rej_dir).unwrap();
        fs::write(rej_dir.join("bad.md"), "rejected content").unwrap();

        // Producer 'unapproved' completed without approval.
        let unapp_dir = dirs.run_dir.join("attempts/unapproved/attempt-1/artifacts");
        fs::create_dir_all(&unapp_dir).unwrap();
        fs::write(unapp_dir.join("draft.md"), "draft").unwrap();

        let mut run = base_run();
        run.executions.push(execution(
            "ok",
            1,
            1,
            NodeExecStatus::Completed,
            GovernanceState::Approved,
        ));
        run.executions.push(execution(
            "rejected",
            1,
            1,
            NodeExecStatus::Completed,
            GovernanceState::Rejected,
        ));
        run.executions.push(execution(
            "unapproved",
            1,
            1,
            NodeExecStatus::Completed,
            GovernanceState::NotRequired,
        ));
        run.executions.push(execution(
            "superseded",
            1,
            1,
            NodeExecStatus::Superseded,
            GovernanceState::NotRequired,
        ));

        let mut node = base_node("consumer");
        node.inputs = vec![
            ArtifactRef {
                node_id: "ok".into(),
                path: "brief.md".into(),
                required: true,
                require_approved: true,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            },
            ArtifactRef {
                node_id: "ok".into(),
                path: "missing_req.md".into(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            },
            ArtifactRef {
                node_id: "ok".into(),
                path: "missing_opt.md".into(),
                required: false,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            },
            ArtifactRef {
                node_id: "ok".into(),
                path: "secrets/key.txt".into(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            },
            ArtifactRef {
                node_id: "superseded".into(),
                path: "old.md".into(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            },
            ArtifactRef {
                node_id: "never_run".into(),
                path: "branch.md".into(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: true,
                allow_rejected_evidence: false,
            },
            ArtifactRef {
                node_id: "unapproved".into(),
                path: "draft.md".into(),
                required: true,
                require_approved: true,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            },
            ArtifactRef {
                node_id: "rejected".into(),
                path: "bad.md".into(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            },
            ArtifactRef {
                node_id: "rejected".into(),
                path: "bad.md".into(),
                required: true,
                require_approved: true,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: true,
            },
        ];

        let resolved =
            resolve_inputs(&node, &run, &dirs.run_dir, &[], &["secrets/".into()]).unwrap();

        let statuses: Vec<InputResolutionStatus> = resolved.iter().map(|r| r.status).collect();
        assert_eq!(
            statuses,
            vec![
                InputResolutionStatus::Resolved,
                InputResolutionStatus::MissingRequired,
                InputResolutionStatus::MissingOptional,
                InputResolutionStatus::ExcludedByPolicy,
                InputResolutionStatus::Superseded,
                InputResolutionStatus::ProducerNotActivated,
                InputResolutionStatus::Unapproved,
                InputResolutionStatus::RejectedProducer,
                InputResolutionStatus::Resolved,
            ]
        );
        assert_eq!(
            resolved[0].sha256.as_deref(),
            Some(sha256_digest(b"brief content").as_str())
        );
        assert_eq!(resolved[8].producer_attempt, Some(1));
    }

    #[test]
    fn resolve_reference_file_enforces_allowlist_hard_exclude_containment_and_drift() {
        let dirs = TestDirs::new();
        let ref_file = dirs.work_item_dir.join("ref.md");
        let unallowed_file = dirs.work_item_dir.join("other.md");
        fs::write(&ref_file, "ref-v1").unwrap();
        fs::write(&unallowed_file, "other").unwrap();

        let mut policy = base_policy("sec", PolicyScope::Global);
        policy.hard_exclude = vec!["secrets/".into()];

        let mut node = base_node("review");
        node.context.reference = vec![ContextSource::WorkItemFile {
            path: "ref.md".into(),
            resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
        }];

        let run = base_run();
        let snap = resolve_context_snapshot(ResolveContextInput {
            node: &node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[policy],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &BTreeMap::new(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap();

        // Allowed, no drift.
        let (path, drifted) = resolve_reference_file(
            &snap,
            "work_item:ref.md",
            std::slice::from_ref(&dirs.work_item_dir),
        )
        .unwrap();
        assert_eq!(path, fs::canonicalize(&ref_file).unwrap());
        assert!(!drifted);

        // Drift detected after modifying the live reference file.
        fs::write(&ref_file, "ref-v2").unwrap();
        let (_, drifted_after) = resolve_reference_file(
            &snap,
            "work_item:ref.md",
            std::slice::from_ref(&dirs.work_item_dir),
        )
        .unwrap();
        assert!(drifted_after);

        // Not in allowlist -> ScopeViolation.
        let err = resolve_reference_file(
            &snap,
            "work_item:other.md",
            std::slice::from_ref(&dirs.work_item_dir),
        )
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));

        // Blocked by hard_exclude -> ScopeViolation.
        let err = resolve_reference_file(
            &snap,
            "work_item:secrets/token.txt",
            std::slice::from_ref(&dirs.work_item_dir),
        )
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));

        // Wrong authorized root -> ScopeViolation.
        let err = resolve_reference_file(
            &snap,
            "work_item:ref.md",
            std::slice::from_ref(&dirs.outside_dir),
        )
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_reference_file_rejects_replaced_symlink_escape() {
        use std::os::unix::fs::symlink;

        let dirs = TestDirs::new();
        let ref_file = dirs.work_item_dir.join("ref.md");
        fs::write(&ref_file, "safe").unwrap();
        let secret = dirs.outside_dir.join("secret.md");
        fs::write(&secret, "secret").unwrap();

        let mut node = base_node("review");
        node.context.reference = vec![ContextSource::WorkItemFile {
            path: "ref.md".into(),
            resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
        }];

        let run = base_run();
        let snap = resolve_context_snapshot(ResolveContextInput {
            node: &node,
            attempt: 1,
            epoch: 1,
            run: &run,
            policies: &[],
            artifacts_dir: &dirs.artifacts_dir,
            work_item_dir: &dirs.work_item_dir,
            run_dir: &dirs.run_dir,
            repo_roots: &BTreeMap::new(),
            session_isolation: EnforcementLevel::Enforced,
            now: t0(),
        })
        .unwrap();

        // Replace live reference file with a symlink pointing outside authorized root.
        fs::remove_file(&ref_file).unwrap();
        symlink(&secret, &ref_file).unwrap();

        let err = resolve_reference_file(
            &snap,
            "work_item:ref.md",
            std::slice::from_ref(&dirs.work_item_dir),
        )
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));

        // Also reject an internal symlink targeting a hard-excluded path inside the same root.
        let inner_secret_dir = dirs.work_item_dir.join("secrets");
        fs::create_dir_all(&inner_secret_dir).unwrap();
        let inner_secret = inner_secret_dir.join("api.key");
        fs::write(&inner_secret, "internal-secret").unwrap();
        fs::remove_file(&ref_file).unwrap();
        symlink(&inner_secret, &ref_file).unwrap();

        let mut snap_with_excl = snap.clone();
        snap_with_excl.hard_excluded_paths = vec!["secrets".into()];
        let err = resolve_reference_file(
            &snap_with_excl,
            "work_item:ref.md",
            std::slice::from_ref(&dirs.work_item_dir),
        )
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));
    }

    #[test]
    fn validate_task_target_subset_enforces_rw_allowed_and_excluded_paths() {
        let targets = vec![
            ResolvedTarget {
                repo: "backend".into(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: vec!["crates/api".into(), "crates/core".into()],
                excluded_paths: vec!["crates/api/secrets".into()],
                clamped_by_profile: false,
                enforcement: EnforcementLevel::Advisory,
            },
            ResolvedTarget {
                repo: "infra".into(),
                mode: TargetAccessMode::ReadOnly,
                allowed_paths: vec![],
                excluded_paths: vec![],
                clamped_by_profile: false,
                enforcement: EnforcementLevel::Advisory,
            },
            ResolvedTarget {
                repo: "open".into(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: vec![],
                excluded_paths: vec![],
                clamped_by_profile: false,
                enforcement: EnforcementLevel::Advisory,
            },
        ];

        // Valid subset paths.
        assert!(validate_task_target_subset(
            &targets,
            "backend",
            &["crates/api/src/main.rs".into(), "crates/core".into()]
        )
        .is_ok());
        assert!(
            validate_task_target_subset(&targets, "open", &["anything/file.rs".into()]).is_ok()
        );

        // Outside allowed_paths (including prefix collision crates/api-evil).
        for bad in [
            "crates/web/app.ts",
            "crates/api-evil/src/lib.rs",
            "../escape.rs",
        ] {
            let err = validate_task_target_subset(&targets, "backend", &[bad.into()]).unwrap_err();
            assert!(
                matches!(err, IcmError::ScopeViolation(_)),
                "expected ScopeViolation for {bad:?}"
            );
        }

        // Excluded path rejected.
        let err = validate_task_target_subset(
            &targets,
            "backend",
            &["crates/api/secrets/key.pem".into()],
        )
        .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));

        // ReadOnly repo rejected.
        let err = validate_task_target_subset(&targets, "infra", &["terraform/main.tf".into()])
            .unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));

        // Unknown repo rejected.
        let err = validate_task_target_subset(&targets, "unknown", &["a.rs".into()]).unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));

        // Empty targets grants zero access.
        let err = validate_task_target_subset(&[], "backend", &["a.rs".into()]).unwrap_err();
        assert!(matches!(err, IcmError::ScopeViolation(_)));
    }
}
