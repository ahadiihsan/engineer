# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-14

### Added
- **CLI (`engineer`):** Workspace initialization, work item lifecycle (`triage → brief → spec → design → tickets → dev → verification → delivery`), context mounting (`mount`), rewind requests, Layer 1 verification, playbook ejection, local Web UI (`ui`), and stdio MCP server (`mcp`).
- **Local Web Control Plane (`engineer-server` + `web/`):** Embedded React 19 / Tailwind CSS v4 UI with Kanban board, artifact editor, rich Markdown/Mermaid preview, interactive PTY sessions, chat mode (Claude, Codex, OpenCode, Antigravity), task execution orchestration with git worktrees and in-app diff review, workspace file manager, and agent usage/limits dashboard.
- **MCP Server (`engineer-mcp`):** Bounded stage context tools, artifact submission, ticket verification, PRD work item proposal, and AES-256-GCM encrypted SQL MCP credential bridge.
- **Security & Release Infrastructure:** Localhost-only binding and origin guard, sandboxed attachment headers (`nosniff`, CSP sandbox, forced `attachment` for SVGs/non-images), stdin-based OAuth headers for quota checks, DB error secret redaction, `cargo-deny` supply-chain policy, and GitHub Actions CI + cross-platform release workflows.
