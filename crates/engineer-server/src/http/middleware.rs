//! Decides which requests the control plane answers, and what its pages may load.

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{Html, IntoResponse, Response};

use super::access::Access;
use super::{assets, ApiError};

/// Only ecplane's own scripts run. Images come from ecplane or GitHub, because loading
/// one from anywhere else lets the text of an agent message send data to that site.
/// GitHub's `camo` host is left out because it fetches images from any site.
/// Mermaid and the terminal add inline styles, and the fonts come from Google.
const PAGE_POLICY: &str = "default-src 'self'; \
    script-src 'self'; \
    style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; \
    font-src 'self' data: https://fonts.gstatic.com; \
    img-src 'self' data: blob: https://github.com/user-attachments/ \
    https://avatars.githubusercontent.com \
    https://user-images.githubusercontent.com \
    https://private-user-images.githubusercontent.com \
    https://github-production-user-asset-6210df.s3.amazonaws.com; \
    object-src 'none'; \
    base-uri 'none'; \
    form-action 'none'; \
    frame-ancestors 'none'";

const API_POLICY: &str =
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

pub(crate) async fn protect(
    State(access): State<Arc<Access>>,
    request: Request,
    next: Next,
) -> Response {
    let is_api = is_api_path(request.uri().path());
    let response = match refusal(&access, &request, is_api) {
        Some(response) => response,
        None => next.run(request).await,
    };
    with_security_headers(response, is_api)
}

fn is_api_path(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/")
}

/// The answer to a request that must not reach the handlers, if this is one.
fn refusal(access: &Access, request: &Request, is_api: bool) -> Option<Response> {
    let headers = request.headers();
    let Some(host) = local_host(headers) else {
        return Some(
            ApiError::forbidden("ecplane only answers on 127.0.0.1 and localhost").into_response(),
        );
    };
    if !is_own_origin(headers, host) || (is_api && is_sent_by_another_site(headers)) {
        return Some(
            ApiError::forbidden("ecplane only answers requests from its own page").into_response(),
        );
    }
    if access.is_sign_in(request.uri()) {
        return Some(
            (
                StatusCode::SEE_OTHER,
                [
                    (header::LOCATION, "/".to_string()),
                    (header::SET_COOKIE, access.set_cookie()),
                    (header::CACHE_CONTROL, "no-store".to_string()),
                ],
            )
                .into_response(),
        );
    }
    if access.is_signed_in(headers) || assets::is_public(request.uri().path()) {
        return None;
    }
    Some(sign_in_needed(access, is_api))
}

/// The `Host` header, if it names this machine. A website can point its own name at
/// 127.0.0.1 (DNS rebinding), but the browser still sends that name.
fn local_host(headers: &HeaderMap) -> Option<&str> {
    let host = headers.get(header::HOST)?.to_str().ok()?;
    let name = match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|byte| byte.is_ascii_digit()) => name,
        _ => host,
    };
    ["127.0.0.1", "localhost", "[::1]"]
        .iter()
        .any(|local| name.eq_ignore_ascii_case(local))
        .then_some(host)
}

/// Another program's page on this machine has a different port, so it is refused too.
fn is_own_origin(headers: &HeaderMap, host: &str) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    origin
        .to_str()
        .ok()
        .and_then(|origin| {
            origin
                .strip_prefix("http://")
                .or_else(|| origin.strip_prefix("https://"))
        })
        .is_some_and(|origin| origin.eq_ignore_ascii_case(host))
}

/// Images and links carry no `Origin`, but browsers say where they come from.
fn is_sent_by_another_site(headers: &HeaderMap) -> bool {
    headers
        .get("sec-fetch-site")
        .is_some_and(|site| site != "same-origin" && site != "none")
}

fn sign_in_needed(access: &Access, is_api: bool) -> Response {
    let command = access.link_command();
    if is_api {
        return ApiError::with_status(
            StatusCode::UNAUTHORIZED,
            format!("Not signed in. Open the link that `engineer ui` printed, or run `{command}` to see it again."),
        )
        .into_response();
    }
    let page = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>ecplane</title>\
         <h1>Open ecplane from its link</h1>\
         <p>This browser is not signed in. Open the link that <code>engineer ui</code> printed \
         in your terminal. You only need to do this once per browser.</p>\
         <p>To see the link again, run <code>{command}</code>.</p></html>"
    );
    (StatusCode::UNAUTHORIZED, Html(page)).into_response()
}

fn with_security_headers(mut response: Response, is_api: bool) -> Response {
    let policy = if is_api { API_POLICY } else { PAGE_POLICY };
    let headers: [(HeaderName, &'static str); 6] = [
        // Attachments bring a stricter policy of their own.
        (header::CONTENT_SECURITY_POLICY, policy),
        (header::X_FRAME_OPTIONS, "DENY"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (
            HeaderName::from_static("cross-origin-resource-policy"),
            "same-origin",
        ),
        (
            HeaderName::from_static("cross-origin-opener-policy"),
            "same-origin",
        ),
    ];
    for (name, value) in headers {
        response
            .headers_mut()
            .entry(name)
            .or_insert(HeaderValue::from_static(value));
    }
    response
}
