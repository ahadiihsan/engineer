//! Typed HTTP error boundary for `engineer-server`.
//!
//! All server handlers return `Result<T, ApiError>`. Core errors map exhaustively
//! to HTTP status codes so adding a new `EngineerError` variant requires an explicit
//! transport decision.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use engineer_core::error::EngineerError;
use thiserror::Error;

/// Unified HTTP error type returned by `engineer-server` handlers.
#[derive(Debug, Error)]
pub(crate) enum ApiError {
    #[error("{0}")]
    BadRequest(String),

    #[error("{0}")]
    NotFound(String),

    #[error("{0}")]
    Conflict(String),

    #[error("{0}")]
    Forbidden(String),

    #[error("{0}")]
    BadGateway(String),

    #[error("{0}")]
    ServiceUnavailable(String),

    #[error("{0}")]
    Internal(String),

    #[error("{message}")]
    Custom { status: StatusCode, message: String },
}

impl ApiError {
    pub(crate) fn bad_request(msg: impl Into<String>) -> Self {
        Self::BadRequest(msg.into())
    }

    pub(crate) fn not_found(msg: impl Into<String>) -> Self {
        Self::NotFound(msg.into())
    }

    pub(crate) fn conflict(msg: impl Into<String>) -> Self {
        Self::Conflict(msg.into())
    }

    pub(crate) fn forbidden(msg: impl Into<String>) -> Self {
        Self::Forbidden(msg.into())
    }

    pub(crate) fn bad_gateway(msg: impl Into<String>) -> Self {
        Self::BadGateway(msg.into())
    }

    pub(crate) fn service_unavailable(msg: impl Into<String>) -> Self {
        Self::ServiceUnavailable(msg.into())
    }

    pub(crate) fn internal(msg: impl Into<String>) -> Self {
        Self::Internal(msg.into())
    }

    pub(crate) fn with_status(status: StatusCode, message: impl Into<String>) -> Self {
        Self::Custom {
            status,
            message: message.into(),
        }
    }

    pub(crate) fn status(&self) -> StatusCode {
        match self {
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::NotFound(_) => StatusCode::NOT_FOUND,
            Self::Conflict(_) => StatusCode::CONFLICT,
            Self::Forbidden(_) => StatusCode::FORBIDDEN,
            Self::BadGateway(_) => StatusCode::BAD_GATEWAY,
            Self::ServiceUnavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
            Self::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
            Self::Custom { status, .. } => *status,
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = self.status();
        let message = self.to_string();
        (status, Json(serde_json::json!({ "error": message }))).into_response()
    }
}

impl From<EngineerError> for ApiError {
    fn from(err: EngineerError) -> Self {
        let msg = err.to_string();
        match err {
            EngineerError::WorkspaceNotFound(_)
            | EngineerError::WorkItemNotFound(_)
            | EngineerError::TargetNotFound(_)
            | EngineerError::SessionNotFound(_) => Self::NotFound(msg),
            EngineerError::WorkItemAlreadyExists(_)
            | EngineerError::SessionNotDeletable(_)
            | EngineerError::NotVerified(_) => Self::Conflict(msg),
            EngineerError::NoActiveWorkspace
            | EngineerError::InvalidTransition(_)
            | EngineerError::MissingArtifact { .. }
            | EngineerError::Frontmatter { .. } => Self::BadRequest(msg),
            EngineerError::Io { .. }
            | EngineerError::Yaml(_)
            | EngineerError::CommandFailed { .. } => Self::Internal(msg),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn maps_core_errors_exhaustively() {
        assert_eq!(
            ApiError::from(EngineerError::WorkspaceNotFound("ws".into())).status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            ApiError::from(EngineerError::TargetNotFound("repo".into())).status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            ApiError::from(EngineerError::WorkItemAlreadyExists("FEAT-1".into())).status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            ApiError::from(EngineerError::SessionNotDeletable("s1".into())).status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            ApiError::from(EngineerError::NoActiveWorkspace).status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            ApiError::from(EngineerError::InvalidTransition("bad".into())).status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            ApiError::from(EngineerError::Io {
                path: PathBuf::from("/tmp/x"),
                source: std::io::Error::other("boom"),
            })
            .status(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
    }
}
