use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand, ValueEnum};
use engineer_core::config::{init_workspace, resolve_workspace, GlobalConfig};
use engineer_core::error::EngineerError;
use engineer_core::manifest::build_context_manifest;
use engineer_core::playbook::{eject_playbooks, PromptSource};
use engineer_core::rewind::{request_rewind, resolve_rewind};
use engineer_core::state::{
    advance_work_item, approve_work_item, bypass_triage_gate, create_work_item, load_work_item,
    scan_work_items, Stage, WorkType,
};
use engineer_core::verification::VerificationOutcome;
use engineer_core::verify::run_layer1_verify;

#[derive(Debug, Parser)]
#[command(
    name = "engineer",
    version,
    about = "ICM-grounded Engineering Control Plane"
)]
struct Cli {
    /// Explicit workspace name override (otherwise auto-detected from cwd or active_workspace)
    #[arg(long, global = true)]
    workspace: Option<String>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Initialize an artifact store, bind a target repo, and register the workspace globally
    Init {
        /// Workspace identifier (e.g. my-project)
        name: String,
        /// Directory where artifacts will be stored (outside target repo)
        #[arg(long)]
        artifacts: PathBuf,
        /// Path to the target repository
        #[arg(long)]
        target: PathBuf,
        /// Logical name for the target repository
        #[arg(long, default_value = "default")]
        target_name: String,
        /// Base git branch for diffing
        #[arg(long, default_value = "main")]
        base_branch: String,
        /// Layer 1 verification command (e.g. "cargo rusticate verify")
        #[arg(long)]
        verify: Option<String>,
    },

    /// Add or update a target repository in the current workspace
    TargetAdd {
        /// Logical name for the target repository
        #[arg(long)]
        name: String,
        /// Path to the target repository
        #[arg(long)]
        path: PathBuf,
        /// Base git branch for diffing
        #[arg(long, default_value = "main")]
        base_branch: String,
        /// Layer 1 verification command
        #[arg(long)]
        verify: Option<String>,
    },

    /// Create a new feature or issue work item
    New {
        #[arg(value_enum)]
        kind: CliWorkType,
        /// Work item ID (e.g. FEAT-204, ISSUE-402)
        id: String,
        /// Short title
        title: String,
    },

    /// Show workspace board or detailed work item status
    Status {
        /// Optional work item ID
        id: Option<String>,
    },

    /// Compute and print the bounded ICM context manifest for a work item's current stage
    Mount {
        id: String,
        #[arg(long)]
        json: bool,
    },

    /// Grant human approval when gate is awaiting_approval
    Approve { id: String },

    /// Advance a work item to the next stage
    Advance { id: String },

    /// Fast-track a triage issue past brief/spec/design directly to tickets or dev
    Bypass { id: String },

    /// Halt and request an upstream rewind
    Rewind {
        id: String,
        #[arg(long, value_enum)]
        to: CliStage,
        #[arg(long)]
        reason: String,
    },

    /// Resolve an active rewind-request.md (apply rewind or override)
    RewindResolve {
        id: String,
        #[arg(long, conflicts_with = "keep_original")]
        apply: bool,
        #[arg(long = "override")]
        keep_original: bool,
    },

    /// Run Layer 1 verification in the active target repo and write verification-report.md
    Verify {
        id: String,
        #[arg(long)]
        json: bool,
    },

    /// Manage playbook prompts (eject embedded defaults for customization)
    Playbook {
        #[command(subcommand)]
        action: PlaybookAction,
    },

    /// Start the local Control Plane Web UI & interactive PTY server
    Ui {
        /// Port to bind the local web server
        #[arg(long, default_value_t = 4321)]
        port: u16,
        /// Print the link that signs a browser in, without starting the server
        #[arg(long)]
        print_link: bool,
    },

    /// Start the stdio MCP server for IDE and CLI coding agents
    Mcp,
}

#[derive(Debug, Subcommand)]
enum PlaybookAction {
    /// Dump embedded default markdown prompts into <artifacts_dir>/playbook/
    Eject {
        #[arg(long, value_enum)]
        stage: Option<CliStage>,
        #[arg(long)]
        force: bool,
    },
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum CliWorkType {
    Feature,
    Issue,
}

impl From<CliWorkType> for WorkType {
    fn from(value: CliWorkType) -> Self {
        match value {
            CliWorkType::Feature => Self::Feature,
            CliWorkType::Issue => Self::Issue,
        }
    }
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum CliStage {
    Triage,
    Brief,
    Spec,
    Design,
    Tickets,
    Dev,
    Verification,
    Delivery,
}

impl From<CliStage> for Stage {
    fn from(value: CliStage) -> Self {
        match value {
            CliStage::Triage => Self::Triage,
            CliStage::Brief => Self::Brief,
            CliStage::Spec => Self::Spec,
            CliStage::Design => Self::Design,
            CliStage::Tickets => Self::Tickets,
            CliStage::Dev => Self::Dev,
            CliStage::Verification => Self::Verification,
            CliStage::Delivery => Self::Delivery,
        }
    }
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error: {err}");
            ExitCode::FAILURE
        }
    }
}

fn run(cli: Cli) -> Result<(), EngineerError> {
    let global_cfg = GlobalConfig::default_path()?;
    let cwd = std::env::current_dir().map_err(|source| EngineerError::Io {
        path: PathBuf::from("."),
        source,
    })?;

    match cli.command {
        Commands::Init {
            name,
            artifacts,
            target,
            target_name,
            base_branch,
            verify,
        } => {
            let ws = init_workspace(
                &name,
                &artifacts,
                &target_name,
                &target,
                &base_branch,
                verify,
                &global_cfg,
            )?;
            println!(
                "Initialized workspace '{}' -> artifacts: {}",
                ws.id,
                ws.artifacts_dir.display()
            );
        }
        Commands::TargetAdd {
            name,
            path,
            base_branch,
            verify,
        } => {
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            let updated = init_workspace(
                &ws.id,
                &ws.artifacts_dir,
                &name,
                &path,
                &base_branch,
                verify,
                &global_cfg,
            )?;
            println!(
                "Bound target '{}' to workspace '{}' ({} targets total)",
                name,
                updated.id,
                updated.targets.len()
            );
        }
        Commands::New { kind, id, title } => {
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            let item = create_work_item(&ws, &id, &title, kind.into())?;
            println!(
                "Created {} '{}' at stage `{}` ({})",
                id,
                title,
                item.readme.meta.stage,
                item.dir.display()
            );
        }
        Commands::Status { id } => {
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            if let Some(item_id) = id {
                let item = load_work_item(&ws, &item_id)?;
                let m = &item.readme.meta;
                println!("Workspace: {}", ws.id);
                println!("ID:        {}", m.id);
                println!("Title:     {}", m.title);
                println!("Stage:     {}", m.stage);
                println!("Gate:      {:?}", m.gate);
                if let Some(t) = &m.active_ticket {
                    println!("Ticket:    {t}");
                }
            } else {
                let scan = scan_work_items(&ws)?;
                for item in &scan.unreadable {
                    eprintln!("Cannot read {}: {}", item.path.display(), item.error);
                }
                let items = scan.items;
                println!(
                    "Workspace: {} (artifacts: {})",
                    ws.id,
                    ws.artifacts_dir.display()
                );
                if items.is_empty() {
                    println!("No active work items.");
                } else {
                    for item in items {
                        let m = &item.readme.meta;
                        println!(
                            "- {:<10} [{:<12}] ({:?}) {}",
                            m.id,
                            m.stage.as_str(),
                            m.gate,
                            m.title
                        );
                    }
                }
            }
        }
        Commands::Mount { id, json } => {
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            let item = load_work_item(&ws, &id)?;
            let mut manifest = build_context_manifest(&ws, &item)?;
            let mut gcloud = engineer_core::config::GlobalConfig::load(&global_cfg)
                .map(|g| g.gcloud)
                .unwrap_or_default();
            if item.readme.meta.stage == Stage::Triage {
                gcloud.read_only = true;
            }
            engineer_core::config::apply_gcloud_prompt_rule(&mut manifest.prompt, &gcloud);
            engineer_core::config::apply_workspace_context_resources_prompt_rule(
                &mut manifest.prompt,
                &ws,
            );
            if json {
                let rendered = serde_json::to_string_pretty(&manifest).map_err(|e| {
                    EngineerError::CommandFailed {
                        cmd: "mount --json".to_string(),
                        reason: e.to_string(),
                    }
                })?;
                println!("{rendered}");
            } else {
                println!(
                    "=== {} | stage: {} | gate: {:?} ===",
                    manifest.work_item_id, manifest.stage, manifest.gate
                );
                println!("Mounted files:");
                for f in &manifest.mounted_files {
                    println!("  + {}", f.display());
                }
                if !manifest.reference_files.is_empty() {
                    println!("Reference files (read on demand):");
                    for f in &manifest.reference_files {
                        println!("  ~ {}", f.display());
                    }
                }
                println!("Excluded contexts:");
                for ex in &manifest.excluded_contexts {
                    println!("  - {ex}");
                }
                let src_label = match &manifest.prompt_source {
                    PromptSource::Embedded => "embedded".to_string(),
                    PromptSource::Ejected(p) => format!("ejected ({})", p.display()),
                };
                println!("Prompt source: {src_label}\n\n{}", manifest.prompt);
            }
        }
        Commands::Approve { id } => {
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            let mut item = load_work_item(&ws, &id)?;
            approve_work_item(&mut item)?;
            println!("Approved '{}' at stage `{}`.", id, item.readme.meta.stage);
        }
        Commands::Advance { id } => {
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            let mut item = load_work_item(&ws, &id)?;
            let next = advance_work_item(&ws, &mut item)?;
            println!("Advanced '{}' -> stage `{}`.", id, next);
        }
        Commands::Bypass { id } => {
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            let mut item = load_work_item(&ws, &id)?;
            let next = bypass_triage_gate(&ws, &mut item)?;
            println!("Bypassed playbook for '{}' -> stage `{}`.", id, next);
        }
        Commands::Rewind { id, to, reason } => {
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            let mut item = load_work_item(&ws, &id)?;
            let target: Stage = to.into();
            request_rewind(&mut item, target, &reason)?;
            println!(
                "Rewind requested for '{}' -> `{}` (wrote rewind-request.md).",
                id, target
            );
        }
        Commands::RewindResolve {
            id,
            apply,
            keep_original,
        } => {
            if apply == keep_original {
                return Err(EngineerError::InvalidTransition(
                    "specify exactly one of `--apply` or `--override`".to_string(),
                ));
            }
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            let mut item = load_work_item(&ws, &id)?;
            let stage = resolve_rewind(&mut item, apply)?;
            println!("Resolved rewind for '{}'; current stage: `{}`.", id, stage);
        }
        Commands::Verify { id, json } => {
            let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
            let item = load_work_item(&ws, &id)?;
            let report = run_layer1_verify(&ws, &item)?;
            if json {
                let rendered = serde_json::to_string_pretty(&report).map_err(|e| {
                    EngineerError::CommandFailed {
                        cmd: "verify --json".to_string(),
                        reason: e.to_string(),
                    }
                })?;
                println!("{rendered}");
            } else {
                for check in &report.repositories {
                    let result = match check.outcome {
                        VerificationOutcome::Passed => "PASSED",
                        VerificationOutcome::Failed => "FAILED",
                        VerificationOutcome::NoCommand => "NOT RUN (no verification command)",
                    };
                    println!("Layer 1 verify [{}]: {result}", check.target_repo);
                }
            }
            if let Some(check) = report.failure() {
                return Err(EngineerError::CommandFailed {
                    cmd: check.verify_cmd.clone().unwrap_or_default(),
                    reason: format!(
                        "Layer 1 verification failed in `{}` (exit {:?})",
                        check.target_repo, check.exit_code
                    ),
                });
            }
        }
        Commands::Playbook { action } => {
            match action {
                PlaybookAction::Eject { stage, force } => {
                    let ws = resolve_workspace(cli.workspace.as_deref(), &cwd, &global_cfg)?;
                    let written = eject_playbooks(&ws, stage.map(Into::into), force)?;
                    if written.is_empty() {
                        println!("All requested playbook files already exist (use --force to overwrite).");
                    } else {
                        for p in written {
                            println!("Ejected: {}", p.display());
                        }
                    }
                }
            }
        }
        Commands::Ui { port, print_link } => {
            let addr = SocketAddr::from(([127, 0, 0, 1], port));
            if print_link {
                println!("{}", engineer_server::sign_in_link(&global_cfg, addr)?);
                return Ok(());
            }
            let rt = tokio::runtime::Runtime::new().map_err(|e| EngineerError::CommandFailed {
                cmd: "tokio runtime".to_string(),
                reason: e.to_string(),
            })?;
            let result = rt.block_on(engineer_server::serve(global_cfg, addr));
            rt.shutdown_timeout(std::time::Duration::from_millis(200));
            result.map_err(|e| EngineerError::CommandFailed {
                cmd: "engineer ui".to_string(),
                reason: e.to_string(),
            })?;
        }
        Commands::Mcp => {
            let rt = tokio::runtime::Runtime::new().map_err(|e| EngineerError::CommandFailed {
                cmd: "tokio runtime".to_string(),
                reason: e.to_string(),
            })?;
            rt.block_on(engineer_mcp::serve_stdio(global_cfg, cwd))
                .map_err(|e| EngineerError::CommandFailed {
                    cmd: "engineer mcp".to_string(),
                    reason: e.to_string(),
                })?;
        }
    }

    Ok(())
}
