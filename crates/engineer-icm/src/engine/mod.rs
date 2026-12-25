//! The rules of a workflow run, without any reading or writing of files.
//!
//! [`apply`] is the only way to change a run. It takes a run and a command and returns the changed
//! run together with what the caller has to do about it. Whatever it accepts leaves an unfinished
//! run with at least one of its [`next_actions`].

mod apply;
mod attempt;
pub mod command;
mod digest;
pub mod evaluator;
mod finish;
mod join;
mod merged_work;
mod next_actions;
mod propagate;
mod redo;
mod status;
mod work;

pub use apply::apply;
pub use command::{Applied, NodeAction, RunCommand, RunEffect, RunFacts, TaskDecision, Waiver};
pub use digest::compute_candidate_digest;
pub use evaluator::{evaluate_condition, EvalContext};
pub use finish::CompleteNodeInput;
pub use next_actions::{next_actions, NextAction, NextActionKind};
pub use redo::was_asked_again;
pub use work::start_run;
