//! Keeps the agents of ICM runs in step with their runs.
//!
//! A run is a set of files that other processes change too: an agent that sends work back does so
//! through the MCP server, which knows nothing about the agents running here. So instead of
//! relying on every command to say which agents it affects, ecplane remembers the agents it
//! started, compares them with the run on disk, and stops the ones whose work was called off.
//! While a run has agents or tasks waiting to start, one background task looks after it.

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{TimeDelta, Utc};
use engineer_icm::error::IcmError;
use engineer_icm::model::{ManagedTask, ManagedTaskStatus, WorkflowRun, MCP_ACTOR_ID};
use tokio::sync::Notify;

use crate::chat::ChatHub;
use crate::http::lock_unpoisoned;
use crate::icm::chat_sessions::AgentChoice;
use crate::icm::runner::launch_due_tasks;
use crate::icm::settle::settle;
use crate::icm::IcmService;
use crate::{load_ws, AppState};

/// How long a change made by another process can go unnoticed.
const CHECK_INTERVAL: Duration = Duration::from_secs(1);
/// How long an agent may go on after it sent its own step back.
const LAST_WORDS: TimeDelta = TimeDelta::minutes(5);

/// Names one run of one workspace.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct RunKey {
    pub(crate) workspace: String,
    pub(crate) work_item_id: String,
    pub(crate) run_id: String,
}

impl RunKey {
    pub(crate) fn new(workspace: &str, work_item_id: &str, run_id: &str) -> Self {
        Self {
            workspace: workspace.to_owned(),
            work_item_id: work_item_id.to_owned(),
            run_id: run_id.to_owned(),
        }
    }

    /// The key of one of the run's chats in the [`ChatHub`].
    pub(super) fn chat_key(&self, session_id: &str) -> String {
        ChatHub::key(&self.workspace, &self.work_item_id, session_id)
    }
}

/// An agent that ecplane started for a run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Agent {
    pub(super) node_id: String,
    pub(super) attempt: u32,
    /// The managed task it works on. Without one it works on the step itself.
    pub(super) task_id: Option<String>,
    pub(super) session_id: String,
    pub(super) item_dir: PathBuf,
}

/// A step whose tasks are started as soon as they can be.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Schedule {
    pub(super) attempt: u32,
    /// What the person who started it asked for.
    pub(super) agent: AgentChoice,
}

#[derive(Debug, Default)]
struct Supervision {
    agents: BTreeMap<u64, Agent>,
    schedules: BTreeMap<String, Schedule>,
    /// The records on disk may not say yet what happened to an agent.
    is_unsettled: bool,
    is_saving_failing: bool,
    wake: Arc<Notify>,
}

/// The agents and schedules of every run that has any.
#[derive(Debug, Default)]
pub(crate) struct Supervisor {
    runs: Mutex<HashMap<RunKey, Supervision>>,
    next_agent: AtomicU64,
}

impl Supervisor {
    /// Reads or changes what is known about a run, if it is being looked after.
    fn with<T: Default>(&self, key: &RunKey, use_it: impl FnOnce(&mut Supervision) -> T) -> T {
        let mut runs = lock_unpoisoned(&self.runs);
        runs.get_mut(key).map(use_it).unwrap_or_default()
    }

    pub(super) fn agents(&self, key: &RunKey) -> Vec<Agent> {
        self.with(key, |run| run.agents.values().cloned().collect())
    }

    pub(super) fn schedules(&self, key: &RunKey) -> BTreeMap<String, Schedule> {
        self.with(key, |run| run.schedules.clone())
    }

    /// Stops starting tasks for a step, or for every step.
    pub(super) fn unschedule(&self, key: &RunKey, node_id: Option<&str>) {
        self.with(key, |run| {
            run.schedules
                .retain(|scheduled, _| node_id.is_some_and(|id| id != scheduled));
        });
    }

    pub(super) fn mark_settled(&self, key: &RunKey) {
        self.with(key, |run| {
            run.is_unsettled = false;
            run.is_saving_failing = false;
        });
    }

    fn is_unsettled(&self, key: &RunKey) -> bool {
        self.with(key, |run| run.is_unsettled)
    }

    /// Forgets the run when there is nothing left to look after. Otherwise returns what wakes the
    /// task that does.
    fn still_needed(&self, key: &RunKey) -> Option<Arc<Notify>> {
        let mut runs = lock_unpoisoned(&self.runs);
        let run = runs.get(key)?;
        if run.agents.is_empty() && run.schedules.is_empty() && !run.is_unsettled {
            runs.remove(key);
            return None;
        }
        Some(Arc::clone(&run.wake))
    }

    #[cfg(test)]
    pub(super) fn is_watching(&self, key: &RunKey) -> bool {
        lock_unpoisoned(&self.runs).contains_key(key)
    }
}

/// Keeps an agent on the books. Whoever follows its session drops it when the session is over.
pub(super) struct AgentGuard {
    icm: Arc<IcmService>,
    key: RunKey,
    id: u64,
}

impl Drop for AgentGuard {
    fn drop(&mut self) {
        self.icm.supervisor.with(&self.key, |run| {
            // Whoever stops an agent takes it off the books and sees to its record. If it left by
            // itself, its record is checked, because saving the end of its work may have failed.
            let left = run.agents.remove(&self.id);
            run.is_unsettled |= left.is_some_and(|agent| agent.task_id.is_some());
            run.wake.notify_one();
        });
    }
}

/// Changes what is known about a run and makes sure that somebody looks after it.
fn update<T>(state: &Arc<AppState>, key: &RunKey, change: impl FnOnce(&mut Supervision) -> T) -> T {
    let mut runs = lock_unpoisoned(&state.icm.supervisor.runs);
    let (run, is_new) = match runs.entry(key.clone()) {
        Entry::Occupied(known) => (known.into_mut(), false),
        Entry::Vacant(unknown) => (unknown.insert(Supervision::default()), true),
    };
    let result = change(run);
    run.wake.notify_one();
    if is_new {
        tokio::spawn(look_after(Arc::clone(state), key.clone()));
    }
    result
}

/// Puts an agent on the books for as long as the guard lives.
pub(super) fn register_agent(state: &Arc<AppState>, key: &RunKey, agent: Agent) -> AgentGuard {
    let id = state
        .icm
        .supervisor
        .next_agent
        .fetch_add(1, Ordering::Relaxed);
    update(state, key, |run| run.agents.insert(id, agent));
    AgentGuard {
        icm: Arc::clone(&state.icm),
        key: key.clone(),
        id,
    }
}

/// Starts the tasks of a step one after another, as far as its rules allow.
pub(super) fn schedule(state: &Arc<AppState>, key: &RunKey, node_id: &str, schedule: Schedule) {
    update(state, key, |run| {
        run.schedules.insert(node_id.to_owned(), schedule);
    });
}

/// Has the records compared with the agents again, because one of them may be out of date.
pub(super) fn mark_unsettled(state: &Arc<AppState>, key: &RunKey) {
    update(state, key, |run| run.is_unsettled = true);
}

/// Has the records saved later, because that failed just now. Returns whether this is news.
pub(super) fn mark_unsaved(state: &Arc<AppState>, key: &RunKey) -> bool {
    // Waking the task that does it would make it try again without a pause.
    if !state.icm.supervisor.is_unsettled(key) {
        mark_unsettled(state, key);
    }
    let supervisor = &state.icm.supervisor;
    !supervisor.with(key, |run| {
        std::mem::replace(&mut run.is_saving_failing, true)
    })
}

/// Stops `agents` and takes them off the books at once, without waiting for their processes.
pub(super) fn stop_agents(state: &AppState, key: &RunKey, agents: &[Agent]) {
    state.icm.supervisor.with(key, |run| {
        run.agents.retain(|_, agent| !agents.contains(agent));
    });
    for agent in agents {
        let chat_key = key.chat_key(&agent.session_id);
        state
            .chat_hub
            .kill(&chat_key, &agent.item_dir, &agent.session_id);
    }
}

/// The agents whose work no longer counts. `find_task` gives a task if it can be read.
pub(super) async fn agents_called_off(
    state: &AppState,
    key: &RunKey,
    run: &WorkflowRun,
    find_task: impl Fn(&str) -> Option<ManagedTask>,
) -> Vec<Agent> {
    let mut called_off = Vec::new();
    for agent in state.icm.supervisor.agents(key) {
        let is_task_called_off = agent.task_id.as_deref().is_some_and(|id| {
            find_task(id).is_some_and(|task| {
                matches!(
                    task.meta.status,
                    ManagedTaskStatus::ReconciliationRequired | ManagedTaskStatus::Cancelled
                )
            })
        });
        let is_called_off = is_task_called_off || run.is_called_off(&agent.node_id, agent.attempt);
        if is_called_off && !is_reporting_back(state, key, run, &agent).await {
            called_off.push(agent);
        }
    }
    called_off
}

/// An agent that sends its own step back calls itself off. It may finish what it is saying, unless
/// it works on a task: then its worktree is set aside at once.
async fn is_reporting_back(
    state: &AppState,
    key: &RunKey,
    run: &WorkflowRun,
    agent: &Agent,
) -> bool {
    let sent_it_back = agent.task_id.is_none()
        && run.revisions.last().is_some_and(|revision| {
            revision.actor_id == MCP_ACTOR_ID
                && revision.from_node_id == agent.node_id
                && revision.from_attempt == agent.attempt
                && Utc::now() - revision.requested_at < LAST_WORDS
        });
    match state.chat_hub.get(&key.chat_key(&agent.session_id)) {
        Some(chat) if sent_it_back => chat.active_turn().await,
        _ => false,
    }
}

async fn look_after(state: Arc<AppState>, key: RunKey) {
    while let Some(wake) = state.icm.supervisor.still_needed(&key) {
        check(&state, &key).await;
        tokio::select! {
            () = wake.notified() => {}
            () = tokio::time::sleep(CHECK_INTERVAL) => {}
        }
    }
}

/// Compares the run with its agents once, and starts the tasks that are due.
async fn check(state: &Arc<AppState>, key: &RunKey) {
    let supervisor = &state.icm.supervisor;
    let give_up = |why: &dyn std::fmt::Display| {
        eprintln!(
            "icm: agents of run '{}' are no longer started: {why}",
            key.run_id
        );
        supervisor.unschedule(key, None);
        supervisor.mark_settled(key);
    };
    let is_due = || supervisor.is_unsettled(key) || !supervisor.schedules(key).is_empty();
    let ws = match load_ws(state, &key.workspace) {
        Ok(ws) => ws,
        Err(err) if is_due() => return give_up(&err),
        Err(_) => return,
    };
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let (work_item_id, run_id) = (key.work_item_id.as_str(), key.run_id.as_str());

    // Reading needs no lock, because files are replaced as a whole. So agents are stopped even
    // while somebody holds the run, or when one of its other files is damaged.
    if let Ok(run) = store.load_run(work_item_id, run_id) {
        let find_task = |id: &str| store.load_managed_task(work_item_id, run_id, id).ok();
        let called_off = agents_called_off(state, key, &run, find_task).await;
        if !called_off.is_empty() {
            mark_unsettled(state, key);
            stop_agents(state, key, &called_off);
        }
    }
    if !is_due() {
        return;
    }

    let lock = state.icm.run_lock(key).await;
    let _in_process = lock.lock().await;
    let mut open = match store.open_run(work_item_id, run_id, 0) {
        Ok(open) => open,
        // Somebody else is changing the run, or the disk did not answer: try again.
        Err(IcmError::LockBusy(_) | IcmError::Io { .. }) => return,
        Err(err) => return give_up(&err),
    };
    if supervisor.is_unsettled(key) {
        settle(state, key, &mut open, Utc::now()).await;
    }
    let mut is_done_with_some = false;
    for (node_id, schedule) in supervisor.schedules(key) {
        if !launch_due_tasks(state, key, &ws, &store, &mut open, &node_id, &schedule) {
            supervisor.unschedule(key, Some(&node_id));
            is_done_with_some = true;
        }
    }
    if is_done_with_some {
        settle(state, key, &mut open, Utc::now()).await;
    }
}
