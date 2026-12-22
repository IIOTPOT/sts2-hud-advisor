#!/usr/bin/env bash
# STS2 HUD: one-step setup for macOS. Safe to run again at any time.
#
#   ./install.sh                  check the tools, install dependencies, build the mod, put it into the game,
#                                 build local texts and translations from the game
#   ./install.sh --dry-run        only show what would be done
#   ./install.sh --skip-mod       HUD only (advice by OCR, or the mod is installed already)
#   ./install.sh --mod-from DIR   use a ready StsHudBridge.dll + .json from DIR (no .NET SDK needed)
#   ./install.sh --mods-dir DIR   put the mod into DIR instead of the game (for testing)
#   ./install.sh --yes            do not ask before "brew install"
#
# No sudo. The game files are only read. The only thing written outside this folder is the mod itself:
#   <game>/SlayTheSpire2.app/Contents/MacOS/mods/StsHudBridge/
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/local/share/dotnet:$PATH"

DRY=0; SKIP_MOD=0; YES=0; MOD_FROM=""; MODS_DIR="${MODS_DIR:-}"

usage() { sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; }
say()  { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die()  { printf '\nError: %s\n' "$*" >&2; exit 1; }
run()  { if [ "$DRY" = 1 ]; then note "would run: $*"; else "$@"; fi; }

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --skip-mod) SKIP_MOD=1 ;;
    --yes) YES=1 ;;
    --mod-from) [ $# -ge 2 ] || die "--mod-from needs a folder"; MOD_FROM="$2"; shift ;;
    --mods-dir) [ $# -ge 2 ] || die "--mods-dir needs a folder"; MODS_DIR="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "unknown option: $1" ;;
  esac
  shift
done

# brew_offer <command> <formula> <why>: succeeds if the command is available in the end.
brew_offer() {
  command -v "$1" >/dev/null 2>&1 && return 0
  note "$1 is not installed. $3"
  command -v brew >/dev/null 2>&1 || { note "Install it with Homebrew (https://brew.sh): brew install $2"; return 1; }
  if [ "$DRY" = 1 ]; then note "would offer: brew install $2"; return 1; fi
  if [ "$YES" = 0 ]; then
    [ -t 0 ] || { note "Run: brew install $2"; return 1; }
    printf '    Install it now with "brew install %s"? [y/N] ' "$2"
    read -r answer
    case "$answer" in y|Y|yes) ;; *) return 1 ;; esac
  fi
  brew install "$2" && command -v "$1" >/dev/null 2>&1
}

[ "$(uname -s)" = "Darwin" ] || die "the HUD works on macOS only."

say "1/5 Tools"
brew_offer node node "The HUD runs on it." || die "Node.js 22.12 or newer is required."
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=12)?0:1)' \
  || die "Node.js $(node -v) is too old, 22.12 or newer is required: brew upgrade node"
note "Node.js $(node -v)"
if xcode-select -p >/dev/null 2>&1; then
  note "Xcode Command Line Tools: found"
else
  note "Xcode Command Line Tools are missing: the HUD needs them to find the game window."
  note "Run: xcode-select --install   (macOS shows its own installer), then run ./install.sh again."
  [ "$DRY" = 1 ] || exit 1
fi
if command -v tesseract >/dev/null 2>&1; then note "Tesseract: found"
else note "Tesseract: not found. Optional, for advice without the mod: brew install tesseract"; fi

say "2/5 Dependencies (npm ci, downloads Electron)"
run npm ci --no-fund --no-audit

say "3/5 Mod for the game"
if [ "$SKIP_MOD" = 1 ]; then
  note "skipped (--skip-mod)"
else
  GAME="${STS2GamePath:-$(node scripts/lib/game-paths.js || true)}"
  if [ -z "$GAME" ]; then
    note "Slay the Spire 2 was not found in the Steam libraries. Install the game, or run:"
    note "  STS2GamePath=\"<…>/SlayTheSpire2.app/Contents\" ./install.sh"
    die "the mod needs the game."
  fi
  export STS2GamePath="$GAME"
  TARGET="${MODS_DIR:-$GAME/MacOS/mods/StsHudBridge}"
  note "goes to: $TARGET"
  if [ -n "$MOD_FROM" ]; then
    for f in StsHudBridge.dll StsHudBridge.json; do [ -f "$MOD_FROM/$f" ] || die "$MOD_FROM/$f not found"; done
    run mkdir -p "$TARGET"
    for f in StsHudBridge.dll StsHudBridge.json; do
      # Temp file + rename: a running game keeps the copy it has loaded.
      run cp "$MOD_FROM/$f" "$TARGET/.$f.tmp"
      run mv -f "$TARGET/.$f.tmp" "$TARGET/$f"
    done
  else
    brew_offer dotnet dotnet "It builds the mod from source against your copy of the game." \
      || { [ "$DRY" = 1 ] || die "no .NET SDK. Install it (brew install dotnet), or use --mod-from DIR, or --skip-mod."; }
    MODS_DIR="$MODS_DIR" run ./mod/build.sh
  fi
fi

say "4/5 Card texts and translations from your copy of the game"
# Not in the repository: they belong to the game. The HUD works without them.
if [ "$DRY" = 1 ]; then note "would run: npm run data:local   (reads the game, writes data/local/ here)"
else node scripts/build-local-data.js 2>&1 | sed 's/^/    /' || true; fi

say "5/5 Check"
if [ "$DRY" = 1 ]; then note "would run: npm run doctor"; else node scripts/doctor.js || true; fi

cat <<'TXT'

Next steps
  1. Start (or restart) Slay the Spire 2 and accept the prompt about mods.
     With mods on, the game uses SEPARATE save files. Your normal progress is not deleted:
     it is back as soon as mods are off. See README, "Mods and your saves".
  2. Double-click "Start HUD.command", or run: npm start
  3. Start a run. Advice appears by itself. Quit the HUD: Ctrl+Option+Q.

macOS permissions
  With the mod the HUD needs none. For Ctrl+Option+A on a screen without mod data (OCR), macOS asks
  for Screen Recording: allow it for your terminal, then restart the HUD.

After every game update run ./mod/build.sh again: Steam removes the mods folder. Then npm run data:local.
If something is wrong: npm run doctor
TXT
