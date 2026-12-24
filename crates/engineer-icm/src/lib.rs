//! Pure ICM (Interpretable Context Methodology) domain models, engine, context
//! policy resolver, and filesystem persistence.
//!
//! This crate intentionally has no dependency on `engineer-core`,
//! `engineer-server`, or `engineer-mcp`.

pub mod context;
pub mod engine;
pub mod error;
pub mod model;
pub mod paths;
pub mod store;
pub mod task_scope;
pub mod templates;
pub mod validate;

pub use error::{IcmError, Result};
pub use paths::{sanitize_relative_path, validate_slug, verify_canonical_containment};
pub use store::{IcmStore, NewTask, OpenRun, RunFileLock, TaskChanges, Workplace};
pub use validate::{
    forward_ancestors, forward_descendants, has_errors, validate_workflow,
    validate_workflow_with_policies, IssueSeverity, ValidationIssue,
};
