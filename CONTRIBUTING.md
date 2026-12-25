# Contributing to Engineer

Thank you for considering contributing to **Engineer**.

## Prerequisites

- **Rust** (`stable` toolchain via [rustup](https://rustup.rs))
- **Node.js 22+** and `npm` (for building the embedded React frontend in `web/`)
- **git**
- Optional: [`cargo-deny`](https://embarkstudios.github.io/cargo-deny/) for local supply-chain checks

## Local Development Setup

```sh
git clone https://github.com/ahadiihsan/engineer.git
cd engineer

# 1. Install and build the embedded Web UI (required before compiling engineer-server)
cd web
npm ci
npm run build
cd ..

# 2. Run the Rust test suite
cargo test --locked
```

For iterative frontend development, run the Vite dev server alongside `engineer ui`:

```sh
cd web && npm run dev
```

Open the link that `engineer ui` printed first, then `http://127.0.0.1:5173`. The dev server uses the same sign-in.

## Finding Your Way Around

- [docs/icm](docs/icm/README.md) explains the ICM workflow engine: its words, its rules, its files and its interfaces. If you change how it behaves, change the page as well.

## Checks Before Opening a Pull Request

1. **Web build & audit:**
   ```sh
   npm --prefix web run build
   npm --prefix web audit --audit-level=high
   ```
2. **Rust tests:**
   ```sh
   cargo test --locked
   ```
3. **Supply-chain policy (if `cargo-deny` is installed):**
   ```sh
   cargo deny check
   ```
4. **No secrets or personal paths:** Never commit `.env` files, keys, tokens, or local machine paths.

## Commit & PR Guidelines

- Use clear, scoped Conventional Commits (e.g. `feat(server): ...`, `fix(web): ...`, `docs: ...`).
- Keep pull requests focused on a single concern and include unit/integration tests for behavior changes.
- For security vulnerabilities, please follow [SECURITY.md](SECURITY.md) instead of opening a public issue or PR.
