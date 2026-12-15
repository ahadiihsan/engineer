#!/usr/bin/env sh
set -eu

REPO_ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$REPO_ROOT"

ensure_web_deps() {
  # node_modules/.package-lock.json is rewritten by every npm install/ci, so a
  # newer package-lock.json (e.g. after a git pull) means deps are stale.
  if [ ! -f "web/node_modules/.package-lock.json" ] ||
    [ "web/package-lock.json" -nt "web/node_modules/.package-lock.json" ]; then
    echo "[dev] Installing web dependencies..."
    npm --prefix web ci
  fi
}

build_web() {
  ensure_web_deps
  echo "[dev] Building Web UI (web/dist/)..."
  npm --prefix web run build
}

cmd="${1:-ui}"
if [ "$#" -gt 0 ]; then
  shift
fi

case "$cmd" in
  build)
    build_web
    echo "[dev] Building engineer-cli..."
    cargo build -p engineer-cli "$@"
    ;;
  install)
    build_web
    echo "[dev] Installing engineer-cli to Cargo bin..."
    cargo install --path crates/engineer-cli --locked "$@"
    ;;
  ui)
    build_web
    echo "[dev] Starting engineer ui..."
    exec cargo run -p engineer-cli -- ui "$@"
    ;;
  -h|--help|help)
    cat <<'EOF'
Usage: ./scripts/dev.sh [ui|build|install] [extra args...]

Always rebuilds web/dist/ before compiling engineer-cli so the embedded
Web UI is never stale after a git pull.

Commands:
  ui [args...]       Build web/dist/ and run `cargo run -p engineer-cli -- ui [args...]` (default)
  build [args...]    Build web/dist/ and run `cargo build -p engineer-cli [args...]`
  install [args...]  Build web/dist/ and run `cargo install --path crates/engineer-cli --locked [args...]`
EOF
    ;;
  *)
    build_web
    echo "[dev] Running engineer $cmd..."
    exec cargo run -p engineer-cli -- "$cmd" "$@"
    ;;
esac
