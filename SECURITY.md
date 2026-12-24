# Security Policy

## Reporting a Vulnerability

Please do not open a public issue for a security vulnerability.

Report security issues privately via GitHub: **Security → Report a vulnerability** on this repository. Include:

- A description of the vulnerability and its impact;
- Steps or a proof of concept to reproduce it;
- The commit or release version tested.

You will receive an acknowledgement within 5 working days. Fixes are coordinated privately before public disclosure.

## Supported Versions

Only the latest release and `main` branch are supported.

## Scope

In scope:

- `engineer-server` HTTP/WebSocket control plane, origin guard, and attachment serving;
- `engineer-core` AES-256-GCM plugin secret storage, work item/session path handling, and verification runner;
- `engineer-mcp` stdio MCP server, plugin execution and the official SQL MCP package;
- `web/` frontend Markdown/Mermaid sanitization and UI behavior.

Out of scope:

- Localhost-only trust boundary assumptions (`127.0.0.1` binding without multi-user authentication; the control plane is designed for single-user local execution);
- Vulnerabilities in third-party CLI tools invoked by the user (`claude`, `codex`, `opencode`, `agy`, `gcloud`, `gh`).
