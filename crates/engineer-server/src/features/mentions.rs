//! HTTP routes for workspace `@` mention lookups (files and GitHub issues).
//!
//! Kept as a dedicated feature slice so future plugin-contributed mention sources
//! can register alongside built-in file and issue providers.

use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::http::workspace::load_ws;
use crate::http::ApiError;
use crate::{github, mentions, AppState};

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/workspaces/{workspace}/mention-files",
            get(get_workspace_mention_files),
        )
        .route(
            "/api/workspaces/{workspace}/mention-issues",
            get(get_workspace_mention_issues),
        )
}

#[derive(Debug, Deserialize)]
struct MentionQuery {
    q: Option<String>,
}

#[derive(Debug, Serialize)]
struct MentionFilesResponse {
    files: Vec<mentions::MentionItem>,
}

#[derive(Debug, Serialize)]
struct MentionIssuesResponse {
    issues: Vec<mentions::MentionItem>,
}

async fn get_workspace_mention_files(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Query(q): Query<MentionQuery>,
) -> Result<Json<MentionFilesResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let targets: Vec<(String, PathBuf)> = ws
        .targets
        .iter()
        .map(|t| (t.name.clone(), t.path.clone()))
        .collect();
    let query = q.q.unwrap_or_default();
    let files = tokio::task::spawn_blocking(move || mentions::search_mentions(&targets, &query))
        .await
        .unwrap_or_default();
    Ok(Json(MentionFilesResponse { files }))
}

/// Open GitHub issues from the workspace's linked repositories, for
/// `@gh-issue:` chat mention autocomplete.
async fn get_workspace_mention_issues(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Query(q): Query<MentionQuery>,
) -> Result<Json<MentionIssuesResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let repos = github::workspace_repositories(&ws).await;
    let query = q.q.unwrap_or_default();
    let issues = mentions::search_issues(&state.mention_issues, &repos, &query)
        .await
        .map_err(ApiError::bad_gateway)?;
    Ok(Json(MentionIssuesResponse { issues }))
}
