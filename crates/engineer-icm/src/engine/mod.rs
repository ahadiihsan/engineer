//! Pure runtime evaluation and state-transition engine for ICM workflows.

pub mod evaluator;
pub mod runtime;

pub use evaluator::{evaluate_condition, EvalContext};
pub use runtime::{
    approve_node, approve_node_with_trunks, cancel_node, complete_node, compute_candidate_digest,
    fail_node, recompute_run_status, reopen_completed_node, request_human_input, request_revision,
    resolve_reconciliation, retry_node, start_node, start_run, submit_human_input,
    update_internal_task, CompleteNodeInput,
};
