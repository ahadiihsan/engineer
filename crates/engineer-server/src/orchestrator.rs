use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use engineer_core::config::{GlobalConfig, TargetRepo, WorkspaceConfig};
use engineer_core::execution::{
    is_dependency_satisfied, load_execution_state, save_execution_state, DiffStats, ExecState,
    SchedulableTicket, TicketExecutionState, WorkItemExecutionState,
};
use engineer_core::sessions::{
    create_session_with_mode, get_session_record, reopen_session, SessionMode,
};
use engineer_core::state::{
    load_work_item, scan_work_items, transition_ticket, Stage, TaskAgentMode, TicketMeta,
    TicketStatus, WorkItem,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, Mutex};

use crate::chat::{self, ChatApprovalLevel, ChatHub, ChatLaunchConfig};
use crate::git_worktree::{
    compute_task_diff, create_task_worktree, ensure_work_trunk, merge_task_to_trunk,
    remove_task_worktree, MergeOutcome,
};
use crate::http::lock_unpoisoned;

pub(crate) fn task_commit_instruction(branch: &str) -> String {
    format!("When finished, review the worktree and commit the changes for this ticket to branch `{branch}`. Include relevant changes from earlier turns and leave unrelated files alone.")
}

const STILL_STARTING: &str = "The agent is still starting. Try again in a moment.";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionEvent {
    pub workspace: String,
    pub item_id: String,
}

pub struct Orchestrator {
    global_config_path: PathBuf,
    chat_hub: Arc<ChatHub>,
    events_tx: broadcast::Sender<ExecutionEvent>,
    issue_cache: Arc<crate::github::IssueCache>,
    lock: Arc<Mutex<()>>,
    /// Held from looking up a ticket's chat until a new one is registered, so two
    /// requests cannot both find none and start two agents in one worktree.
    launches: Mutex<()>,
    /// Tickets whose agent is being started and may not have a chat yet.
    starting: Arc<std::sync::Mutex<HashSet<String>>>,
    /// Held while reading, changing and saving a README or ticket. Shared with the
    /// HTTP handlers, so neither side saves over an edit made by the other.
    mutations: Arc<std::sync::Mutex<()>>,
}

/// Marks a ticket's agent as being started until dropped.
struct StartingTicket {
    starting: Arc<std::sync::Mutex<HashSet<String>>>,
    key: String,
}

impl Drop for StartingTicket {
    fn drop(&mut self) {
        lock_unpoisoned(&self.starting).remove(&self.key);
    }
}

impl Orchestrator {
    pub fn new(global_config_path: PathBuf, chat_hub: Arc<ChatHub>) -> Self {
        let (events_tx, _) = broadcast::channel(128);
        Self {
            global_config_path,
            chat_hub,
            events_tx,
            issue_cache: Arc::new(crate::github::IssueCache::default()),
            lock: Arc::new(Mutex::new(())),
            launches: Mutex::new(()),
            starting: Arc::default(),
            mutations: Arc::default(),
        }
    }

    pub(crate) fn mutations(&self) -> Arc<std::sync::Mutex<()>> {
        Arc::clone(&self.mutations)
    }

    fn mark_starting(&self, workspace: &str, item_id: &str, ticket_id: &str) -> StartingTicket {
        let key = ChatHub::key(workspace, item_id, ticket_id);
        lock_unpoisoned(&self.starting).insert(key.clone());
        StartingTicket {
            starting: Arc::clone(&self.starting),
            key,
        }
    }

    fn is_starting(&self, workspace: &str, item_id: &str, ticket_id: &str) -> bool {
        lock_unpoisoned(&self.starting).contains(&ChatHub::key(workspace, item_id, ticket_id))
    }

    /// Whether a ticket's agent is there. The saved state alone cannot tell: it still
    /// says `Running` when the end of a turn could not be recorded.
    fn has_agent(
        &self,
        workspace: &str,
        item_id: &str,
        ticket_id: &str,
        ticket: &TicketExecutionState,
    ) -> bool {
        self.is_starting(workspace, item_id, ticket_id)
            || ticket.session_id.as_deref().is_some_and(|sid| {
                self.chat_hub
                    .is_alive(&ChatHub::key(workspace, item_id, sid))
            })
    }

    /// Changes a ticket's status, starting from what is on disk now.
    fn move_ticket(
        &self,
        ws: &WorkspaceConfig,
        item_id: &str,
        file: &str,
        status: TicketStatus,
    ) -> Result<(), String> {
        let _guard = lock_unpoisoned(&self.mutations);
        let mut item = load_work_item(ws, item_id).map_err(|e| e.to_string())?;
        transition_ticket(&mut item, file, status).map_err(|e| e.to_string())
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ExecutionEvent> {
        self.events_tx.subscribe()
    }

    fn emit(&self, workspace: &str, item_id: &str) {
        let _ = self.events_tx.send(ExecutionEvent {
            workspace: workspace.to_string(),
            item_id: item_id.to_string(),
        });
    }

    fn load_ws(&self, workspace: &str) -> Result<(GlobalConfig, WorkspaceConfig), String> {
        let global = GlobalConfig::load(&self.global_config_path).map_err(|e| e.to_string())?;
        let dir = global
            .workspaces
            .get(workspace)
            .ok_or_else(|| format!("Workspace `{workspace}` not found"))?;
        let ws = WorkspaceConfig::load_from_dir(dir).map_err(|e| e.to_string())?;
        Ok((global, ws))
    }

    fn resolve_target<'a>(
        ws: &'a WorkspaceConfig,
        repo_name: &str,
    ) -> Result<&'a TargetRepo, String> {
        if repo_name.trim().is_empty() {
            return ws
                .targets
                .first()
                .ok_or_else(|| "No target repo configured in workspace".to_string());
        }
        ws.targets
            .iter()
            .find(|t| t.name == repo_name)
            .ok_or_else(|| format!("Target repo `{repo_name}` is not registered in this workspace"))
    }

    pub fn trunk_branch(item_id: &str) -> String {
        engineer_core::execution::work_branch(item_id)
    }

    pub fn task_branch(item_id: &str, ticket_id: &str) -> String {
        format!("tasks/{item_id}/{ticket_id}")
    }

    pub fn worktree_path(ws: &WorkspaceConfig, item_id: &str, ticket_id: &str) -> PathBuf {
        ws.artifacts_dir
            .join(".worktrees")
            .join(item_id)
            .join(ticket_id)
    }

    fn find_ticket(
        item: &WorkItem,
        ticket_id_or_file: &str,
    ) -> Result<(String, engineer_core::frontmatter::Document<TicketMeta>), String> {
        let tickets = item.load_tickets().map_err(|e| e.to_string())?;
        tickets
            .into_iter()
            .find(|(file, doc)| doc.meta.id == ticket_id_or_file || file == ticket_id_or_file)
            .ok_or_else(|| format!("Ticket `{ticket_id_or_file}` not found"))
    }

    fn running_count_in_workspace(ws: &WorkspaceConfig) -> usize {
        let Ok(scan) = scan_work_items(ws) else {
            return 0;
        };
        scan.dirs()
            .filter_map(|dir| load_execution_state(dir).ok())
            .flat_map(|st| st.tickets.into_values())
            .filter(|t| t.exec_state == ExecState::Running)
            .count()
    }

    pub async fn recover_on_startup(&self) {
        let _guard = self.lock.lock().await;
        let Ok(global) = GlobalConfig::load(&self.global_config_path) else {
            return;
        };
        for dir in global.workspaces.values() {
            let Ok(ws) = WorkspaceConfig::load_from_dir(dir) else {
                continue;
            };
            let Ok(scan) = scan_work_items(&ws) else {
                continue;
            };
            for item_dir in scan.dirs() {
                let Ok(mut st) = load_execution_state(item_dir) else {
                    continue;
                };
                let mut changed = false;
                for ticket_st in st.tickets.values_mut() {
                    if ticket_st.exec_state == ExecState::Running {
                        ticket_st.exec_state = ExecState::Interrupted;
                        changed = true;
                    }
                }
                if st.sequence_active {
                    st.sequence_active = false;
                    changed = true;
                }
                if changed {
                    let _ = save_execution_state(item_dir, &st);
                }
            }
        }
    }

    pub async fn start_sequence(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
    ) -> Result<WorkItemExecutionState, String> {
        {
            let _guard = self.lock.lock().await;
            let (_global, ws) = self.load_ws(workspace)?;
            let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
            let tickets = item.load_tickets().map_err(|e| e.to_string())?;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            st.sequence_active = true;

            for (_file, doc) in &tickets {
                if doc.meta.auto_work
                    && matches!(
                        doc.meta.status,
                        TicketStatus::Ready | TicketStatus::InProgress
                    )
                {
                    let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
                    if doc.meta.status == TicketStatus::Ready
                        && matches!(entry.exec_state, ExecState::Idle | ExecState::Failed)
                    {
                        entry.exec_state = ExecState::Queued;
                        entry.last_error = None;
                    }
                }
            }
            save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
            self.emit(workspace, item_id);
        }

        let interrupted_ids: Vec<String> = {
            let _guard = self.lock.lock().await;
            let (_global, ws) = self.load_ws(workspace)?;
            let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
            let tickets = item.load_tickets().map_err(|e| e.to_string())?;
            let st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            let running = Self::running_count_in_workspace(&ws);
            let slots = ws.dev_execution.max_parallel_tasks.saturating_sub(running);
            tickets
                .into_iter()
                .filter(|(_, d)| d.meta.auto_work && d.meta.status == TicketStatus::InProgress)
                .filter(|(_, d)| {
                    st.tickets.get(&d.meta.id).is_some_and(|t| {
                        matches!(t.exec_state, ExecState::Interrupted | ExecState::Failed)
                    })
                })
                .take(slots)
                .map(|(_, d)| d.meta.id)
                .collect()
        };
        for tid in interrupted_ids {
            if let Err(err) = self.resume_interrupted(workspace, item_id, &tid).await {
                // The other tickets still resume; this one says why it did not.
                self.mark_failed(workspace, item_id, &tid, &err).await?;
            }
        }

        self.tick_scheduler(workspace, item_id).await
    }

    pub async fn pause_sequence(
        &self,
        workspace: &str,
        item_id: &str,
    ) -> Result<WorkItemExecutionState, String> {
        let _guard = self.lock.lock().await;
        let (_global, ws) = self.load_ws(workspace)?;
        let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
        let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
        st.sequence_active = false;
        save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
        self.emit(workspace, item_id);
        Ok(st)
    }

    pub async fn trigger_manual_in_progress(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id_or_file: &str,
    ) -> Result<WorkItemExecutionState, String> {
        let should_launch = {
            let _guard = self.lock.lock().await;
            let (_global, ws) = self.load_ws(workspace)?;
            let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
            let tickets = item.load_tickets().map_err(|e| e.to_string())?;
            let (file, doc) = Self::find_ticket(&item, ticket_id_or_file)?;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;

            if !doc.meta.auto_work {
                self.move_ticket(&ws, item_id, &file, TicketStatus::InProgress)?;
                let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
                entry.exec_state = ExecState::Idle;
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                self.emit(workspace, item_id);
                return Ok(st);
            }

            if let Some(ticket) = st.tickets.get_mut(&doc.meta.id) {
                let at_work = matches!(ticket.exec_state, ExecState::Running | ExecState::Conflict);
                if self.is_starting(workspace, item_id, &doc.meta.id)
                    || at_work && self.has_agent(workspace, item_id, &doc.meta.id, ticket)
                {
                    if doc.meta.status != TicketStatus::InProgress {
                        self.move_ticket(&ws, item_id, &file, TicketStatus::InProgress)?;
                        self.emit(workspace, item_id);
                    }
                    return Ok(st);
                }
                if ticket.exec_state == ExecState::Running {
                    // Its agent is gone, so it must not take a slot from itself.
                    ticket.exec_state = ExecState::Interrupted;
                    save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                }
            }

            let by_id: std::collections::HashMap<&str, TicketStatus> = tickets
                .iter()
                .map(|(_, d)| (d.meta.id.as_str(), d.meta.status))
                .collect();
            let deps_met = doc
                .meta
                .depends_on
                .iter()
                .all(|dep| is_dependency_satisfied(dep, &by_id, &st));

            if !deps_met {
                let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
                entry.exec_state = ExecState::Queued;
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                self.emit(workspace, item_id);
                return Ok(st);
            }

            let running = Self::running_count_in_workspace(&ws);
            if running < ws.dev_execution.max_parallel_tasks {
                reserve_launch(&mut st, &doc.meta.id);
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                let starting = self.mark_starting(workspace, item_id, &doc.meta.id);
                Some((doc.meta.id, starting))
            } else {
                let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
                entry.exec_state = ExecState::Queued;
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                self.emit(workspace, item_id);
                None
            }
        };

        if let Some((tid, _starting)) = should_launch {
            self.launch_reserved(workspace, item_id, &tid).await?;
        }

        let (_global, ws) = self.load_ws(workspace)?;
        let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
        load_execution_state(&item.dir).map_err(|e| e.to_string())
    }

    pub async fn tick_scheduler(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
    ) -> Result<WorkItemExecutionState, String> {
        let to_launch = {
            let _guard = self.lock.lock().await;
            let (_global, ws) = self.load_ws(workspace)?;
            let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            if !st.sequence_active {
                return Ok(st);
            }
            let tickets = item.load_tickets().map_err(|e| e.to_string())?;
            let has_pending_dev = tickets.iter().any(|(_, doc)| {
                matches!(
                    doc.meta.status,
                    TicketStatus::Ready | TicketStatus::InProgress
                )
            });
            if !has_pending_dev {
                st.sequence_active = false;
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                self.emit(workspace, item_id);
                return Ok(st);
            }
            let schedulable: Vec<SchedulableTicket> = tickets
                .into_iter()
                .enumerate()
                .map(|(idx, (_f, doc))| SchedulableTicket {
                    id: doc.meta.id,
                    status: doc.meta.status,
                    priority: doc.meta.priority,
                    severity: doc.meta.severity,
                    order: doc.meta.order.unwrap_or(idx as u32),
                    auto_work: doc.meta.auto_work,
                    depends_on: doc.meta.depends_on,
                })
                .collect();

            let running = Self::running_count_in_workspace(&ws);
            let selected = engineer_core::execution::select_next_tasks(
                &schedulable,
                &st,
                running,
                ws.dev_execution.max_parallel_tasks,
            );
            // Reserve slots atomically while holding `self.lock` so concurrent `tick_scheduler`
            // calls cannot double-launch the same ticket or exceed `max_parallel_tasks`.
            if !selected.is_empty() {
                for tid in &selected {
                    reserve_launch(&mut st, tid);
                }
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
            }
            selected
                .into_iter()
                .map(|tid| {
                    let starting = self.mark_starting(workspace, item_id, &tid);
                    (tid, starting)
                })
                .collect::<Vec<_>>()
        };

        for (tid, _starting) in to_launch {
            // The failure is recorded on the ticket; the other tickets still start.
            let _ = self.launch_reserved(workspace, item_id, &tid).await;
        }

        let (_global, ws) = self.load_ws(workspace)?;
        let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
        load_execution_state(&item.dir).map_err(|e| e.to_string())
    }

    /// Starts a ticket whose slot was reserved. If that fails, the ticket is marked as
    /// failed so that it does not look like it is running.
    async fn launch_reserved(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id: &str,
    ) -> Result<(), String> {
        let Err(err) = self.launch_task(workspace, item_id, ticket_id).await else {
            return Ok(());
        };
        match self.mark_failed(workspace, item_id, ticket_id, &err).await {
            Ok(()) => Err(err),
            Err(save_err) => Err(format!(
                "{err} (could not be saved on the ticket: {save_err})"
            )),
        }
    }

    /// Does not read the README, which may be the very thing that failed.
    async fn mark_failed(
        &self,
        workspace: &str,
        item_id: &str,
        ticket_id: &str,
        err: &str,
    ) -> Result<(), String> {
        let _guard = self.lock.lock().await;
        let (_global, ws) = self.load_ws(workspace)?;
        let item_dir = ws.active_work_dir().join(item_id);
        let mut st = load_execution_state(&item_dir).map_err(|e| e.to_string())?;
        let entry = st.tickets.entry(ticket_id.to_string()).or_default();
        entry.exec_state = ExecState::Failed;
        entry.last_error = Some(err.to_string());
        save_execution_state(&item_dir, &st).map_err(|e| e.to_string())?;
        self.emit(workspace, item_id);
        Ok(())
    }

    async fn launch_task(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id: &str,
    ) -> Result<(), String> {
        let (global, ws) = self.load_ws(workspace)?;
        let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
        let (file, doc) = Self::find_ticket(&item, ticket_id)?;
        let target = Self::resolve_target(&ws, &doc.meta.target_repo)?;

        let trunk = Self::trunk_branch(item_id);
        let task_br = Self::task_branch(item_id, &doc.meta.id);
        let wt_path = Self::worktree_path(&ws, item_id, &doc.meta.id);

        ensure_work_trunk(&target.path, &target.base_branch, &trunk)?;
        create_task_worktree(&target.path, &trunk, &task_br, &wt_path)?;

        let (runner, model, thinking_level) = resolve_agent_settings(&ws, &global, &doc.meta);
        let session = create_session_with_mode(
            &item.dir,
            Some(Stage::Dev),
            Some(file.clone()),
            &runner,
            SessionMode::Chat,
        )
        .map_err(|e| e.to_string())?;

        let instruction = task_commit_instruction(&task_br);
        let mut prompt = format!(
            "Implement ticket {} ({}) in this worktree.\n\nTarget repo: {}\n\nTicket details:\n{}\n\nRules:\n- Do NOT edit `tickets/*.md` YAML frontmatter (`status`) or `execution_state.yaml` directly.\n- {instruction}",
            doc.meta.id, file, doc.meta.target_repo, doc.body
        );
        engineer_core::config::apply_workspace_context_resources_prompt_rule(&mut prompt, &ws);

        {
            let _guard = self.lock.lock().await;
            self.move_ticket(&ws, item_id, &file, TicketStatus::InProgress)?;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            st.work_trunks.insert(target.name.clone(), trunk);
            st.tickets.insert(
                doc.meta.id.clone(),
                TicketExecutionState {
                    exec_state: ExecState::Running,
                    work_branch: Some(task_br),
                    worktree_path: Some(wt_path.to_string_lossy().into_owned()),
                    session_id: Some(session.id.clone()),
                    last_error: None,
                    diff_stats: None,
                },
            );
            save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
            self.emit(workspace, item_id);
        }

        let cfg = ChatLaunchConfig {
            workspace: workspace.to_string(),
            cwd: wt_path,
            runner,
            session_id: session.id.clone(),
            item_id: item_id.to_string(),
            stage: Some("dev".to_string()),
            item_dir: item.dir.clone(),
            artifacts_dir: ws.artifacts_dir.clone(),
            extra_source_dirs: Vec::new(),
            mention_targets: ws
                .targets
                .iter()
                .map(|t| (t.name.clone(), t.path.clone()))
                .collect(),
            mention_issue_cache: Arc::clone(&self.issue_cache),
            seed_prompt: Some(prompt),
            system_instruction: Some(instruction),
            resume: false,
            model,
            thinking_level,
            sql_mcp_enabled: global.sql_mcp.enabled,
            sql_mcp_internal: global.sql_mcp.mcp_internal,
            agent_session_id: None,
        };

        let (_running, turn_rx) = chat::launch_headless_chat_with_turns(
            cfg,
            Arc::clone(&self.chat_hub),
            ChatApprovalLevel::Auto,
        );
        self.spawn_turn_watcher(
            workspace.to_string(),
            item_id.to_string(),
            doc.meta.id,
            session.id,
            true,
            turn_rx,
        );
        Ok(())
    }

    pub(crate) fn spawn_turn_watcher(
        self: &Arc<Self>,
        workspace: String,
        item_id: String,
        ticket_id: String,
        session_id: String,
        mut in_turn: bool,
        mut rx: broadcast::Receiver<(bool, String)>,
    ) {
        let orch = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                let (active, status) = match rx.recv().await {
                    Ok(event) => event,
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => (false, "closed".to_string()),
                };
                let terminal =
                    matches!(status.as_str(), "closed" | "killed") || status.starts_with("error:");
                // Some drivers emit an idle event on startup, before processing any prompt.
                if active || in_turn || terminal {
                    orch.record_task_turn(
                        &workspace,
                        &item_id,
                        &ticket_id,
                        Some(&session_id),
                        active,
                        &status,
                    )
                    .await;
                }
                if terminal {
                    break;
                }
                in_turn = active;
            }
        });
    }

    async fn record_task_turn(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id: &str,
        session_id: Option<&str>,
        active: bool,
        status: &str,
    ) {
        let should_tick = {
            let _guard = self.lock.lock().await;
            let Ok((_, ws)) = self.load_ws(workspace) else {
                return;
            };
            // Does not read the README: a damaged one must not lose the end of a turn.
            let item_dir = ws.active_work_dir().join(item_id);
            let Ok(mut st) = load_execution_state(&item_dir) else {
                return;
            };
            let Some(entry) = st.tickets.get_mut(ticket_id) else {
                return;
            };
            if entry.exec_state == ExecState::Merged
                || session_id.is_some_and(|sid| entry.session_id.as_deref() != Some(sid))
            {
                return;
            }
            if active {
                if matches!(entry.exec_state, ExecState::Running | ExecState::Conflict) {
                    return;
                }
                entry.exec_state = ExecState::Running;
                entry.last_error = None;
            } else if matches!(status, "interrupted" | "closed" | "killed") {
                if entry.exec_state != ExecState::Running {
                    return;
                }
                entry.exec_state = ExecState::Interrupted;
                entry.last_error =
                    Some("Agent session ended before completing the turn.".to_string());
            } else if let Some(err) = status
                .strip_prefix("error:")
                .or((status == "failed").then_some("Agent turn failed."))
            {
                if entry.exec_state != ExecState::Running {
                    return;
                }
                entry.exec_state = ExecState::Failed;
                entry.last_error = Some(err.to_string());
            } else {
                if entry.exec_state == ExecState::Conflict
                    && entry.worktree_path.as_deref().is_some_and(|wt| {
                        crate::git_worktree::has_unresolved_conflicts(Path::new(wt))
                    })
                {
                    return;
                }
                entry.exec_state = ExecState::AwaitingReview;
                entry.last_error = None;
                if let (Some(wt), Some(br)) = (&entry.worktree_path, &entry.work_branch) {
                    let trunk = Self::trunk_branch(item_id);
                    match compute_task_diff(Path::new(wt), &trunk, br) {
                        Ok(diff) => {
                            entry.diff_stats = Some(DiffStats {
                                files_changed: diff.files_changed,
                                additions: diff.total_additions,
                                deletions: diff.total_deletions,
                            });
                            if diff.uncommitted_changes {
                                entry.exec_state = ExecState::NeedsCommit;
                            }
                        }
                        Err(err) => {
                            entry.exec_state = ExecState::Failed;
                            entry.last_error = Some(err);
                        }
                    }
                }
            }
            let _ = save_execution_state(&item_dir, &st);
            self.emit(workspace, item_id);
            !active && st.sequence_active
        };

        if should_tick {
            let _ = self.tick_scheduler(workspace, item_id).await;
        }
    }

    pub async fn approve_and_merge(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id_or_file: &str,
    ) -> Result<(MergeOutcome, WorkItemExecutionState), String> {
        let outcome = {
            let _guard = self.lock.lock().await;
            let (_global, ws) = self.load_ws(workspace)?;
            let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
            let (file, doc) = Self::find_ticket(&item, ticket_id_or_file)?;
            let target = Self::resolve_target(&ws, &doc.meta.target_repo)?;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            let ticket_st = st
                .tickets
                .get(&doc.meta.id)
                .cloned()
                .ok_or_else(|| format!("No execution state for `{}`", doc.meta.id))?;

            if let Some(sid) = &ticket_st.session_id {
                let key = ChatHub::key(workspace, item_id, sid);
                if let Some(running) = self.chat_hub.get(&key) {
                    if running.active_turn().await || ticket_st.exec_state == ExecState::Running {
                        return Err("Wait for the agent to finish before merging.".to_string());
                    }
                }
            }

            let trunk = Self::trunk_branch(item_id);
            let task_br = ticket_st
                .work_branch
                .clone()
                .unwrap_or_else(|| Self::task_branch(item_id, &doc.meta.id));
            let wt_path = ticket_st
                .worktree_path
                .as_ref()
                .map(PathBuf::from)
                .unwrap_or_else(|| Self::worktree_path(&ws, item_id, &doc.meta.id));
            if !wt_path.exists() {
                return Err(format!(
                    "Task worktree `{}` does not exist yet. Click Resume Task or Request Changes to re-create it.",
                    wt_path.display()
                ));
            }

            let title = doc
                .body
                .lines()
                .find(|l| l.trim_start().starts_with("# "))
                .map(|l| l.trim_start_matches('#').trim().to_string())
                .unwrap_or_else(|| doc.meta.id.clone());
            let commit_msg = format!("{}: {}", doc.meta.id, title);

            let outcome = merge_task_to_trunk(
                &target.path,
                &wt_path,
                &trunk,
                &task_br,
                ws.dev_execution.merge_strategy,
                &commit_msg,
            )?;

            match &outcome {
                MergeOutcome::Conflict { conflicted_files } => {
                    let sid_opt = {
                        let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
                        entry.exec_state = ExecState::Conflict;
                        entry.last_error = Some(format!(
                            "Merge conflict in: {}",
                            conflicted_files.join(", ")
                        ));
                        entry.session_id.clone()
                    };
                    save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                    self.emit(workspace, item_id);

                    if let Some(sid) = sid_opt {
                        let key = ChatHub::key(workspace, item_id, &sid);
                        if let Some(running) = self.chat_hub.get(&key) {
                            let conflict_prompt = format!(
                                "Rebasing onto `{trunk}` hit merge conflicts in: {}.\nPlease resolve the conflict markers in the worktree, run `git add` on resolved files, and run `git rebase --continue`.",
                                conflicted_files.join(", ")
                            );
                            running.send_prompt(conflict_prompt).await;
                        }
                    }
                    return Ok((outcome, st));
                }
                MergeOutcome::Merged => {
                    if let Some(sid) = ticket_st.session_id.as_deref() {
                        let key = ChatHub::key(workspace, item_id, sid);
                        self.chat_hub.kill(&key, &item.dir, sid);
                    }
                    let _ = remove_task_worktree(&target.path, &task_br, &wt_path);
                    // Saved first: the merge happened even if the ticket cannot be moved.
                    let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
                    entry.exec_state = ExecState::Merged;
                    entry.worktree_path = None;
                    entry.last_error = None;
                    save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                    self.move_ticket(&ws, item_id, &file, TicketStatus::Verification)?;
                    self.emit(workspace, item_id);
                    outcome
                }
            }
        };

        let updated = self.tick_scheduler(workspace, item_id).await?;
        Ok((outcome, updated))
    }

    pub async fn request_changes(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id_or_file: &str,
        feedback: &str,
    ) -> Result<WorkItemExecutionState, String> {
        self.continue_ticket(workspace, item_id, ticket_id_or_file, feedback, false)
            .await
    }

    /// Sends the ticket's agent back to work. With `only_if_stopped`, a ticket that
    /// already runs is left alone.
    async fn continue_ticket(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id_or_file: &str,
        feedback: &str,
        only_if_stopped: bool,
    ) -> Result<WorkItemExecutionState, String> {
        let (global, ws) = self.load_ws(workspace)?;
        let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
        let (file, doc) = Self::find_ticket(&item, ticket_id_or_file)?;
        let target = Self::resolve_target(&ws, &doc.meta.target_repo)?;
        let trunk = Self::trunk_branch(item_id);
        let task_br = Self::task_branch(item_id, &doc.meta.id);

        let instruction = task_commit_instruction(&task_br);
        let (default_runner, default_model, default_thinking) =
            resolve_agent_settings(&ws, &global, &doc.meta);
        let (session_id, wt_path, _starting) = {
            let _guard = self.lock.lock().await;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            let is_running = st.tickets.get(&doc.meta.id).is_some_and(|t| {
                t.exec_state == ExecState::Running
                    && self.has_agent(workspace, item_id, &doc.meta.id, t)
            });
            if only_if_stopped && is_running {
                return Ok(st);
            }
            if self.is_starting(workspace, item_id, &doc.meta.id) {
                return Err(STILL_STARTING.to_string());
            }
            let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
            let wt = entry
                .worktree_path
                .as_ref()
                .map(PathBuf::from)
                .unwrap_or_else(|| Self::worktree_path(&ws, item_id, &doc.meta.id));
            if !wt.exists() {
                ensure_work_trunk(&target.path, &target.base_branch, &trunk)?;
                create_task_worktree(&target.path, &trunk, &task_br, &wt)?;
            }
            let sid = match &entry.session_id {
                Some(sid) => {
                    reopen_session(&item.dir, sid).map_err(|e| e.to_string())?;
                    sid.clone()
                }
                None => {
                    create_session_with_mode(
                        &item.dir,
                        Some(Stage::Dev),
                        Some(file.clone()),
                        &default_runner,
                        SessionMode::Chat,
                    )
                    .map_err(|e| e.to_string())?
                    .id
                }
            };
            entry.exec_state = ExecState::Running;
            entry.work_branch = Some(task_br);
            entry.worktree_path = Some(wt.to_string_lossy().into_owned());
            entry.session_id = Some(sid.clone());
            entry.last_error = None;
            save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
            self.emit(workspace, item_id);
            let starting = self.mark_starting(workspace, item_id, &doc.meta.id);
            (sid, wt, starting)
        };

        let mut prompt = format!(
            "Review feedback on ticket {}:\n\n{}\n\n{instruction}",
            doc.meta.id, feedback
        );
        engineer_core::config::apply_workspace_context_resources_prompt_rule(&mut prompt, &ws);

        let key = ChatHub::key(workspace, item_id, &session_id);
        let launch_guard = self.launches.lock().await;
        if let Some(running) = self.chat_hub.get(&key) {
            drop(launch_guard);
            if !running.send_prompt(prompt).await {
                let message = "Could not send review feedback to the agent.";
                self.mark_failed(workspace, item_id, &doc.meta.id, message)
                    .await?;
                return Err(message.to_string());
            }
            return load_execution_state(&item.dir).map_err(|e| e.to_string());
        }

        let record = get_session_record(&item.dir, &session_id);
        let (runner, model, thinking_level) = match record {
            Some(rec) if rec.runner != default_runner => {
                (rec.runner, rec.model, rec.thinking_level)
            }
            Some(rec) => (
                rec.runner,
                rec.model.or(default_model),
                rec.thinking_level.or(default_thinking),
            ),
            None => (default_runner, default_model, default_thinking),
        };
        let cfg = ChatLaunchConfig {
            workspace: workspace.to_string(),
            cwd: wt_path,
            runner,
            session_id: session_id.clone(),
            item_id: item_id.to_string(),
            stage: Some("dev".to_string()),
            item_dir: item.dir.clone(),
            artifacts_dir: ws.artifacts_dir.clone(),
            extra_source_dirs: Vec::new(),
            mention_targets: ws
                .targets
                .iter()
                .map(|t| (t.name.clone(), t.path.clone()))
                .collect(),
            mention_issue_cache: Arc::clone(&self.issue_cache),
            seed_prompt: None,
            system_instruction: Some(instruction),
            resume: false,
            model,
            thinking_level,
            sql_mcp_enabled: global.sql_mcp.enabled,
            sql_mcp_internal: global.sql_mcp.mcp_internal,
            agent_session_id: None,
        };
        let (_running, turn_rx) =
            chat::relaunch_task_chat_with_turns(cfg, Arc::clone(&self.chat_hub), prompt).await;
        drop(launch_guard);
        self.spawn_turn_watcher(
            workspace.to_string(),
            item_id.to_string(),
            doc.meta.id,
            session_id,
            false,
            turn_rx,
        );
        load_execution_state(&item.dir).map_err(|e| e.to_string())
    }

    pub async fn resume_interrupted(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id_or_file: &str,
    ) -> Result<WorkItemExecutionState, String> {
        self.continue_ticket(
            workspace,
            item_id,
            ticket_id_or_file,
            "Your previous execution was interrupted. Please inspect the worktree and continue implementing and committing the ticket.",
            true,
        )
        .await
    }

    pub async fn fail_verification(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id_or_file: &str,
        reason: &str,
    ) -> Result<WorkItemExecutionState, String> {
        let (global, ws) = self.load_ws(workspace)?;
        let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
        let (file, doc) = Self::find_ticket(&item, ticket_id_or_file)?;
        let target = Self::resolve_target(&ws, &doc.meta.target_repo)?;

        let trunk = Self::trunk_branch(item_id);
        let task_br = Self::task_branch(item_id, &doc.meta.id);
        let wt_path = Self::worktree_path(&ws, item_id, &doc.meta.id);

        if doc.meta.auto_work {
            ensure_work_trunk(&target.path, &target.base_branch, &trunk)?;
            create_task_worktree(&target.path, &trunk, &task_br, &wt_path)?;
        }

        let (runner, model, thinking_level) = resolve_agent_settings(&ws, &global, &doc.meta);
        let instruction = task_commit_instruction(&task_br);
        let (existing_sid, _starting) = {
            let _guard = self.lock.lock().await;
            if self.is_starting(workspace, item_id, &doc.meta.id) {
                return Err(STILL_STARTING.to_string());
            }
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            let prev_sid = st
                .tickets
                .get(&doc.meta.id)
                .and_then(|t| t.session_id.clone());

            if !doc.meta.auto_work {
                self.move_ticket(&ws, item_id, &file, TicketStatus::InProgress)?;
                st.tickets.insert(
                    doc.meta.id.clone(),
                    TicketExecutionState {
                        exec_state: ExecState::Idle,
                        work_branch: None,
                        worktree_path: None,
                        session_id: prev_sid,
                        last_error: Some(reason.to_string()),
                        diff_stats: None,
                    },
                );
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                self.emit(workspace, item_id);
                return Ok(st);
            }

            let sid = match prev_sid {
                Some(s) => {
                    reopen_session(&item.dir, &s).map_err(|e| e.to_string())?;
                    s
                }
                None => {
                    create_session_with_mode(
                        &item.dir,
                        Some(Stage::Dev),
                        Some(file.clone()),
                        &runner,
                        SessionMode::Chat,
                    )
                    .map_err(|e| e.to_string())?
                    .id
                }
            };
            self.move_ticket(&ws, item_id, &file, TicketStatus::InProgress)?;
            st.work_trunks.insert(target.name.clone(), trunk);
            st.tickets.insert(
                doc.meta.id.clone(),
                TicketExecutionState {
                    exec_state: ExecState::Running,
                    work_branch: Some(task_br),
                    worktree_path: Some(wt_path.to_string_lossy().into_owned()),
                    session_id: Some(sid.clone()),
                    last_error: Some(reason.to_string()),
                    diff_stats: None,
                },
            );
            save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
            self.emit(workspace, item_id);
            let starting = self.mark_starting(workspace, item_id, &doc.meta.id);
            (sid, starting)
        };

        let mut prompt = format!(
            "Verification failed for ticket {} ({}):\n\n{}\n\nPlease fix the issues in this worktree. {instruction}",
            doc.meta.id, file, reason
        );
        engineer_core::config::apply_workspace_context_resources_prompt_rule(&mut prompt, &ws);
        let key = ChatHub::key(workspace, item_id, &existing_sid);
        let launch_guard = self.launches.lock().await;
        if let Some(running) = self.chat_hub.get(&key) {
            drop(launch_guard);
            if !running.send_prompt(prompt).await {
                let message = "Could not send the failed verification to the agent.";
                self.mark_failed(workspace, item_id, &doc.meta.id, message)
                    .await?;
                return Err(message.to_string());
            }
        } else {
            let cfg = ChatLaunchConfig {
                workspace: workspace.to_string(),
                cwd: wt_path,
                runner,
                session_id: existing_sid.clone(),
                item_id: item_id.to_string(),
                stage: Some("dev".to_string()),
                item_dir: item.dir.clone(),
                artifacts_dir: ws.artifacts_dir.clone(),
                extra_source_dirs: Vec::new(),
                mention_targets: ws
                    .targets
                    .iter()
                    .map(|t| (t.name.clone(), t.path.clone()))
                    .collect(),
                mention_issue_cache: Arc::clone(&self.issue_cache),
                seed_prompt: None,
                system_instruction: Some(instruction),
                resume: false,
                model,
                thinking_level,
                sql_mcp_enabled: global.sql_mcp.enabled,
                sql_mcp_internal: global.sql_mcp.mcp_internal,
                agent_session_id: None,
            };
            let (_running, turn_rx) =
                chat::relaunch_task_chat_with_turns(cfg, Arc::clone(&self.chat_hub), prompt).await;
            drop(launch_guard);
            self.spawn_turn_watcher(
                workspace.to_string(),
                item_id.to_string(),
                doc.meta.id,
                existing_sid,
                false,
                turn_rx,
            );
        }

        load_execution_state(&item.dir).map_err(|e| e.to_string())
    }
}

/// Marks a ticket as running before its agent starts. Done while holding the
/// orchestrator's lock, so another request sees it and does not start a second one.
fn reserve_launch(st: &mut WorkItemExecutionState, ticket_id: &str) {
    let entry = st.tickets.entry(ticket_id.to_string()).or_default();
    entry.exec_state = ExecState::Running;
    entry.last_error = None;
}

fn resolve_agent_settings(
    ws: &WorkspaceConfig,
    global: &GlobalConfig,
    meta: &TicketMeta,
) -> (String, Option<String>, Option<String>) {
    if meta.agent_config.mode == TaskAgentMode::Custom {
        let runner = meta
            .agent_config
            .agent
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| ws.dev_execution.default_agent.agent.clone());
        let model = meta
            .agent_config
            .model
            .clone()
            .or_else(|| ws.dev_execution.default_agent.model.clone())
            .or_else(|| global.agents.default_model(&runner).map(str::to_string));
        let thinking = meta
            .agent_config
            .thinking_level
            .clone()
            .or_else(|| ws.dev_execution.default_agent.thinking_level.clone())
            .or_else(|| {
                global
                    .agents
                    .default_thinking_level(&runner)
                    .map(str::to_string)
            });
        (runner, model, thinking)
    } else {
        let runner = ws.dev_execution.default_agent.agent.clone();
        let model = ws
            .dev_execution
            .default_agent
            .model
            .clone()
            .or_else(|| global.agents.default_model(&runner).map(str::to_string));
        let thinking = ws
            .dev_execution
            .default_agent
            .thinking_level
            .clone()
            .or_else(|| {
                global
                    .agents
                    .default_thinking_level(&runner)
                    .map(str::to_string)
            });
        (runner, model, thinking)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::config::init_workspace;
    use engineer_core::state::{create_work_item, WorkType};
    use std::process::Command;
    use tempfile::TempDir;

    fn git(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .current_dir(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn setup_workspace() -> (TempDir, PathBuf, WorkspaceConfig, WorkItem) {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-b", "main"]);
        git(&repo, &["config", "user.email", "test@example.com"]);
        git(&repo, &["config", "user.name", "Test"]);
        std::fs::write(repo.join("README.md"), "hello\nworld\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-m", "init"]);

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let item = create_work_item(&ws, "FEAT-1", "Test feature", WorkType::Feature).unwrap();
        std::fs::create_dir_all(item.dir.join("tickets")).unwrap();
        (tmp, global_cfg, ws, item)
    }

    fn write_ticket(item: &WorkItem, id: &str, auto_work: bool, depends_on: Vec<&str>) {
        let deps = if depends_on.is_empty() {
            String::new()
        } else {
            let list: Vec<String> = depends_on.iter().map(|d| format!("  - {d}")).collect();
            format!("depends_on:\n{}\n", list.join("\n"))
        };
        let content = format!(
            "---\nid: {id}\nparent: {}\nstatus: ready\ntarget_repo: app\nauto_work: {auto_work}\n{deps}---\n\n# {id}: Task {id}\n\nDo work.\n",
            item.readme.meta.id
        );
        std::fs::write(item.dir.join("tickets").join(format!("{id}.md")), content).unwrap();
    }

    #[tokio::test]
    async fn start_sequence_queues_auto_work_and_skips_manual() {
        let (_tmp, global_cfg, ws, item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        write_ticket(&item, "T2", false, vec![]);

        let hub = Arc::new(ChatHub::default());
        let orch = Arc::new(Orchestrator::new(global_cfg, hub));
        // Pause immediately or set max_parallel_tasks = 0? Let's test with max_parallel = 0 so no real CLI spawns!
        let mut ws_mut = ws.clone();
        ws_mut.dev_execution.max_parallel_tasks = 0;
        ws_mut.save().unwrap();

        let state = orch.start_sequence("demo", "FEAT-1").await.unwrap();
        assert!(state.sequence_active);
        assert_eq!(state.tickets["T1"].exec_state, ExecState::Queued);
        assert!(!state.tickets.contains_key("T2"));
    }

    /// A runner that does not exist, so no real agent is started.
    fn use_missing_runner(ws: &WorkspaceConfig, max_parallel_tasks: usize) {
        let mut ws = ws.clone();
        ws.dev_execution.default_agent.agent = "fixture".to_string();
        ws.dev_execution.max_parallel_tasks = max_parallel_tasks;
        ws.save().unwrap();
    }

    /// Starts two tickets so that both requests are already waiting when the first one runs.
    async fn start_together(orch: &Arc<Orchestrator>, first: &str, second: &str) {
        let gate = Arc::clone(&orch.lock).lock_owned().await;
        let (first, second, ()) = tokio::join!(
            orch.trigger_manual_in_progress("demo", "FEAT-1", first),
            orch.trigger_manual_in_progress("demo", "FEAT-1", second),
            async { drop(gate) },
        );
        first.unwrap();
        second.unwrap();
    }

    #[tokio::test]
    async fn starting_a_ticket_twice_launches_one_agent() {
        let (_tmp, global_cfg, ws, item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        use_missing_runner(&ws, 3);
        let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));

        start_together(&orch, "T1", "T1").await;

        let sessions = engineer_core::sessions::list_sessions(&item.dir).unwrap();
        assert_eq!(sessions.len(), 1);
    }

    #[tokio::test]
    async fn starting_two_tickets_at_once_respects_the_parallel_limit() {
        let (_tmp, global_cfg, ws, item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        write_ticket(&item, "T2", true, vec![]);
        use_missing_runner(&ws, 1);
        let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));

        start_together(&orch, "T1", "T2").await;

        let state = load_execution_state(&item.dir).unwrap();
        assert_eq!(state.tickets["T2"].exec_state, ExecState::Queued);
        let sessions = engineer_core::sessions::list_sessions(&item.dir).unwrap();
        assert_eq!(sessions.len(), 1);
    }

    #[tokio::test]
    async fn a_ticket_that_could_not_start_is_failed_and_can_be_started_again() {
        let (_tmp, global_cfg, ws, item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        use_missing_runner(&ws, 1);
        let repo = ws.targets[0].path.clone();
        let hidden = repo.with_extension("moved");
        std::fs::rename(&repo, &hidden).unwrap();
        let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));

        let err = orch
            .trigger_manual_in_progress("demo", "FEAT-1", "T1")
            .await
            .unwrap_err();

        let state = load_execution_state(&item.dir).unwrap();
        assert_eq!(state.tickets["T1"].exec_state, ExecState::Failed);
        assert_eq!(
            state.tickets["T1"].last_error.as_deref(),
            Some(err.as_str())
        );

        std::fs::rename(&hidden, &repo).unwrap();
        orch.trigger_manual_in_progress("demo", "FEAT-1", "T1")
            .await
            .unwrap();
        let sessions = engineer_core::sessions::list_sessions(&item.dir).unwrap();
        assert_eq!(sessions.len(), 1);
    }

    fn save_ticket_state(dir: &Path, exec_state: ExecState) {
        let mut st = WorkItemExecutionState::default();
        st.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state,
                ..Default::default()
            },
        );
        save_execution_state(dir, &st).unwrap();
    }

    #[tokio::test]
    async fn a_ticket_marked_running_without_an_agent_can_be_started_and_resumed() {
        for resume in [false, true] {
            let (_tmp, global_cfg, ws, item) = setup_workspace();
            write_ticket(&item, "T1", true, vec![]);
            use_missing_runner(&ws, 1);
            save_ticket_state(&item.dir, ExecState::Running);
            let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));

            if resume {
                orch.resume_interrupted("demo", "FEAT-1", "T1").await
            } else {
                orch.trigger_manual_in_progress("demo", "FEAT-1", "T1")
                    .await
            }
            .unwrap();

            let sessions = engineer_core::sessions::list_sessions(&item.dir).unwrap();
            assert_eq!(sessions.len(), 1, "resume: {resume}");
        }
    }

    #[tokio::test]
    async fn a_ticket_whose_agent_is_starting_is_not_started_again() {
        let (_tmp, global_cfg, ws, item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        use_missing_runner(&ws, 2);
        save_ticket_state(&item.dir, ExecState::Running);
        let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));
        let starting = orch.mark_starting("demo", "FEAT-1", "T1");

        orch.trigger_manual_in_progress("demo", "FEAT-1", "T1")
            .await
            .unwrap();
        orch.resume_interrupted("demo", "FEAT-1", "T1")
            .await
            .unwrap();
        let feedback = orch.request_changes("demo", "FEAT-1", "T1", "More").await;
        let failed = orch.fail_verification("demo", "FEAT-1", "T1", "Red").await;

        // A late event of the previous agent can change the state during a start.
        save_ticket_state(&item.dir, ExecState::Interrupted);
        orch.trigger_manual_in_progress("demo", "FEAT-1", "T1")
            .await
            .unwrap();

        assert_eq!(feedback.unwrap_err(), STILL_STARTING);
        assert_eq!(failed.unwrap_err(), STILL_STARTING);
        let sessions = engineer_core::sessions::list_sessions(&item.dir).unwrap();
        assert!(sessions.is_empty());
        drop(starting);
        assert!(!orch.is_starting("demo", "FEAT-1", "T1"));
    }

    #[tokio::test]
    async fn a_start_finishes_when_the_browser_stops_waiting() {
        use axum::extract::{Path as AxumPath, Query, State};

        let (_tmp, global_cfg, ws, item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        use_missing_runner(&ws, 1);
        let state = crate::app_state(global_cfg);
        let gate = Arc::clone(&state.orchestrator.lock).lock_owned().await;
        let request = crate::features::work_items::post_ticket_status(
            State(Arc::clone(&state)),
            AxumPath(("FEAT-1".to_string(), "T1.md".to_string())),
            Query(serde_json::from_value(serde_json::json!({ "workspace": "demo" })).unwrap()),
            axum::Json(
                serde_json::from_value(serde_json::json!({ "status": "in_progress" })).unwrap(),
            ),
        );
        let waited = tokio::time::timeout(std::time::Duration::from_millis(50), request).await;
        assert!(waited.is_err(), "the request must still be waiting");
        drop(gate);

        let started = async {
            while engineer_core::sessions::list_sessions(&item.dir)
                .unwrap()
                .is_empty()
            {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(10), started)
            .await
            .expect("the ticket must start");
    }

    #[tokio::test]
    async fn a_turn_that_ends_while_the_readme_is_unreadable_is_still_recorded() {
        let (_tmp, global_cfg, _ws, item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        save_ticket_state(&item.dir, ExecState::Running);
        std::fs::write(item.dir.join("README.md"), "---\nid: [\n---\n").unwrap();
        let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));

        orch.record_task_turn("demo", "FEAT-1", "T1", None, false, "failed")
            .await;

        let state = load_execution_state(&item.dir).unwrap();
        assert_eq!(state.tickets["T1"].exec_state, ExecState::Failed);
    }

    #[tokio::test]
    async fn starting_a_ticket_keeps_a_readme_edit_made_meanwhile() {
        let (_tmp, global_cfg, ws, item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        use_missing_runner(&ws, 1);
        let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));
        let gate = Arc::clone(&orch.lock).lock_owned().await;

        let (started, (), ()) = tokio::join!(
            orch.trigger_manual_in_progress("demo", "FEAT-1", "T1"),
            // Runs after the start was accepted and before the ticket is moved.
            async {
                let _turn = orch.lock.lock().await;
                let mut edited = load_work_item(&ws, "FEAT-1").unwrap();
                edited.readme.meta.title = "Edited title".to_string();
                edited.save_readme().unwrap();
            },
            async { drop(gate) },
        );

        started.unwrap();
        let saved = load_work_item(&ws, "FEAT-1").unwrap();
        assert_eq!(saved.readme.meta.title, "Edited title");
        assert_eq!(saved.readme.meta.active_ticket.as_deref(), Some("T1.md"));
    }

    #[tokio::test]
    async fn a_ticket_the_sequence_could_not_resume_says_why() {
        let (_tmp, global_cfg, ws, mut item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        transition_ticket(&mut item, "T1.md", TicketStatus::InProgress).unwrap();
        use_missing_runner(&ws, 1);
        save_ticket_state(&item.dir, ExecState::Interrupted);
        std::fs::create_dir_all(item.dir.join("sessions")).unwrap();
        std::fs::write(item.dir.join("sessions/index.json"), "[{").unwrap();
        let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));

        let state = orch.start_sequence("demo", "FEAT-1").await.unwrap();

        assert_eq!(state.tickets["T1"].exec_state, ExecState::Failed);
        let err = state.tickets["T1"].last_error.clone().unwrap_or_default();
        assert!(err.contains("index.json"), "{err}");
    }

    #[tokio::test]
    async fn one_unreadable_item_does_not_stop_recovery_of_the_workspace() {
        let (_tmp, global_cfg, ws, item) = setup_workspace();
        let broken = create_work_item(&ws, "FEAT-0", "Broken", WorkType::Feature).unwrap();
        let mut st = WorkItemExecutionState::default();
        st.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state: ExecState::Running,
                ..Default::default()
            },
        );
        save_execution_state(&item.dir, &st).unwrap();
        save_execution_state(&broken.dir, &st).unwrap();
        std::fs::write(broken.dir.join("README.md"), "---\nid: [\n---\n").unwrap();
        assert_eq!(Orchestrator::running_count_in_workspace(&ws), 2);

        let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));
        orch.recover_on_startup().await;

        for dir in [&item.dir, &broken.dir] {
            let state = load_execution_state(dir).unwrap();
            assert_eq!(state.tickets["T1"].exec_state, ExecState::Interrupted);
        }
    }

    #[tokio::test]
    async fn turn_finished_keeps_in_progress_and_sets_awaiting_review() {
        let (_tmp, global_cfg, _ws, mut item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        transition_ticket(&mut item, "T1.md", TicketStatus::InProgress).unwrap();

        let mut st = WorkItemExecutionState::default();
        st.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state: ExecState::Running,
                ..Default::default()
            },
        );
        save_execution_state(&item.dir, &st).unwrap();

        let hub = Arc::new(ChatHub::default());
        let orch = Arc::new(Orchestrator::new(global_cfg, hub));
        orch.record_task_turn("demo", "FEAT-1", "T1", None, false, "idle")
            .await;

        let updated = load_execution_state(&item.dir).unwrap();
        assert_eq!(updated.tickets["T1"].exec_state, ExecState::AwaitingReview);
        let tickets = item.load_tickets().unwrap();
        assert_eq!(tickets[0].1.meta.status, TicketStatus::InProgress);
    }

    #[tokio::test]
    async fn task_handoff_waits_for_commit_before_review_and_merge() {
        let (_tmp, global_cfg, ws, mut item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        transition_ticket(&mut item, "T1.md", TicketStatus::InProgress).unwrap();

        let repo = &ws.targets[0].path;
        let trunk = Orchestrator::trunk_branch("FEAT-1");
        let branch = Orchestrator::task_branch("FEAT-1", "T1");
        let wt = Orchestrator::worktree_path(&ws, "FEAT-1", "T1");
        ensure_work_trunk(repo, "main", &trunk).unwrap();
        create_task_worktree(repo, &trunk, &branch, &wt).unwrap();
        git(&wt, &["config", "status.showUntrackedFiles", "no"]);
        std::fs::write(wt.join("partial.txt"), "work from the interrupted agent").unwrap();

        let mut st = WorkItemExecutionState::default();
        st.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state: ExecState::Running,
                work_branch: Some(branch),
                worktree_path: Some(wt.to_string_lossy().into_owned()),
                session_id: Some("session-1".to_string()),
                ..Default::default()
            },
        );
        save_execution_state(&item.dir, &st).unwrap();

        let orch = Arc::new(Orchestrator::new(global_cfg, Arc::new(ChatHub::default())));
        let mut updates = orch.events_tx.subscribe();
        let (turns, rx) = broadcast::channel(8);
        orch.spawn_turn_watcher(
            "demo".to_string(),
            "FEAT-1".to_string(),
            "T1".to_string(),
            "session-1".to_string(),
            true,
            rx,
        );
        let expect_state = |expected| {
            let state = load_execution_state(&item.dir).unwrap();
            assert_eq!(state.tickets["T1"].exec_state, expected);
        };

        turns.send((false, "interrupted".to_string())).unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(5), updates.recv())
            .await
            .unwrap()
            .unwrap();
        expect_state(ExecState::Interrupted);

        turns.send((true, "running".to_string())).unwrap();
        turns.send((false, "idle".to_string())).unwrap();
        for _ in 0..2 {
            tokio::time::timeout(std::time::Duration::from_secs(5), updates.recv())
                .await
                .unwrap()
                .unwrap();
        }
        expect_state(ExecState::NeedsCommit);
        let err = orch
            .approve_and_merge("demo", "FEAT-1", "T1")
            .await
            .unwrap_err();
        assert!(err.contains("uncommitted changes"));
        assert!(wt.join("partial.txt").exists());

        git(&wt, &["add", "partial.txt"]);
        git(&wt, &["commit", "-m", "Finish task"]);
        turns.send((true, "running".to_string())).unwrap();
        turns.send((false, "idle".to_string())).unwrap();
        for _ in 0..2 {
            tokio::time::timeout(std::time::Duration::from_secs(5), updates.recv())
                .await
                .unwrap()
                .unwrap();
        }
        expect_state(ExecState::AwaitingReview);
        let (outcome, _) = orch
            .approve_and_merge("demo", "FEAT-1", "T1")
            .await
            .unwrap();
        assert_eq!(outcome, MergeOutcome::Merged);
        expect_state(ExecState::Merged);
    }

    #[tokio::test]
    async fn approve_and_merge_conflict_transitions_to_conflict() {
        let (_tmp, global_cfg, ws, mut item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        write_ticket(&item, "T2", true, vec![]);
        transition_ticket(&mut item, "T1.md", TicketStatus::InProgress).unwrap();
        transition_ticket(&mut item, "T2.md", TicketStatus::InProgress).unwrap();

        let repo = &ws.targets[0].path;
        ensure_work_trunk(repo, "main", "work/FEAT-1").unwrap();
        let wt1 = ws.artifacts_dir.join(".worktrees/FEAT-1/T1");
        let wt2 = ws.artifacts_dir.join(".worktrees/FEAT-1/T2");
        create_task_worktree(repo, "work/FEAT-1", "tasks/FEAT-1/T1", &wt1).unwrap();
        create_task_worktree(repo, "work/FEAT-1", "tasks/FEAT-1/T2", &wt2).unwrap();

        std::fs::write(wt1.join("README.md"), "t1\nworld\n").unwrap();
        git(&wt1, &["add", "."]);
        git(&wt1, &["commit", "-m", "t1"]);

        std::fs::write(wt2.join("README.md"), "t2\nworld\n").unwrap();
        git(&wt2, &["add", "."]);
        git(&wt2, &["commit", "-m", "t2"]);

        let mut st = WorkItemExecutionState::default();
        st.work_trunks
            .insert("app".to_string(), "work/FEAT-1".to_string());
        st.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state: ExecState::AwaitingReview,
                work_branch: Some("tasks/FEAT-1/T1".to_string()),
                worktree_path: Some(wt1.to_string_lossy().into_owned()),
                ..Default::default()
            },
        );
        st.tickets.insert(
            "T2".to_string(),
            TicketExecutionState {
                exec_state: ExecState::AwaitingReview,
                work_branch: Some("tasks/FEAT-1/T2".to_string()),
                worktree_path: Some(wt2.to_string_lossy().into_owned()),
                ..Default::default()
            },
        );
        save_execution_state(&item.dir, &st).unwrap();

        let hub = Arc::new(ChatHub::default());
        let orch = Arc::new(Orchestrator::new(global_cfg, hub));
        let (o1, _) = orch
            .approve_and_merge("demo", "FEAT-1", "T1")
            .await
            .unwrap();
        assert_eq!(o1, MergeOutcome::Merged);

        let (o2, st2) = orch
            .approve_and_merge("demo", "FEAT-1", "T2")
            .await
            .unwrap();
        assert!(matches!(o2, MergeOutcome::Conflict { .. }));
        assert_eq!(st2.tickets["T2"].exec_state, ExecState::Conflict);
    }

    #[tokio::test]
    async fn recover_on_startup_marks_running_as_interrupted() {
        let (_tmp, global_cfg, _ws, item) = setup_workspace();
        let mut st = WorkItemExecutionState::default();
        st.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state: ExecState::Running,
                ..Default::default()
            },
        );
        save_execution_state(&item.dir, &st).unwrap();

        let hub = Arc::new(ChatHub::default());
        let orch = Arc::new(Orchestrator::new(global_cfg, hub));
        orch.recover_on_startup().await;

        let reloaded = load_execution_state(&item.dir).unwrap();
        assert_eq!(reloaded.tickets["T1"].exec_state, ExecState::Interrupted);
    }

    #[tokio::test]
    async fn turn_finished_spawns_next_queued_task_when_slot_opens() {
        let (_tmp, global_cfg, mut ws, mut item) = setup_workspace();
        ws.dev_execution.max_parallel_tasks = 1;
        ws.save().unwrap();

        write_ticket(&item, "T1", true, vec![]);
        write_ticket(&item, "T2", true, vec![]);
        transition_ticket(&mut item, "T1.md", TicketStatus::InProgress).unwrap();

        let mut st = WorkItemExecutionState {
            sequence_active: true,
            ..Default::default()
        };
        st.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state: ExecState::Running,
                ..Default::default()
            },
        );
        st.tickets.insert(
            "T2".to_string(),
            TicketExecutionState {
                exec_state: ExecState::Queued,
                ..Default::default()
            },
        );
        save_execution_state(&item.dir, &st).unwrap();

        let hub = Arc::new(ChatHub::default());
        let orch = Arc::new(Orchestrator::new(global_cfg, hub));
        orch.record_task_turn("demo", "FEAT-1", "T1", None, false, "idle")
            .await;

        let updated = load_execution_state(&item.dir).unwrap();
        assert_eq!(updated.tickets["T1"].exec_state, ExecState::AwaitingReview);
        assert_eq!(updated.tickets["T2"].exec_state, ExecState::Running);
    }

    #[tokio::test]
    async fn fail_verification_transitions_back_to_in_progress_and_launches_reimplementation() {
        let (_tmp, global_cfg, _ws, mut item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        transition_ticket(&mut item, "T1.md", TicketStatus::Verification).unwrap();

        let hub = Arc::new(ChatHub::default());
        let orch = Arc::new(Orchestrator::new(global_cfg, hub));
        let st = orch
            .fail_verification(
                "demo",
                "FEAT-1",
                "T1.md",
                "409 conflict missing on stale If-Match",
            )
            .await
            .unwrap();

        assert_eq!(st.tickets["T1"].exec_state, ExecState::Running);
        assert_eq!(
            st.tickets["T1"].last_error.as_deref(),
            Some("409 conflict missing on stale If-Match")
        );
        let tickets = item.load_tickets().unwrap();
        assert_eq!(tickets[0].1.meta.status, TicketStatus::InProgress);
    }

    #[tokio::test]
    async fn resolved_conflict_transitions_back_to_awaiting_review_on_turn_finish() {
        let (_tmp, global_cfg, ws, mut item) = setup_workspace();
        write_ticket(&item, "T1", true, vec![]);
        transition_ticket(&mut item, "T1.md", TicketStatus::InProgress).unwrap();

        let repo = &ws.targets[0].path;
        ensure_work_trunk(repo, "main", "work/FEAT-1").unwrap();
        let wt1 = ws.artifacts_dir.join(".worktrees/FEAT-1/T1");
        create_task_worktree(repo, "work/FEAT-1", "tasks/FEAT-1/T1", &wt1).unwrap();
        std::fs::write(wt1.join("README.md"), "resolved\nworld\n").unwrap();
        git(&wt1, &["add", "."]);
        git(&wt1, &["commit", "-m", "resolved"]);

        let mut st = WorkItemExecutionState::default();
        st.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state: ExecState::Conflict,
                work_branch: Some("tasks/FEAT-1/T1".to_string()),
                worktree_path: Some(wt1.to_string_lossy().into_owned()),
                last_error: Some("Merge conflict in: README.md".to_string()),
                ..Default::default()
            },
        );
        save_execution_state(&item.dir, &st).unwrap();

        let hub = Arc::new(ChatHub::default());
        let orch = Arc::new(Orchestrator::new(global_cfg, hub));
        orch.record_task_turn("demo", "FEAT-1", "T1", None, false, "idle")
            .await;

        let updated = load_execution_state(&item.dir).unwrap();
        assert_eq!(updated.tickets["T1"].exec_state, ExecState::AwaitingReview);
        assert_eq!(updated.tickets["T1"].last_error, None);
    }
}
