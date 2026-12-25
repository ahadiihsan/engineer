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
use engineer_core::execution::load_execution_state;
use engineer_core::state::{
    list_archived_work_items, list_work_items, load_work_item_for_review, set_pull_requests,
    sync_github_issue, GitHubAssignee, GitHubIssueMetadata, GitHubSync, PullRequest,
    PullRequestState, WorkItem,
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
pub(crate) async fn folder_repository_name(path: &std::path::Path) -> Option<String> {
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

fn parse_gh_json<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, String> {
    serde_json::from_slice(bytes).map_err(|err| format!("Invalid GitHub response: {err}"))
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
    parse_gh_json(&output.stdout)
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
struct PullJson {
    number: u64,
    html_url: String,
    title: String,
    state: String,
    draft: bool,
    #[serde(default)]
    merged_at: Option<String>,
    head: PullHeadJson,
    base: PullBaseJson,
    user: PullUserJson,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
struct PullHeadJson {
    sha: String,
    #[serde(rename = "ref")]
    branch: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
struct PullBaseJson {
    #[serde(rename = "ref")]
    branch: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
struct PullUserJson {
    login: String,
}

#[derive(Debug, Clone, Deserialize)]
struct PullDetailJson {
    #[serde(default)]
    mergeable: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
struct CheckRunsJson {
    total_count: u64,
    #[serde(default)]
    check_runs: Vec<CheckRunJson>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
struct CheckRunJson {
    status: String,
    #[serde(default)]
    conclusion: Option<String>,
}

fn pull_request_state(pull: &PullJson) -> PullRequestState {
    if pull.merged_at.is_some() {
        PullRequestState::Merged
    } else if pull.state == "closed" {
        PullRequestState::Closed
    } else if pull.draft {
        PullRequestState::Draft
    } else {
        PullRequestState::Open
    }
}

pub(crate) fn pull_request_conflict(state: PullRequestState, mergeable: Option<bool>) -> bool {
    matches!(state, PullRequestState::Draft | PullRequestState::Open) && mergeable == Some(false)
}

fn check_status(check_runs: &CheckRunsJson) -> Option<String> {
    if check_runs.total_count == 0 {
        return None;
    }
    if check_runs
        .check_runs
        .iter()
        .any(|run| run.status != "completed")
    {
        return Some("pending".to_string());
    }
    let failed = check_runs.check_runs.iter().any(|run| {
        matches!(
            run.conclusion.as_deref(),
            Some("failure" | "cancelled" | "timed_out" | "action_required")
        )
    });
    if failed {
        return Some("failure".to_string());
    }
    Some("success".to_string())
}

fn normalize_pull_requests(pull_requests: Vec<PullRequest>) -> Vec<PullRequest> {
    let mut seen = HashSet::new();
    let mut normalized: Vec<PullRequest> = pull_requests
        .into_iter()
        .filter(|pr| !pr.repo.is_empty() && !pr.url.is_empty())
        .filter(|pr| seen.insert((pr.repo.clone(), pr.number)))
        .collect();
    normalized.sort_by_key(|pr| pr.number);
    normalized
}

async fn fetch_branch_pull_requests(repo: &str, branch: &str) -> Result<Vec<PullJson>, String> {
    let owner = repo
        .split_once('/')
        .map(|(owner, _)| owner)
        .filter(|owner| valid_owner(owner))
        .ok_or_else(|| format!("Invalid GitHub repository: {repo}"))?;
    let endpoint = format!("repos/{repo}/pulls");
    let head = format!("head={owner}:{branch}");
    let pages: Vec<Vec<PullJson>> = gh_api(&[
        "--paginate",
        "--slurp",
        "--method",
        "GET",
        &endpoint,
        "-f",
        &head,
        "-f",
        "state=all",
        "-f",
        "per_page=100",
    ])
    .await?;
    Ok(pages.into_iter().flatten().collect())
}

async fn fetch_pull_request_mergeable(repo: &str, number: u64) -> Result<Option<bool>, String> {
    let endpoint = format!("repos/{repo}/pulls/{number}");
    Ok(gh_api::<PullDetailJson>(&[&endpoint]).await?.mergeable)
}

async fn fetch_pull_request_checks(repo: &str, sha: &str) -> Result<Option<String>, String> {
    let endpoint = format!("repos/{repo}/commits/{sha}/check-runs");
    let response: CheckRunsJson = gh_api(&[&endpoint]).await?;
    Ok(check_status(&response))
}

async fn resolve_pull_request(repo: &str, pull: PullJson) -> Result<PullRequest, String> {
    let state = pull_request_state(&pull);
    let mergeable = async {
        if matches!(state, PullRequestState::Draft | PullRequestState::Open) {
            fetch_pull_request_mergeable(repo, pull.number).await
        } else {
            Ok(None)
        }
    };
    let (mergeable, check_status) =
        tokio::try_join!(mergeable, fetch_pull_request_checks(repo, &pull.head.sha))?;
    Ok(PullRequest {
        repo: repo.to_string(),
        number: pull.number,
        url: pull.html_url,
        title: pull.title,
        state,
        head_branch: pull.head.branch,
        base_branch: pull.base.branch,
        author: pull.user.login,
        check_status,
        conflict: pull_request_conflict(state, mergeable),
    })
}

pub async fn resolve_branch_pull_requests(
    repo: &str,
    branch: &str,
) -> Result<Vec<PullRequest>, String> {
    let pulls = fetch_branch_pull_requests(repo, branch).await?;
    let mut resolved = Vec::with_capacity(pulls.len());
    for pull in pulls {
        resolved.push(resolve_pull_request(repo, pull).await?);
    }
    Ok(normalize_pull_requests(resolved))
}

/// The pull requests that describe a branch now: every open or draft one, else the
/// most recent finished one.
fn current_pull_requests(mut pulls: Vec<PullJson>) -> Vec<PullJson> {
    pulls.sort_by_key(|pull| std::cmp::Reverse(pull.number));
    if pulls.iter().any(|pull| pull.state == "open") {
        pulls.retain(|pull| pull.state == "open");
    } else {
        pulls.truncate(1);
    }
    pulls
}

pub(crate) async fn resolve_current_pull_requests(
    repo: &str,
    branch: &str,
) -> Result<Vec<PullRequest>, String> {
    let pulls = current_pull_requests(fetch_branch_pull_requests(repo, branch).await?);
    let mut resolved = Vec::with_capacity(pulls.len());
    for pull in pulls {
        resolved.push(resolve_pull_request(repo, pull).await?);
    }
    Ok(normalize_pull_requests(resolved))
}

fn resolve_target<'a>(ws: &'a WorkspaceConfig, name: &str) -> Result<&'a TargetRepo, String> {
    let name = name.trim();
    if name.is_empty() {
        return ws
            .targets
            .first()
            .ok_or_else(|| "No target repo configured in workspace".to_string());
    }
    ws.targets
        .iter()
        .find(|target| target.name == name)
        .ok_or_else(|| format!("Target repo `{name}` is not registered in this workspace"))
}

pub async fn work_item_branches(
    ws: &WorkspaceConfig,
    item: &WorkItem,
) -> Result<Vec<(String, String)>, String> {
    let mut execution = load_execution_state(&item.dir).map_err(|err| err.to_string())?;
    // Older Whole Work Item sessions opened the first target without recording its trunk.
    if let Some(target) = ws.targets.first() {
        if !execution.work_trunks.contains_key(&target.name)
            && !execution.work_trunks.contains_key("")
            && engineer_core::sessions::list_sessions(&item.dir)
                .map_err(|err| err.to_string())?
                .iter()
                .any(|session| session.stage.is_none() && session.ticket.is_none())
        {
            execution.work_trunks.insert(
                target.name.clone(),
                crate::orchestrator::Orchestrator::trunk_branch(&item.readme.meta.id),
            );
        }
    }
    let mut seen = HashSet::new();
    let mut branches = Vec::new();
    for (target_name, branch) in &execution.work_trunks {
        let branch = branch.trim();
        if branch.is_empty() {
            continue;
        }
        let target = resolve_target(ws, target_name)?;
        let repo = folder_repository_name(&target.path).await.ok_or_else(|| {
            format!(
                "Could not resolve a GitHub repository for target `{}`",
                target.name
            )
        })?;
        let key = (repo, branch.to_string());
        if seen.insert(key.clone()) {
            branches.push(key);
        }
    }
    Ok(branches)
}

type BranchPullRequestCache = HashMap<(String, String), Result<Vec<PullRequest>, String>>;

async fn resolve_item_with_cache(
    ws: &WorkspaceConfig,
    item: &WorkItem,
    cache: &mut BranchPullRequestCache,
) -> Result<Vec<PullRequest>, String> {
    let branches = work_item_branches(ws, item).await?;
    let mut pull_requests = Vec::new();
    for key in branches {
        let result = match cache.get(&key).cloned() {
            Some(cached) => cached,
            None => {
                let resolved = resolve_branch_pull_requests(&key.0, &key.1).await;
                cache.insert(key.clone(), resolved.clone());
                resolved
            }
        };
        pull_requests.extend(result?);
    }
    Ok(normalize_pull_requests(pull_requests))
}

pub async fn resolve_item_pull_requests(
    ws: &WorkspaceConfig,
    item: &WorkItem,
) -> Result<Vec<PullRequest>, String> {
    let mut cache = BranchPullRequestCache::new();
    resolve_item_with_cache(ws, item, &mut cache).await
}

pub async fn resolve_workspace_pull_requests(
    ws: &WorkspaceConfig,
) -> Vec<(String, Result<Vec<PullRequest>, String>)> {
    let mut items = list_work_items(ws).unwrap_or_default();
    items.extend(list_archived_work_items(ws).unwrap_or_default());
    let mut cache = BranchPullRequestCache::new();
    let mut resolutions = Vec::with_capacity(items.len());
    for item in items {
        let result = resolve_item_with_cache(ws, &item, &mut cache).await;
        resolutions.push((item.readme.meta.id.clone(), result));
    }
    resolutions
}

pub fn record_pull_requests(
    ws: &WorkspaceConfig,
    item_id: &str,
    result: Result<Vec<PullRequest>, String>,
) -> Result<bool, EngineerError> {
    let pull_requests = match result {
        Ok(pull_requests) => pull_requests,
        Err(_) => return Ok(false),
    };
    let mut item = load_work_item_for_review(ws, item_id)?;
    set_pull_requests(&mut item, normalize_pull_requests(pull_requests))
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
    let linked = linked_issue(&item)?;
    let issue = match &linked {
        Some((id, repo, number)) => {
            let (name, issue) = fetch_tracked_issue(*id, repo.clone(), *number).await;
            Some(issue.map_err(|error| ApiError::bad_gateway(format!("{name}: {error}")))?)
        }
        None => None,
    };
    let pull_requests = resolve_item_pull_requests(&ws, &item).await;

    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    require_listener(&state)?;
    let ws = load_ws(&state, &workspace)?;
    let current = load_work_item_for_review(&ws, &item_id)?;
    if linked_issue(&current)? != linked {
        return Err(ApiError::conflict(
            "The linked GitHub issue changed during refresh.".to_string(),
        ));
    }
    let mut report = RefreshReport::default();
    if let Some(issue) = issue {
        apply_issue(&ws, issue, &mut report)?;
    }
    let issue_updated = report.updated > 0;
    let prs_changed = record_pull_requests(&ws, &item_id, pull_requests)?;
    Ok(Json(
        serde_json::json!({ "updated": issue_updated || prs_changed }),
    ))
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
            .iter()
            .cloned()
            .map(Source::Repository)
            .chain(ws.github_projects.iter().cloned().map(Source::Project));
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
        let resolutions = resolve_workspace_pull_requests(&ws).await;
        let _guard = crate::http::lock_unpoisoned(&state.mutations);
        let enabled = GlobalConfig::load(&state.global_config_path)?.github_issue_listener;
        let Ok(ws) = load_ws(state, &id) else {
            continue;
        };
        if !enabled {
            report.enabled = false;
            return Ok(report);
        }
        for (item_id, result) in resolutions {
            let _ = record_pull_requests(&ws, &item_id, result);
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
    use axum::http::StatusCode;
    use engineer_core::config::init_workspace;
    use engineer_core::execution::{save_execution_state, WorkItemExecutionState};
    use engineer_core::state::{create_work_item, create_work_item_with_inquiry, WorkType};
    use tempfile::TempDir;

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

    fn sample_pull_request(number: u64) -> PullRequest {
        PullRequest {
            repo: "acme/app".to_string(),
            number,
            url: format!("https://github.com/acme/app/pull/{number}"),
            title: format!("PR {number}"),
            state: PullRequestState::Open,
            head_branch: format!("work/FEAT-{number}"),
            base_branch: "main".to_string(),
            author: "octocat".to_string(),
            check_status: Some("success".to_string()),
            conflict: false,
        }
    }

    fn pull_json(number: u64, state: &str, draft: bool, merged_at: Option<&str>) -> PullJson {
        serde_json::from_value(serde_json::json!({
            "number": number,
            "html_url": format!("https://github.com/acme/app/pull/{number}"),
            "title": format!("PR {number}"),
            "state": state,
            "draft": draft,
            "merged_at": merged_at,
            "head": { "sha": format!("sha-{number}"), "ref": format!("branch-{number}") },
            "base": { "ref": "main" },
            "user": { "login": "octocat" }
        }))
        .unwrap()
    }

    fn check_runs(total_count: u64, runs: &[(&str, Option<&str>)]) -> CheckRunsJson {
        CheckRunsJson {
            total_count,
            check_runs: runs
                .iter()
                .map(|&(status, conclusion)| CheckRunJson {
                    status: status.to_string(),
                    conclusion: conclusion.map(str::to_string),
                })
                .collect(),
        }
    }

    fn setup_workspace(remote: Option<&str>) -> (TempDir, WorkspaceConfig) {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .arg("-C")
                .arg(&repo)
                .args(args)
                .status()
                .unwrap()
                .success());
        };
        git(&["init", "-q"]);
        if let Some(remote) = remote {
            git(&["remote", "add", "origin", remote]);
        }
        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        (tmp, ws)
    }

    fn setup_item(ws: &WorkspaceConfig, id: &str, title: &str) -> WorkItem {
        create_work_item(ws, id, title, WorkType::Feature).unwrap()
    }

    fn write_work_trunks(item: &WorkItem, trunks: &[(&str, &str)]) {
        let mut state = WorkItemExecutionState::default();
        for &(target, branch) in trunks {
            state
                .work_trunks
                .insert(target.to_string(), branch.to_string());
        }
        save_execution_state(&item.dir, &state).unwrap();
    }

    #[test]
    fn current_pull_requests_prefers_open_then_latest_finished() {
        let numbers = |pulls: Vec<PullJson>| -> Vec<u64> {
            current_pull_requests(pulls)
                .iter()
                .map(|pull| pull.number)
                .collect()
        };
        let merged = Some("2026-12-20T00:00:00Z");
        assert_eq!(
            numbers(vec![
                pull_json(1, "open", false, None),
                pull_json(2, "closed", false, None),
                pull_json(3, "open", true, None),
            ]),
            [3, 1]
        );
        assert_eq!(
            numbers(vec![
                pull_json(4, "closed", false, merged),
                pull_json(5, "closed", false, None),
            ]),
            [5]
        );
        assert!(numbers(Vec::new()).is_empty());
    }

    #[test]
    fn pull_request_state_derives_all_four_states() {
        assert_eq!(
            pull_request_state(&pull_json(1, "closed", true, Some("2026-12-20T00:00:00Z"))),
            PullRequestState::Merged
        );
        assert_eq!(
            pull_request_state(&pull_json(2, "closed", true, None)),
            PullRequestState::Closed
        );
        assert_eq!(
            pull_request_state(&pull_json(3, "open", true, None)),
            PullRequestState::Draft
        );
        assert_eq!(
            pull_request_state(&pull_json(4, "open", false, None)),
            PullRequestState::Open
        );
    }

    #[test]
    fn conflict_flag_applies_only_to_active_unmergeable_prs() {
        assert!(pull_request_conflict(PullRequestState::Open, Some(false)));
        assert!(pull_request_conflict(PullRequestState::Draft, Some(false)));
        assert!(!pull_request_conflict(PullRequestState::Open, None));
        assert!(!pull_request_conflict(PullRequestState::Open, Some(true)));
        assert!(!pull_request_conflict(
            PullRequestState::Merged,
            Some(false)
        ));
        assert!(!pull_request_conflict(
            PullRequestState::Closed,
            Some(false)
        ));
    }

    #[test]
    fn check_status_aggregates_runs() {
        assert_eq!(check_status(&check_runs(0, &[])), None);
        assert_eq!(
            check_status(&check_runs(
                2,
                &[("completed", Some("success")), ("in_progress", None)]
            )),
            Some("pending".to_string())
        );
        assert_eq!(
            check_status(&check_runs(2, &[("completed", None), ("queued", None)])),
            Some("pending".to_string())
        );
        for conclusion in ["failure", "cancelled", "timed_out", "action_required"] {
            assert_eq!(
                check_status(&check_runs(1, &[("completed", Some(conclusion))])),
                Some("failure".to_string())
            );
        }
        assert_eq!(
            check_status(&check_runs(
                2,
                &[
                    ("completed", Some("success")),
                    ("completed", Some("skipped"))
                ]
            )),
            Some("success".to_string())
        );
    }

    #[test]
    fn pull_requests_are_deduped_and_sorted() {
        let app_52 = sample_pull_request(52);
        let mut other_52 = sample_pull_request(52);
        other_52.repo = "acme/other".to_string();
        other_52.url = "https://github.com/acme/other/pull/52".to_string();
        let pr_53 = sample_pull_request(53);
        let duplicate = sample_pull_request(52);
        let mut empty_url = sample_pull_request(54);
        empty_url.url.clear();
        let mut empty_repo = sample_pull_request(55);
        empty_repo.repo.clear();

        let normalized = normalize_pull_requests(vec![
            pr_53, app_52, other_52, duplicate, empty_url, empty_repo,
        ]);
        assert_eq!(
            normalized
                .iter()
                .map(|pr| (pr.repo.as_str(), pr.number))
                .collect::<Vec<_>>(),
            vec![("acme/app", 52), ("acme/other", 52), ("acme/app", 53)]
        );
    }

    #[tokio::test]
    async fn branch_discovery_dedupes_work_trunk_keys_and_maps_target_repo() {
        let (_tmp, mut ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let item = setup_item(&ws, "FEAT-1", "Branches");
        let mut mirror = ws.targets[0].clone();
        mirror.name = "mirror".to_string();
        ws.targets.push(mirror);

        write_work_trunks(&item, &[("app", "work/FEAT-1"), ("mirror", "work/FEAT-1")]);
        assert_eq!(
            work_item_branches(&ws, &item).await.unwrap(),
            vec![("acme/app".to_string(), "work/FEAT-1".to_string())]
        );

        write_work_trunks(&item, &[("app", "work/FEAT-1"), ("mirror", "work/FEAT-2")]);
        let mut branches = work_item_branches(&ws, &item).await.unwrap();
        branches.sort();
        assert_eq!(
            branches,
            vec![
                ("acme/app".to_string(), "work/FEAT-1".to_string()),
                ("acme/app".to_string(), "work/FEAT-2".to_string()),
            ]
        );

        write_work_trunks(&item, &[("app", "work/FEAT-1"), ("mirror", "  ")]);
        assert_eq!(
            work_item_branches(&ws, &item).await.unwrap(),
            vec![("acme/app".to_string(), "work/FEAT-1".to_string())]
        );
    }

    #[tokio::test]
    async fn legacy_session_fallback_only_fills_missing_primary_trunk() {
        let (_tmp, mut ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let item = setup_item(&ws, "FEAT-1", "Legacy");
        let mut secondary = ws.targets[0].clone();
        secondary.name = "secondary".to_string();
        ws.targets.push(secondary);
        write_work_trunks(&item, &[("secondary", "work/other")]);
        engineer_core::sessions::create_session(
            &item.dir,
            Some(engineer_core::state::Stage::Dev),
            None,
            "shell",
        )
        .unwrap();
        assert_eq!(work_item_branches(&ws, &item).await.unwrap().len(), 1);

        engineer_core::sessions::create_session(&item.dir, None, None, "shell").unwrap();
        assert_eq!(
            work_item_branches(&ws, &item).await.unwrap(),
            vec![
                ("acme/app".to_string(), "work/FEAT-1".to_string()),
                ("acme/app".to_string(), "work/other".to_string()),
            ]
        );
        write_work_trunks(&item, &[("app", "work/custom")]);
        assert_eq!(
            work_item_branches(&ws, &item).await.unwrap(),
            vec![("acme/app".to_string(), "work/custom".to_string())]
        );
    }

    #[tokio::test]
    async fn branch_discovery_errors_on_unresolved_target_or_repository() {
        let (_tmp, ws) = setup_workspace(None);
        let item = setup_item(&ws, "FEAT-1", "Unresolved");
        write_work_trunks(&item, &[("unknown", "work/FEAT-1")]);
        assert!(work_item_branches(&ws, &item).await.is_err());

        write_work_trunks(&item, &[]);
        assert_eq!(work_item_branches(&ws, &item).await.unwrap(), Vec::new());

        write_work_trunks(&item, &[("app", "work/FEAT-1")]);
        assert!(work_item_branches(&ws, &item).await.is_err());
    }

    #[tokio::test]
    async fn no_branch_item_resolves_empty_and_clears_stored_pull_requests() {
        let (_tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let mut item = setup_item(&ws, "FEAT-1", "No branches");
        assert!(set_pull_requests(&mut item, vec![sample_pull_request(1)]).unwrap());
        write_work_trunks(&item, &[]);

        let resolutions = resolve_workspace_pull_requests(&ws).await;
        assert_eq!(resolutions.len(), 1);
        let (id, result) = resolutions.into_iter().next().unwrap();
        assert_eq!(id, "FEAT-1");
        assert!(result.as_ref().unwrap().is_empty());
        assert!(record_pull_requests(&ws, &id, result).unwrap());

        let reloaded = load_work_item_for_review(&ws, "FEAT-1").unwrap();
        assert!(reloaded.readme.meta.pull_requests.is_empty());
    }

    #[tokio::test]
    async fn archived_items_are_resolved_and_cleared() {
        let (_tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let mut item = setup_item(&ws, "FEAT-2", "Archived");
        assert!(set_pull_requests(&mut item, vec![sample_pull_request(1)]).unwrap());
        write_work_trunks(&item, &[]);
        std::fs::rename(&item.dir, ws.archive_dir().join("FEAT-2")).unwrap();

        let resolutions = resolve_workspace_pull_requests(&ws).await;
        assert_eq!(resolutions.len(), 1);
        let (id, result) = resolutions.into_iter().next().unwrap();
        assert_eq!(id, "FEAT-2");
        assert!(result.as_ref().unwrap().is_empty());
        assert!(record_pull_requests(&ws, &id, result).unwrap());

        let reloaded = load_work_item_for_review(&ws, "FEAT-2").unwrap();
        assert!(reloaded.readme.meta.pull_requests.is_empty());
    }

    #[test]
    fn record_pull_requests_is_atomic_and_clears_on_empty() {
        let (_tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let mut item = setup_item(&ws, "FEAT-1", "Sync");
        let stored = vec![sample_pull_request(1)];
        assert!(set_pull_requests(&mut item, stored.clone()).unwrap());

        assert!(!record_pull_requests(&ws, "FEAT-1", Err("gh failed".to_string())).unwrap());
        let reloaded = load_work_item_for_review(&ws, "FEAT-1").unwrap();
        assert_eq!(reloaded.readme.meta.pull_requests, stored);

        let updated = vec![sample_pull_request(3), sample_pull_request(2)];
        assert!(record_pull_requests(&ws, "FEAT-1", Ok(updated)).unwrap());
        let reloaded = load_work_item_for_review(&ws, "FEAT-1").unwrap();
        let numbers: Vec<u64> = reloaded
            .readme
            .meta
            .pull_requests
            .iter()
            .map(|pr| pr.number)
            .collect();
        assert_eq!(numbers, vec![2, 3]);

        assert!(record_pull_requests(&ws, "FEAT-1", Ok(vec![])).unwrap());
        let reloaded = load_work_item_for_review(&ws, "FEAT-1").unwrap();
        assert!(reloaded.readme.meta.pull_requests.is_empty());
        assert!(!record_pull_requests(&ws, "FEAT-1", Ok(vec![])).unwrap());
    }

    #[test]
    fn malformed_gh_payload_returns_err() {
        assert!(parse_gh_json::<Vec<Vec<PullJson>>>(b"not json").is_err());
        assert!(parse_gh_json::<Vec<Vec<PullJson>>>(
            br#"[[{"number": 1, "html_url": "https://github.com/acme/app/pull/1"}]]"#
        )
        .is_err());
        assert!(parse_gh_json::<CheckRunsJson>(br#"{"total_count": "two"}"#).is_err());
        assert!(serde_json::from_value::<PullDetailJson>(serde_json::json!({
            "mergeable": "unexpected"
        }))
        .is_err());
    }

    fn enable_listener(config: &std::path::Path) {
        let mut global = GlobalConfig::load(config).unwrap();
        global.github_issue_listener = true;
        global.save(config).unwrap();
    }

    #[cfg(unix)]
    static GH_PATH_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[cfg(unix)]
    struct FakeGh {
        _guard: tokio::sync::MutexGuard<'static, ()>,
        previous_path: Option<std::ffi::OsString>,
        _dir: TempDir,
    }

    #[cfg(unix)]
    impl Drop for FakeGh {
        fn drop(&mut self) {
            match &self.previous_path {
                Some(path) => std::env::set_var("PATH", path),
                None => std::env::remove_var("PATH"),
            }
        }
    }

    #[cfg(unix)]
    async fn fake_gh(script: &str) -> FakeGh {
        use std::os::unix::fs::PermissionsExt;

        let guard = GH_PATH_LOCK.lock().await;
        let dir = TempDir::new().unwrap();
        let bin = dir.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let path = bin.join("gh");
        std::fs::write(&path, format!("#!/bin/sh\n{script}")).unwrap();
        let mut permissions = std::fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        std::fs::set_permissions(&path, permissions).unwrap();
        let previous_path = std::env::var_os("PATH");
        let path_value = match &previous_path {
            Some(previous) => format!("{}:{}", bin.display(), previous.to_string_lossy()),
            None => bin.display().to_string(),
        };
        std::env::set_var("PATH", path_value);
        FakeGh {
            _guard: guard,
            previous_path,
            _dir: dir,
        }
    }

    fn log_gh_args(log: &std::path::Path) -> String {
        format!("printf '%s\\n' \"$*\" >> '{}'\n", log.display())
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn manual_refresh_discovers_legacy_whole_work_item_pull_requests() {
        let (tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let config = tmp.path().join("config.yaml");
        enable_listener(&config);
        let mut item = setup_item(&ws, "FEAT-1", "Unlinked");
        assert!(set_pull_requests(&mut item, vec![sample_pull_request(9)]).unwrap());
        engineer_core::sessions::create_session(&item.dir, None, None, "shell").unwrap();
        let _gh = fake_gh(
            r#"case "$*" in
  *"repos/acme/app/pulls/1"*) printf '%s\n' '{"mergeable":true}' ;;
  *"repos/acme/app/commits/sha-1/check-runs"*) printf '%s\n' '{"total_count":1,"check_runs":[{"status":"completed","conclusion":"success"}]}' ;;
  *"repos/acme/app/pulls -f"*) printf '%s\n' '[[{"number":1,"html_url":"https://github.com/acme/app/pull/1","title":"PR 1","state":"open","draft":false,"merged_at":null,"head":{"sha":"sha-1","ref":"work/FEAT-1"},"base":{"ref":"main"},"user":{"login":"octocat"}}]]' ;;
  *) echo "unexpected gh args: $*" >&2; exit 1 ;;
esac"#,
        )
        .await;
        let state = crate::app_state(config);
        let response = refresh_issue(
            State(Arc::clone(&state)),
            Path(("demo".to_string(), "FEAT-1".to_string())),
            Json(serde_json::json!({})),
        )
        .await
        .unwrap();
        assert_eq!(response.0, serde_json::json!({ "updated": true }));
        let reloaded = load_work_item_for_review(&ws, "FEAT-1").unwrap();
        let pull_requests = reloaded.readme.meta.pull_requests;
        assert_eq!(pull_requests.len(), 1);
        assert_eq!(pull_requests[0].number, 1);
        assert_eq!(pull_requests[0].head_branch, "work/FEAT-1");
        assert_eq!(pull_requests[0].check_status.as_deref(), Some("success"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn manual_refresh_linked_item_clears_stale_prs_for_stale_branch() {
        let (tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let config = tmp.path().join("config.yaml");
        enable_listener(&config);
        let mut item = create_work_item_with_inquiry(
            &ws,
            "GH-7",
            "Linked",
            WorkType::Issue,
            Some("**GitHub issue** <https://github.com/acme/app/issues/7>\n\nOld body"),
        )
        .unwrap();
        assert!(set_pull_requests(&mut item, vec![sample_pull_request(9)]).unwrap());
        write_work_trunks(&item, &[("app", "work/old-branch")]);
        let _gh = fake_gh(
            r#"case "$*" in
  *"repos/acme/app/issues/7"*) printf '%s\n' '{"id":7,"title":"Linked","body":"Old body","html_url":"https://github.com/acme/app/issues/7","updated_at":"2026-12-20T00:00:00Z","state":"open","created_at":"2026-12-19T00:00:00Z","pull_request":null}' ;;
  *"repos/acme/app/pulls -f"*) printf '%s\n' '[[]]' ;;
  *) echo "unexpected gh args: $*" >&2; exit 1 ;;
esac"#,
        )
        .await;
        let state = crate::app_state(config);
        let response = refresh_issue(
            State(Arc::clone(&state)),
            Path(("demo".to_string(), "GH-7".to_string())),
            Json(serde_json::json!({})),
        )
        .await
        .unwrap();
        assert_eq!(response.0, serde_json::json!({ "updated": true }));
        let reloaded = load_work_item_for_review(&ws, "GH-7").unwrap();
        assert!(reloaded.readme.meta.pull_requests.is_empty());
        assert!(reloaded.readme.meta.github_issue.is_some());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn manual_refresh_reports_issue_errors_and_preserves_cached_pull_requests() {
        let (tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let config = tmp.path().join("config.yaml");
        enable_listener(&config);
        let mut linked = create_work_item_with_inquiry(
            &ws,
            "GH-7",
            "Linked",
            WorkType::Issue,
            Some("**GitHub issue** <https://github.com/acme/app/issues/7>\n\nOld body"),
        )
        .unwrap();
        assert!(set_pull_requests(&mut linked, vec![sample_pull_request(9)]).unwrap());
        write_work_trunks(&linked, &[("app", "work/linked")]);
        let mut unlinked = setup_item(&ws, "FEAT-1", "Unlinked");
        assert!(set_pull_requests(&mut unlinked, vec![sample_pull_request(5)]).unwrap());
        write_work_trunks(&unlinked, &[("app", "work/unlinked")]);
        let _gh = fake_gh("echo 'not logged in' >&2; exit 1").await;
        let state = crate::app_state(config);
        let error = refresh_issue(
            State(Arc::clone(&state)),
            Path(("demo".to_string(), "GH-7".to_string())),
            Json(serde_json::json!({})),
        )
        .await
        .unwrap_err();
        assert_eq!(error.status(), StatusCode::BAD_GATEWAY);
        let response = refresh_issue(
            State(state),
            Path(("demo".to_string(), "FEAT-1".to_string())),
            Json(serde_json::json!({})),
        )
        .await
        .unwrap();
        assert_eq!(response.0, serde_json::json!({ "updated": false }));
        let linked = load_work_item_for_review(&ws, "GH-7").unwrap();
        assert!(linked.readme.meta.github_issue.is_none());
        assert_eq!(
            linked.readme.meta.pull_requests,
            vec![sample_pull_request(9)]
        );
        let unlinked = load_work_item_for_review(&ws, "FEAT-1").unwrap();
        assert_eq!(
            unlinked.readme.meta.pull_requests,
            vec![sample_pull_request(5)]
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn manual_refresh_gates_on_listener_and_allows_unlinked_without_branches() {
        let (tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let config = tmp.path().join("config.yaml");
        let item = setup_item(&ws, "FEAT-1", "No branches");
        write_work_trunks(&item, &[]);
        let log = tmp.path().join("gh.log");
        let _gh = fake_gh(&format!("{}exit 1", log_gh_args(&log))).await;
        let state = crate::app_state(config.clone());
        let error = refresh_issue(
            State(Arc::clone(&state)),
            Path(("demo".to_string(), "FEAT-1".to_string())),
            Json(serde_json::json!({})),
        )
        .await
        .unwrap_err();
        assert_eq!(error.status(), StatusCode::CONFLICT);

        enable_listener(&config);
        let response = refresh_issue(
            State(Arc::clone(&state)),
            Path(("demo".to_string(), "FEAT-1".to_string())),
            Json(serde_json::json!({})),
        )
        .await
        .unwrap();
        assert_eq!(response.0, serde_json::json!({ "updated": false }));
        assert!(!log.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn listener_poll_refreshes_active_and_archived_items_once_per_branch() {
        let (tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let config = tmp.path().join("config.yaml");
        enable_listener(&config);
        let mut active = setup_item(&ws, "FEAT-1", "Active");
        assert!(set_pull_requests(&mut active, vec![sample_pull_request(9)]).unwrap());
        write_work_trunks(&active, &[("app", "work/shared")]);
        let mut archived = setup_item(&ws, "FEAT-2", "Archived");
        assert!(set_pull_requests(&mut archived, vec![sample_pull_request(8)]).unwrap());
        write_work_trunks(&archived, &[("app", "work/shared")]);
        std::fs::rename(&archived.dir, ws.archive_dir().join("FEAT-2")).unwrap();
        let mut empty = setup_item(&ws, "FEAT-3", "Empty");
        assert!(set_pull_requests(&mut empty, vec![sample_pull_request(7)]).unwrap());
        write_work_trunks(&empty, &[]);
        let log = tmp.path().join("gh.log");
        let _gh = fake_gh(&format!(
            r#"{}
case "$*" in
  *"search/issues"*) printf '%s\n' '[{{"items":[]}}]' ;;
  *"repos/acme/app/issues?state=all"*) printf '%s\n' '[[]]' ;;
  *"repos/acme/app/pulls/1"*) printf '%s\n' '{{"mergeable":true}}' ;;
  *"repos/acme/app/commits/sha-1/check-runs"*) printf '%s\n' '{{"total_count":1,"check_runs":[{{"status":"completed","conclusion":"success"}}]}}' ;;
  *"repos/acme/app/pulls -f"*) printf '%s\n' '[[{{"number":1,"html_url":"https://github.com/acme/app/pull/1","title":"PR 1","state":"open","draft":false,"merged_at":null,"head":{{"sha":"sha-1","ref":"work/shared"}},"base":{{"ref":"main"}},"user":{{"login":"octocat"}}}}]]' ;;
  *) echo "unexpected gh args: $*" >&2; exit 1 ;;
esac"#,
            log_gh_args(&log),
        ))
        .await;
        let state = crate::app_state(config);
        let report = poll(&state, Some("demo")).await.unwrap();
        assert!(report.errors.is_empty());
        assert!(report.enabled);
        for id in ["FEAT-1", "FEAT-2"] {
            let reloaded = load_work_item_for_review(&ws, id).unwrap();
            let numbers: Vec<u64> = reloaded
                .readme
                .meta
                .pull_requests
                .iter()
                .map(|pr| pr.number)
                .collect();
            assert_eq!(numbers, vec![1], "item {id}");
        }
        let reloaded = load_work_item_for_review(&ws, "FEAT-3").unwrap();
        assert!(reloaded.readme.meta.pull_requests.is_empty());
        let log = std::fs::read_to_string(&log).unwrap();
        let list_calls = log
            .lines()
            .filter(|line| line.contains("repos/acme/app/pulls -f"))
            .count();
        assert_eq!(list_calls, 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn listener_poll_pr_errors_stay_quiet() {
        let (tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let config = tmp.path().join("config.yaml");
        enable_listener(&config);
        let mut item = setup_item(&ws, "FEAT-1", "Active");
        assert!(set_pull_requests(&mut item, vec![sample_pull_request(9)]).unwrap());
        write_work_trunks(&item, &[("app", "work/FEAT-1")]);
        let _gh = fake_gh(
            r#"case "$*" in
  *"search/issues"*) printf '%s\n' '[{"items":[]}]' ;;
  *"repos/acme/app/issues?state=all"*) printf '%s\n' '[[]]' ;;
  *) echo "not logged in" >&2; exit 1 ;;
esac"#,
        )
        .await;
        let state = crate::app_state(config);
        let report = poll(&state, Some("demo")).await.unwrap();
        assert!(report.errors.is_empty());
        let reloaded = load_work_item_for_review(&ws, "FEAT-1").unwrap();
        assert_eq!(
            reloaded.readme.meta.pull_requests,
            vec![sample_pull_request(9)]
        );
    }

    #[tokio::test]
    async fn listener_disabled_skips_pull_request_refresh() {
        let (tmp, ws) = setup_workspace(Some("git@github.com:Acme/App.git"));
        let config = tmp.path().join("config.yaml");
        let mut item = setup_item(&ws, "FEAT-1", "Active");
        assert!(set_pull_requests(&mut item, vec![sample_pull_request(9)]).unwrap());
        write_work_trunks(&item, &[]);
        let state = crate::app_state(config);
        let report = poll(&state, Some("demo")).await.unwrap();
        assert!(!report.enabled);
        assert!(report.errors.is_empty());
        let reloaded = load_work_item_for_review(&ws, "FEAT-1").unwrap();
        assert_eq!(
            reloaded.readme.meta.pull_requests,
            vec![sample_pull_request(9)]
        );
    }
}
