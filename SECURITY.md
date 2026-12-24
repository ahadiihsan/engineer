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

- `engineer-server` HTTP/WebSocket control plane: sign-in with the access key, host and origin checks, content policy, and attachment serving;
- `engineer-core` AES-256-GCM database credential storage (`sql_mcp`), work item/session path handling, and verification runner;
- `engineer-mcp` stdio MCP server and SQL MCP bridge;
- `web/` frontend Markdown/Mermaid sanitization and UI behavior.

Out of scope:

- Programs running as the same user. They can read the access key file (`ui.key`) and everything else the user can. Other users on the machine, sandboxed programs without access to that file, and websites are in scope;
- Vulnerabilities in third-party CLI tools invoked by the user (`claude`, `codex`, `opencode`, `agy`, `gcloud`, `gh`).
