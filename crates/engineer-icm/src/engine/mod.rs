//! Pure runtime evaluation and state-transition engine for ICM workflows.

pub mod evaluator;

pub use evaluator::{evaluate_condition, EvalContext};
