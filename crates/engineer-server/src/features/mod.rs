//! Vertical feature slices for `engineer-server`.
//!
//! Each module owns its HTTP/WebSocket routes, request/response DTOs, and
//! orchestration logic, exposing a `routes()` sub-router merged by `http::router`.

pub(crate) mod dashboard;
pub(crate) mod mentions;
#[cfg(test)]
mod old_terminal_sessions_tests;
pub(crate) mod sessions;
pub(crate) mod work_items;
pub(crate) mod workspaces;
