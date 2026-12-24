//! HTTP transport infrastructure: router, errors, middleware, static assets, and concurrency helpers.

pub(crate) mod access;
pub(crate) mod assets;
pub(crate) mod error;
pub(crate) mod middleware;
#[cfg(test)]
mod protection_tests;
pub(crate) mod router;
pub(crate) mod sync;
pub(crate) mod workspace;

pub(crate) use error::ApiError;
pub(crate) use sync::lock_unpoisoned;
pub(crate) use workspace::load_ws;
