//! What a request must look like before the control plane answers it.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, HeaderMap, Method, Request, StatusCode};
use axum::Router;
use tempfile::TempDir;
use tower::ServiceExt as _;

use super::access::Access;

const HOST: &str = "127.0.0.1:4321";
const API: &str = "/api/workspaces";

struct Server {
    _tmp: TempDir,
    router: Router,
    cookie: String,
    link: String,
}

fn server() -> Server {
    let tmp = TempDir::new().unwrap();
    let config = tmp.path().join("config.yaml");
    let access = Arc::new(Access::load(&config, HOST.parse().unwrap()).unwrap());
    let cookie = access.set_cookie();
    Server {
        _tmp: tmp,
        cookie: cookie.split(';').next().unwrap().to_string(),
        link: access.link().replace("http://127.0.0.1:4321", ""),
        router: crate::http::router::build(crate::app_state(config), access),
    }
}

impl Server {
    async fn send(&self, method: Method, uri: &str, headers: &[(&str, &str)]) -> Answer {
        let mut request = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = self
            .router
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let (status, headers) = (response.status(), response.headers().clone());
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        Answer {
            status,
            headers,
            body: String::from_utf8_lossy(&body).into_owned(),
        }
    }

    /// A request from the signed-in page, with some headers replaced or added.
    async fn signed_in(&self, uri: &str, extra: &[(&str, &str)]) -> Answer {
        let mut headers = vec![("cookie", self.cookie.as_str())];
        if !extra.iter().any(|(name, _)| *name == "host") {
            headers.push(("host", HOST));
        }
        headers.extend_from_slice(extra);
        self.send(Method::GET, uri, &headers).await
    }
}

struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    body: String,
}

impl Answer {
    fn header(&self, name: header::HeaderName) -> &str {
        self.headers
            .get(name)
            .map_or("", |value| value.to_str().unwrap())
    }
}

#[tokio::test]
async fn only_local_host_names_are_answered() {
    let server = server();
    for host in [
        "127.0.0.1:4321",
        "localhost:4321",
        "LOCALHOST",
        "[::1]:4321",
    ] {
        let answer = server.signed_in(API, &[("host", host)]).await;
        assert_eq!(answer.status, StatusCode::OK, "{host}");
    }
    for host in [
        "evil.example:4321",
        "127.0.0.1.evil.example",
        "localhost.evil.example:4321",
        "localhost@evil.example",
        "[::1].evil.example",
        "",
    ] {
        for uri in [API, "/"] {
            let answer = server.signed_in(uri, &[("host", host)]).await;
            assert_eq!(answer.status, StatusCode::FORBIDDEN, "{host} {uri}");
        }
    }
    let nameless = server
        .send(Method::GET, API, &[("cookie", &server.cookie)])
        .await;
    assert_eq!(nameless.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn only_the_page_itself_may_call_the_api() {
    let server = server();
    for own in ["http://127.0.0.1:4321", "https://127.0.0.1:4321"] {
        let answer = server.signed_in(API, &[("origin", own)]).await;
        assert_eq!(answer.status, StatusCode::OK, "{own}");
    }
    for other in [
        "http://127.0.0.1:3000",
        "http://localhost:4321",
        "https://evil.example",
        "null",
    ] {
        let answer = server.signed_in(API, &[("origin", other)]).await;
        assert_eq!(answer.status, StatusCode::FORBIDDEN, "{other}");
    }
    // Images and links send no origin, but browsers still say where they come from.
    for (site, status) in [
        ("same-origin", StatusCode::OK),
        ("none", StatusCode::OK),
        ("same-site", StatusCode::FORBIDDEN),
        ("cross-site", StatusCode::FORBIDDEN),
    ] {
        let answer = server.signed_in(API, &[("sec-fetch-site", site)]).await;
        assert_eq!(answer.status, status, "{site}");
    }
    let linked = server
        .signed_in("/", &[("sec-fetch-site", "cross-site")])
        .await;
    assert_eq!(
        linked.status,
        StatusCode::OK,
        "links to ecplane keep working"
    );
}

#[tokio::test]
async fn the_api_needs_the_access_key() {
    let server = server();
    for path in [
        API,
        "/api/terminal",
        "/api/pty",
        "/api/chat",
        "/api/events",
        "/api/icm/workflows",
    ] {
        let answer = server.send(Method::GET, path, &[("host", HOST)]).await;
        assert_eq!(answer.status, StatusCode::UNAUTHORIZED, "{path}");
        assert!(
            answer.body.contains("engineer ui"),
            "{path}: {}",
            answer.body
        );
    }
    let post = server
        .send(Method::POST, "/api/pick-folder", &[("host", HOST)])
        .await;
    assert_eq!(post.status, StatusCode::UNAUTHORIZED);

    let mut wrong = server.cookie.clone();
    wrong.pop();
    for cookie in ["", "other=1", wrong.as_str(), &format!("{wrong}!")] {
        let answer = server
            .send(Method::GET, API, &[("host", HOST), ("cookie", cookie)])
            .await;
        assert_eq!(answer.status, StatusCode::UNAUTHORIZED, "{cookie}");
    }
    let among_others = format!("theme=dark; {}; other=1", server.cookie);
    let answer = server
        .send(
            Method::GET,
            API,
            &[("host", HOST), ("cookie", &among_others)],
        )
        .await;
    assert_eq!(answer.status, StatusCode::OK);
}

/// Cookies are shared between ports, so other local servers' cookies arrive here too.
#[tokio::test]
async fn unreadable_cookies_of_other_servers_do_not_sign_the_page_out() {
    let server = server();
    let mut cookies = b"other=\xff\xfe; ".to_vec();
    cookies.extend_from_slice(server.cookie.as_bytes());
    let request = Request::builder()
        .uri(API)
        .header("host", HOST)
        .header("cookie", cookies)
        .body(Body::empty())
        .unwrap();
    let response = server.router.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn the_link_signs_the_browser_in_once() {
    let server = server();
    let page = server.send(Method::GET, "/", &[("host", HOST)]).await;
    assert_eq!(page.status, StatusCode::UNAUTHORIZED);
    assert!(page.body.contains("engineer ui --print-link"));

    let wrong = server
        .send(Method::GET, "/?token=guess", &[("host", HOST)])
        .await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    assert!(wrong.headers.get(header::SET_COOKIE).is_none());

    let answer = server
        .send(Method::GET, &server.link, &[("host", HOST)])
        .await;
    assert_eq!(answer.status, StatusCode::SEE_OTHER);
    assert_eq!(answer.header(header::LOCATION), "/");
    assert_eq!(answer.header(header::CACHE_CONTROL), "no-store");
    let cookie = answer.header(header::SET_COOKIE).to_string();
    assert!(cookie.contains("; HttpOnly"), "{cookie}");
    assert!(cookie.contains("; SameSite=Lax"), "{cookie}");

    let cookie = cookie.split(';').next().unwrap();
    let page = server
        .send(Method::GET, "/", &[("host", HOST), ("cookie", cookie)])
        .await;
    assert_eq!(page.status, StatusCode::OK);
}

#[tokio::test]
async fn every_answer_limits_what_a_page_may_load() {
    let server = server();
    let page = server.signed_in("/", &[]).await;
    let policy = page.header(header::CONTENT_SECURITY_POLICY).to_string();
    for rule in [
        "default-src 'self'",
        "script-src 'self';",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    ] {
        assert!(policy.contains(rule), "{rule} in {policy}");
    }
    // GitHub's image proxy fetches from any site, so allowing it would allow every site.
    assert!(!policy.contains("*.githubusercontent.com") && !policy.contains("camo."));
    let api = server.signed_in(API, &[]).await;
    assert!(api
        .header(header::CONTENT_SECURITY_POLICY)
        .starts_with("default-src 'none'"));

    let refused = server
        .send(Method::GET, "/", &[("host", "evil.example")])
        .await;
    for answer in [page, api, refused] {
        assert_eq!(answer.header(header::X_FRAME_OPTIONS), "DENY");
        assert_eq!(answer.header(header::X_CONTENT_TYPE_OPTIONS), "nosniff");
        assert_eq!(answer.header(header::REFERRER_POLICY), "no-referrer");
    }
}
