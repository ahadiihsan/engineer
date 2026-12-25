//! Core domain rules, persistence, and workflow services for the Engineer Control Plane.
//!
//! Architecture layers:
//! - [`domain`]: pure types, path validation, and state-transition rules (zero I/O).
//! - [`store`]: workspace config, files, SQLite RAG index, sessions, and AES-256-GCM secret storage.
//! - [`services`]: workflow orchestration (`execution`, `manifest`, `playbook`, `rag`, `rewind`, `verify`).
//!
//! Legacy top-level modules remain re-exported for backwards compatibility across workspace crates.

pub mod check_command;
pub mod citations;
pub mod config;
pub mod domain;
pub mod embedding_secrets;
pub mod embeddings;
pub mod error;
pub mod execution;
pub mod frontmatter;
pub mod manifest;
pub mod playbook;
pub mod rag;
pub mod rag_store;
pub mod rewind;
pub mod services;
pub mod sessions;
pub mod sql_mcp;
pub mod state;
pub mod store;
pub mod verification;
pub mod verify;
pub mod work_location;
