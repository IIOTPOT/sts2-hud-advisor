#!/usr/bin/env bash
# Starts the STS2 HUD on Linux. (macOS: "Start HUD.command", Windows: "Start HUD.cmd".)
# X11 mode is on purpose, also in a Wayland session (XWayland): Wayland does not let an app place its
# own window or register global hotkeys. Quit the HUD: Ctrl+Alt+Q, or Ctrl+C here.
set -euo pipefail
cd "$(dirname "$0")"
command -v npm >/dev/null 2>&1 || { echo "npm was not found. Install Node.js 22.12 or newer: https://nodejs.org" >&2; exit 1; }
[ -d node_modules/electron ] || npm ci --no-fund --no-audit
echo "Starting the STS2 HUD. Advice appears by itself; Ctrl+Alt+Q quits."
exec npm start -- --ozone-platform=x11 "$@"
