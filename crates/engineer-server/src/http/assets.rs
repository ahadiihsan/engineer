//! Embedded Web UI static asset serving.

use axum::http::{header, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use rust_embed::Embed;

use super::error::ApiError;

#[derive(Embed)]
#[folder = "../../web/dist"]
struct WebAssets;

/// Whether a path is one of the page's own files. They are the same for everyone, unlike
/// the page itself, which is only shown to a signed-in browser.
pub(crate) fn is_public(path: &str) -> bool {
    let path = path.trim_start_matches('/');
    path != "index.html" && WebAssets::get(path).is_some()
}

pub(crate) async fn serve_static(uri: Uri) -> Response {
    if uri.path() == "/api" || uri.path().starts_with("/api/") {
        return ApiError::not_found("Unknown Engineer API endpoint").into_response();
    }
    let raw_path = uri.path().trim_start_matches('/');
    let path = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };
    match WebAssets::get(path) {
        Some(content) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            ([(header::CONTENT_TYPE, mime.as_ref())], content.data).into_response()
        }
        None => match WebAssets::get("index.html") {
            Some(content) => (
                [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                content.data,
            )
                .into_response(),
            None => (StatusCode::NOT_FOUND, "UI assets not found").into_response(),
        },
    }
}
