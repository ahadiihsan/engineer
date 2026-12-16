//! Persistence layer: workspace files, SQLite RAG store, sessions, and secret encryption.

pub mod crypto;
pub mod workspace;

pub use crate::config;
pub use crate::rag_store;
pub use crate::sessions;
pub use workspace::WorkspaceContext;
