use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{DateTime, Utc};
use engineer_core::config::{
    GitHubProject, GitHubRepository, GlobalConfig, TargetRepo, WorkspaceConfig,
};
use engineer_core::error::EngineerError;
use engineer_core::state::{
    list_archived_work_items, list_work_items, load_work_item_for_review, sync_github_issue,
    GitHubAssignee, GitHubIssueMetadata, GitHubSync, WorkItem,
};
use futures_util::{stream, StreamExt};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::{github_project, load_ws, ApiError, AppState};

#[derive(Deserialize)]
pub struct IssueContent {
    pub id: u64,
    pub title: String,
    pub body: Option<String>,
    pub html_url: String,
    pub updated_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default, rename = "type")]
    pub issue_type: Option<IssueNameField>,
    #[serde(default)]
    pub assignees: Vec<GitHubAssignee>,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum IssueNameField {
    Name(String),
    Object {
        #[serde(default)]
        name: Option<String>,
    },
}

impl IssueNameField {
    pub fn name(self) -> Option<String> {
        match self {
            Self::Name(name) => Some(name),
            Self::Object { name } => name,
        }
    }
}

#[derive(Deserialize)]
struct Issue {
    #[serde(flatten)]
    content: IssueContent,
    created_at: DateTime<Utc>,
    pull_request: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct SearchPage {
    items: Vec<IssueContent>,
}

fn repository_name(remote: &str) -> Option<String> {
    let remote = remote.trim();
    let path = if let Some((scheme, rest)) = remote.split_once("://") {
        let (authority, path) = rest.split_once('/')?;
        let host = authority.rsplit('@').next()?.to_ascii_lowercase();
        let github_host = match scheme {
            "https" => matches!(host.as_str(), "github.com" | "github.com:443"),
            "http" => matches!(host.as_str(), "github.com" | "github.com:80"),
            "ssh" => matches!(
                host.as_str(),
                "github.com" | "github.com:22" | "ssh.github.com:443"
            ),
            "git" => matches!(host.as_str(), "github.com" | "github.com:9418"),
            _ => false,
        };
        github_host.then_some(path)?
    } else {
        let (host, path) = remote.split_once(':')?;
        host.rsplit('@')
            .next()?
            .eq_ignore_ascii_case("github.com")
            .then_some(path)?
    };
    let path = path.trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, repo) = path.split_once('/')?;
    if !valid_owner(owner)
        || repo.is_empty()
        || matches!(repo, "." | "..")
        || !repo.bytes().all(is_repo_character)
    {
        return None;
    }
    Some(path.to_ascii_lowercase())
}

/// GitHub remotes of `path` as `(remote name, "owner/repo")`, in `git remote -v` order.
async fn github_remotes(path: &std::path::Path) -> Vec<(String, String)> {
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new("git")
            .arg("-C")
            .arg(path)
            .args(["remote", "-v"])
            .kill_on_drop(true)
            .output(),
    )
    .await;
    let Ok(Ok(output)) = output else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let (remote, rest) = line.split_once('\t')?;
            let repository = repository_name(rest.strip_suffix(" (fetch)")?)?;
            Some((remote.to_string(), repository))
        })
        .collect()
}

pub async fn derive_repositories(
    targets: &[TargetRepo],
    existing: &[GitHubRepository],
) -> Vec<GitHubRepository> {
    let mut names = BTreeSet::new();
    for target in targets {
        names.extend(
            github_remotes(&target.path)
                .await
                .into_iter()
                .map(|(_, repository)| repository),
        );
    }
    names
        .into_iter()
        .map(|name| {
            existing
                .iter()
                .find(|repo| repo.name == name)
                .cloned()
                .unwrap_or_else(|| GitHubRepository {
                    name,
                    connected_at: Utc::now(),
                })
        })
        .collect()
}

/// GitHub repositories linked to a workspace: configured entries plus remotes
/// derived from its source folders.
pub async fn workspace_repositories(ws: &WorkspaceConfig) -> Vec<String> {
    let mut names: BTreeSet<String> = ws
        .github_repositories
        .iter()
        .map(|repository| repository.name.clone())
        .collect();
    for repository in derive_repositories(&ws.targets, &ws.github_repositories).await {
        names.insert(repository.name);
    }
    names.into_iter().collect()
}

pub fn valid_repository(name: &str) -> bool {
    let Some((owner, repo)) = name.split_once('/') else {
        return false;
    };
    valid_owner(owner)
        && !repo.is_empty()
        && !matches!(repo, "." | "..")
        && repo.bytes().all(is_repo_character)
}

/// The GitHub repository a folder belongs to: its `origin`, else its first GitHub remote.
async fn folder_repository_name(path: &std::path::Path) -> Option<String> {
    let remotes = github_remotes(path).await;
    remotes
        .iter()
        .find(|(remote, _)| remote == "origin")
        .or_else(|| remotes.first())
        .map(|(_, repository)| repository.clone())
}

#[derive(Deserialize)]
pub struct FolderRepositoryRequest {
    path: std::path::PathBuf,
}

pub async fn folder_repository(
    State(state): State<Arc<AppState>>,
    Path(workspace): Path<String>,
    Json(request): Json<FolderRepositoryRequest>,
) -> Result<Json<Option<String>>, ApiError> {
    load_ws(&state, &workspace)?;
    Ok(Json(folder_repository_name(&request.path).await))
}

pub fn valid_owner(owner: &str) -> bool {
    !owner.is_empty()
        && owner
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

fn is_repo_character(c: u8) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.')
}

fn mentions_reference(text: &str, reference: &str) -> bool {
    text.to_ascii_lowercase()
        .match_indices(reference)
        .any(|(start, matched)| {
            let bytes = text.as_bytes();
            let before = start.checked_sub(1).and_then(|i| bytes.get(i)).copied();
            let after = bytes.get(start + matched.len()).copied();
            let suffix = &bytes[start + matched.len()..];
            !before.is_some_and(is_repo_character)
                && (!after.is_some_and(is_repo_character)
                    || (suffix.starts_with(b".")
                        && !suffix.get(1).copied().is_some_and(is_repo_character)))
        })
}

pub async fn gh_api<T: DeserializeOwned>(args: &[&str]) -> Result<T, String> {
    let output = tokio::time::timeout(
        Duration::from_secs(30),
        Command::new("gh")
            .kill_on_drop(true)
            .env("GH_PROMPT_DISABLED", "1")
            .args(["api", "--hostname", "github.com"])
            .args(args)
            .output(),
    )
    .await
    .map_err(|_| "GitHub request timed out".to_string())?
    .map_err(|err| format!("Could not run GitHub CLI: {err}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    serde_json::from_slice(&output.stdout).map_err(|err| format!("Invalid GitHub response: {err}"))
}

async fn repository_issues(repo: &str, since: DateTime<Utc>) -> Result<Vec<Issue>, String> {
    let endpoint = format!(
        "repos/{repo}/issues?state=all&sort=updated&per_page=100&since={}",
        since.format("%Y-%m-%dT%H:%M:%SZ")
    );
    let pages: Vec<Vec<Issue>> = gh_api(&["--paginate", "--slurp", &endpoint]).await?;
    Ok(pages.into_iter().flatten().collect())
}

async fn referencing_issues(
    reference: &str,
    exclude_repository: Option<&str>,
    since: DateTime<Utc>,
) -> Result<Vec<IssueContent>, String> {
    let scope = exclude_repository
        .map(|repo| format!(" -repo:{repo}"))
        .unwrap_or_default();
    let query = format!(
        "q=is:issue{scope} in:title,body \"{reference}\" updated:>={}",
        since.format("%Y-%m-%dT%H:%M:%SZ")
    );
    let pages: Vec<SearchPage> = gh_api(&[
        "--paginate",
        "--slurp",
        "--method",
        "GET",
        "search/issues",
        "-f",
        &query,
        "-f",
        "per_page=100",
    ])
    .await?;
    Ok(pages
        .into_iter()
        .flat_map(|page| page.items)
        .filter(|issue| {
            mentions_reference(&issue.title, reference)
                || issue
                    .body
                    .as_deref()
                    .is_some_and(|body| mentions_reference(body, reference))
        })
        .collect())
}

fn issue_location(url: &str) -> Option<(String, u64)> {
    let (repo, number) = url.rsplit_once("/issues/")?;
    let repo = repository_name(repo)?;
    let number = number.parse().ok()?;
    Some((repo, number))
}

pub fn linked_issue(item: &WorkItem) -> Result<Option<(u64, String, u64)>, EngineerError> {
    let Some(id) = item
        .readme
        .meta
        .id
        .strip_prefix("GH-")
        .and_then(|id| id.parse().ok())
    else {
        return Ok(None);
    };
    Ok(item
        .github_issue_url()?
        .as_deref()
        .and_then(issue_location)
        .map(|(repo, number)| (id, repo, number)))
}

fn tracked_issues(ws: &WorkspaceConfig) -> Result<HashMap<u64, (String, u64)>, EngineerError> {
    let mut tracked = HashMap::new();
    for item in list_archived_work_items(ws)?
        .into_iter()
        .chain(list_work_items(ws)?)
    {
        if let Some((id, repo, number)) = linked_issue(&item)? {
            tracked.insert(id, (repo, number));
        }
    }
    Ok(tracked)
}

fn apply_issue(
    ws: &WorkspaceConfig,
    issue: IssueContent,
    report: &mut RefreshReport,
) -> Result<(), EngineerError> {
    let IssueContent {
        id,
        title,
        body,
        html_url,
        updated_at,
        state,
        issue_type,
        assignees,
    } = issue;
    let metadata = GitHubIssueMetadata {
        issue_type: issue_type
            .and_then(IssueNameField::name)
            .filter(|name| !name.trim().is_empty()),
        assignees,
        state: state.map(|state| state.to_ascii_lowercase()),
    };
    match sync_github_issue(
        ws,
        id,
        &title,
        body.as_deref().unwrap_or_default(),
        &html_url,
        updated_at,
        metadata,
    )? {
        GitHubSync::Imported => report.imported += 1,
        GitHubSync::Updated => report.updated += 1,
        GitHubSync::Unchanged => {}
    }
    Ok(())
}

async fn fetch_tracked_issue(
    id: u64,
    repo: String,
    number: u64,
) -> (String, Result<IssueContent, String>) {
    let endpoint = format!("repos/{repo}/issues/{number}");
    let result = gh_api::<Issue>(&[&endpoint]).await.and_then(|issue| {
        if issue.content.id == id && issue.pull_request.is_none() {
            Ok(issue.content)
        } else {
            Err("GitHub returned a different issue".to_string())
        }
    });
    (format!("{repo}#{number}"), result)
}

const MENTION_ISSUE_LIMIT: usize = 50;
const ISSUE_CACHE_TTL: Duration = Duration::from_secs(60);
const MENTION_ISSUE_FETCH_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MentionIssue {
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub body: Option<String>,
    pub html_url: String,
}

#[derive(Deserialize)]
struct ApiIssue {
    #[serde(flatten)]
    content: IssueContent,
    number: u64,
    state: String,
    pull_request: Option<serde_json::Value>,
}

impl ApiIssue {
    fn into_open(self, repo: &str) -> Option<MentionIssue> {
        if self.state != "open" || self.pull_request.is_some() {
            return None;
        }
        Some(MentionIssue {
            repo: repo.to_string(),
            number: self.number,
            title: self.content.title,
            body: self.content.body,
            html_url: self.content.html_url,
        })
    }
}

async fn fetch_open_issues(repo: &str) -> Result<Vec<MentionIssue>, String> {
    let endpoint = format!(
        "repos/{repo}/issues?state=open&sort=updated&direction=desc&per_page={MENTION_ISSUE_LIMIT}"
    );
    let issues: Vec<ApiIssue> = gh_api(&[&endpoint]).await?;
    Ok(issues
        .into_iter()
        .filter_map(|issue| issue.into_open(repo))
        .collect())
}

async fn fetch_open_issue(repo: &str, number: u64) -> Result<Option<MentionIssue>, String> {
    let endpoint = format!("repos/{repo}/issues/{number}");
    let issue: ApiIssue = gh_api(&[&endpoint]).await?;
    Ok(issue.into_open(repo))
}

struct CachedIssues {
    fetched_at: Instant,
    issues: Vec<MentionIssue>,
}

/// Short-lived cache of open issues per repository for `@gh-issue:`
/// suggestions and prompt expansion.
#[derive(Default)]
pub struct IssueCache {
    repos: tokio::sync::Mutex<HashMap<String, CachedIssues>>,
}

impl IssueCache {
    pub async fn open_issues(&self, repo: &str) -> Result<Vec<MentionIssue>, String> {
        {
            let guard = self.repos.lock().await;
            if let Some(entry) = guard.get(repo) {
                if entry.fetched_at.elapsed() < ISSUE_CACHE_TTL {
                    return Ok(entry.issues.clone());
                }
            }
        }
        let fetched =
            tokio::time::timeout(MENTION_ISSUE_FETCH_TIMEOUT, fetch_open_issues(repo)).await;
        let error = match fetched {
            Ok(Ok(issues)) => {
                self.repos.lock().await.insert(
                    repo.to_string(),
                    CachedIssues {
                        fetched_at: Instant::now(),
                        issues: issues.clone(),
                    },
                );
                return Ok(issues);
            }
            Ok(Err(error)) => error,
            Err(_) => "GitHub request timed out".to_string(),
        };
        let stale = self
            .repos
            .lock()
            .await
            .get(repo)
            .map(|entry| entry.issues.clone());
        stale.ok_or(error)
    }

    pub async fn open_issue(&self, repo: &str, number: u64) -> Option<MentionIssue> {
        {
            let guard = self.repos.lock().await;
            if let Some(entry) = guard.get(repo) {
                if entry.fetched_at.elapsed() < ISSUE_CACHE_TTL {
                    if let Some(issue) = entry.issues.iter().find(|issue| issue.number == number) {
                        return Some(issue.clone());
                    }
                }
            }
        }
        match tokio::time::timeout(MENTION_ISSUE_FETCH_TIMEOUT, fetch_open_issue(repo, number))
            .await
        {
            Ok(Ok(issue)) => issue,
            _ => None,
        }
    }
}

pub async fn listen(state: Arc<AppState>) {
    loop {
        let error = match poll(&state, None).await {
            Ok(report) if report.errors.is_empty() => None,
            Ok(report) => Some(report.errors.join("\n")),
            Err(error) => Some(error.to_string()),
        };
        *crate::http::lock_unpoisoned(&state.github_error) = error;
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(60)) => {}
            _ = state.github_changed.notified() => {}
        }
    }
}

#[derive(PartialEq, Eq)]
enum Source {
    Repository(GitHubRepository),
    Project(GitHubProject),
}

impl Source {
    fn name(&self) -> String {
        match self {
            Self::Repository(repo) => repo.name.clone(),
            Self::Project(project) => project.url(),
        }
    }

    fn connected_at(&self) -> DateTime<Utc> {
        match self {
            Self::Repository(repo) => repo.connected_at,
            Self::Project(project) => project.connected_at,
        }
    }

    async fn issues(
        &self,
        since: DateTime<Utc>,
        tracked: &HashMap<u64, (String, u64)>,
    ) -> [Result<Vec<IssueContent>, String>; 2] {
        let pair = match self {
            Self::Repository(repo) => {
                let (direct, references) = tokio::join!(
                    repository_issues(&repo.name, since),
                    referencing_issues(&repo.name, Some(&repo.name), since)
                );
                let direct = direct.map(|issues| {
                    issues
                        .into_iter()
                        .filter(|issue| {
                            issue.pull_request.is_none()
                                && (issue.created_at.timestamp() >= repo.connected_at.timestamp()
                                    || tracked.contains_key(&issue.content.id))
                        })
                        .map(|issue| issue.content)
                        .collect()
                });
                (direct, references)
            }
            Self::Project(project) => {
                let url = project.url();
                let reference = url.strip_prefix("https://").unwrap_or(&url);
                tokio::join!(
                    github_project::issues(project),
                    referencing_issues(reference, None, since)
                )
            }
        };
        [pair.0, pair.1]
    }

    fn is_current(&self, ws: &WorkspaceConfig) -> bool {
        match self {
            Self::Repository(repo) => ws.github_repositories.contains(repo),
            Self::Project(project) => ws.github_projects.contains(project),
        }
    }
}

#[derive(Default)]
pub struct Cursors(HashMap<(String, String), (Source, DateTime<Utc>)>);

#[derive(Default, Serialize)]
pub struct RefreshReport {
    imported: usize,
    updated: usize,
    sources: usize,
    errors: Vec<String>,
    #[serde(skip)]
    enabled: bool,
}

pub async fn refresh(
    State(state): State<Arc<AppState>>,
    Path(workspace): Path<String>,
    Json(_request): Json<serde_json::Value>,
) -> Result<Json<RefreshReport>, ApiError> {
    let report = poll(&state, Some(&workspace)).await?;
    if !report.enabled {
        return Err(ApiError::conflict(
            "Turn on the GitHub issue listener in Settings to refresh drafts.".to_string(),
        ));
    }
    Ok(Json(report))
}

pub async fn refresh_issue(
    State(state): State<Arc<AppState>>,
    Path((workspace, item_id)): Path<(String, String)>,
    Json(_request): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, ApiError> {
    require_listener(&state)?;
    let ws = load_ws(&state, &workspace)?;
    let item = load_work_item_for_review(&ws, &item_id)?;
    let (id, repo, number) = linked_issue(&item)?.ok_or_else(|| {
        ApiError::bad_request("This work item is not linked to a GitHub issue.".to_string())
    })?;
    let (name, issue) = fetch_tracked_issue(id, repo, number).await;
    let issue = issue.map_err(|error| ApiError::bad_gateway(format!("{name}: {error}")))?;

    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    require_listener(&state)?;
    let ws = load_ws(&state, &workspace)?;
    let item = load_work_item_for_review(&ws, &item_id)?;
    if linked_issue(&item)?.map(|(id, _, _)| id) != Some(id) {
        return Err(ApiError::conflict(
            "The linked GitHub issue changed during refresh.".to_string(),
        ));
    }
    let mut report = RefreshReport::default();
    apply_issue(&ws, issue, &mut report)?;
    Ok(Json(serde_json::json!({ "updated": report.updated > 0 })))
}

fn require_listener(state: &AppState) -> Result<(), ApiError> {
    if !GlobalConfig::load(&state.global_config_path)?.github_issue_listener {
        return Err(ApiError::conflict(
            "Turn on the GitHub issue listener in Settings to refresh this issue.".to_string(),
        ));
    }
    Ok(())
}

async fn poll(state: &AppState, workspace: Option<&str>) -> Result<RefreshReport, EngineerError> {
    let mut cursors = state.github_cursors.lock().await;
    let cursors = &mut cursors.0;
    let global = GlobalConfig::load(&state.global_config_path)?;
    let mut report = RefreshReport {
        enabled: global.github_issue_listener,
        ..RefreshReport::default()
    };
    if let Some(workspace) = workspace {
        if !global.workspaces.contains_key(workspace) {
            return Err(EngineerError::WorkspaceNotFound(workspace.to_string()));
        }
    }
    if !report.enabled {
        return Ok(report);
    }
    let mut connected = std::collections::HashSet::new();
    for (id, path) in global.workspaces {
        if workspace.is_some_and(|workspace| workspace != id) {
            continue;
        }
        let Ok(mut ws) = WorkspaceConfig::load_from_dir(&path) else {
            continue;
        };
        let repositories = derive_repositories(&ws.targets, &ws.github_repositories).await;
        if repositories != ws.github_repositories {
            let _guard = crate::http::lock_unpoisoned(&state.mutations);
            let Ok(current) = load_ws(state, &id) else {
                continue;
            };
            if current != ws {
                continue;
            }
            ws.github_repositories = repositories;
            if let Err(error) = ws.save() {
                report.errors.push(format!("{id}: {error}"));
                continue;
            }
        }
        let tracked = match tracked_issues(&ws) {
            Ok(tracked) => tracked,
            Err(error) => {
                report.errors.push(format!("{id}: {error}"));
                continue;
            }
        };
        let repositories: HashSet<_> = ws
            .github_repositories
            .iter()
            .map(|repo| repo.name.clone())
            .collect();
        let mut seen = HashSet::new();
        let sources = ws
            .github_repositories
            .into_iter()
            .map(Source::Repository)
            .chain(ws.github_projects.into_iter().map(Source::Project));
        for source in sources {
            report.sources += 1;
            let name = source.name();
            let key = (id.clone(), name.clone());
            connected.insert(key.clone());
            let started = Utc::now();
            let since = cursors
                .get(&key)
                .filter(|(previous, _)| *previous == source)
                .map(|(_, cursor)| {
                    (*cursor - chrono::Duration::minutes(10)).max(source.connected_at())
                })
                .unwrap_or_else(|| source.connected_at());
            let results = source.issues(since, &tracked).await;

            let _guard = crate::http::lock_unpoisoned(&state.mutations);
            let enabled = GlobalConfig::load(&state.global_config_path)?.github_issue_listener;
            let Ok(ws) = load_ws(state, &id) else {
                continue;
            };
            if !enabled {
                report.enabled = false;
                return Ok(report);
            }
            if !source.is_current(&ws) {
                continue;
            }
            let error_count = report.errors.len();
            for result in results {
                match result {
                    Ok(issues) => {
                        for issue in issues {
                            seen.insert(issue.id);
                            if let Err(err) = apply_issue(&ws, issue, &mut report) {
                                report.errors.push(format!("{name}: {err}"));
                                break;
                            }
                        }
                    }
                    Err(err) => report.errors.push(format!("{name}: {err}")),
                }
            }
            if report.errors.len() == error_count {
                cursors.insert(key, (source, started));
            }
        }
        let external = tracked
            .into_iter()
            .filter(|(id, (repo, _))| !seen.contains(id) && !repositories.contains(repo))
            .map(|(id, (repo, number))| fetch_tracked_issue(id, repo, number));
        let mut updates = stream::iter(external).buffer_unordered(4);
        while let Some((name, result)) = updates.next().await {
            let _guard = crate::http::lock_unpoisoned(&state.mutations);
            if !GlobalConfig::load(&state.global_config_path)?.github_issue_listener {
                report.enabled = false;
                return Ok(report);
            }
            let Ok(ws) = load_ws(state, &id) else {
                continue;
            };
            report.sources += 1;
            match result {
                Ok(issue) => {
                    if matches!(
                        load_work_item_for_review(&ws, &format!("GH-{}", issue.id)),
                        Err(EngineerError::WorkItemNotFound(_))
                    ) {
                        continue;
                    }
                    if let Err(error) = apply_issue(&ws, issue, &mut report) {
                        report.errors.push(format!("{name}: {error}"));
                    }
                }
                Err(error) => report.errors.push(format!("{name}: {error}")),
            }
        }
    }
    if workspace.is_none() {
        cursors.retain(|key, _| connected.contains(key));
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_repository_references_with_boundaries() {
        for text in [
            "See Owner/Repo#12",
            "(github.com/owner/repo/issues/12)",
            "See owner/repo.",
        ] {
            assert!(mentions_reference(text, "owner/repo"));
        }
        for text in ["other-owner/repo", "owner/repo-next", "owner/repo.other"] {
            assert!(!mentions_reference(text, "owner/repo"));
        }
    }

    #[test]
    fn derives_only_github_remotes() {
        for remote in [
            "https://github.com/Owner/Repo.git/",
            "git@github.com:Owner/Repo.git",
            "ssh://git@github.com/Owner/Repo.git",
            "https://someone@github.com/Owner/Repo",
            "ssh://git@ssh.github.com:443/Owner/Repo.git",
        ] {
            assert_eq!(repository_name(remote), Some("owner/repo".to_string()));
        }
        for remote in [
            "owner/repo",
            "git@gitlab.com:owner/repo",
            "https://github.com.evil.test/owner/repo",
            "https://github.com/owner/repo/issues",
            "https://github.com/owner/..",
        ] {
            assert_eq!(repository_name(remote), None);
        }
    }

    #[test]
    fn validates_repository_names() {
        for valid in ["owner/repo", "My-Org/repo.name", "a/b_c-1"] {
            assert!(valid_repository(valid), "repo: {valid}");
        }
        for invalid in ["owner", "owner/", "/repo", "owner/..", "owner/a/b"] {
            assert!(!valid_repository(invalid), "repo: {invalid}");
        }
    }

    #[test]
    fn parses_issue_type_state_and_assignees() {
        let issue: IssueContent = serde_json::from_value(serde_json::json!({
            "id": 10,
            "title": "Crash",
            "body": "Stack",
            "html_url": "https://github.com/acme/app/issues/7",
            "updated_at": "2026-12-01T00:00:00Z",
            "state": "open",
            "type": { "name": "Bug" },
            "assignees": [{ "login": "octocat", "avatar_url": "https://example.com/a.png" }]
        }))
        .unwrap();
        assert_eq!(issue.state.as_deref(), Some("open"));
        assert_eq!(issue.issue_type.unwrap().name().as_deref(), Some("Bug"));
        assert_eq!(issue.assignees[0].login, "octocat");
        assert_eq!(
            issue.assignees[0].avatar_url.as_deref(),
            Some("https://example.com/a.png")
        );
    }

    #[test]
    fn open_issue_parsing_skips_pull_requests_and_closed_issues() {
        let issue: ApiIssue = serde_json::from_value(serde_json::json!({
            "id": 1,
            "number": 42,
            "title": "Fix login",
            "body": "Steps to reproduce",
            "html_url": "https://github.com/acme/app/issues/42",
            "updated_at": "2026-12-01T00:00:00Z",
            "state": "open"
        }))
        .unwrap();
        let issue = issue.into_open("acme/app").unwrap();
        assert_eq!(issue.number, 42);
        assert_eq!(issue.title, "Fix login");
        assert_eq!(issue.body.as_deref(), Some("Steps to reproduce"));

        let pull_request: ApiIssue = serde_json::from_value(serde_json::json!({
            "id": 2,
            "number": 43,
            "title": "PR",
            "body": null,
            "html_url": "https://github.com/acme/app/pull/43",
            "updated_at": "2026-12-01T00:00:00Z",
            "state": "open",
            "pull_request": { "url": "https://api.github.com/repos/acme/app/pulls/43" }
        }))
        .unwrap();
        assert!(pull_request.into_open("acme/app").is_none());

        let closed: ApiIssue = serde_json::from_value(serde_json::json!({
            "id": 3,
            "number": 44,
            "title": "Closed",
            "body": null,
            "html_url": "https://github.com/acme/app/issues/44",
            "updated_at": "2026-12-01T00:00:00Z",
            "state": "closed"
        }))
        .unwrap();
        assert!(closed.into_open("acme/app").is_none());
    }
    #[tokio::test]
    async fn folder_repository_prefers_origin() {
        let dir = tempfile::tempdir().unwrap();
        let git = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .arg("-C")
                .arg(dir.path())
                .args(args)
                .status()
                .unwrap()
                .success());
        };
        assert_eq!(folder_repository_name(dir.path()).await, None);
        git(&["init", "-q"]);
        assert_eq!(folder_repository_name(dir.path()).await, None);
        git(&[
            "remote",
            "add",
            "upstream",
            "git@github.com:Org/Boilerplate.git",
        ]);
        assert_eq!(
            folder_repository_name(dir.path()).await,
            Some("org/boilerplate".to_string())
        );
        git(&["remote", "add", "origin", "git@github.com:Org/Service.git"]);
        assert_eq!(
            folder_repository_name(dir.path()).await,
            Some("org/service".to_string())
        );
    }
}
