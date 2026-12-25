//! Read-only pull request status and details for a workspace's checked-out branches.

use std::sync::Arc;

use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{DateTime, Utc};
use engineer_core::state::{PullRequest, PullRequestState};
use serde::{Deserialize, Serialize};

use crate::git_worktree::DiffHunk;
use crate::github::{
    folder_repository_name, gh_api, pull_request_conflict, resolve_current_pull_requests,
    valid_repository, workspace_repositories,
};
use crate::http::workspace::detect_git_branch;
use crate::{load_ws, ApiError, AppState};

const PULL_REQUEST_DETAIL: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number url title state isDraft body createdAt mergedAt closedAt
      headRefName baseRefName mergeable reviewDecision additions deletions changedFiles
      author { login }
      mergedBy { login }
      labels(first: 20) { nodes { name } }
      commits(last: 100) {
        totalCount
        nodes { commit { oid abbreviatedOid messageHeadline committedDate url author { name user { login } } } }
      }
      head: commits(last: 1) {
        nodes { commit { statusCheckRollup { contexts(first: 100) {
          totalCount
          nodes {
            __typename
            ... on CheckRun { name status conclusion detailsUrl }
            ... on StatusContext { context state targetUrl }
          }
        } } } }
      }
      comments(last: 100) { totalCount nodes { author { login } body createdAt url } }
      reviews(last: 100) {
        totalCount
        nodes {
          author { login } state body submittedAt url
          comments(first: 50) { totalCount nodes { path line body url } }
        }
      }
    }
  }
}"#;

#[derive(Debug, Serialize)]
pub struct WorkspaceBranch {
    repo: String,
    branch: String,
}

#[derive(Debug, Serialize)]
pub struct WorkspacePullRequests {
    /// GitHub-backed branches that were looked up, one per source folder.
    branches: Vec<WorkspaceBranch>,
    /// Open and draft pull requests first, newest first within each group.
    pull_requests: Vec<PullRequest>,
    errors: Vec<String>,
}

/// Items returned to the UI plus how many GitHub holds beyond them.
#[derive(Debug, PartialEq, Eq, Serialize)]
struct Listing<T> {
    items: Vec<T>,
    omitted: u64,
}

impl<T> Listing<T> {
    fn new(items: Vec<T>, total: u64) -> Self {
        let omitted = total.saturating_sub(items.len() as u64);
        Self { items, omitted }
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct PullRequestCommit {
    sha: String,
    short_sha: String,
    headline: String,
    author: String,
    committed_at: DateTime<Utc>,
    url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum CheckState {
    Success,
    Failure,
    Pending,
    Neutral,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct PullRequestCheck {
    name: String,
    state: CheckState,
    url: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct InlineComment {
    path: String,
    line: Option<u32>,
    body: String,
    url: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct ConversationEntry {
    author: String,
    body: String,
    created_at: DateTime<Utc>,
    url: String,
    /// `approved`, `changes_requested`, `commented` or `dismissed`; absent for plain comments.
    review_state: Option<String>,
    inline_comments: Listing<InlineComment>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct PullRequestFile {
    path: String,
    previous_path: Option<String>,
    status: String,
    additions: u32,
    deletions: u32,
    hunks: Vec<DiffHunk>,
}

#[derive(Debug, Serialize)]
pub struct PullRequestDetail {
    #[serde(flatten)]
    summary: PullRequest,
    body: String,
    created_at: DateTime<Utc>,
    merged_at: Option<DateTime<Utc>>,
    closed_at: Option<DateTime<Utc>>,
    merged_by: Option<String>,
    review_decision: Option<String>,
    labels: Vec<String>,
    additions: u32,
    deletions: u32,
    commits: Listing<PullRequestCommit>,
    checks: Listing<PullRequestCheck>,
    conversation: Listing<ConversationEntry>,
    files: Listing<PullRequestFile>,
}

#[derive(Deserialize)]
struct DetailResponse {
    data: DetailData,
}

#[derive(Deserialize)]
struct DetailData {
    repository: Option<DetailRepository>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetailRepository {
    pull_request: Option<PullNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection<T> {
    #[serde(default)]
    total_count: u64,
    nodes: Vec<T>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PullNode {
    number: u64,
    url: String,
    title: String,
    state: String,
    is_draft: bool,
    body: String,
    created_at: DateTime<Utc>,
    merged_at: Option<DateTime<Utc>>,
    closed_at: Option<DateTime<Utc>>,
    head_ref_name: String,
    base_ref_name: String,
    mergeable: String,
    review_decision: Option<String>,
    additions: u32,
    deletions: u32,
    changed_files: u64,
    author: Option<Actor>,
    merged_by: Option<Actor>,
    labels: Option<Connection<Label>>,
    commits: Connection<CommitNode>,
    head: Connection<HeadNode>,
    comments: Connection<CommentNode>,
    reviews: Option<Connection<ReviewNode>>,
}

#[derive(Deserialize)]
struct Actor {
    login: String,
}

#[derive(Deserialize)]
struct Label {
    name: String,
}

#[derive(Deserialize)]
struct CommitNode {
    commit: Commit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Commit {
    oid: String,
    abbreviated_oid: String,
    message_headline: String,
    committed_date: DateTime<Utc>,
    url: String,
    author: Option<CommitAuthor>,
}

#[derive(Deserialize)]
struct CommitAuthor {
    name: Option<String>,
    user: Option<Actor>,
}

#[derive(Deserialize)]
struct HeadNode {
    commit: HeadCommit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeadCommit {
    status_check_rollup: Option<CheckRollup>,
}

#[derive(Deserialize)]
struct CheckRollup {
    contexts: Connection<CheckNode>,
}

#[derive(Deserialize)]
#[serde(tag = "__typename")]
enum CheckNode {
    #[serde(rename_all = "camelCase")]
    CheckRun {
        name: String,
        status: String,
        conclusion: Option<String>,
        details_url: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    StatusContext {
        context: String,
        state: String,
        target_url: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentNode {
    author: Option<Actor>,
    body: String,
    created_at: DateTime<Utc>,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewNode {
    author: Option<Actor>,
    state: String,
    body: String,
    submitted_at: Option<DateTime<Utc>>,
    url: String,
    comments: Connection<InlineNode>,
}

#[derive(Deserialize)]
struct InlineNode {
    path: String,
    line: Option<u32>,
    body: String,
    url: String,
}

#[derive(Deserialize)]
struct FileJson {
    filename: String,
    #[serde(default)]
    previous_filename: Option<String>,
    status: String,
    additions: u32,
    deletions: u32,
    /// Absent for binary files and diffs GitHub considers too large.
    #[serde(default)]
    patch: Option<String>,
}

/// GitHub returns no author for deleted accounts and shows them as `ghost`.
fn login(actor: Option<Actor>) -> String {
    actor.map_or_else(|| "ghost".to_string(), |actor| actor.login)
}

fn check(node: CheckNode) -> PullRequestCheck {
    match node {
        CheckNode::CheckRun {
            name,
            status,
            conclusion,
            details_url,
        } => PullRequestCheck {
            name,
            state: if status != "COMPLETED" {
                CheckState::Pending
            } else {
                match conclusion.as_deref() {
                    Some("SUCCESS") => CheckState::Success,
                    Some("NEUTRAL" | "SKIPPED" | "STALE") => CheckState::Neutral,
                    _ => CheckState::Failure,
                }
            },
            url: details_url,
        },
        CheckNode::StatusContext {
            context,
            state,
            target_url,
        } => PullRequestCheck {
            name: context,
            state: match state.as_str() {
                "SUCCESS" => CheckState::Success,
                "PENDING" | "EXPECTED" => CheckState::Pending,
                _ => CheckState::Failure,
            },
            url: target_url,
        },
    }
}

fn overall_check_status(checks: &[PullRequestCheck]) -> Option<String> {
    let any = |state| checks.iter().any(|check| check.state == state);
    let status = if checks.is_empty() {
        return None;
    } else if any(CheckState::Pending) {
        "pending"
    } else if any(CheckState::Failure) {
        "failure"
    } else {
        "success"
    };
    Some(status.to_string())
}

fn conversation(
    comments: Connection<CommentNode>,
    reviews: Option<Connection<ReviewNode>>,
) -> Listing<ConversationEntry> {
    let reviews = reviews.unwrap_or(Connection {
        total_count: 0,
        nodes: Vec::new(),
    });
    let omitted = comments
        .total_count
        .saturating_sub(comments.nodes.len() as u64)
        + reviews
            .total_count
            .saturating_sub(reviews.nodes.len() as u64);
    let mut items: Vec<ConversationEntry> = comments
        .nodes
        .into_iter()
        .map(|comment| ConversationEntry {
            author: login(comment.author),
            body: comment.body,
            created_at: comment.created_at,
            url: comment.url,
            review_state: None,
            inline_comments: Listing::new(Vec::new(), 0),
        })
        .collect();
    items.extend(reviews.nodes.into_iter().filter_map(|review| {
        // Reviews without a submission time are the viewer's unsent drafts.
        let created_at = review.submitted_at?;
        let inline: Vec<InlineComment> = review
            .comments
            .nodes
            .into_iter()
            .map(|comment| InlineComment {
                path: comment.path,
                line: comment.line,
                body: comment.body,
                url: comment.url,
            })
            .collect();
        Some(ConversationEntry {
            author: login(review.author),
            body: review.body,
            created_at,
            url: review.url,
            review_state: Some(review.state.to_ascii_lowercase()),
            inline_comments: Listing::new(inline, review.comments.total_count),
        })
    }));
    items.sort_by_key(|entry| entry.created_at);
    Listing { items, omitted }
}

fn patch_hunks(patch: &str) -> Vec<DiffHunk> {
    let mut hunks: Vec<DiffHunk> = Vec::new();
    for line in patch.lines() {
        if line.starts_with("@@ ") {
            hunks.push(DiffHunk {
                header: line.to_string(),
                lines: Vec::new(),
            });
        } else if let Some(hunk) = hunks.last_mut() {
            hunk.lines.push(line.to_string());
        }
    }
    hunks
}

fn file(file: FileJson) -> PullRequestFile {
    PullRequestFile {
        path: file.filename,
        previous_path: file.previous_filename,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        hunks: file.patch.as_deref().map(patch_hunks).unwrap_or_default(),
    }
}

fn detail(repo: &str, pull: PullNode, files: Vec<FileJson>) -> PullRequestDetail {
    let state = match pull.state.as_str() {
        "MERGED" => PullRequestState::Merged,
        "CLOSED" => PullRequestState::Closed,
        _ if pull.is_draft => PullRequestState::Draft,
        _ => PullRequestState::Open,
    };
    let mergeable = match pull.mergeable.as_str() {
        "MERGEABLE" => Some(true),
        "CONFLICTING" => Some(false),
        _ => None,
    };
    let checks = pull
        .head
        .nodes
        .into_iter()
        .next()
        .and_then(|node| node.commit.status_check_rollup)
        .map_or_else(
            || Listing::new(Vec::new(), 0),
            |rollup| {
                Listing::new(
                    rollup.contexts.nodes.into_iter().map(check).collect(),
                    rollup.contexts.total_count,
                )
            },
        );
    let commits = pull
        .commits
        .nodes
        .into_iter()
        .map(|CommitNode { commit }| {
            let (name, user) = commit
                .author
                .map_or((None, None), |author| (author.name, author.user));
            PullRequestCommit {
                sha: commit.oid,
                short_sha: commit.abbreviated_oid,
                headline: commit.message_headline,
                author: user
                    .map(|user| user.login)
                    .or(name)
                    .unwrap_or_else(|| "unknown".to_string()),
                committed_at: commit.committed_date,
                url: commit.url,
            }
        })
        .collect();
    PullRequestDetail {
        summary: PullRequest {
            repo: repo.to_string(),
            number: pull.number,
            url: pull.url,
            title: pull.title,
            state,
            head_branch: pull.head_ref_name,
            base_branch: pull.base_ref_name,
            author: login(pull.author),
            check_status: overall_check_status(&checks.items),
            conflict: pull_request_conflict(state, mergeable),
        },
        body: pull.body,
        created_at: pull.created_at,
        merged_at: pull.merged_at,
        closed_at: pull.closed_at,
        merged_by: pull.merged_by.map(|actor| actor.login),
        review_decision: pull
            .review_decision
            .map(|decision| decision.to_ascii_lowercase()),
        labels: pull
            .labels
            .map(|labels| labels.nodes.into_iter().map(|label| label.name).collect())
            .unwrap_or_default(),
        additions: pull.additions,
        deletions: pull.deletions,
        commits: Listing::new(commits, pull.commits.total_count),
        checks,
        conversation: conversation(pull.comments, pull.reviews),
        files: Listing::new(files.into_iter().map(file).collect(), pull.changed_files),
    }
}

async fn fetch_detail(repo: &str, number: u32) -> Result<PullRequestDetail, String> {
    let (owner, name) = repo
        .split_once('/')
        .ok_or_else(|| format!("Invalid GitHub repository: {repo}"))?;
    let query = format!("query={PULL_REQUEST_DETAIL}");
    let owner = format!("owner={owner}");
    let name = format!("name={name}");
    let number_arg = format!("number={number}");
    let files_endpoint = format!("repos/{repo}/pulls/{number}/files?per_page=100");
    let pull_args = [
        "graphql",
        "-f",
        &query,
        "-f",
        &owner,
        "-f",
        &name,
        "-F",
        &number_arg,
    ];
    let files_args = ["--paginate", "--slurp", &files_endpoint];
    let (response, pages) = tokio::try_join!(
        gh_api::<DetailResponse>(&pull_args),
        gh_api::<Vec<Vec<FileJson>>>(&files_args),
    )?;
    let pull = response
        .data
        .repository
        .and_then(|repository| repository.pull_request)
        .ok_or_else(|| format!("Pull request {repo}#{number} was not found"))?;
    Ok(detail(repo, pull, pages.into_iter().flatten().collect()))
}

pub async fn list(
    State(state): State<Arc<AppState>>,
    Path(workspace): Path<String>,
) -> Result<Json<WorkspacePullRequests>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let mut branches: Vec<WorkspaceBranch> = Vec::new();
    let mut pull_requests = Vec::new();
    let mut errors = Vec::new();
    for target in &ws.targets {
        let (Some(repo), Some(branch)) = (
            folder_repository_name(&target.path).await,
            detect_git_branch(&target.path),
        ) else {
            continue;
        };
        if branches
            .iter()
            .any(|known| known.repo == repo && known.branch == branch)
        {
            continue;
        }
        match resolve_current_pull_requests(&repo, &branch).await {
            Ok(found) => pull_requests.extend(found),
            Err(error) => errors.push(format!("{repo}: {error}")),
        }
        branches.push(WorkspaceBranch { repo, branch });
    }
    pull_requests.sort_by_key(|pull| {
        let finished = matches!(
            pull.state,
            PullRequestState::Merged | PullRequestState::Closed
        );
        (finished, std::cmp::Reverse(pull.number))
    });
    Ok(Json(WorkspacePullRequests {
        branches,
        pull_requests,
        errors,
    }))
}

pub async fn get(
    State(state): State<Arc<AppState>>,
    Path((workspace, owner, name, number)): Path<(String, String, String, u32)>,
) -> Result<Json<PullRequestDetail>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let repo = format!("{owner}/{name}").to_ascii_lowercase();
    if !valid_repository(&repo) || !workspace_repositories(&ws).await.contains(&repo) {
        return Err(ApiError::not_found(format!(
            "Repository {repo} is not linked to this workspace"
        )));
    }
    fetch_detail(&repo, number)
        .await
        .map(Json)
        .map_err(ApiError::bad_gateway)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pull_node(overrides: serde_json::Value) -> PullNode {
        let mut value = json!({
            "number": 7, "url": "https://github.com/acme/app/pull/7", "title": "Add login",
            "state": "OPEN", "isDraft": false, "body": "Body",
            "createdAt": "2026-12-01T00:00:00Z", "mergedAt": null, "closedAt": null,
            "headRefName": "feat/login", "baseRefName": "main", "mergeable": "MERGEABLE",
            "reviewDecision": "CHANGES_REQUESTED", "additions": 3, "deletions": 1, "changedFiles": 2,
            "author": { "login": "octocat" }, "mergedBy": null,
            "labels": { "nodes": [{ "name": "bug" }] },
            "commits": { "totalCount": 120, "nodes": [{ "commit": {
                "oid": "abcdef123", "abbreviatedOid": "abcdef1", "messageHeadline": "Add login",
                "committedDate": "2026-12-01T00:00:00Z", "url": "https://github.com/acme/app/commit/abcdef123",
                "author": { "name": "Octo Cat", "user": null }
            } }] },
            "head": { "nodes": [{ "commit": { "statusCheckRollup": null } }] },
            "comments": { "totalCount": 0, "nodes": [] },
            "reviews": { "totalCount": 0, "nodes": [] }
        });
        for (key, entry) in overrides.as_object().unwrap() {
            value[key] = entry.clone();
        }
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn detail_maps_state_conflict_and_omitted_counts() {
        let open = detail("acme/app", pull_node(json!({})), Vec::new());
        assert_eq!(open.summary.state, PullRequestState::Open);
        assert_eq!(open.summary.check_status, None);
        assert_eq!(open.review_decision.as_deref(), Some("changes_requested"));
        assert_eq!(open.commits.items[0].author, "Octo Cat");
        assert_eq!(open.commits.omitted, 119);
        assert_eq!(open.files.omitted, 2);

        let conflicting = detail(
            "acme/app",
            pull_node(json!({ "isDraft": true, "mergeable": "CONFLICTING", "author": null })),
            Vec::new(),
        );
        assert_eq!(conflicting.summary.state, PullRequestState::Draft);
        assert!(conflicting.summary.conflict);
        assert_eq!(conflicting.summary.author, "ghost");

        let merged = detail(
            "acme/app",
            pull_node(json!({ "state": "MERGED", "mergeable": "UNKNOWN" })),
            Vec::new(),
        );
        assert_eq!(merged.summary.state, PullRequestState::Merged);
        assert!(!merged.summary.conflict);
    }

    #[test]
    fn detail_normalizes_check_runs_and_commit_statuses() {
        let with_checks = |nodes: serde_json::Value| {
            detail(
                "acme/app",
                pull_node(
                    json!({ "head": { "nodes": [{ "commit": { "statusCheckRollup": {
                    "contexts": { "totalCount": nodes.as_array().unwrap().len(), "nodes": nodes }
                } } }] } }),
                ),
                Vec::new(),
            )
        };
        let run = |status: &str, conclusion: Option<&str>| {
            json!({
                "__typename": "CheckRun", "name": "ci", "status": status,
                "conclusion": conclusion, "detailsUrl": null
            })
        };
        let context = |state: &str| {
            json!({
                "__typename": "StatusContext", "context": "deploy", "state": state, "targetUrl": null
            })
        };

        let passing = with_checks(json!([
            run("COMPLETED", Some("SUCCESS")),
            run("COMPLETED", Some("SKIPPED")),
            context("SUCCESS"),
        ]));
        let states: Vec<_> = passing.checks.items.iter().map(|c| c.state).collect();
        assert_eq!(
            states,
            [
                CheckState::Success,
                CheckState::Neutral,
                CheckState::Success
            ]
        );
        assert_eq!(passing.summary.check_status.as_deref(), Some("success"));

        let failing = with_checks(json!([run("COMPLETED", Some("TIMED_OUT"))]));
        assert_eq!(failing.summary.check_status.as_deref(), Some("failure"));
        let pending = with_checks(json!([context("FAILURE"), run("IN_PROGRESS", None)]));
        assert_eq!(pending.summary.check_status.as_deref(), Some("pending"));
    }

    #[test]
    fn conversation_merges_comments_and_submitted_reviews_by_time() {
        let pull = pull_node(json!({
            "comments": { "totalCount": 3, "nodes": [{
                "author": { "login": "late" }, "body": "Later", "url": "u1",
                "createdAt": "2026-12-03T00:00:00Z"
            }] },
            "reviews": { "totalCount": 2, "nodes": [
                {
                    "author": { "login": "early" }, "state": "APPROVED", "body": "", "url": "u2",
                    "submittedAt": "2026-12-02T00:00:00Z",
                    "comments": { "totalCount": 1, "nodes": [
                        { "path": "src/a.rs", "line": 4, "body": "Nice", "url": "u3" }
                    ] }
                },
                {
                    "author": { "login": "me" }, "state": "PENDING", "body": "draft", "url": "u4",
                    "submittedAt": null, "comments": { "totalCount": 0, "nodes": [] }
                }
            ] }
        }));
        let entries = detail("acme/app", pull, Vec::new()).conversation;
        let authors: Vec<_> = entries.items.iter().map(|e| e.author.as_str()).collect();
        assert_eq!(authors, ["early", "late"]);
        assert_eq!(entries.items[0].review_state.as_deref(), Some("approved"));
        assert_eq!(entries.items[0].inline_comments.items[0].line, Some(4));
        assert_eq!(entries.omitted, 2);
    }

    #[test]
    fn files_keep_renames_and_split_patches_into_hunks() {
        let renamed = file(
            serde_json::from_value(json!({
                "filename": "new.rs", "previous_filename": "old.rs", "status": "renamed",
                "additions": 2, "deletions": 1,
                "patch": "@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -9 +9,2 @@ fn x()\n+++ d\n\\ No newline at end of file"
            }))
            .unwrap(),
        );
        assert_eq!(renamed.previous_path.as_deref(), Some("old.rs"));
        assert_eq!(renamed.hunks.len(), 2);
        assert_eq!(renamed.hunks[0].lines, ["-a", "+b", " c"]);
        assert_eq!(
            renamed.hunks[1].lines,
            ["+++ d", "\\ No newline at end of file"]
        );

        let binary = file(
            serde_json::from_value(json!({
                "filename": "logo.png", "status": "added", "additions": 0, "deletions": 0
            }))
            .unwrap(),
        );
        assert!(binary.hunks.is_empty());
    }
}
