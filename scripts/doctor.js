#!/usr/bin/env node
// Checks that everything the HUD needs is in place and says what to do if it is not.
//
//   npm run doctor
//
// Read-only: starts nothing, changes nothing, asks for no permissions, prints no personal paths.
// Exit code 1 only when something required is missing.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  findGameContents, gameDataDir, gameVersion, installedMod, modsEnabled, readJson
} = require("./lib/game-paths");
const { localMeta } = require("../src/advisor/local-data");

const ROOT = path.resolve(__dirname, "..");
const MIN_NODE = [22, 12];
const STALE_MS = 10000; // the HUD treats an older state file as stale
const MARKS = { ok: "✓", warn: "!", fail: "✗", info: "·" };

function run(command, args, timeout = 20000) {
  try {
    return childProcess.execFileSync(command, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function tilde(file, home = os.homedir()) {
  return String(file).replace(home, "~");
}

// "0.3.9" vs "0.3.17": numbers, not strings.
function compareVersions(a, b) {
  const parts = (v) => String(v || "").replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  }
  return 0;
}

function sourceModVersion() {
  const text = fs.readFileSync(path.join(ROOT, "mod", "StsHudBridge.csproj"), "utf8");
  return text.match(/<ModVersion>([^<]+)</)?.[1] || null;
}

function firstLine(text) {
  return String(text || "").split("\n")[0];
}

function findTool(names) {
  for (const name of names.filter(Boolean)) {
    const out = run(name, ["--version"]);
    if (out !== null) return firstLine(out);
  }
  return null;
}

function checkTools(add) {
  const node = process.versions.node.split(".").map(Number);
  const nodeOk = node[0] > MIN_NODE[0] || (node[0] === MIN_NODE[0] && node[1] >= MIN_NODE[1]);
  add(nodeOk ? "ok" : "fail", "Node.js", process.version, nodeOk ? "" : `Need ${MIN_NODE.join(".")} or newer: brew install node`);

  const electron = readJson(path.join(ROOT, "node_modules", "electron", "package.json"));
  add(electron ? "ok" : "fail", "Dependencies", electron ? `Electron ${electron.version}` : "not installed", electron ? "" : "Run ./install.sh (or npm ci)");

  const dotnet = findTool(["dotnet", "/opt/homebrew/bin/dotnet", "/usr/local/share/dotnet/dotnet"]);
  add(dotnet ? "ok" : "info", ".NET SDK", dotnet || "not found", dotnet ? "" : "Only needed to build the mod: brew install dotnet");

  const swift = findTool(["swift"]);
  add(swift ? "ok" : "warn", "Swift", swift ? "found" : "not found", swift ? "" : "The HUD uses it to find the game window: xcode-select --install");

  const tesseract = findTool([process.env.TESSERACT_PATH, "/opt/homebrew/bin/tesseract", "/usr/local/bin/tesseract", "tesseract"]);
  add(tesseract ? "ok" : "info", "Tesseract", tesseract || "not found", tesseract ? "" : "Optional, for advice without the mod (OCR): brew install tesseract");
  return Boolean(swift);
}

// Texts and translations built by npm run data:local. Optional.
function localDataRow(meta, version) {
  if (!meta) return ["info", "Local game texts", "not built", "Optional: translated names next to the English ones, better OCR. Run npm run data:local"];
  const built = `built for ${meta.gameVersion || "an unknown version"}, ${meta.cards} cards, ${(meta.languages || []).length} languages`;
  if (version && meta.gameVersion !== version) return ["warn", "Local game texts", `${built}; the game is ${version}`, "Run npm run data:local again"];
  return ["ok", "Local game texts", built];
}

function checkGame(add) {
  const contents = findGameContents();
  const local = localDataRow(localMeta(), gameVersion(contents));
  if (!contents) {
    add(...local);
    add("fail", "Game", "not found", "Install Slay the Spire 2 through Steam, or set STS2GamePath=<…>/SlayTheSpire2.app/Contents");
    return;
  }
  const version = gameVersion(contents);
  add("ok", "Game", `${version || "unknown version"} in ${tilde(contents)}`);

  const dataVersion = readJson(path.join(ROOT, "data", "generated-card-db.json"))?.source?.release?.version;
  if (version && dataVersion && version !== dataVersion) {
    add("warn", "Card data", `built for ${dataVersion}, the game is ${version}`, "New or changed cards may be judged wrong. See docs/development.md, \"After a game patch\"");
  }

  add(...local);

  const mod = installedMod(contents);
  const wanted = sourceModVersion();
  if (!mod) add("fail", "Mod", "not installed", "Run ./mod/build.sh. A game update removes the mods folder, so do this after every update");
  else if (compareVersions(mod.version, wanted) < 0) add("warn", "Mod", `${mod.version} installed, ${wanted} available`, "Close the game and run ./mod/build.sh");
  else add("ok", "Mod", `${mod.version} installed`);

  const enabled = modsEnabled();
  if (enabled === true) add("ok", "Mods in the game", "enabled");
  else if (enabled === false) add("warn", "Mods in the game", "disabled", "Turn mods and STS2 HUD Bridge on in the game's mod menu, then restart the game");
  else add("info", "Mods in the game", "not known yet", "Start the game once and accept the prompt about mods");
}

function checkState(add) {
  const running = run("pgrep", ["-x", "Slay the Spire 2"]) !== null;
  const snap = readJson(path.join(gameDataDir(), "sts-hud-state.json"));
  if (!snap) {
    add(running ? "warn" : "info", "Game state file", "not written yet",
      running ? "The game runs without the mod: check the two lines above, then restart the game" : "It appears after the first start of the game with the mod");
    return;
  }
  const fresh = Math.abs(Date.now() - Number(snap.ts)) <= STALE_MS;
  if (fresh) add("ok", "Game state file", `being written, screen "${snap.screenType}", ${snap.schema}`);
  else if (running) add("warn", "Game state file", "not updated for more than 10 s", "The game runs but the mod does not. Restart the game; after a game update run ./mod/build.sh first");
  else add("info", "Game state file", `the game is closed; last written by ${snap.schema}`);
}

// The answer is for the app that started this command (Terminal, iTerm…): macOS grants the HUD
// started from it the same rights. These calls do not show a prompt.
function checkPermissions(add, hasSwift) {
  if (process.platform !== "darwin" || !hasSwift) return;
  const out = run("swift", ["-e", "import CoreGraphics\nprint(CGPreflightScreenCaptureAccess())"], 60000);
  if (out === null) return;
  const allowed = out === "true";
  add(allowed ? "ok" : "info", "Screen Recording", allowed ? "allowed" : "not allowed",
    allowed ? "" : "Only needed for OCR (advice without the mod): System Settings → Privacy & Security → Screen Recording → your terminal");
}

function collect() {
  const rows = [];
  const add = (level, name, value, hint = "") => rows.push({ level, name, value, hint });
  if (process.platform !== "darwin") add("fail", "System", process.platform, "The HUD works on macOS only");
  const hasSwift = checkTools(add);
  checkGame(add);
  checkState(add);
  checkPermissions(add, hasSwift);
  return rows;
}

function main() {
  const rows = collect();
  console.log("STS2 HUD: environment check\n");
  for (const row of rows) {
    console.log(`${MARKS[row.level]} ${row.name.padEnd(17)} ${row.value}`);
    if (row.hint) console.log(`  ${" ".repeat(17)} → ${row.hint}`);
  }
  const failed = rows.filter((r) => r.level === "fail").length;
  const warned = rows.filter((r) => r.level === "warn").length;
  console.log(failed
    ? `\nNot ready: fix the ${failed} line(s) marked ✗.`
    : warned
      ? `\nReady, but check the ${warned} line(s) marked !.`
      : "\nReady. Start the HUD: npm start, or double-click \"Start HUD.command\".");
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) main();

module.exports = { compareVersions, localDataRow, sourceModVersion };
