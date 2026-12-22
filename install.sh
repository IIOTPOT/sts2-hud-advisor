#!/usr/bin/env bash
# STS2 HUD: one-step setup for macOS and Linux. The work is done by scripts/install.js;
# this wrapper only makes sure that Node.js is there. Options: ./install.sh --help
# Windows: install.cmd
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/local/share/dotnet:$PATH:$HOME/.dotnet"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22.12 or newer is required: the HUD runs on it."
  if [ "$(uname -s)" != Darwin ] || ! command -v brew >/dev/null 2>&1; then
    echo "Install it from https://nodejs.org (or with a package manager), then run ./install.sh again." >&2
    exit 1
  fi
  case " $* " in
    *" --dry-run "*|*" --help "*) echo "Would offer: brew install node"; exit 1 ;;
    *" --yes "*) ;;
    *)
      [ -t 0 ] || { echo "Run: brew install node" >&2; exit 1; }
      printf 'Install it now with "brew install node"? [y/N] '
      read -r answer
      case "$answer" in y|Y|yes) ;; *) exit 1 ;; esac ;;
  esac
  brew install node
fi
exec node scripts/install.js "$@"
