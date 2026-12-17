use std::path::{Path, PathBuf};
use std::sync::Arc;

use engineer_core::config::{GlobalConfig, TargetRepo, WorkspaceConfig};
use engineer_core::execution::{
    is_dependency_satisfied, load_execution_state, save_execution_state, DiffStats, ExecState,
    SchedulableTicket, TicketExecutionState, WorkItemExecutionState,
};
use engineer_core::sessions::{create_session_with_mode, SessionMode};
use engineer_core::state::{
    list_work_items, load_work_item, transition_ticket, Stage, TaskAgentMode, TicketMeta,
    TicketStatus, WorkItem,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, Mutex};

use crate::chat::{self, ChatApprovalLevel, ChatHub, ChatLaunchConfig};
use crate::git_worktree::{
    compute_task_diff, create_task_worktree, ensure_work_trunk, merge_task_to_trunk,
    remove_task_worktree, MergeOutcome,
};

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
        }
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
        format!("work/{item_id}")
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
        let Ok(items) = list_work_items(ws) else {
            return 0;
        };
        items
            .iter()
            .filter_map(|it| load_execution_state(&it.dir).ok())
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
            let Ok(items) = list_work_items(&ws) else {
                continue;
            };
            for item in items {
                let Ok(mut st) = load_execution_state(&item.dir) else {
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
                    let _ = save_execution_state(&item.dir, &st);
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
            let _ = self.resume_interrupted(workspace, item_id, &tid).await;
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
            let mut item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
            let tickets = item.load_tickets().map_err(|e| e.to_string())?;
            let (file, doc) = Self::find_ticket(&item, ticket_id_or_file)?;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;

            if !doc.meta.auto_work {
                transition_ticket(&mut item, &file, TicketStatus::InProgress)
                    .map_err(|e| e.to_string())?;
                let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
                entry.exec_state = ExecState::Idle;
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                self.emit(workspace, item_id);
                return Ok(st);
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
                Some(doc.meta.id)
            } else {
                let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
                entry.exec_state = ExecState::Queued;
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
                self.emit(workspace, item_id);
                None
            }
        };

        if let Some(tid) = should_launch {
            self.launch_task(workspace, item_id, &tid).await?;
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
                    let entry = st.tickets.entry(tid.clone()).or_default();
                    entry.exec_state = ExecState::Running;
                    entry.last_error = None;
                }
                save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
            }
            selected
        };

        for tid in to_launch {
            if let Err(err) = self.launch_task(workspace, item_id, &tid).await {
                let _guard = self.lock.lock().await;
                if let Ok((_, ws)) = self.load_ws(workspace) {
                    if let Ok(item) = load_work_item(&ws, item_id) {
                        if let Ok(mut st) = load_execution_state(&item.dir) {
                            let entry = st.tickets.entry(tid).or_default();
                            entry.exec_state = ExecState::Failed;
                            entry.last_error = Some(err);
                            let _ = save_execution_state(&item.dir, &st);
                            self.emit(workspace, item_id);
                        }
                    }
                }
            }
        }

        let (_global, ws) = self.load_ws(workspace)?;
        let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
        load_execution_state(&item.dir).map_err(|e| e.to_string())
    }

    async fn launch_task(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id: &str,
    ) -> Result<(), String> {
        let (global, ws) = self.load_ws(workspace)?;
        let mut item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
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

        let mut prompt = format!(
            "Implement ticket {} ({}) in this worktree.\n\nTarget repo: {}\n\nTicket details:\n{}\n\nRules:\n- Do NOT edit `tickets/*.md` YAML frontmatter (`status`) or `execution_state.yaml` directly.\n- When finished, commit all your changes to branch `{}`.",
            doc.meta.id, file, doc.meta.target_repo, doc.body, task_br
        );
        engineer_core::config::apply_workspace_context_resources_prompt_rule(&mut prompt, &ws);

        {
            let _guard = self.lock.lock().await;
            transition_ticket(&mut item, &file, TicketStatus::InProgress)
                .map_err(|e| e.to_string())?;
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
            system_instruction: None,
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
            turn_rx,
        );
        Ok(())
    }

    fn spawn_turn_watcher(
        self: &Arc<Self>,
        workspace: String,
        item_id: String,
        ticket_id: String,
        mut rx: broadcast::Receiver<(bool, String)>,
    ) {
        let orch = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok((active, status)) => {
                        if !active {
                            if let Some(err_msg) = status.strip_prefix("error:") {
                                orch.on_agent_turn_finished(
                                    &workspace,
                                    &item_id,
                                    &ticket_id,
                                    Some(err_msg.to_string()),
                                )
                                .await;
                            } else if status == "closed" || status == "killed" {
                                orch.on_agent_interrupted(
                                    &workspace,
                                    &item_id,
                                    &ticket_id,
                                    "Agent session ended before completing turn",
                                )
                                .await;
                            } else {
                                orch.on_agent_turn_finished(&workspace, &item_id, &ticket_id, None)
                                    .await;
                            }
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => {
                        orch.on_agent_interrupted(
                            &workspace,
                            &item_id,
                            &ticket_id,
                            "Agent turn channel closed unexpectedly",
                        )
                        .await;
                        break;
                    }
                }
            }
        });
    }

    pub async fn on_agent_interrupted(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id: &str,
        reason: &str,
    ) {
        let _guard = self.lock.lock().await;
        let Ok((_, ws)) = self.load_ws(workspace) else {
            return;
        };
        let Ok(item) = load_work_item(&ws, item_id) else {
            return;
        };
        let Ok(mut st) = load_execution_state(&item.dir) else {
            return;
        };
        let entry = st.tickets.entry(ticket_id.to_string()).or_default();
        if matches!(
            entry.exec_state,
            ExecState::Merged | ExecState::AwaitingReview | ExecState::Failed
        ) {
            return;
        }
        entry.exec_state = ExecState::Interrupted;
        entry.last_error = Some(reason.to_string());
        let _ = save_execution_state(&item.dir, &st);
        self.emit(workspace, item_id);
    }

    pub async fn on_agent_turn_finished(
        self: &Arc<Self>,
        workspace: &str,
        item_id: &str,
        ticket_id: &str,
        error: Option<String>,
    ) {
        let should_tick = {
            let _guard = self.lock.lock().await;
            let Ok((_, ws)) = self.load_ws(workspace) else {
                return;
            };
            let Ok(item) = load_work_item(&ws, item_id) else {
                return;
            };
            let Ok(mut st) = load_execution_state(&item.dir) else {
                return;
            };
            let entry = st.tickets.entry(ticket_id.to_string()).or_default();
            if entry.exec_state == ExecState::Merged {
                return;
            }
            if entry.exec_state == ExecState::Conflict {
                let still_conflicted = entry
                    .worktree_path
                    .as_deref()
                    .is_some_and(|wt| crate::git_worktree::has_unresolved_conflicts(Path::new(wt)));
                if still_conflicted {
                    return;
                }
            }
            if let Some(err) = error {
                entry.exec_state = ExecState::Failed;
                entry.last_error = Some(err);
            } else {
                if let (Some(wt), Some(br)) = (&entry.worktree_path, &entry.work_branch) {
                    let trunk = Self::trunk_branch(item_id);
                    if let Ok(diff) = compute_task_diff(Path::new(wt), &trunk, br) {
                        entry.diff_stats = Some(DiffStats {
                            files_changed: diff.files_changed,
                            additions: diff.total_additions,
                            deletions: diff.total_deletions,
                        });
                    }
                }
                entry.exec_state = ExecState::AwaitingReview;
                entry.last_error = None;
            }
            let _ = save_execution_state(&item.dir, &st);
            self.emit(workspace, item_id);
            st.sequence_active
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
            let mut item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
            let (file, doc) = Self::find_ticket(&item, ticket_id_or_file)?;
            let target = Self::resolve_target(&ws, &doc.meta.target_repo)?;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            let ticket_st = st
                .tickets
                .get(&doc.meta.id)
                .cloned()
                .ok_or_else(|| format!("No execution state for `{}`", doc.meta.id))?;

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
                            self.spawn_turn_watcher(
                                workspace.to_string(),
                                item_id.to_string(),
                                doc.meta.id.clone(),
                                running.subscribe_turns(),
                            );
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
                    transition_ticket(&mut item, &file, TicketStatus::Verification)
                        .map_err(|e| e.to_string())?;
                    let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
                    entry.exec_state = ExecState::Merged;
                    entry.worktree_path = None;
                    entry.last_error = None;
                    save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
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
        let (global, ws) = self.load_ws(workspace)?;
        let item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
        let (file, doc) = Self::find_ticket(&item, ticket_id_or_file)?;
        let target = Self::resolve_target(&ws, &doc.meta.target_repo)?;
        let trunk = Self::trunk_branch(item_id);
        let task_br = Self::task_branch(item_id, &doc.meta.id);

        let (sid, wt_path) = {
            let _guard = self.lock.lock().await;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            let prev_entry = st.tickets.get(&doc.meta.id).cloned().unwrap_or_default();
            let wt = prev_entry
                .worktree_path
                .clone()
                .map(PathBuf::from)
                .unwrap_or_else(|| Self::worktree_path(&ws, item_id, &doc.meta.id));
            if !wt.exists() {
                ensure_work_trunk(&target.path, &target.base_branch, &trunk)?;
                create_task_worktree(&target.path, &trunk, &task_br, &wt)?;
            }
            let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
            entry.exec_state = ExecState::Running;
            entry.work_branch = Some(task_br);
            entry.worktree_path = Some(wt.to_string_lossy().into_owned());
            entry.last_error = None;
            let sid = entry.session_id.clone();
            save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;
            self.emit(workspace, item_id);
            (sid, wt)
        };

        let mut prompt = format!(
            "Review feedback on ticket {}:\n\n{}\n\nPlease address these changes in the worktree and commit your updates.",
            doc.meta.id, feedback
        );
        engineer_core::config::apply_workspace_context_resources_prompt_rule(&mut prompt, &ws);

        if let Some(existing_sid) = &sid {
            let key = ChatHub::key(workspace, item_id, existing_sid);
            if let Some(running) = self.chat_hub.get(&key) {
                running.send_prompt(prompt).await;
                self.spawn_turn_watcher(
                    workspace.to_string(),
                    item_id.to_string(),
                    doc.meta.id,
                    running.subscribe_turns(),
                );
                return load_execution_state(&item.dir).map_err(|e| e.to_string());
            }
        }

        let (runner, model, thinking_level) = resolve_agent_settings(&ws, &global, &doc.meta);
        let session_id = match sid {
            Some(s) => s,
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
            seed_prompt: Some(prompt),
            system_instruction: None,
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
        self.request_changes(
            workspace,
            item_id,
            ticket_id_or_file,
            "Your previous execution was interrupted. Please inspect the worktree and continue implementing and committing the ticket.",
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
        let mut item = load_work_item(&ws, item_id).map_err(|e| e.to_string())?;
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
        let existing_sid = {
            let _guard = self.lock.lock().await;
            transition_ticket(&mut item, &file, TicketStatus::InProgress)
                .map_err(|e| e.to_string())?;
            let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
            let prev_sid = st
                .tickets
                .get(&doc.meta.id)
                .and_then(|t| t.session_id.clone());

            if !doc.meta.auto_work {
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
                Some(s) => s,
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
            sid
        };

        let mut prompt = format!(
            "Verification failed for ticket {} ({}):\n\n{}\n\nPlease fix the issues in this worktree and commit your changes.",
            doc.meta.id, file, reason
        );
        engineer_core::config::apply_workspace_context_resources_prompt_rule(&mut prompt, &ws);
        let key = ChatHub::key(workspace, item_id, &existing_sid);
        if let Some(running) = self.chat_hub.get(&key) {
            running.send_prompt(prompt).await;
            self.spawn_turn_watcher(
                workspace.to_string(),
                item_id.to_string(),
                doc.meta.id,
                running.subscribe_turns(),
            );
        } else {
            let existing_agent_id =
                engineer_core::sessions::get_session_record(&item.dir, &existing_sid)
                    .and_then(|r| r.agent_session_id);
            let cfg = ChatLaunchConfig {
                workspace: workspace.to_string(),
                cwd: wt_path,
                runner,
                session_id: existing_sid,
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
                system_instruction: None,
                resume: false,
                model,
                thinking_level,
                sql_mcp_enabled: global.sql_mcp.enabled,
                sql_mcp_internal: global.sql_mcp.mcp_internal,
                agent_session_id: existing_agent_id,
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
                turn_rx,
            );
        }

        load_execution_state(&item.dir).map_err(|e| e.to_string())
    }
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
        orch.on_agent_turn_finished("demo", "FEAT-1", "T1", None)
            .await;

        let updated = load_execution_state(&item.dir).unwrap();
        assert_eq!(updated.tickets["T1"].exec_state, ExecState::AwaitingReview);
        let tickets = item.load_tickets().unwrap();
        assert_eq!(tickets[0].1.meta.status, TicketStatus::InProgress);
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
        orch.on_agent_turn_finished("demo", "FEAT-1", "T1", None)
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
        orch.on_agent_turn_finished("demo", "FEAT-1", "T1", None)
            .await;

        let updated = load_execution_state(&item.dir).unwrap();
        assert_eq!(updated.tickets["T1"].exec_state, ExecState::AwaitingReview);
        assert_eq!(updated.tickets["T1"].last_error, None);
    }
}
