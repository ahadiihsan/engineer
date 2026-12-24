use std::path::Path;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::*;

struct Setup {
    tmp: TempDir,
    folders: AgentFolders,
}

impl Setup {
    /// A task that works in `repo`, whose records are in `artifacts/item`.
    fn new() -> Self {
        let tmp = TempDir::new().unwrap();
        for dir in [
            "repo/src",
            "library",
            "service",
            "artifacts/item",
            "private",
        ] {
            std::fs::create_dir_all(tmp.path().join(dir)).unwrap();
        }
        let at = |dir: &str| tmp.path().join(dir);
        let folders = AgentFolders {
            cwd: at("repo"),
            sources: vec![at("library")],
            readable: vec![at("service")],
            item_dir: at("artifacts/item"),
            artifacts_dir: at("artifacts"),
        };
        Self { tmp, folders }
    }

    fn path(&self, relative: &str) -> String {
        self.tmp
            .path()
            .join(relative)
            .to_string_lossy()
            .into_owned()
    }

    fn approves(&self, tool: &str, input: Value) -> bool {
        self.approves_at(ChatApprovalLevel::AutoEdits, tool, input)
    }

    fn approves_at(&self, level: ChatApprovalLevel, tool: &str, input: Value) -> bool {
        should_auto_approve(level, &self.folders, tool, &input)
    }

    fn writes(&self, relative: &str) -> bool {
        self.approves("Write", json!({ "file_path": self.path(relative) }))
    }

    fn reads(&self, relative: &str) -> bool {
        self.approves("Read", json!({ "file_path": self.path(relative) }))
    }
}

#[test]
fn edits_inside_the_source_folders_need_no_approval() {
    let setup = Setup::new();
    assert!(setup.writes("repo/src/main.rs"));
    assert!(setup.writes("repo/new/folder/file.rs"));
    assert!(setup.writes("library/lib.rs"));
    assert!(setup.approves("Edit", json!({ "file_path": "src/main.rs" })));
    assert!(setup.approves(
        "NotebookEdit",
        json!({ "notebook_path": setup.path("repo/a.ipynb") })
    ));
    assert!(setup.reads("artifacts/item/brief.md"));
}

#[test]
fn files_outside_the_folders_need_approval() {
    let setup = Setup::new();
    for file in ["private/key", "repo-other/file"] {
        assert!(!setup.writes(file), "write {file}");
        assert!(!setup.reads(file), "read {file}");
    }
    // The rest of the workspace may be read, but not changed.
    for file in ["service/main.rs", "artifacts/other/brief.md"] {
        assert!(!setup.writes(file), "write {file}");
        assert!(setup.reads(file), "read {file}");
    }
    for path in [
        "../private/key",
        "src/../../private/key",
        "~/.ssh/config",
        "file:///etc/hosts",
        "",
    ] {
        assert!(
            !setup.approves("Write", json!({ "file_path": path })),
            "{path}"
        );
        assert!(
            !setup.approves("Read", json!({ "file_path": path })),
            "{path}"
        );
    }
}

#[cfg(unix)]
#[test]
fn links_are_followed_before_deciding() {
    use std::os::unix::fs::symlink;
    let setup = Setup::new();
    symlink(setup.path("private"), setup.path("repo/out")).unwrap();
    symlink(setup.path("private/missing"), setup.path("repo/dangling")).unwrap();
    symlink(setup.path("repo/src"), setup.path("repo/inner")).unwrap();
    assert!(!setup.writes("repo/out/key"));
    assert!(!setup.writes("repo/dangling"));
    assert!(!setup.writes("repo/dangling/"));
    assert!(!setup.writes("repo/dangling/."));
    assert!(setup.writes("repo/inner/main.rs"));

    symlink(setup.path("repo"), setup.path("alias")).unwrap();
    assert!(setup.writes("alias/src/main.rs"));
}

#[test]
fn ecplanes_own_records_need_approval_to_change() {
    let setup = Setup::new();
    assert!(!setup.writes("artifacts/item/run.yaml"));
    assert!(!setup.writes("artifacts/config.yaml"));

    // The records may be inside a source folder.
    let folders = AgentFolders {
        cwd: setup.tmp.path().to_path_buf(),
        ..setup.folders.clone()
    };
    let write = |file: &str| {
        let input = json!({ "file_path": setup.path(file) });
        should_auto_approve(ChatApprovalLevel::AutoEdits, &folders, "Write", &input)
    };
    assert!(write("repo/src/main.rs"));
    assert!(!write("artifacts/item/run.yaml"));
    assert!(!write("artifacts/config.yaml"));

    // A task's worktree is kept among the records, but its files are source files.
    let worktree = setup.tmp.path().join("artifacts/.worktrees/T1");
    std::fs::create_dir_all(&worktree).unwrap();
    let folders = AgentFolders {
        cwd: worktree,
        ..setup.folders.clone()
    };
    let write = |file: &str| {
        let input = json!({ "file_path": setup.path(file) });
        should_auto_approve(ChatApprovalLevel::AutoEdits, &folders, "Write", &input)
    };
    assert!(write("artifacts/.worktrees/T1/main.rs"));
    assert!(!write("artifacts/.worktrees/T2/main.rs"));
}

/// Board agents are told to write their documents into the item's folder.
#[test]
fn a_board_agent_writes_documents_but_not_the_items_state() {
    let setup = Setup::new();
    let item_dir = setup.tmp.path().join("artifacts/active-work/FEAT-1");
    std::fs::create_dir_all(item_dir.join("tickets")).unwrap();
    for cwd in [item_dir.clone(), setup.folders.cwd.clone()] {
        let folders = AgentFolders {
            cwd,
            item_dir: item_dir.clone(),
            ..setup.folders.clone()
        };
        let write = |file: &str| {
            let input = json!({ "file_path": item_dir.join(file) });
            should_auto_approve(ChatApprovalLevel::AutoEdits, &folders, "Write", &input)
        };
        for document in ["brief.md", "tickets/ticket-01.md", "evidence/01-logs.txt"] {
            assert!(write(document), "{document}");
        }
        // An existing ticket holds its own status, such as `done`.
        std::fs::write(item_dir.join("tickets/ticket-00.md"), "status: ready").unwrap();
        assert!(!write("tickets/ticket-00.md"));
        for state in [
            "README.md",
            "readme.md",
            "execution_state.yaml",
            "sessions/index.json",
            ".claude/settings.json",
        ] {
            assert!(!write(state), "{state}");
        }
        assert!(!write(
            setup.path("artifacts/active-work/FEAT-2/brief.md").as_str()
        ));
    }
}

#[test]
fn settings_that_can_run_commands_need_approval_to_change() {
    let setup = Setup::new();
    for file in [
        ".git/hooks/pre-commit",
        ".GIT/config",
        "sub/.git",
        ".claude/settings.json",
        ".codex/config.toml",
        ".mcp.json",
        ".vscode/tasks.json",
        // macOS opens these as `.vscode` and `.husky`.
        ".v\u{17f}code/tasks.json",
        ".hus\u{212a}y/pre-commit",
        "opencode.json",
        "opencode.jsonc",
        ".commandcode/settings.json",
        ".envrc",
    ] {
        assert!(!setup.writes(&format!("repo/{file}")), "{file}");
    }
    assert!(setup.reads("repo/.git/config"));
    assert!(setup.writes("repo/.gitignore"));
    assert!(setup.writes("repo/.github/notes.md"));
}

#[test]
fn every_file_of_a_request_counts() {
    let setup = Setup::new();
    let change = |path: &str| json!({ "path": setup.path(path), "diff": "+ /etc/hosts" });
    let ok = json!({ "changes": [change("repo/a"), change("repo/b")] });
    let mixed = json!({ "changes": [change("repo/a"), change("private/b")] });
    let moved = json!({ "changes": [{
        "path": setup.path("repo/a"),
        "kind": { "type": "update", "move_path": setup.path("private/a") },
    }] });
    assert!(setup.approves("edit", ok));
    assert!(!setup.approves("edit", mixed));
    assert!(!setup.approves("edit", moved));
}

/// Some agents send flags such as `IsSkillFile` next to the path.
#[test]
fn flags_that_sound_like_paths_are_not_paths() {
    let setup = Setup::new();
    let input = |path: &str| json!({ "AbsolutePath": setup.path(path), "IsSkillFile": false });
    assert!(setup.approves("view_file", input("repo/a")));
    assert!(!setup.approves("view_file", input("private/a")));
}

#[test]
fn requests_that_name_no_file_need_approval() {
    let setup = Setup::new();
    for tool in ["Write", "Edit", "Read"] {
        assert!(!setup.approves(tool, json!({})), "{tool}");
        assert!(!setup.approves(tool, Value::Null), "{tool}");
        assert!(!setup.approves(tool, json!({ "file_path": 7 })), "{tool}");
    }
}

#[test]
fn searches_stay_inside_the_folders() {
    let setup = Setup::new();
    assert!(setup.approves("Grep", json!({ "pattern": "/api/.*" })));
    assert!(setup.approves("Glob", json!({ "pattern": "src/**/*.rs" })));
    assert!(setup.approves("Glob", json!({ "pattern": "./src/**/*.{ts,tsx}" })));
    assert!(setup.approves("Glob", json!({ "pattern": "./{src,tests}/**" })));
    assert!(setup.approves(
        "Grep",
        json!({ "pattern": "x", "path": setup.path("repo/src") })
    ));
    assert!(!setup.approves(
        "Grep",
        json!({ "pattern": "x", "path": setup.path("private") })
    ));
    for pattern in [
        "/etc/*",
        "../private/*",
        "~/.ssh/*",
        "{/etc,src}/*",
        "{.,x}./*",
        "{a,{b,.}}./*",
        "{src,}/etc/*",
        "@(..|x)/*",
        "{unclosed/*",
        "{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}",
    ] {
        assert!(
            !setup.approves("Glob", json!({ "pattern": pattern })),
            "{pattern}"
        );
    }
}

#[test]
fn commands_and_unknown_tools_need_approval() {
    let setup = Setup::new();
    let file = setup.path("repo/a");
    assert!(!setup.approves("Bash", json!({ "command": "ls", "path": file })));
    assert!(!setup.approves("read", json!({ "command": "cat a", "path": file })));
    assert!(!setup.approves("mcp__files__write_file", json!({ "path": file })));
}

/// These agents name their tool in a title they write themselves.
#[test]
fn acp_requests_must_say_what_they_do_and_where() {
    let setup = Setup::new();
    let ask = |title: &str, call: Value| {
        should_auto_approve_acp(ChatApprovalLevel::AutoEdits, &setup.folders, title, &call)
    };
    let inside = json!([{ "path": setup.path("repo/a") }]);
    let outside = json!([{ "path": setup.path("private/a") }]);
    assert!(ask("edit", json!({ "kind": "edit", "locations": inside })));
    assert!(ask(
        "read",
        json!({ "rawInput": { "filePath": setup.path("repo/a") } })
    ));
    assert!(ask(
        "edit",
        json!({ "arguments": json!({ "filepath": setup.path("repo/a") }).to_string() })
    ));

    assert!(!ask(
        "edit",
        json!({ "kind": "edit", "locations": outside })
    ));
    assert!(!ask(
        "edit",
        json!({ "locations": inside, "rawInput": { "filepath": setup.path("private/a") } })
    ));
    assert!(!ask(
        "edit",
        json!({ "locations": inside, "content": [{ "type": "diff", "path": setup.path("private/a") }] })
    ));
    assert!(!ask(
        "read",
        json!({ "kind": "execute", "locations": inside })
    ));
    assert!(!ask(
        "read",
        json!({ "kind": "edit", "locations": [{ "path": setup.path("repo/.git/config") }] })
    ));
    assert!(!ask("edit", json!({ "kind": "edit" })));
    assert!(!ask(
        "edit",
        json!({ "locations": inside, "rawInput": "*** Update File: /etc/hosts" })
    ));
    assert!(!ask(
        "edit",
        json!({ "locations": inside, "rawInput": {}, "arguments": { "path": setup.path("private/a") } })
    ));
    assert!(!ask(
        "glob",
        json!({ "locations": inside, "rawInput": { "pattern": "/etc/*" } })
    ));
    assert!(!ask(
        "grep",
        json!({ "kind": "search", "rawInput": { "pattern": "x" } })
    ));
}

#[test]
fn the_other_levels_do_not_look_at_files() {
    let setup = Setup::new();
    let inside = json!({ "file_path": setup.path("repo/a") });
    let outside = json!({ "file_path": setup.path("private/a") });
    assert!(!setup.approves_at(ChatApprovalLevel::Ask, "Read", inside));
    assert!(setup.approves_at(ChatApprovalLevel::Auto, "Write", outside));
}

#[test]
fn folders_that_do_not_exist_approve_nothing() {
    let missing = Path::new("/nonexistent/repo").to_path_buf();
    let folders = AgentFolders {
        cwd: missing.clone(),
        sources: Vec::new(),
        readable: Vec::new(),
        item_dir: missing.clone(),
        artifacts_dir: missing,
    };
    let input = json!({ "file_path": "/nonexistent/repo/a" });
    assert!(!should_auto_approve(
        ChatApprovalLevel::AutoEdits,
        &folders,
        "Write",
        &input
    ));
}
