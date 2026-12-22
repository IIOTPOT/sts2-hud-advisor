#!/usr/bin/env bash
# Build + install the STS2 HUD Bridge mod on macOS or Linux: a wrapper around scripts/build-mod.js.
# On Windows run: npm run mod
#
# Environment: STS2GamePath=<game folder>   another game location (see scripts/lib/game-paths.js)
#              MODS_DIR=<dir>               install there instead of the game
set -euo pipefail
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/local/share/dotnet:$HOME/.dotnet"
exec node "$(dirname "$0")/../scripts/build-mod.js" "$@"
