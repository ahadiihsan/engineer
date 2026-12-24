//! Top-level Axum router composition.
//!
//! Merges each feature's sub-router, serves the embedded Web UI SPA as fallback, and
//! protects all of it.

use std::sync::Arc;

use axum::routing::{delete, get, post, put};
use axum::Router;

use crate::http::access::Access;
use crate::{context_resources, embeddings, features, github, http, settings, AppState};

/// Everything the server answers, behind [`http::middleware::protect`].
pub(crate) fn build(state: Arc<AppState>, access: Arc<Access>) -> Router {
    routes(state).layer(axum::middleware::from_fn_with_state(
        access,
        http::middleware::protect,
    ))
}

/// The handlers without protection. Only [`build`] and tests may use this.
pub(crate) fn routes(state: Arc<AppState>) -> Router {
    Router::new()
        .merge(features::workspaces::routes())
        .merge(features::dashboard::routes())
        .merge(features::mentions::routes())
        .merge(features::work_items::routes())
        .merge(features::sessions::routes())
        .merge(settings_routes())
        .merge(embeddings_routes())
        .merge(context_resources_routes())
        .merge(github_routes())
        .merge(crate::icm::routes())
        .fallback(http::assets::serve_static)
        .with_state(state)
}

fn settings_routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/pick-folder", post(settings::pick_folder_global))
        .route(
            "/api/settings",
            get(settings::get_settings).put(settings::put_settings),
        )
        .route(
            "/api/settings/agents/{id}/models",
            get(settings::get_agent_models),
        )
        .route(
            "/api/settings/gcloud/status",
            get(settings::get_gcloud_status),
        )
        .route(
            "/api/settings/gcloud/login",
            post(settings::post_gcloud_login),
        )
        .route(
            "/api/settings/sql-mcp/credentials",
            post(settings::create_sql_credential),
        )
        .route(
            "/api/settings/sql-mcp/credentials/{id}",
            put(settings::update_sql_credential).delete(settings::delete_sql_credential),
        )
        .route(
            "/api/settings/sql-mcp/credentials/{id}/test",
            post(settings::test_sql_credential),
        )
        .route(
            "/api/workspaces/{workspace}",
            delete(settings::delete_workspace),
        )
        .route(
            "/api/workspaces/{workspace}/settings",
            put(settings::put_workspace_settings),
        )
        .route(
            "/api/workspaces/{workspace}/pick-folder",
            post(settings::pick_folder),
        )
        .route(
            "/api/workspaces/{workspace}/open-folder",
            post(settings::open_workspace_folder),
        )
}

fn embeddings_routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/settings/embeddings",
            get(embeddings::get_embedding_settings).put(embeddings::put_embedding_settings),
        )
        .route(
            "/api/settings/embeddings/download",
            post(embeddings::post_download_embedding_model),
        )
        .route(
            "/api/settings/embeddings/remove",
            post(embeddings::post_remove_embedding_model),
        )
        .route(
            "/api/settings/embeddings/cloud-endpoints",
            post(embeddings::post_cloud_endpoint),
        )
        .route(
            "/api/settings/embeddings/cloud-endpoints/{id}/activate",
            post(embeddings::post_activate_cloud_endpoint),
        )
        .route(
            "/api/settings/embeddings/cloud-endpoints/{id}",
            delete(embeddings::delete_cloud_endpoint),
        )
        .route(
            "/api/settings/embeddings/test",
            post(embeddings::post_test_embedding),
        )
}

fn context_resources_routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/workspaces/{workspace}/directory",
            get(context_resources::get_directory),
        )
        .route(
            "/api/workspaces/{workspace}/directory/file",
            get(context_resources::get_directory_file),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources",
            get(context_resources::get_context_resources),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/upload",
            post(context_resources::post_upload_context_resource),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/link",
            post(context_resources::post_link_context_resource),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/prune-missing",
            post(context_resources::post_prune_missing),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/sync",
            post(context_resources::post_sync_context_resources),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/vector-log",
            get(context_resources::get_vector_log),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/open-folder",
            post(context_resources::post_open_resources_folder),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/search",
            post(context_resources::post_search_context_resources),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/{id}",
            delete(context_resources::delete_context_resource),
        )
}

fn github_routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/workspaces/{workspace}/folder-repository",
            post(github::folder_repository),
        )
        .route(
            "/api/workspaces/{workspace}/drafts/refresh",
            post(github::refresh),
        )
        .route(
            "/api/workspaces/{workspace}/work-items/{id}/github/refresh",
            post(github::refresh_issue),
        )
}
