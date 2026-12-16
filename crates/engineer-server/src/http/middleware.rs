//! HTTP middleware for the local Control Plane server.

use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};

pub(crate) fn is_local_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    let Some(rest) = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
    else {
        return false;
    };
    let host_port = rest.split('/').next().unwrap_or("");
    let host = if let Some(after_bracket) = host_port.strip_prefix('[') {
        after_bracket.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

pub(crate) async fn origin_guard(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if let Some(origin) = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
    {
        if !is_local_origin(origin) {
            return (
                StatusCode::FORBIDDEN,
                "Cross-origin requests to the local Control Plane are forbidden",
            )
                .into_response();
        }
    }
    next.run(req).await
}
