# Engineer

**Engineer** is an ICM-grounded Engineering Control Plane for structured, agent-driven software development. It ships as a single binary (`engineer`) containing the CLI, stdio MCP server, and an embedded local Web Control Plane UI.

## Key Capabilities

- **Externalized Artifact Store:** Keeps briefs, specs, designs, tickets, evidence, and session logs outside target repositories (`~/.engineer/` + workspace `artifacts_dir`).
- **Stage & Gate State Machine:** `triage → brief → spec → design → tickets → dev → verification → delivery`, with human approval gates, stage parity checks, and upstream rewind support.
- **Orchestrated Dev Execution:** Per-task git worktrees, work-trunk branching (`work/<item-id>`), DAG scheduling, in-app diff preview/review, and live agent session jump-in.
- **Local Web Control Plane (`engineer ui`):** Binds strictly to `127.0.0.1` (default port `4321`) with embedded React UI, interactive PTY terminals, chat mode, and workspace file management.
- **MCP Server (`engineer mcp`):** Exposes bounded stage context, artifact submission, verification, and encrypted SQL MCP credential tooling over stdio.

---

## Installation

### Option 1: Prebuilt Release Binary (Recommended)

Download the archive for your platform from [GitHub Releases](https://github.com/ahadiihsan/engineer/releases), verify its SHA-256 checksum against `SHA256SUMS.txt`, and place `engineer` on your `PATH`:

```sh
# Example for macOS Apple Silicon (replace v0.1.0 and target triple as needed)
curl -fsSLO https://github.com/ahadiihsan/engineer/releases/download/v0.1.0/engineer-v0.1.0-aarch64-apple-darwin.tar.gz
curl -fsSLO https://github.com/ahadiihsan/engineer/releases/download/v0.1.0/SHA256SUMS.txt
shasum -a 256 -c SHA256SUMS.txt --ignore-missing

tar -xzf engineer-v0.1.0-aarch64-apple-darwin.tar.gz
mkdir -p ~/.local/bin
mv engineer ~/.local/bin/engineer
```

Supported release targets:
- `aarch64-apple-darwin` (macOS Apple Silicon)
- `x86_64-apple-darwin` (macOS Intel)
- `x86_64-unknown-linux-gnu` (Linux x86_64)
- `aarch64-unknown-linux-gnu` (Linux ARM64)

### Option 2: Build from Source

> **Important:** The Web UI (`web/dist/`) is embedded into `engineer-server` at compile time via `rust-embed`, so you must build `web/` before installing the Rust binary.

Prerequisites: Rust toolchain (`stable`), Node.js 22+, and `git`.

```sh
git clone https://github.com/ahadiihsan/engineer.git
cd engineer

# 1. Build the embedded Web UI assets
cd web
npm ci
npm run build
cd ..

# 2. Build and install the `engineer` CLI binary
cargo install --path crates/engineer-cli --locked
```

Verify installation:

```sh
engineer --version
```

---

## Quick Start

1. **Initialize a workspace** (pointing `artifacts` outside your target repo):

   ```sh
   engineer init my-project \
     --artifacts ~/engineer-workspaces/my-project \
     --target /path/to/your/repo \
     --base-branch main \
     --verify "cargo test"
   ```

2. **Launch the local Control Plane Web UI:**

   ```sh
   engineer ui
   # Opens on http://127.0.0.1:4321 (use --port to override)
   ```

3. **Connect an IDE or CLI coding agent via MCP (`engineer mcp`):**

   Configure your agent's MCP settings to run `engineer mcp` in stdio mode, or pair it with [skill/SKILL.md](skill/SKILL.md).

4. **Common CLI commands:**

   ```sh
   engineer new feature FEAT-101 "Add user invites"
   engineer status
   engineer mount FEAT-101 --json
   engineer approve FEAT-101
   engineer advance FEAT-101
   engineer verify FEAT-101
   ```

---

## Security & Privacy

- `engineer ui` binds only to `127.0.0.1` and enforces a localhost `Origin` guard on HTTP and WebSocket routes.
- Database credentials configured for SQL MCP are encrypted at rest with AES-256-GCM using a `0o600` master key (`master.key`, or `ENGINEER_MASTER_KEY`).
- Uploaded attachments are served with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and forced `attachment` disposition for non-raster/SVG content.
- See [SECURITY.md](SECURITY.md) for vulnerability reporting and scope.

---

## Releasing

1. Ensure `main` is green (`npm --prefix web run build`, `cargo test --locked`, `cargo deny check`).
2. Bump `[workspace.package].version` in [Cargo.toml](Cargo.toml) (and [web/package.json](web/package.json) if applicable) and commit to `main`.
3. Push `main` and push a matching tag `vX.Y.Z`:

   ```sh
   git push -u origin main
   git tag -a v0.1.0 -m "Release v0.1.0"
   git push origin v0.1.0
   ```

   Pushing `v*` triggers [.github/workflows/release.yml](.github/workflows/release.yml), which verifies the tag matches `Cargo.toml` on `main`, runs tests, builds release binaries with the embedded Web UI, and publishes the GitHub Release with `SHA256SUMS.txt`.

## License

[MIT](LICENSE)
