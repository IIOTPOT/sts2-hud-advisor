#!/usr/bin/env bash
# Build + install the STS2 HUD Bridge mod (macOS, game v0.111.1+).
# Requires the .NET SDK (target net9.0; SDK 9 or 10). Godot is not needed: code-only mod, has_pck=false.
#
# 1) Compile check against the x86_64 game assembly (used when the game runs under Rosetta).
# 2) Build against the assembly of this Mac and install StsHudBridge.dll + StsHudBridge.json to
#    <game>/SlayTheSpire2.app/Contents/MacOS/mods/StsHudBridge/  (the loader scans "mods" next to the executable).
#
# Environment: STS2GamePath=<…>/SlayTheSpire2.app/Contents   another game location
#              MODS_DIR=<dir>                                install there instead of the game
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/local/share/dotnet"

GAME_CONTENTS="${STS2GamePath:-}"
if [ -z "$GAME_CONTENTS" ]; then
  GAME_CONTENTS="$(node ../scripts/lib/game-paths.js)" || {
    echo "Slay the Spire 2 was not found. Set STS2GamePath=<…>/SlayTheSpire2.app/Contents" >&2; exit 1; }
fi
export STS2GamePath="$GAME_CONTENTS"
command -v dotnet >/dev/null 2>&1 || { echo ".NET SDK was not found. Install it: brew install dotnet" >&2; exit 1; }

X64_DIR="$GAME_CONTENTS/Resources/data_sts2_macos_x86_64"
ARM_DIR="$GAME_CONTENTS/Resources/data_sts2_macos_arm64"
NATIVE_DIR="$ARM_DIR"
[ "$(uname -m)" = "x86_64" ] && NATIVE_DIR="$X64_DIR"
OUT_DIR="${MODS_DIR:-$GAME_CONTENTS/MacOS/mods/StsHudBridge}"

if [ "$NATIVE_DIR" != "$X64_DIR" ] && [ -f "$X64_DIR/sts2.dll" ]; then
  echo "==> compile check against the x86_64 sts2.dll (Rosetta)"
  dotnet build StsHudBridge.csproj -c Release -p:GameDataDir="$X64_DIR" -p:SkipInstall=true -o bin/x64 -nologo -v:q
fi

echo "==> build + install"
dotnet build StsHudBridge.csproj -c Release --no-incremental -p:GameDataDir="$NATIVE_DIR" -p:ModsOutputDir="$OUT_DIR" -nologo -v:q

SCHEMA="$(sed -n 's/.*Schema = "\([^"]*\)".*/\1/p' Snapshot.cs | head -1)"
echo "==> installed: $OUT_DIR"
ls -l "$OUT_DIR"
echo "    A running game keeps the old version until you restart it."
echo "    The mod writes ~/Library/Application Support/SlayTheSpire2/sts-hud-state.json (${SCHEMA:-schema unknown})."
echo "    Check: npm run doctor"
