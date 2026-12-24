use std::path::{Path, PathBuf};

use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::config::WorkspaceConfig;
use crate::domain::work_item::evaluate_stage_parity;
use crate::error::{EngineerError, Result};
use crate::frontmatter::Document;

pub use crate::domain::work_item::{
    append_revision_log, normalize_tags, validate_work_item_id, Gate, GitHubAssignee,
    GitHubIssueMetadata, GitHubIssueVersion, GitHubSync, PullRequest, PullRequestState, Stage,
    TaskAgentConfig, TaskAgentMode, TicketMeta, TicketPriority, TicketSeverity, TicketStatus,
    WorkItemMeta, WorkType,
};

/// Updates the tags on an existing work item's `README.md` frontmatter.
pub fn set_work_item_tags(item: &mut WorkItem, tags: &[String]) -> Result<Vec<String>> {
    let normalized = normalize_tags(tags);
    item.readme.meta.tags = normalized.clone();
    item.save_readme()?;
    Ok(normalized)
}

/// Replaces a work item's persisted pull requests, sorted by number.
/// Saves `README.md` only when the stored list changes.
pub fn set_pull_requests(item: &mut WorkItem, mut pull_requests: Vec<PullRequest>) -> Result<bool> {
    pull_requests.sort_by_key(|pr| pr.number);
    if item.readme.meta.pull_requests == pull_requests {
        return Ok(false);
    }
    item.readme.meta.pull_requests = pull_requests;
    item.save_readme()?;
    Ok(true)
}

/// Loaded work item with its directory path and parsed `README.md`.
/// A loaded ticket entry: `(filename, parsed frontmatter document)`.
pub type TicketEntry = (String, Document<TicketMeta>);

#[derive(Debug, Clone)]
pub struct WorkItem {
    pub dir: PathBuf,
    pub readme: Document<WorkItemMeta>,
}

/// Structured view of `README.md` for Hybrid Form editing, compiled back to single Markdown.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReadmeView {
    pub meta: WorkItemMeta,
    pub description: String,
    pub explanation: String,
    pub artifact_index: Vec<String>,
    pub revision_log: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_sections: Vec<(String, String)>,
}

impl ReadmeView {
    /// Parses a `Document<WorkItemMeta>` into structured sections, preserving any unrecognized `##` sections.
    pub fn from_document(doc: &Document<WorkItemMeta>) -> Self {
        let mut description = Vec::new();
        let mut explanation = Vec::new();
        let mut artifact_index = Vec::new();
        let mut revision_log = Vec::new();
        let mut extra_sections: Vec<(String, Vec<&str>)> = Vec::new();

        enum Section {
            None,
            Description,
            Explanation,
            ArtifactIndex,
            RevisionLog,
            Extra(usize),
        }

        let mut current = Section::None;
        for line in doc.body.lines() {
            let trimmed = line.trim();
            if let Some(heading) = trimmed.strip_prefix("## ") {
                let title = heading.trim();
                current = match title {
                    "Description" => Section::Description,
                    "Explanation" => Section::Explanation,
                    "Artifact Index" => Section::ArtifactIndex,
                    "Revision Log" => Section::RevisionLog,
                    other => {
                        let idx = extra_sections.len();
                        extra_sections.push((other.to_string(), Vec::new()));
                        Section::Extra(idx)
                    }
                };
                continue;
            }
            match current {
                Section::None => {}
                Section::Description => description.push(line),
                Section::Explanation => explanation.push(line),
                Section::ArtifactIndex => {
                    if !trimmed.is_empty() {
                        artifact_index.push(trimmed.to_string());
                    }
                }
                Section::RevisionLog => {
                    if !trimmed.is_empty() {
                        revision_log.push(trimmed.to_string());
                    }
                }
                Section::Extra(idx) => {
                    if let Some((_, lines)) = extra_sections.get_mut(idx) {
                        lines.push(line);
                    }
                }
            }
        }

        Self {
            meta: doc.meta.clone(),
            description: description.join("\n").trim().to_string(),
            explanation: explanation.join("\n").trim().to_string(),
            artifact_index,
            revision_log,
            extra_sections: extra_sections
                .into_iter()
                .map(|(h, lines)| (h, lines.join("\n").trim().to_string()))
                .collect(),
        }
    }

    /// Compiles the structured view back into a single `Document<WorkItemMeta>`.
    pub fn to_document(&self) -> Document<WorkItemMeta> {
        let id = &self.meta.id;
        let title = &self.meta.title;
        let desc = self.description.trim();
        let expl = self.explanation.trim();
        let artifacts = if self.artifact_index.is_empty() {
            "- [ ] `brief.md` — Pending".to_string()
        } else {
            self.artifact_index.join("\n")
        };
        let revisions = self.revision_log.join("\n");

        let mut body = format!(
            "\n# {id}: {title}\n\n## Description\n{desc}\n\n## Explanation\n{expl}\n\n## Artifact Index\n{artifacts}\n\n## Revision Log\n{revisions}\n"
        );
        for (heading, content) in &self.extra_sections {
            body.push_str(&format!("\n## {heading}\n{}\n", content.trim()));
        }

        Document {
            meta: self.meta.clone(),
            body,
        }
    }
}

impl WorkItem {
    /// Returns the path to `README.md`.
    pub fn readme_path(&self) -> PathBuf {
        self.dir.join("README.md")
    }

    /// Saves `README.md` back to disk.
    pub fn save_readme(&self) -> Result<()> {
        crate::config::write_atomic(&self.readme_path(), self.readme.render()?.as_bytes())
    }

    /// Lists all `tickets/*.md` files sorted by filename.
    pub fn load_tickets(&self) -> Result<Vec<TicketEntry>> {
        self.read_tickets()?.into_iter().collect()
    }

    pub fn read_tickets(&self) -> Result<Vec<Result<TicketEntry>>> {
        let tickets_dir = self.dir.join("tickets");
        if !tickets_dir.exists() {
            return Ok(Vec::new());
        }
        let mut entries: Vec<PathBuf> = std::fs::read_dir(&tickets_dir)
            .map_err(|source| EngineerError::Io {
                path: tickets_dir.clone(),
                source,
            })?
            .filter_map(|e| e.ok().map(|de| de.path()))
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
            .collect();
        entries.sort();

        let mut out = Vec::with_capacity(entries.len());
        for path in entries {
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string();
            out.push(Document::<TicketMeta>::read_from(&path).map(|doc| (name, doc)));
        }
        Ok(out)
    }
}

/// Scaffolds a new work item folder under `<artifacts_dir>/active-work/<ID>/`.
pub fn create_work_item(
    ws: &WorkspaceConfig,
    id: &str,
    title: &str,
    work_type: WorkType,
) -> Result<WorkItem> {
    create_work_item_with_inquiry(ws, id, title, work_type, None)
}

/// Scaffolds a new work item folder with an initial `inquiry.md` markdown document.
pub fn create_work_item_with_inquiry(
    ws: &WorkspaceConfig,
    id: &str,
    title: &str,
    work_type: WorkType,
    inquiry_markdown: Option<&str>,
) -> Result<WorkItem> {
    create_work_item_with_draft(ws, id, title, work_type, inquiry_markdown, false)
}

pub fn create_work_item_with_draft(
    ws: &WorkspaceConfig,
    id: &str,
    title: &str,
    work_type: WorkType,
    inquiry_markdown: Option<&str>,
    draft: bool,
) -> Result<WorkItem> {
    create_work_item_with_options(ws, id, title, work_type, inquiry_markdown, draft, &[])
}

pub fn create_work_item_with_options(
    ws: &WorkspaceConfig,
    id: &str,
    title: &str,
    work_type: WorkType,
    inquiry_markdown: Option<&str>,
    draft: bool,
    tags: &[String],
) -> Result<WorkItem> {
    validate_work_item_id(id)?;
    let dir = ws.active_work_dir().join(id);
    if dir.exists() || ws.archive_dir().join(id).exists() {
        return Err(EngineerError::WorkItemAlreadyExists(id.to_string()));
    }
    let initial_stage = match work_type {
        WorkType::Issue => Stage::Triage,
        WorkType::Feature => Stage::Brief,
    };

    let meta = WorkItemMeta {
        id: id.to_string(),
        title: title.to_string(),
        work_type,
        stage: initial_stage,
        gate: Gate::Pending,
        rewind_target: None,
        active_ticket: None,
        draft,
        tags: normalize_tags(tags),
        github_issue: None,
        pull_requests: Vec::new(),
    };

    let inquiry_body = inquiry_markdown
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("_No inquiry description provided yet._");
    let inquiry_content = format!("# {id} — {title}\n\n{inquiry_body}\n");
    let inquiry_path = dir.join("inquiry.md");

    let timestamp = Local::now().format("%Y-%m-%d %H:%M");
    let view = ReadmeView {
        meta,
        description: String::new(),
        explanation: String::new(),
        artifact_index: vec![
            "- [x] `inquiry.md` — Captured".to_string(),
            "- [ ] `brief.md` — Pending".to_string(),
            "- [ ] `spec.md` — Not started".to_string(),
            "- [ ] `design.md` — Not started".to_string(),
            "- [ ] `tickets/` — Not started".to_string(),
        ],
        revision_log: vec![format!(
            "- `{timestamp}` `[init]`: Created {id} at stage `{initial_stage}` with inquiry.md."
        )],
        extra_sections: Vec::new(),
    };

    let item = WorkItem {
        dir,
        readme: view.to_document(),
    };
    let active_dir = ws.active_work_dir();
    std::fs::create_dir_all(&active_dir).map_err(|source| EngineerError::Io {
        path: active_dir,
        source,
    })?;
    std::fs::create_dir(&item.dir).map_err(|source| {
        if source.kind() == std::io::ErrorKind::AlreadyExists {
            EngineerError::WorkItemAlreadyExists(id.to_string())
        } else {
            EngineerError::Io {
                path: item.dir.clone(),
                source,
            }
        }
    })?;
    let write = std::fs::write(&inquiry_path, inquiry_content)
        .map_err(|source| EngineerError::Io {
            path: inquiry_path,
            source,
        })
        .and_then(|()| item.save_readme());
    if let Err(err) = write {
        let _ = std::fs::remove_dir_all(&item.dir);
        return Err(err);
    }
    Ok(item)
}

const GITHUB_INQUIRY_LINK: &str = "**GitHub issue** <";
const LOCAL_INQUIRY_SEPARATOR: &str = "\n\n<!-- engineer:local-inquiry -->\n";

impl WorkItem {
    pub fn github_issue_url(&self) -> Result<Option<String>> {
        if let Some(source) = &self.readme.meta.github_issue {
            return Ok(Some(source.url.clone()));
        }
        if !self.readme.meta.id.starts_with("GH-") {
            return Ok(None);
        }
        let path = self.dir.join("inquiry.md");
        match std::fs::read_to_string(&path) {
            Ok(inquiry) => Ok(legacy_github_url(&inquiry).map(str::to_string)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(source) => Err(EngineerError::Io { path, source }),
        }
    }
}

fn legacy_github_url(inquiry: &str) -> Option<&str> {
    inquiry
        .split_once("\n\n")?
        .1
        .lines()
        .next()?
        .strip_prefix(GITHUB_INQUIRY_LINK)?
        .strip_suffix('>')
}

pub fn sync_github_issue(
    ws: &WorkspaceConfig,
    number: u64,
    title: &str,
    body: &str,
    url: &str,
    updated_at: Option<DateTime<Utc>>,
    metadata: GitHubIssueMetadata,
) -> Result<GitHubSync> {
    let id = format!("GH-{number}");
    let description = format!("{GITHUB_INQUIRY_LINK}{url}>\n\n{}", body.trim());
    let inquiry = format!("# {id} — {title}\n\n{}\n", description.trim());
    let fingerprint = |text: &str| {
        Sha256::digest(text.trim_end().as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    };
    let closed = metadata
        .state
        .as_deref()
        .is_some_and(|state| state.eq_ignore_ascii_case("closed"));
    let version = GitHubIssueVersion {
        url: url.to_string(),
        updated_at,
        issue_type: metadata.issue_type,
        assignees: metadata.assignees,
        state: metadata.state,
        inquiry_sha256: fingerprint(&inquiry),
    };
    let mut item = match load_work_item_for_review(ws, &id) {
        Ok(item) => item,
        Err(EngineerError::WorkItemNotFound(_)) => {
            if closed {
                return Ok(GitHubSync::Unchanged);
            }
            let mut item = create_work_item_with_draft(
                ws,
                &id,
                title,
                WorkType::Issue,
                Some(&description),
                true,
            )?;
            item.readme.meta.github_issue = Some(version);
            item.save_readme()?;
            return Ok(GitHubSync::Imported);
        }
        Err(err) => return Err(err),
    };

    let previous = item.readme.meta.github_issue.clone();
    let previous = previous.as_ref();
    if previous
        .and_then(|source| source.updated_at)
        .zip(updated_at)
        .is_some_and(|(previous, received)| previous > received)
    {
        return Ok(GitHubSync::Unchanged);
    }
    let path = item.dir.join("inquiry.md");
    let stored = match std::fs::read_to_string(&path) {
        Ok(stored) => stored,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && previous.is_some() => {
            String::new()
        }
        Err(source) => return Err(EngineerError::Io { path, source }),
    };
    if previous.is_none() && legacy_github_url(&stored).is_none() {
        return Ok(GitHubSync::Unchanged);
    }

    let (previous_inquiry, local_notes) = stored
        .split_once(LOCAL_INQUIRY_SEPARATOR)
        .unwrap_or((&stored, ""));
    let remote_changed = previous
        .map(|source| source.inquiry_sha256 != version.inquiry_sha256)
        .unwrap_or_else(|| fingerprint(previous_inquiry) != version.inquiry_sha256);
    let changed = remote_changed || item.readme.meta.title != title;
    if changed {
        let was_edited_locally = previous
            .map(|source| fingerprint(previous_inquiry) != source.inquiry_sha256)
            .unwrap_or_else(|| {
                item.readme
                    .body
                    .lines()
                    .any(|line| line.contains("`[human-edit]`: Updated inquiry.md."))
            });
        let mut content = inquiry;
        if !local_notes.is_empty() || (was_edited_locally && !previous_inquiry.is_empty()) {
            content = content.trim_end().to_string();
            content.push_str(LOCAL_INQUIRY_SEPARATOR);
            if was_edited_locally
                && !previous_inquiry.is_empty()
                && fingerprint(previous_inquiry) != version.inquiry_sha256
            {
                content.push_str("## Previous local Inquiry\n\n");
                content.push_str(previous_inquiry.trim_end());
                content.push_str("\n\n");
            }
            content.push_str(local_notes);
        }
        crate::config::write_atomic(&path, content.as_bytes())?;
        let previous_heading = format!("\n# {id}: {}\n", item.readme.meta.title);
        let heading = format!("\n# {id}: {title}\n");
        item.readme.body = item.readme.body.replacen(&previous_heading, &heading, 1);
        item.readme.meta.title = title.to_string();
        append_revision_log(
            &mut item.readme.body,
            "[github-sync]",
            "Updated from GitHub.",
        );
    }
    if changed || previous != Some(&version) {
        item.readme.meta.github_issue = Some(version);
        item.save_readme()?;
        return Ok(GitHubSync::Updated);
    }
    Ok(GitHubSync::Unchanged)
}

pub fn move_draft_to_planning(item: &mut WorkItem) -> Result<()> {
    if item.readme.meta.draft {
        item.readme.meta.draft = false;
        append_revision_log(&mut item.readme.body, "[draft]", "Moved to Planning.");
        item.save_readme()?;
    }
    Ok(())
}

/// Loads an existing work item by ID from `active-work/`.
pub fn load_work_item(ws: &WorkspaceConfig, id: &str) -> Result<WorkItem> {
    validate_work_item_id(id)?;
    load_work_item_from(ws.active_work_dir().join(id), id)
}

/// Loads a work item for display, including items already moved to the archive.
pub fn load_work_item_for_review(ws: &WorkspaceConfig, id: &str) -> Result<WorkItem> {
    match load_work_item(ws, id) {
        Err(EngineerError::WorkItemNotFound(_)) => {
            load_work_item_from(ws.archive_dir().join(id), id)
        }
        result => result,
    }
}

fn load_work_item_from(dir: PathBuf, id: &str) -> Result<WorkItem> {
    let readme_path = dir.join("README.md");
    if !readme_path.exists() {
        return Err(EngineerError::WorkItemNotFound(id.to_string()));
    }
    let readme = Document::<WorkItemMeta>::read_from(&readme_path)?;
    Ok(WorkItem { dir, readme })
}

/// Lists all active work items sorted by ID. Fails if any of them cannot be read;
/// use [`scan_work_items`] to work with the others.
pub fn list_work_items(ws: &WorkspaceConfig) -> Result<Vec<WorkItem>> {
    list_work_items_in(&ws.active_work_dir())
}

pub fn list_archived_work_items(ws: &WorkspaceConfig) -> Result<Vec<WorkItem>> {
    list_work_items_in(&ws.archive_dir())
}

/// A work item whose `README.md` exists but cannot be read.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct UnreadableWorkItem {
    pub id: String,
    pub path: PathBuf,
    pub error: String,
    #[serde(skip)]
    pub dir: PathBuf,
}

/// The work items of a folder, with the unreadable ones kept apart so that one
/// damaged file cannot hide the rest.
#[derive(Debug, Clone, Default)]
pub struct WorkItemScan {
    pub items: Vec<WorkItem>,
    pub unreadable: Vec<UnreadableWorkItem>,
}

impl WorkItemScan {
    /// The folders of all items, readable or not.
    pub fn dirs(&self) -> impl Iterator<Item = &Path> {
        self.items
            .iter()
            .map(|item| item.dir.as_path())
            .chain(self.unreadable.iter().map(|item| item.dir.as_path()))
    }
}

pub fn scan_work_items(ws: &WorkspaceConfig) -> Result<WorkItemScan> {
    scan_work_items_in(&ws.active_work_dir())
}

pub fn scan_archived_work_items(ws: &WorkspaceConfig) -> Result<WorkItemScan> {
    scan_work_items_in(&ws.archive_dir())
}

fn scan_work_items_in(dir: &Path) -> Result<WorkItemScan> {
    let mut scan = WorkItemScan::default();
    for dir in work_item_dirs(dir)? {
        let path = dir.join("README.md");
        match Document::<WorkItemMeta>::read_from(&path) {
            Ok(readme) => scan.items.push(WorkItem { dir, readme }),
            Err(err) => scan.unreadable.push(UnreadableWorkItem {
                id: dir
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                path,
                error: err.to_string(),
                dir,
            }),
        }
    }
    Ok(scan)
}

fn list_work_items_in(dir: &Path) -> Result<Vec<WorkItem>> {
    work_item_dirs(dir)?
        .into_iter()
        .map(|dir| {
            let readme = Document::<WorkItemMeta>::read_from(&dir.join("README.md"))?;
            Ok(WorkItem { dir, readme })
        })
        .collect()
}

fn work_item_dirs(dir: &Path) -> Result<Vec<PathBuf>> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(dir)
        .map_err(|source| EngineerError::Io {
            path: dir.to_path_buf(),
            source,
        })?
        .filter_map(|e| e.ok().map(|de| de.path()))
        .filter(|p| p.is_dir() && p.join("README.md").exists())
        .collect();
    dirs.sort();
    Ok(dirs)
}

/// Advances a work item to the next stage after checking gate and artifact preconditions.
pub fn advance_work_item(ws: &WorkspaceConfig, item: &mut WorkItem) -> Result<Stage> {
    if item.readme.meta.draft {
        return Err(EngineerError::InvalidTransition(
            "Move the draft to Planning before advancing".to_string(),
        ));
    }
    if item.readme.meta.gate == Gate::RewindRequired {
        return Err(EngineerError::InvalidTransition(
            "gate is `rewind_required`; resolve rewind-request.md before advancing".to_string(),
        ));
    }
    if item.readme.meta.gate == Gate::AwaitingApproval {
        return Err(EngineerError::InvalidTransition(
            "gate is `awaiting_approval`; run `engineer approve` first".to_string(),
        ));
    }

    let current = item.readme.meta.stage;
    if matches!(current, Stage::Triage | Stage::Brief) {
        sync_brief_additional_notes(item)?;
    }
    if let Some(artifact) = current.required_artifact() {
        let path = item.dir.join(artifact);
        if !path.exists() {
            return Err(EngineerError::MissingArtifact {
                stage: current.to_string(),
                artifact: artifact.to_string(),
            });
        }
    }

    if current == Stage::Tickets {
        let tickets = item.load_tickets()?;
        if tickets.is_empty() {
            return Err(EngineerError::MissingArtifact {
                stage: current.to_string(),
                artifact: "tickets/*.md".to_string(),
            });
        }
        if item.readme.meta.active_ticket.is_none() {
            if let Some((first_name, _)) = tickets.first() {
                item.readme.meta.active_ticket = Some(first_name.clone());
            }
        }
    }

    let next_stage = if current == Stage::Triage && item.readme.meta.gate == Gate::Bypassed {
        let tickets = item.load_tickets()?;
        if tickets.is_empty() {
            Stage::Tickets
        } else {
            if item.readme.meta.active_ticket.is_none() {
                if let Some((first_name, _)) = tickets.first() {
                    item.readme.meta.active_ticket = Some(first_name.clone());
                }
            }
            Stage::Dev
        }
    } else {
        current.next().ok_or_else(|| {
            EngineerError::InvalidTransition("work item is already at `delivery`".to_string())
        })?
    };

    let unchecked = if next_stage == Stage::Delivery {
        crate::verification::ensure_verified(ws, item)?
    } else {
        Vec::new()
    };

    let was_bypassed = current == Stage::Triage && item.readme.meta.gate == Gate::Bypassed;
    item.readme.meta.stage = next_stage;
    item.readme.meta.gate = Gate::Pending;
    sync_artifact_index(item);
    let log_tag = if was_bypassed {
        format!("[{current} -> bypass -> {next_stage}]")
    } else {
        format!("[{current} -> {next_stage}]")
    };
    let note = if was_bypassed {
        "Fast-tracked past dev playbook via triage gate.".to_string()
    } else if unchecked.is_empty() {
        "Advanced stage.".to_string()
    } else {
        let names = unchecked.join("`, `");
        format!("Advanced stage. Not verified, no command is set: `{names}`.")
    };
    append_revision_log(&mut item.readme.body, &log_tag, &note);

    if next_stage == Stage::Delivery {
        item.readme.meta.gate = Gate::Passed;
        item.save_readme()?;
        archive_work_item(ws, item)?;
    } else {
        item.save_readme()?;
    }

    Ok(next_stage)
}

/// Transitions a single ticket's status and syncs `active_ticket` on the parent Epic.
pub fn transition_ticket(
    item: &mut WorkItem,
    ticket_file: &str,
    new_status: TicketStatus,
) -> Result<()> {
    if ticket_file.trim().is_empty()
        || ticket_file == "."
        || ticket_file == ".."
        || ticket_file.contains('/')
        || ticket_file.contains('\\')
    {
        return Err(EngineerError::InvalidTransition(format!(
            "invalid ticket filename `{ticket_file}`"
        )));
    }
    let ticket_path = item.dir.join("tickets").join(ticket_file);
    if !ticket_path.exists() {
        return Err(EngineerError::MissingArtifact {
            stage: "tickets".to_string(),
            artifact: ticket_file.to_string(),
        });
    }
    let mut doc = Document::<TicketMeta>::read_from(&ticket_path)?;
    doc.meta.status = new_status;
    doc.write_to(&ticket_path)?;

    if new_status == TicketStatus::InProgress || new_status == TicketStatus::Verification {
        item.readme.meta.active_ticket = Some(ticket_file.to_string());
    }
    append_revision_log(
        &mut item.readme.body,
        &format!("[ticket:{ticket_file}]"),
        &format!("Status -> {:?}", new_status).to_lowercase(),
    );
    item.save_readme()
}

/// Marks a `triage` item as `gate: bypassed` and fast-tracks it past `brief`/`spec`/`design`.
pub fn bypass_triage_gate(ws: &WorkspaceConfig, item: &mut WorkItem) -> Result<Stage> {
    if item.readme.meta.stage != Stage::Triage {
        return Err(EngineerError::InvalidTransition(
            "triage bypass is only valid at stage `triage`".to_string(),
        ));
    }
    item.readme.meta.gate = Gate::Bypassed;
    advance_work_item(ws, item)
}

/// Marks the current stage as waiting for human sign-off or input (`gate: awaiting_approval`).
pub fn request_human_approval(item: &mut WorkItem, reason: Option<&str>) -> Result<()> {
    if item.readme.meta.draft {
        return Err(EngineerError::InvalidTransition(
            "Move the draft to Planning before requesting human approval".to_string(),
        ));
    }
    if item.readme.meta.gate == Gate::RewindRequired {
        return Err(EngineerError::InvalidTransition(
            "gate is `rewind_required`; resolve rewind-request.md before requesting approval"
                .to_string(),
        ));
    }
    item.readme.meta.gate = Gate::AwaitingApproval;
    sync_artifact_index(item);
    let stage = item.readme.meta.stage;
    let note = reason
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Requested human approval.");
    append_revision_log(
        &mut item.readme.body,
        &format!("[{stage} -> awaiting_approval]"),
        note,
    );
    item.save_readme()
}

/// Approves a stage waiting on `awaiting_approval` and sets `gate: passed`.
pub fn approve_work_item(item: &mut WorkItem) -> Result<()> {
    if item.readme.meta.gate != Gate::AwaitingApproval {
        return Err(EngineerError::InvalidTransition(format!(
            "expected gate `awaiting_approval`, found `{:?}`",
            item.readme.meta.gate
        )));
    }
    item.readme.meta.gate = Gate::Passed;
    sync_artifact_index(item);
    let stage = item.readme.meta.stage;
    append_revision_log(
        &mut item.readme.body,
        &format!("[{stage} -> approved]"),
        "Human approval granted.",
    );
    item.save_readme()
}

/// Recomputes `## Artifact Index` lines in `README.md` from current stage, gate, and files on disk.
pub fn sync_artifact_index(item: &mut WorkItem) {
    let stage = item.readme.meta.stage;
    let gate = item.readme.meta.gate;
    let rewind = item.readme.meta.rewind_target;

    let rank = |s: Stage| -> u8 {
        match s {
            Stage::Triage => 0,
            Stage::Brief => 1,
            Stage::Spec => 2,
            Stage::Design => 3,
            Stage::Tickets => 4,
            Stage::Dev => 5,
            Stage::Verification => 6,
            Stage::Delivery => 7,
        }
    };
    let cur_rank = rank(stage);

    let line_for = |target: Stage, file: &str, exists: bool, done_label: &str| -> String {
        if gate == Gate::RewindRequired && rewind == Some(target) {
            return format!("- [!] `{file}` — Rewind requested");
        }
        if cur_rank > rank(target) && exists {
            return format!("- [x] `{file}` — {done_label}");
        }
        if stage == target {
            if gate == Gate::AwaitingApproval {
                return format!("- [ ] `{file}` — Awaiting approval");
            }
            if gate == Gate::Passed && exists {
                return format!("- [x] `{file}` — {done_label}");
            }
            return format!("- [ ] `{file}` — Pending");
        }
        format!("- [ ] `{file}` — Not started")
    };

    let has_tickets = item.load_tickets().map(|t| !t.is_empty()).unwrap_or(false);
    let fast_tracked = cur_rank >= rank(Stage::Tickets)
        && !item.dir.join("spec.md").exists()
        && !item.dir.join("design.md").exists();

    let mut index_lines = Vec::new();
    if item.dir.join("inquiry.md").exists() {
        index_lines.push("- [x] `inquiry.md` — Captured".to_string());
    }
    index_lines.push(line_for(
        Stage::Brief,
        "brief.md",
        item.dir.join("brief.md").exists(),
        "Approved",
    ));
    if fast_tracked {
        index_lines.push("- [x] `spec.md` — Skipped (fast-track)".to_string());
        index_lines.push("- [x] `design.md` — Skipped (fast-track)".to_string());
    } else {
        index_lines.push(line_for(
            Stage::Spec,
            "spec.md",
            item.dir.join("spec.md").exists(),
            "Approved",
        ));
        index_lines.push(line_for(
            Stage::Design,
            "design.md",
            item.dir.join("design.md").exists(),
            "Approved",
        ));
    }
    index_lines.push(line_for(Stage::Tickets, "tickets/", has_tickets, "Sliced"));

    let mut view = ReadmeView::from_document(&item.readme);
    view.artifact_index = index_lines;
    item.readme = view.to_document();
}

/// Subfolder inside a work item directory where triage evidence markdown files are stored.
pub const EVIDENCE_DIR: &str = "evidence";

/// Lists sorted relative paths (`evidence/<file>.md`) inside `item.dir/evidence/`.
pub fn list_evidence_files(item: &WorkItem) -> Vec<String> {
    let dir = item.dir.join(EVIDENCE_DIR);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut files: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_file() {
                return None;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || !name.ends_with(".md") {
                return None;
            }
            Some(format!("{EVIDENCE_DIR}/{name}"))
        })
        .collect();
    files.sort();
    files
}

fn is_evidence_link_line(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.starts_with("- [") && trimmed.contains("](evidence/") && trimmed.ends_with(".md)")
}

/// Idempotently inserts or updates the `## Additional Notes` section of `brief.md`
/// with links to all `evidence/*.md` files, preserving any manual notes in that section.
pub fn upsert_brief_additional_notes(brief_content: &str, evidence_files: &[String]) -> String {
    let lines: Vec<&str> = brief_content.lines().collect();
    let heading_idx = lines
        .iter()
        .position(|line| line.trim().eq_ignore_ascii_case("## additional notes"));

    let evidence_lines: Vec<String> = evidence_files
        .iter()
        .map(|rel| format!("- [{rel}]({rel})"))
        .collect();

    let Some(start) = heading_idx else {
        if evidence_lines.is_empty() {
            return brief_content.to_string();
        }
        let trimmed = brief_content.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            return format!("## Additional Notes\n\n{}\n", evidence_lines.join("\n"));
        }
        return format!(
            "{trimmed}\n\n## Additional Notes\n\n{}\n",
            evidence_lines.join("\n")
        );
    };

    let end = lines
        .iter()
        .enumerate()
        .skip(start + 1)
        .find(|(_, line)| line.trim().starts_with("## "))
        .map(|(idx, _)| idx)
        .unwrap_or(lines.len());

    let manual_lines: Vec<&str> = lines[start + 1..end]
        .iter()
        .copied()
        .filter(|line| !is_evidence_link_line(line))
        .collect();
    let manual_trimmed = manual_lines.join("\n");
    let manual_trimmed = manual_trimmed.trim();

    let mut section_parts: Vec<String> = vec![lines[start].to_string()];
    if !evidence_lines.is_empty() {
        section_parts.push(String::new());
        section_parts.extend(evidence_lines);
    }
    if !manual_trimmed.is_empty() {
        section_parts.push(String::new());
        section_parts.push(manual_trimmed.to_string());
    }

    let mut out: Vec<String> = lines[..start].iter().map(|s| (*s).to_string()).collect();
    out.extend(section_parts);
    if end < lines.len() {
        out.push(String::new());
        out.extend(lines[end..].iter().map(|s| (*s).to_string()));
    }

    let mut result = out.join("\n");
    if !result.ends_with('\n') {
        result.push('\n');
    }
    result
}

/// Syncs `brief.md`'s `## Additional Notes` section with `evidence/*.md` if `brief.md` exists.
/// Returns `Ok(true)` if `brief.md` was updated, `Ok(false)` otherwise.
pub fn sync_brief_additional_notes(item: &WorkItem) -> Result<bool> {
    let brief_path = item.dir.join("brief.md");
    if !brief_path.exists() {
        return Ok(false);
    }
    let evidence = list_evidence_files(item);
    let current = std::fs::read_to_string(&brief_path).map_err(|source| EngineerError::Io {
        path: brief_path.clone(),
        source,
    })?;
    let updated = upsert_brief_additional_notes(&current, &evidence);
    if updated == current {
        return Ok(false);
    }
    crate::config::write_document(&brief_path, updated.as_bytes())?;
    Ok(true)
}

/// Checks whether editing `edited_file` may put downstream stage artifacts out of sync.
pub fn check_stage_parity(item: &WorkItem, edited_file: &str) -> Vec<String> {
    let has_brief = item.dir.join("brief.md").exists();
    let has_spec = item.dir.join("spec.md").exists();
    let has_design = item.dir.join("design.md").exists();
    let has_tickets = item.load_tickets().map(|t| !t.is_empty()).unwrap_or(false);
    evaluate_stage_parity(edited_file, has_brief, has_spec, has_design, has_tickets)
}

fn archive_work_item(ws: &WorkspaceConfig, item: &mut WorkItem) -> Result<()> {
    let id = item.readme.meta.id.clone();
    let dest = ws.archive_dir().join(&id);
    if dest.exists() {
        return Err(EngineerError::InvalidTransition(format!(
            "archive destination already exists: {}",
            dest.display()
        )));
    }
    std::fs::rename(&item.dir, &dest).map_err(|source| EngineerError::Io {
        path: Path::new(&dest).to_path_buf(),
        source,
    })?;
    item.dir = dest;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::init_workspace;
    use tempfile::TempDir;

    #[test]
    fn github_edits_keep_work_stage_and_append_one_revision_even_after_archive() {
        let tmp = TempDir::new().unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            tmp.path(),
            "main",
            None,
            &tmp.path().join("config.yaml"),
        )
        .unwrap();
        let url = "https://github.com/demo/app/issues/7";
        let initial = DateTime::from_timestamp(1000, 0);
        let edited = DateTime::from_timestamp(2000, 0);
        let delivered = DateTime::from_timestamp(3000, 0);
        assert!(matches!(
            sync_github_issue(
                &ws,
                7,
                "Original",
                "Initial body",
                url,
                initial,
                GitHubIssueMetadata::default()
            )
            .unwrap(),
            GitHubSync::Imported
        ));
        let mut item = load_work_item(&ws, "GH-7").unwrap();
        move_draft_to_planning(&mut item).unwrap();
        item.readme.meta.stage = Stage::Dev;
        item.readme.meta.gate = Gate::AwaitingApproval;
        item.readme.body.push_str("\n## Extra notes\nKeep this.\n");
        item.save_readme().unwrap();
        let path = item.dir.join("inquiry.md");
        let inquiry = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, format!("{inquiry}\nLocal note")).unwrap();

        assert!(matches!(
            sync_github_issue(
                &ws,
                7,
                "Edited",
                "New body",
                url,
                edited,
                GitHubIssueMetadata::default()
            )
            .unwrap(),
            GitHubSync::Updated
        ));
        assert!(matches!(
            sync_github_issue(
                &ws,
                7,
                "Edited",
                "New body",
                url,
                edited,
                GitHubIssueMetadata::default()
            )
            .unwrap(),
            GitHubSync::Unchanged
        ));
        assert!(matches!(
            sync_github_issue(
                &ws,
                7,
                "Original",
                "Initial body",
                url,
                initial,
                GitHubIssueMetadata::default()
            )
            .unwrap(),
            GitHubSync::Unchanged
        ));
        let mut item = load_work_item(&ws, "GH-7").unwrap();
        assert_eq!(item.readme.meta.stage, Stage::Dev);
        assert_eq!(item.readme.meta.gate, Gate::AwaitingApproval);
        assert!(!item.readme.meta.draft);
        assert_eq!(item.readme.meta.title, "Edited");
        assert_eq!(
            ReadmeView::from_document(&item.readme)
                .revision_log
                .iter()
                .filter(|entry| entry.contains("[github-sync]"))
                .count(),
            1
        );
        assert!(item.readme.body.contains("## Extra notes\nKeep this."));
        let content = std::fs::read_to_string(path).unwrap();
        assert!(content.contains("New body") && content.contains("Local note"));

        item.readme.meta.stage = Stage::Delivery;
        item.save_readme().unwrap();
        archive_work_item(&ws, &mut item).unwrap();
        assert!(matches!(
            sync_github_issue(
                &ws,
                7,
                "Delivered edit",
                "Third body",
                url,
                delivered,
                GitHubIssueMetadata::default()
            )
            .unwrap(),
            GitHubSync::Updated
        ));
        let archived = load_work_item_for_review(&ws, "GH-7").unwrap();
        assert_eq!(archived.readme.meta.stage, Stage::Delivery);
        assert_eq!(archived.readme.meta.title, "Delivered edit");
        assert!(archived.dir.starts_with(ws.archive_dir()));
        assert!(std::fs::read_to_string(archived.dir.join("inquiry.md"))
            .unwrap()
            .contains("Third body"));
    }

    #[test]
    fn draft_enters_planning_without_changing_stage_or_inquiry() {
        let tmp = TempDir::new().unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            tmp.path(),
            "main",
            None,
            &tmp.path().join("config.yaml"),
        )
        .unwrap();
        for (id, kind, stage) in [
            ("FEATURE-1", WorkType::Feature, Stage::Brief),
            ("ISSUE-1", WorkType::Issue, Stage::Triage),
        ] {
            create_work_item_with_draft(&ws, id, "Title", kind, Some("Inquiry body"), true)
                .unwrap();
            let mut item = load_work_item(&ws, id).unwrap();
            assert!(item.readme.meta.draft);
            assert!(matches!(
                advance_work_item(&ws, &mut item),
                Err(EngineerError::InvalidTransition(_))
            ));
            let inquiry_file = item.dir.join("inquiry.md");
            let inquiry = std::fs::read_to_string(&inquiry_file).unwrap();
            move_draft_to_planning(&mut item).unwrap();
            let item = load_work_item(&ws, id).unwrap();
            assert!(!item.readme.meta.draft);
            assert_eq!(item.readme.meta.stage, stage);
            assert_eq!(std::fs::read_to_string(inquiry_file).unwrap(), inquiry);
        }
    }

    #[test]
    fn lifecycle_advances_with_required_artifacts() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "FEAT-1", "Test feature", WorkType::Feature).unwrap();
        assert_eq!(item.readme.meta.stage, Stage::Brief);

        // Cannot advance from Brief without brief.md
        let err = advance_work_item(&ws, &mut item).unwrap_err();
        assert!(matches!(err, EngineerError::MissingArtifact { .. }));

        assert!(item.dir.join("inquiry.md").exists());
        std::fs::write(item.dir.join("brief.md"), "# Brief\n").unwrap();
        let next = advance_work_item(&ws, &mut item).unwrap();
        assert_eq!(next, Stage::Spec);
        let view = ReadmeView::from_document(&item.readme);
        assert_eq!(view.artifact_index[0], "- [x] `inquiry.md` — Captured");
        assert_eq!(view.artifact_index[1], "- [x] `brief.md` — Approved");
        assert_eq!(view.artifact_index[2], "- [ ] `spec.md` — Pending");
    }

    #[test]
    fn stage_parity_uses_loaded_tickets_and_preserves_inquiry_warnings() {
        let tmp = TempDir::new().unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            tmp.path(),
            "main",
            None,
            &tmp.path().join("config.yaml"),
        )
        .unwrap();
        let item = create_work_item(&ws, "FEAT-1", "Parity", WorkType::Feature).unwrap();
        std::fs::write(item.dir.join("brief.md"), "# Brief\n").unwrap();
        assert_eq!(check_stage_parity(&item, "inquiry.md").len(), 1);

        std::fs::create_dir(item.dir.join("tickets")).unwrap();
        std::fs::write(item.dir.join("tickets/notes.txt"), "not a ticket").unwrap();
        assert!(check_stage_parity(&item, "design.md").is_empty());

        std::fs::write(
            item.dir.join("tickets/FEAT-1-01.md"),
            "---\nid: FEAT-1-01\nparent: FEAT-1\nstatus: ready\ntarget_repo: app\n---\n\n# Ticket\n",
        )
        .unwrap();
        assert_eq!(check_stage_parity(&item, "design.md").len(), 1);
    }

    #[test]
    fn delivered_items_remain_available_for_review() {
        let tmp = TempDir::new().unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            tmp.path(),
            "main",
            None,
            &tmp.path().join("config.yaml"),
        )
        .unwrap();
        let mut item =
            create_work_item(&ws, "FEAT-1", "Delivered feature", WorkType::Feature).unwrap();
        item.readme.meta.stage = Stage::Verification;

        assert_eq!(advance_work_item(&ws, &mut item).unwrap(), Stage::Delivery);
        assert!(list_work_items(&ws).unwrap().is_empty());
        assert!(load_work_item(&ws, "FEAT-1").is_err());
        assert_eq!(list_archived_work_items(&ws).unwrap().len(), 1);
        assert_eq!(
            load_work_item_for_review(&ws, "FEAT-1").unwrap().dir,
            item.dir
        );
        assert!(create_work_item(&ws, "FEAT-1", "Duplicate", WorkType::Feature).is_err());
    }

    #[test]
    fn triage_bypass_fast_tracks_to_tickets_or_dev() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "BUG-1", "Typo in README", WorkType::Issue).unwrap();
        assert_eq!(item.readme.meta.stage, Stage::Triage);

        let next = bypass_triage_gate(&ws, &mut item).unwrap();
        assert_eq!(next, Stage::Tickets);
    }

    #[test]
    fn readme_view_roundtrips_sections() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let item = create_work_item(&ws, "FEAT-9", "Hybrid form", WorkType::Feature).unwrap();
        let mut view = ReadmeView::from_document(&item.readme);
        view.description = "Short summary".to_string();
        view.explanation = "Detailed context\nwith multiple lines.".to_string();

        let compiled = view.to_document();
        let reparsed = ReadmeView::from_document(&compiled);
        assert_eq!(reparsed.description, "Short summary");
        assert_eq!(
            reparsed.explanation,
            "Detailed context\nwith multiple lines."
        );
        assert_eq!(reparsed.revision_log.len(), 1);
    }

    #[test]
    fn evidence_files_auto_sync_into_brief_additional_notes_idempotently() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let item = create_work_item(&ws, "BUG-2", "Timeout in checkout", WorkType::Issue).unwrap();

        let ev_dir = item.dir.join(EVIDENCE_DIR);
        std::fs::create_dir_all(&ev_dir).unwrap();
        std::fs::write(ev_dir.join("02-timeline.md"), "# Timeline\n").unwrap();
        std::fs::write(ev_dir.join("01-logs.md"), "# Logs\n").unwrap();
        std::fs::write(ev_dir.join(".hidden.md"), "ignored").unwrap();
        std::fs::write(ev_dir.join("notes.txt"), "ignored").unwrap();

        assert_eq!(
            list_evidence_files(&item),
            vec![
                "evidence/01-logs.md".to_string(),
                "evidence/02-timeline.md".to_string()
            ]
        );

        std::fs::write(
            item.dir.join("brief.md"),
            "# Brief\n\n## Additional Notes\n\nConfirmed service: checkout-api.\n",
        )
        .unwrap();

        assert!(sync_brief_additional_notes(&item).unwrap());
        let after_first = std::fs::read_to_string(item.dir.join("brief.md")).unwrap();
        assert!(after_first.contains("- [evidence/01-logs.md](evidence/01-logs.md)"));
        assert!(after_first.contains("- [evidence/02-timeline.md](evidence/02-timeline.md)"));
        assert!(after_first.contains("Confirmed service: checkout-api."));

        // Second sync is a no-op (idempotent).
        assert!(!sync_brief_additional_notes(&item).unwrap());
    }

    #[test]
    fn request_human_approval_sets_gate_syncs_index_and_blocks_advance() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "FEAT-9", "Approval test", WorkType::Feature).unwrap();
        std::fs::write(item.dir.join("brief.md"), "# Brief\n").unwrap();

        request_human_approval(&mut item, Some("Please review scope in brief.md")).unwrap();
        assert_eq!(item.readme.meta.gate, Gate::AwaitingApproval);
        assert!(item.readme.body.contains("`brief.md` — Awaiting approval"));
        assert!(item.readme.body.contains("Please review scope in brief.md"));
        assert!(advance_work_item(&ws, &mut item).is_err());

        approve_work_item(&mut item).unwrap();
        assert_eq!(item.readme.meta.gate, Gate::Passed);
        let next = advance_work_item(&ws, &mut item).unwrap();
        assert_eq!(next, Stage::Spec);
    }

    fn sample_pull_request(number: u64) -> PullRequest {
        PullRequest {
            repo: "acme/app".to_string(),
            number,
            url: format!("https://github.com/acme/app/pull/{number}"),
            title: format!("PR {number}"),
            state: PullRequestState::Open,
            head_branch: format!("feat/{number}"),
            base_branch: "main".to_string(),
            author: "ade".to_string(),
            check_status: Some("success".to_string()),
            conflict: false,
        }
    }

    #[test]
    fn pull_requests_round_trip_in_frontmatter_and_survive_reload() {
        let tmp = TempDir::new().unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            tmp.path(),
            "main",
            None,
            &tmp.path().join("config.yaml"),
        )
        .unwrap();
        let mut item = create_work_item(&ws, "GH-10", "PR tracking", WorkType::Issue).unwrap();
        let prs = vec![sample_pull_request(4), sample_pull_request(2)];
        assert!(set_pull_requests(&mut item, prs).unwrap());

        let raw = std::fs::read_to_string(item.dir.join("README.md")).unwrap();
        assert!(raw.contains("pull_requests:"));

        let reloaded = load_work_item(&ws, "GH-10").unwrap();
        let numbers: Vec<u64> = reloaded
            .readme
            .meta
            .pull_requests
            .iter()
            .map(|pr| pr.number)
            .collect();
        assert_eq!(numbers, vec![2, 4]);
        assert_eq!(
            reloaded.readme.meta.pull_requests[0],
            sample_pull_request(2)
        );

        let view = ReadmeView::from_document(&reloaded.readme);
        let reparsed = ReadmeView::from_document(&view.to_document());
        assert_eq!(
            reparsed.meta.pull_requests,
            reloaded.readme.meta.pull_requests
        );
    }

    #[test]
    fn set_pull_requests_saves_only_on_change_and_reports_changed_flag() {
        let tmp = TempDir::new().unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            tmp.path(),
            "main",
            None,
            &tmp.path().join("config.yaml"),
        )
        .unwrap();
        let mut item = create_work_item(&ws, "GH-11", "PR sync", WorkType::Issue).unwrap();
        let first = vec![sample_pull_request(7)];
        assert!(set_pull_requests(&mut item, first.clone()).unwrap());
        assert!(!set_pull_requests(&mut item, first.clone()).unwrap());

        let readme_path = item.dir.join("README.md");
        let sentinel = format!(
            "{}\n<!-- sentinel -->\n",
            std::fs::read_to_string(&readme_path).unwrap()
        );
        std::fs::write(&readme_path, &sentinel).unwrap();
        assert!(!set_pull_requests(&mut item, first).unwrap());
        assert_eq!(std::fs::read_to_string(&readme_path).unwrap(), sentinel);

        let updated = vec![sample_pull_request(9), sample_pull_request(3)];
        assert!(set_pull_requests(&mut item, updated).unwrap());
        let reloaded = load_work_item(&ws, "GH-11").unwrap();
        let numbers: Vec<u64> = reloaded
            .readme
            .meta
            .pull_requests
            .iter()
            .map(|pr| pr.number)
            .collect();
        assert_eq!(numbers, vec![3, 9]);
    }

    #[test]
    fn set_work_item_tags_preserves_pull_requests() {
        let tmp = TempDir::new().unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            tmp.path(),
            "main",
            None,
            &tmp.path().join("config.yaml"),
        )
        .unwrap();
        let mut item = create_work_item(&ws, "GH-12", "Tags", WorkType::Issue).unwrap();
        assert!(set_pull_requests(&mut item, vec![sample_pull_request(1)]).unwrap());
        set_work_item_tags(&mut item, &["Backend".to_string()]).unwrap();
        let reloaded = load_work_item(&ws, "GH-12").unwrap();
        assert_eq!(reloaded.readme.meta.tags, vec!["backend"]);
        assert_eq!(
            reloaded.readme.meta.pull_requests,
            vec![sample_pull_request(1)]
        );
    }

    #[test]
    fn ticket_meta_defaults_and_round_trip() {
        let legacy_yaml = r#"
id: T1
parent: FEAT-1
status: ready
target_repo: app
target_paths:
  - src/lib.rs
depends_on:
  - T0
"#;
        let legacy: TicketMeta = serde_yaml::from_str(legacy_yaml).unwrap();
        assert_eq!(legacy.priority, TicketPriority::Medium);
        assert_eq!(legacy.severity, TicketSeverity::Minor);
        assert_eq!(legacy.order, None);
        assert!(legacy.auto_work);
        assert_eq!(legacy.agent_config.mode, TaskAgentMode::Default);
        assert_eq!(legacy.agent_config.agent, None);
        assert_eq!(legacy.agent_config.model, None);
        assert_eq!(legacy.agent_config.thinking_level, None);

        let custom = TicketMeta {
            id: "T2".to_string(),
            parent: "FEAT-1".to_string(),
            status: TicketStatus::Ready,
            target_repo: "app".to_string(),
            target_paths: vec![],
            depends_on: vec![],
            priority: TicketPriority::Urgent,
            severity: TicketSeverity::Critical,
            order: Some(3),
            auto_work: false,
            agent_config: TaskAgentConfig {
                mode: TaskAgentMode::Custom,
                agent: Some("codex".to_string()),
                model: Some("o3".to_string()),
                thinking_level: Some("high".to_string()),
            },
        };
        let encoded = serde_yaml::to_string(&custom).unwrap();
        let decoded: TicketMeta = serde_yaml::from_str(&encoded).unwrap();
        assert_eq!(decoded, custom);
    }
}
