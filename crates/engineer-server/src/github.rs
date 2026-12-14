use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use engineer_core::config::{
    GitHubProject, GitHubRepository, GlobalConfig, TargetRepo, WorkspaceConfig,
};
use engineer_core::error::EngineerError;
use engineer_core::state::{
    list_archived_work_items, list_work_items, load_work_item_for_review, sync_github_issue,
    GitHubSync, WorkItem,
};
use futures_util::{stream, StreamExt};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::{github_project, load_ws, ApiErr, AppState};

#[derive(Deserialize)]
pub struct IssueContent {
    pub id: u64,
    pub title: String,
    pub body: Option<String>,
    pub html_url: String,
    pub updated_at: Option<DateTime<Utc>>,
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
) -> Result<Json<Option<String>>, ApiErr> {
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
    match sync_github_issue(
        ws,
        issue.id,
        &issue.title,
        issue.body.as_deref().unwrap_or_default(),
        &issue.html_url,
        issue.updated_at,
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

pub async fn listen(state: Arc<AppState>) {
    loop {
        let error = match poll(&state, None).await {
            Ok(report) if report.errors.is_empty() => None,
            Ok(report) => Some(report.errors.join("\n")),
            Err(error) => Some(error.to_string()),
        };
        *state.github_error.lock().unwrap() = error;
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
) -> Result<Json<RefreshReport>, ApiErr> {
    let report = poll(&state, Some(&workspace)).await?;
    if !report.enabled {
        return Err(ApiErr(
            StatusCode::CONFLICT,
            "Turn on the GitHub issue listener in Settings to refresh drafts.".to_string(),
        ));
    }
    Ok(Json(report))
}

pub async fn refresh_issue(
    State(state): State<Arc<AppState>>,
    Path((workspace, item_id)): Path<(String, String)>,
    Json(_request): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    require_listener(&state)?;
    let ws = load_ws(&state, &workspace)?;
    let item = load_work_item_for_review(&ws, &item_id)?;
    let (id, repo, number) = linked_issue(&item)?.ok_or_else(|| {
        ApiErr(
            StatusCode::BAD_REQUEST,
            "This work item is not linked to a GitHub issue.".to_string(),
        )
    })?;
    let (name, issue) = fetch_tracked_issue(id, repo, number).await;
    let issue =
        issue.map_err(|error| ApiErr(StatusCode::BAD_GATEWAY, format!("{name}: {error}")))?;

    let _guard = state.mutations.lock().unwrap();
    require_listener(&state)?;
    let ws = load_ws(&state, &workspace)?;
    let item = load_work_item_for_review(&ws, &item_id)?;
    if linked_issue(&item)?.map(|(id, _, _)| id) != Some(id) {
        return Err(ApiErr(
            StatusCode::CONFLICT,
            "The linked GitHub issue changed during refresh.".to_string(),
        ));
    }
    let mut report = RefreshReport::default();
    apply_issue(&ws, issue, &mut report)?;
    Ok(Json(serde_json::json!({ "updated": report.updated > 0 })))
}

fn require_listener(state: &AppState) -> Result<(), ApiErr> {
    if !GlobalConfig::load(&state.global_config_path)?.github_issue_listener {
        return Err(ApiErr(
            StatusCode::CONFLICT,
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
            let _guard = state.mutations.lock().unwrap();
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

            let _guard = state.mutations.lock().unwrap();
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
            let _guard = state.mutations.lock().unwrap();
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
        git(&["remote", "add", "upstream", "git@github.com:Org/Boilerplate.git"]);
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
