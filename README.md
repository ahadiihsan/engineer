<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/public/logo-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="web/public/logo-light.png" />
    <img alt="Engineer" src="web/public/logo-light.png" height="56" />
  </picture>

  <h1>Engineer</h1>
  <p><strong>Agent-ready, ICM-grounded Engineering Control Plane.</strong></p>
  <p>One ~16 MB binary bundling the CLI, stdio MCP server, and local Web Control Plane UI — zero Electron, zero runtime dependencies.</p>

  <p>
    <a href="https://github.com/ahadiihsan/engineer/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/ahadiihsan/engineer?style=flat-square" /></a>
    <a href="https://github.com/ahadiihsan/engineer/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/ahadiihsan/engineer/ci.yml?branch=main&style=flat-square&label=CI" /></a>
    <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square" /></a>
    <img alt="Binary ~16 MB" src="https://img.shields.io/badge/binary-~16%20MB-2ea44f?style=flat-square" />
    <img alt="RAM ~17 MB" src="https://img.shields.io/badge/RAM-~17%20MB-2ea44f?style=flat-square" />
  </p>
</div>

<br />

<p align="center">
  <img src="docs/screenshots/board.png" alt="Engineer Control Plane — Kanban Board" width="100%" />
</p>

---

## ⚡ 1-Line Install (Zero Overhead)

```sh
curl -fsSL https://raw.githubusercontent.com/ahadiihsan/engineer/main/scripts/install.sh | sh
```

Or paste this single prompt into your AI coding agent (**Claude Code**, **Codex**, **Cursor**, **Antigravity**, **OpenCode**):

> *"Install and set up https://github.com/ahadiihsan/engineer on this machine, register `engineer mcp`, and initialize a workspace for this repo."*

---

## 🤖 For AI Agents (Automated Setup)

If you are an AI agent configuring `engineer` for the user, run these non-interactive steps in order:

### 1. Install & verify the binary

```sh
curl -fsSL https://raw.githubusercontent.com/ahadiihsan/engineer/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
engineer --version
```

Optional overrides:
- `ENGINEER_VERSION=v0.1.0` — pin a specific release tag (defaults to `latest`)
- `ENGINEER_INSTALL_DIR=/usr/local/bin` — override install directory (defaults to `$HOME/.local/bin`)

### 2. Register `engineer mcp` (stdio JSON-RPC)

- **Claude Code:**
  ```sh
  claude mcp add --transport stdio engineer -- engineer mcp
  ```
- **Codex:**
  ```sh
  codex mcp add engineer -- engineer mcp
  ```
- **Generic MCP client (`mcp.json` / Cursor / Antigravity / OpenCode):**
  ```json
  {
    "mcpServers": {
      "engineer": {
        "command": "engineer",
        "args": ["mcp"]
      }
    }
  }
  ```

Optional: load [skill/SKILL.md](skill/SKILL.md) as the agent's control-plane skill shim.

### 3. Initialize a workspace for the target repository

In **Add workspace**, use **Local** for an existing folder or leave the folder blank for planning. Select **GitHub** to clone a repository. Enter `owner/repo` or a GitHub HTTPS, HTTP or SSH URL. HTTP links upgrade to HTTPS. Engineer checks read access using Git, with GitHub CLI credentials available for HTTPS and SSH keys for SSH. For private repositories, use `gh auth login` with HTTPS or configure your SSH key and trusted GitHub host key. The repository name fills the workspace name. Edit the name or the default destination `~/.engineer/repos/<name>`, or browse for a different parent folder. The destination must be empty or new. Removing a workspace unregisters it and leaves the checkout and artifacts on disk.

Dev and worktrees require Git. Initializing a folder creates an empty commit on the configured branch and leaves existing files untracked. Commit the files you want to appear in new worktrees.

In **New chat**, enable **New worktree** to create an isolated checkout on first send. Pick an existing branch or enter a branch name in the branch picker. With no selection, Engineer creates a branch from the current branch. Existing linked checkouts are reused. Chat checkouts live in `~/.engineer/workspaces/<name>/.worktrees/chats/`. Changing a shared checkout can affect other chats using it. Engineer asks before switching a dirty checkout and never forces the switch.

Artifact stores live **outside** the target repository so the codebase stays clean:

```sh
REPO_DIR="$(pwd)"
WS_NAME="$(basename "$REPO_DIR")"
engineer init "$WS_NAME" \
  --artifacts "$HOME/.engineer/workspaces/$WS_NAME" \
  --target "$REPO_DIR" \
  --base-branch main
```

Add `--verify "<command>"` (e.g. `--verify "cargo test"` or `--verify "npm test"`) to enable Layer 1 automated verification.

### 4. Agent Execution Loop (MCP Tools)

1. `list_work_items` — discover active work items, stages, and gates.
2. `get_stage_context(id)` — load **only** the mounted files, target repo paths, and stage prompt (never read `excluded_contexts`).
3. `submit_stage_artifact(id, file, content)` — write stage outputs (`brief.md`, `spec.md`, `design.md`, tickets, etc.).
4. `run_verification(id)` — run Layer 1 verification and inspect `git diff` against `spec.md`.
5. `request_rewind(id, target_stage, reason)` — halt immediately if implementation or verification invalidates an upstream spec or brief.

---

## 🖼️ Product Tour

### Analytics & Pipeline Dashboard
Track active work items, playbook pipeline distribution, ticket execution, and AI token/cost usage across workspaces.

<p align="center">
  <img src="docs/screenshots/dashboard.png" alt="Engineer Control Plane — Dashboard" width="100%" />
</p>

### Workspace Chat & PRD Intake
Break down raw PRDs into atomic, vertically shippable work items or run multi-agent workspace chats directly alongside your repositories.

<p align="center">
  <img src="docs/screenshots/workspaces.png" alt="Engineer Control Plane — Workspace Chat & PRD Intake" width="100%" />
</p>

---

## ✨ Key Capabilities

| Capability | What it does |
| --- | --- |
| **Externalized Artifact Store** | Keeps briefs, specs, designs, tickets, evidence, and session logs in `~/.engineer/` + `artifacts_dir` — zero clutter in your target repo. |
| **Stage & Gate State Machine** | `triage → brief → spec → design → tickets → dev → verification → delivery`, with human approval gates, stage parity checks, and upstream rewind. |
| **Orchestrated Dev Execution** | Per-task git worktrees, work-trunk branching (`work/<item-id>`), DAG scheduling, in-app diff review, and live agent session jump-in. |
| **Local Web Control Plane** | `engineer ui` serves an embedded React 19 UI on `127.0.0.1:4321` with Kanban board, interactive PTY terminals, chat mode, and file manager. |
| **Stdio MCP Server** | `engineer mcp` exposes bounded stage context, artifact submission, verification, PRD proposals, and AES-256-GCM encrypted SQL MCP tooling. |

### Footprint

| Surface | Footprint |
| --- | --- |
| **Installed binary (SSD)** | **~16 MB** (includes embedded Web UI; no `node_modules` or Rust toolchain needed) |
| **Runtime memory (`engineer ui`)** | **~17 MB RSS** |
| **Supported prebuilt targets** | `aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` |

---

## 🚀 Human Quick Start

Launch the local Control Plane Web UI:

```sh
engineer ui
# http://127.0.0.1:4321 (use --port to override)
```

Common CLI commands:

```sh
engineer new feature FEAT-101 "Add user invites"
engineer status
engineer mount FEAT-101 --json
engineer approve FEAT-101
engineer advance FEAT-101
engineer verify FEAT-101
```

<details open>
<summary><strong>Build from source (for contributors)</strong></summary>

> **Important:** `web/dist/` is gitignored and embedded into `engineer-server` at compile time via `rust-embed`. Running `git pull && cargo run -p engineer-cli -- ui` alone only rebuilds Rust and silently keeps serving the old `web/dist/` bundle.

Prerequisites: Rust (`stable`), Node.js 22+, `git`.

**Bundled command (recommended):**

`./scripts/dev.sh` installs `web/node_modules` if missing, always rebuilds `web/dist/`, and then builds/runs/installs `engineer-cli`:

```sh
# 1. Clone and enter the repo (first time only)
git clone https://github.com/ahadiihsan/engineer.git
cd engineer

# 2. Rebuild Web UI + run locally (use this after every `git pull`)
./scripts/dev.sh            # same as: ./scripts/dev.sh ui
./scripts/dev.sh ui --port 4322

# Or rebuild Web UI + compile only
./scripts/dev.sh build

# Or rebuild Web UI + install `engineer` to PATH
./scripts/dev.sh install
```

**Manual step-by-step:**

```sh
# 1. Pull latest changes
git pull

# 2. Install frontend deps (first time or when package-lock.json changes)
npm --prefix web ci

# 3. Rebuild the embedded Web UI bundle
npm --prefix web run build

# 4. Run or install the Rust binary
cargo run -p engineer-cli -- ui
# or:
cargo install --path crates/engineer-cli --locked
```

After restarting `engineer ui`, hard-refresh the browser (`Cmd+Shift+R` / `Ctrl+Shift+R`) if cached assets persist.

</details>

---

## 🔒 Security & Privacy

- `engineer ui` binds strictly to `127.0.0.1` and enforces a localhost `Origin` guard on HTTP and WebSocket routes.
- Database credentials configured for SQL MCP are encrypted at rest with AES-256-GCM using a `0o600` master key (`master.key`, or `ENGINEER_MASTER_KEY`).
- Uploaded attachments are served with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and forced `attachment` disposition for non-raster/SVG content.
- See [SECURITY.md](SECURITY.md) for vulnerability reporting and scope.

## 🤝 Contributing & License

- Contribution guide: [CONTRIBUTING.md](CONTRIBUTING.md) · Changelog: [CHANGELOG.md](CHANGELOG.md)
- Release workflow: bump `version` in [Cargo.toml](Cargo.toml), merge to `main`, and push a matching `vX.Y.Z` tag to trigger [.github/workflows/release.yml](.github/workflows/release.yml).
- Licensed under the [MIT License](LICENSE).
