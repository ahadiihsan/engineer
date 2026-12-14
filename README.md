# Engineer

**Engineer** is an agent-ready, ICM-grounded Engineering Control Plane. It ships as a **single binary** (`engineer`) bundling the CLI, stdio MCP server, and an embedded local Web Control Plane UI—with zero runtime dependencies.

## 1-Line Install (Zero Overhead)

```sh
curl -fsSL https://raw.githubusercontent.com/ahadiihsan/engineer/main/scripts/install.sh | sh
```

Or hand this single prompt to your AI coding agent (**Claude Code**, **Codex**, **Cursor**, **Antigravity**, **OpenCode**):

> *"Install and set up https://github.com/ahadiihsan/engineer on this machine, register `engineer mcp`, and initialize a workspace for this repo."*

---

## For AI Agents (Automated Setup)

If you are an AI agent setting up `engineer` for the user, run these non-interactive steps in order:

### 1. Install and verify the binary

```sh
curl -fsSL https://raw.githubusercontent.com/ahadiihsan/engineer/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
engineer --version
```

Optional environment overrides for `install.sh`:
- `ENGINEER_VERSION=v0.1.0` — pin a specific release tag (defaults to `latest`)
- `ENGINEER_INSTALL_DIR=/usr/local/bin` — override install directory (defaults to `$HOME/.local/bin`)

### 2. Register `engineer mcp` (stdio JSON-RPC)

Configure the user's agent runtime with the `engineer mcp` stdio server:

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

Optional: load or copy [skill/SKILL.md](skill/SKILL.md) as the agent's control-plane skill shim.

### 3. Initialize a workspace for the target repository

Artifact stores live **outside** the target repository so the codebase stays clean:

```sh
REPO_DIR="$(pwd)"
WS_NAME="$(basename "$REPO_DIR")"
engineer init "$WS_NAME" \
  --artifacts "$HOME/.engineer/workspaces/$WS_NAME" \
  --target "$REPO_DIR" \
  --base-branch main
```

Add `--verify "<command>"` (for example `--verify "cargo test"` or `--verify "npm test"`) to enable Layer 1 automated verification.

### 4. Agent Execution Loop (MCP Tools)

Once connected to `engineer mcp`, execute work items using this bounded-context loop:

1. `list_work_items` — discover active work items, stages, and gates.
2. `get_stage_context(id)` — load **only** the mounted files, target repo paths, and stage prompt (never read `excluded_contexts`).
3. `submit_stage_artifact(id, file, content)` — write stage outputs (`brief.md`, `spec.md`, `design.md`, tickets, etc.).
4. `run_verification(id)` — run Layer 1 verification and inspect `git diff` against `spec.md`.
5. `request_rewind(id, target_stage, reason)` — halt immediately if implementation or verification invalidates an upstream spec or brief.

---

## Human Quick Start

Launch the local Control Plane Web UI (binds strictly to `127.0.0.1:4321`):

```sh
engineer ui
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

## Key Capabilities

- **Externalized Artifact Store:** Keeps briefs, specs, designs, tickets, evidence, and session logs outside target repositories (`~/.engineer/` + workspace `artifacts_dir`).
- **Stage & Gate State Machine:** `triage → brief → spec → design → tickets → dev → verification → delivery`, with human approval gates, stage parity checks, and upstream rewind support.
- **Orchestrated Dev Execution:** Per-task git worktrees, work-trunk branching (`work/<item-id>`), DAG scheduling, in-app diff preview/review, and live agent session jump-in.
- **Local Web Control Plane (`engineer ui`):** Embedded React 19 UI with Kanban board, interactive PTY terminals, multi-agent chat mode (Claude, Codex, OpenCode, Antigravity), and workspace file management.
- **MCP Server (`engineer mcp`):** Exposes bounded stage context, artifact submission, verification, PRD work item proposals, and AES-256-GCM encrypted SQL MCP credential tooling over stdio.

---

## Alternative Installation Methods

### Supported Prebuilt Targets ([GitHub Releases](https://github.com/ahadiihsan/engineer/releases))

- `aarch64-apple-darwin` (macOS Apple Silicon)
- `x86_64-apple-darwin` (macOS Intel)
- `x86_64-unknown-linux-gnu` (Linux x86_64)
- `aarch64-unknown-linux-gnu` (Linux ARM64)

### Build from Source

> The Web UI (`web/dist/`) is embedded into `engineer-server` at compile time via `rust-embed`, so build `web/` before installing the Rust binary.

Prerequisites: Rust (`stable`), Node.js 22+, `git`.

```sh
git clone https://github.com/ahadiihsan/engineer.git
cd engineer
npm --prefix web ci && npm --prefix web run build
cargo install --path crates/engineer-cli --locked
```

---

## Security & Privacy

- `engineer ui` binds only to `127.0.0.1` and enforces a localhost `Origin` guard on HTTP and WebSocket routes.
- Database credentials configured for SQL MCP are encrypted at rest with AES-256-GCM using a `0o600` master key (`master.key`, or `ENGINEER_MASTER_KEY`).
- Uploaded attachments are served with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and forced `attachment` disposition for non-raster/SVG content.
- See [SECURITY.md](SECURITY.md) for vulnerability reporting and scope.

## Contributing & Releasing

- Contribution guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- Changelog: [CHANGELOG.md](CHANGELOG.md)
- Release workflow: bump `version` in [Cargo.toml](Cargo.toml), push `main`, and push a matching `vX.Y.Z` tag to trigger [.github/workflows/release.yml](.github/workflows/release.yml).

## License

[MIT](LICENSE)
