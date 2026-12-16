//! HTTP transport infrastructure: errors, middleware, static assets, and concurrency helpers.

pub(crate) mod assets;
pub(crate) mod error;
pub(crate) mod middleware;
pub(crate) mod sync;

pub(crate) use error::ApiError;
pub(crate) use sync::lock_unpoisoned;
