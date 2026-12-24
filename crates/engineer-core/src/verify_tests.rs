use std::path::Path;
use std::process::Command;

use tempfile::TempDir;

use super::*;
use crate::config::init_workspace;
use crate::execution::{load_execution_state, save_execution_state, WorkItemExecutionState};
use crate::state::{advance_work_item, create_work_item, Stage, WorkType};

const BRANCH: &str = "work/FEAT-1";

struct Setup {
    _tmp: TempDir,
    ws: WorkspaceConfig,
    item: WorkItem,
}

fn run_git(repo: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
        .args(args)
        .current_dir(repo)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

impl Setup {
    /// An item at verification with one finished ticket in `app`.
    fn new(verify_cmd: Option<&str>) -> Self {
        let tmp = TempDir::new().unwrap();
        let repo = tmp.path().join("app");
        std::fs::create_dir(&repo).unwrap();
        run_git(&repo, &["init", "-q", "-b", "main"]);
        run_git(&repo, &["commit", "-q", "--allow-empty", "-m", "base"]);
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            &repo,
            "main",
            verify_cmd.map(str::to_owned),
            &tmp.path().join("config.yaml"),
        )
        .unwrap();
        let mut item = create_work_item(&ws, "FEAT-1", "Checked", WorkType::Feature).unwrap();
        item.readme.meta.stage = Stage::Verification;
        item.save_readme().unwrap();
        let setup = Self {
            _tmp: tmp,
            ws,
            item,
        };
        setup.add_ticket("T1", "app");
        setup
    }

    fn repo(&self) -> &Path {
        &self.ws.targets[0].path
    }

    fn add_ticket(&self, id: &str, repo: &str) {
        let tickets = self.item.dir.join("tickets");
        std::fs::create_dir_all(&tickets).unwrap();
        let ticket = format!(
            "---\nid: {id}\nparent: FEAT-1\nstatus: done\ntarget_repo: {repo}\n---\n\n# {id}\n"
        );
        std::fs::write(tickets.join(format!("{id}.md")), ticket).unwrap();
    }

    /// Commits `file` on the item's branch, leaving the checkout on `main` without it.
    fn merge_on_branch(&self, file: &str) {
        let repo = self.repo();
        if !run_git(repo, &["branch", "--list", BRANCH]).is_empty() {
            run_git(repo, &["switch", "-q", BRANCH]);
        } else {
            run_git(repo, &["switch", "-q", "-c", BRANCH]);
        }
        std::fs::write(repo.join(file), "").unwrap();
        run_git(repo, &["add", file]);
        run_git(repo, &["commit", "-q", "-m", file]);
        run_git(repo, &["switch", "-q", "main"]);
        self.record_branch("app");
    }

    fn record_branch(&self, repository: &str) {
        let state = WorkItemExecutionState {
            work_trunks: [(repository.to_string(), BRANCH.to_string())].into(),
            ..Default::default()
        };
        save_execution_state(&self.item.dir, &state).unwrap();
    }

    fn verify(&self) -> VerificationReport {
        run_layer1_verify(&self.ws, &self.item).unwrap()
    }

    fn report_file(&self) -> String {
        std::fs::read_to_string(self.item.dir.join("verification-report.md")).unwrap()
    }

    fn refusal(&mut self) -> String {
        let err = advance_work_item(&self.ws, &mut self.item).unwrap_err();
        assert_eq!(self.item.readme.meta.stage, Stage::Verification);
        err.to_string()
    }

    fn assert_delivers(&mut self) {
        let stage = advance_work_item(&self.ws, &mut self.item).unwrap();
        assert_eq!(stage, Stage::Delivery);
    }
}

#[test]
fn the_check_runs_on_the_branch_with_the_merged_work() {
    let mut setup = Setup::new(Some("test -f feature && ! test -f leftover"));
    setup.merge_on_branch("feature");
    std::fs::write(setup.repo().join("leftover"), "").unwrap();

    let report = setup.verify();

    assert_eq!(report.outcome, VerificationOutcome::Passed);
    let check = &report.repositories[0];
    assert_eq!(check.branch.as_deref(), Some(BRANCH));
    assert!(check.diff_stat.contains("feature"), "{}", check.diff_stat);
    assert!(setup.report_file().contains("branch `work/FEAT-1` at"));
    // The user's checkout is untouched and the temporary one is gone.
    assert_eq!(run_git(setup.repo(), &["branch", "--show-current"]), "main");
    let worktrees = run_git(setup.repo(), &["worktree", "list"]);
    assert_eq!(worktrees.lines().count(), 1, "{worktrees}");
    setup.assert_delivers();
}

#[test]
fn work_merged_after_the_check_must_be_checked_again() {
    let mut setup = Setup::new(Some("! test -f broken"));
    setup.merge_on_branch("feature");
    setup.verify();
    setup.merge_on_branch("broken");

    assert!(setup.refusal().contains("changed since"));
    assert_eq!(setup.verify().outcome, VerificationOutcome::Failed);
    assert!(setup.refusal().contains("failed for `app`"));
}

#[test]
fn a_changed_command_must_run_before_delivery() {
    let mut setup = Setup::new(Some("true"));
    setup.verify();
    setup.ws.targets[0].verify_cmd = Some("false".to_string());

    assert!(setup.refusal().contains("has not been verified"));
}

#[test]
fn a_repository_without_a_command_is_not_reported_as_passed() {
    for command in [None, Some("  ")] {
        let mut setup = Setup::new(command);
        let report = setup.verify();

        assert_eq!(report.outcome, VerificationOutcome::NoCommand);
        assert_eq!(report.unchecked(), ["app"]);
        assert_eq!(report.repositories[0].exit_code, None);
        assert!(setup.report_file().contains("NOT RUN"));
        assert!(!setup.report_file().contains("PASSED"));

        // There is nothing to run, so it may be delivered, and the log says so.
        setup.assert_delivers();
        let log = &setup.item.readme.body;
        assert!(
            log.contains("Not verified, no command is set: `app`"),
            "{log}"
        );
    }
}

#[test]
fn every_repository_with_work_is_checked() {
    let mut setup = Setup::new(Some("true"));
    let other = setup._tmp.path().join("api");
    std::fs::create_dir(&other).unwrap();
    let mut target = setup.ws.targets[0].clone();
    target.name = "api".to_string();
    target.path = other;
    target.verify_cmd = Some("echo api is broken; exit 3".to_string());
    setup.ws.targets.push(target);
    setup.add_ticket("T2", "api");

    let report = setup.verify();

    assert_eq!(report.outcome, VerificationOutcome::Failed);
    let failure = report.failure().unwrap();
    assert_eq!(
        (failure.target_repo.as_str(), failure.exit_code),
        ("api", Some(3))
    );
    assert_eq!(report.repositories[0].outcome, VerificationOutcome::Passed);
    assert!(setup.report_file().contains("api is broken"));
    assert!(setup.refusal().contains("failed for `api`"));
}

#[test]
fn a_result_only_counts_for_the_files_that_were_checked() {
    let mut setup = Setup::new(Some("true"));
    let file = setup.repo().join("work.txt");
    std::fs::write(&file, "one").unwrap();
    let status = run_git(setup.repo(), &["status", "--porcelain"]);
    setup.verify();
    assert_eq!(run_git(setup.repo(), &["status", "--porcelain"]), status);

    std::fs::write(&file, "two").unwrap();
    assert!(setup.refusal().contains("changed since"));

    // Committing exactly what was checked changes nothing about the result.
    std::fs::write(&file, "one").unwrap();
    run_git(setup.repo(), &["add", "work.txt"]);
    run_git(setup.repo(), &["commit", "-q", "-m", "work"]);
    setup.assert_delivers();
}

#[test]
fn an_edit_during_the_check_is_not_taken_as_checked() {
    let mut setup = Setup::new(Some("echo later > work.txt"));
    assert_eq!(setup.verify().outcome, VerificationOutcome::Passed);
    assert!(setup.refusal().contains("changed since"));
}

#[test]
fn a_merged_and_deleted_branch_only_keeps_its_result_for_the_same_files() {
    let mut setup = Setup::new(Some("test -f feature"));
    setup.merge_on_branch("feature");
    setup.verify();
    setup.merge_on_branch("unchecked");
    run_git(setup.repo(), &["merge", "-q", BRANCH]);
    run_git(setup.repo(), &["branch", "-D", BRANCH]);
    assert!(setup.refusal().contains("changed since"));

    run_git(setup.repo(), &["reset", "-q", "--hard", "HEAD~1"]);
    setup.assert_delivers();
}

#[test]
fn uncommitted_changes_on_the_branch_stop_the_check() {
    let mut setup = Setup::new(Some("true"));
    setup.merge_on_branch("feature");
    setup.verify();
    let worktree = setup._tmp.path().join("chat");
    let path = worktree.to_string_lossy();
    run_git(setup.repo(), &["worktree", "add", "-q", &path, BRANCH]);
    std::fs::write(worktree.join("unsaved"), "").unwrap();

    let err = run_layer1_verify(&setup.ws, &setup.item).unwrap_err();
    assert!(err.to_string().contains("uncommitted changes"), "{err}");
    assert!(setup.refusal().contains("uncommitted changes"));
}

#[test]
fn an_unused_branch_does_not_hide_work_in_the_checkout() {
    let setup = Setup::new(Some("test -f feature"));
    run_git(setup.repo(), &["branch", BRANCH]);
    setup.record_branch("app");
    std::fs::write(setup.repo().join("feature"), "").unwrap();

    let report = setup.verify();
    assert_eq!(report.outcome, VerificationOutcome::Passed);
    assert_eq!(report.repositories[0].branch, None);
}

#[test]
fn the_branch_of_an_older_item_is_found() {
    let setup = Setup::new(Some("test -f feature"));
    setup.merge_on_branch("feature");
    // Recorded without the repository name, or not at all.
    setup.record_branch("");
    assert_eq!(setup.verify().outcome, VerificationOutcome::Passed);
    std::fs::remove_file(setup.item.dir.join("execution_state.yaml")).unwrap();
    assert_eq!(setup.verify().outcome, VerificationOutcome::Passed);
}

#[test]
fn work_on_an_unmerged_ticket_branch_stops_delivery() {
    let mut setup = Setup::new(None);
    setup.merge_on_branch("feature");
    run_git(
        setup.repo(),
        &["switch", "-q", "-c", "tasks/FEAT-1/T1", BRANCH],
    );
    run_git(
        setup.repo(),
        &["commit", "-q", "--allow-empty", "-m", "more"],
    );
    run_git(setup.repo(), &["switch", "-q", "main"]);
    let mut state = load_execution_state(&setup.item.dir).unwrap();
    let ticket = state.tickets.entry("T1".to_string()).or_default();
    ticket.work_branch = Some("tasks/FEAT-1/T1".to_string());
    save_execution_state(&setup.item.dir, &state).unwrap();

    // The merged tickets can be checked while this one is still being worked on.
    assert_eq!(setup.verify().outcome, VerificationOutcome::NoCommand);
    let refusal = setup.refusal();
    assert!(
        refusal.contains("`T1`") && refusal.contains("not merged"),
        "{refusal}"
    );
    run_git(setup.repo(), &["branch", "-D", "tasks/FEAT-1/T1"]);
    setup.assert_delivers();
}

#[test]
fn uncommitted_work_of_a_ticket_stops_delivery() {
    let mut setup = Setup::new(None);
    setup.merge_on_branch("feature");
    let branch = "tasks/FEAT-1/T1";
    let worktree = setup._tmp.path().join("ticket");
    let path = worktree.to_string_lossy();
    run_git(
        setup.repo(),
        &["worktree", "add", "-q", "-b", branch, &path, BRANCH],
    );
    std::fs::write(worktree.join("forgotten"), "").unwrap();
    let mut state = load_execution_state(&setup.item.dir).unwrap();
    let ticket = state.tickets.entry("T1".to_string()).or_default();
    ticket.work_branch = Some(branch.to_string());
    save_execution_state(&setup.item.dir, &state).unwrap();

    let refusal = setup.refusal();
    assert!(
        refusal.contains(branch) && refusal.contains("uncommitted"),
        "{refusal}"
    );
}

#[test]
fn ecplanes_own_records_inside_the_repository_do_not_count_as_changes() {
    let mut setup = Setup::new(Some("true"));
    setup.ws.targets[0].path = setup._tmp.path().to_path_buf();
    run_git(setup._tmp.path(), &["init", "-q", "-b", "main"]);
    std::fs::remove_dir_all(setup._tmp.path().join("app")).unwrap();

    setup.verify();
    std::fs::write(setup._tmp.path().join("code"), "").unwrap();
    assert!(setup.refusal().contains("changed since"));
    setup.verify();
    setup.assert_delivers();
}

#[test]
fn a_part_of_a_repository_is_checked_in_its_own_folder() {
    let mut setup = Setup::new(Some("test -f here"));
    std::fs::create_dir_all(setup.repo().join("services/api")).unwrap();
    setup.merge_on_branch("services/api/here");
    std::fs::create_dir_all(setup.repo().join("services/api")).unwrap();
    setup.ws.targets[0].path = setup.repo().join("services/api");

    assert_eq!(setup.verify().outcome, VerificationOutcome::Passed);
    setup.assert_delivers();
}

#[test]
fn a_ticket_for_an_unknown_repository_says_what_to_do() {
    let mut setup = Setup::new(Some("true"));
    setup.add_ticket("T2", "renamed");
    let refusal = setup.refusal();
    assert!(
        refusal.contains("`T2.md`") && refusal.contains("`renamed`"),
        "{refusal}"
    );
}

#[test]
fn a_failure_is_kept_when_the_report_cannot_be_written() {
    let mut setup = Setup::new(Some("true"));
    setup.verify();
    setup.ws.targets[0].verify_cmd = Some("false".to_string());
    let report = setup.item.dir.join("verification-report.md");
    std::fs::remove_file(&report).unwrap();
    std::fs::create_dir(&report).unwrap();

    assert!(run_layer1_verify(&setup.ws, &setup.item).is_err());
    assert!(setup.refusal().contains("failed for `app`"));
}

#[test]
fn a_folder_without_git_is_checked_as_it_is() {
    let mut setup = Setup::new(Some("test -f notes"));
    std::fs::remove_dir_all(setup.repo().join(".git")).unwrap();
    std::fs::write(setup.repo().join("notes"), "").unwrap();

    assert!(setup.refusal().contains("has not been verified"));
    assert_eq!(setup.verify().outcome, VerificationOutcome::Passed);
    setup.assert_delivers();
}

#[test]
fn a_workspace_without_repositories_has_nothing_to_check() {
    let mut setup = Setup::new(Some("false"));
    setup.ws.targets.clear();

    let err = run_layer1_verify(&setup.ws, &setup.item).unwrap_err();
    assert!(err.to_string().contains("no repository"), "{err}");
    setup.assert_delivers();
}
