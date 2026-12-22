#!/usr/bin/env node
// STS2 HUD: one-step setup for macOS, Windows and Linux. Safe to run again at any time.
//
//   node scripts/install.js [options]      (macOS, Linux: ./install.sh; Windows: install.cmd)
//
//   (no options)     check the tools, install dependencies, build the mod, put it into the game,
//                    build local texts and translations from the game
//   --dry-run        only show what would be done
//   --skip-mod       HUD only (the mod is installed already)
//   --mod-from DIR   use a ready StsHudBridge.dll + .json from DIR (no .NET SDK needed)
//   --mods-dir DIR   put the mod into DIR instead of the game (for testing)
//   --yes            do not ask before "brew install" (macOS)
//
// No sudo, no administrator rights. The game files are only read. The only thing written outside
// this folder is the mod itself: mods/StsHudBridge/ next to the executable of the game.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline/promises");
const { GAME_PATH_EXAMPLE, findGame, modDir } = require("./lib/game-paths");

const ROOT = path.resolve(__dirname, "..");
const MAC = process.platform === "darwin";
const WINDOWS = process.platform === "win32";
const MIN_NODE = [22, 12];

const say = (text) => console.log(`\n==> ${text}`);
const note = (text) => console.log(`    ${text}`);

function usage() {
  const lines = fs.readFileSync(__filename, "utf8").split(/\r?\n/).slice(1);
  return lines.slice(0, lines.findIndex((line) => !line.startsWith("//"))).map((line) => line.replace(/^\/\/ ?/, "")).join("\n");
}

function parseArgs(argv, env = process.env) {
  const options = { dry: false, skipMod: false, yes: false, help: false, modFrom: null, modsDir: env.MODS_DIR || null };
  const flags = { "--dry-run": "dry", "--skip-mod": "skipMod", "--yes": "yes", "--help": "help", "-h": "help" };
  const values = { "--mod-from": "modFrom", "--mods-dir": "modsDir" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (flags[arg]) options[flags[arg]] = true;
    else if (values[arg]) {
      i += 1;
      if (!argv[i]) throw new Error(`${arg} needs a folder`);
      options[values[arg]] = argv[i];
    } else throw new Error(`unknown option: ${arg}`);
  }
  return options;
}

function works(command, args = ["--version"]) {
  return childProcess.spawnSync(command, args, { stdio: "ignore", windowsHide: true }).status === 0;
}

function node(script, args = []) {
  return childProcess.spawnSync(process.execPath, [path.join(ROOT, "scripts", script), ...args], { cwd: ROOT, stdio: "inherit" }).status === 0;
}

// npm on Windows is npm.cmd, which only a shell can start. The command has no variable parts.
function npmCi() {
  const result = childProcess.spawnSync("npm ci --no-fund --no-audit", { cwd: ROOT, stdio: "inherit", shell: true });
  if (result.status !== 0) throw new Error("npm ci failed, see the messages above.");
}

// .NET SDK, not only the runtime: "dotnet --version" fails without an SDK.
async function dotnetReady(options) {
  if (works("dotnet")) return true;
  note("The .NET SDK is not installed. It builds the mod from source against your copy of the game.");
  if (!MAC || !works("brew")) {
    note("Install SDK 9 or 10: https://dotnet.microsoft.com/download");
    if (WINDOWS) note("or: winget install Microsoft.DotNet.SDK.10   (then open a new window)");
    return false;
  }
  if (options.dry) {
    note("would offer: brew install dotnet");
    return false;
  }
  if (!options.yes) {
    if (!process.stdin.isTTY) {
      note("Run: brew install dotnet");
      return false;
    }
    const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question('    Install it now with "brew install dotnet"? [y/N] ');
    prompt.close();
    if (!/^y(es)?$/i.test(answer.trim())) return false;
  }
  childProcess.spawnSync("brew", ["install", "dotnet"], { stdio: "inherit" });
  return works("dotnet");
}

async function installMod(options) {
  if (options.skipMod) {
    note("skipped (--skip-mod)");
    return;
  }
  const game = findGame();
  if (!game) {
    note("Slay the Spire 2 was not found in the Steam libraries. Install the game, or set");
    note(`  STS2GamePath = ${GAME_PATH_EXAMPLE}`);
    throw new Error("the mod needs the game.");
  }
  note(`goes to: ${options.modsDir || modDir(game)}`);
  const args = options.modsDir ? ["--mods-dir", options.modsDir] : [];
  if (options.modFrom) args.push("--from", options.modFrom);
  else if (!await dotnetReady(options) && !options.dry) throw new Error("no .NET SDK. Install it, or use --mod-from DIR, or --skip-mod.");
  if (options.dry) note(`would run: ${["node scripts/build-mod.js", ...args].join(" ")}`);
  else if (!node("build-mod.js", args)) throw new Error("the mod was not installed.");
}

function checkTools(options) {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) {
    throw new Error(`Node.js ${process.version} is too old, ${MIN_NODE.join(".")} or newer is required${MAC ? ": brew upgrade node" : ": https://nodejs.org"}`);
  }
  note(`Node.js ${process.version}`);
  if (!MAC) {
    note(`${WINDOWS ? "Windows" : "Linux"} support is new and not tested on a real computer yet. Please report how it works:`);
    note("  https://github.com/IIOTPOT/sts2-hud-advisor/issues");
    return;
  }
  if (works("xcode-select", ["-p"])) note("Xcode Command Line Tools: found");
  else {
    note("Xcode Command Line Tools are missing: the HUD needs them to find the game window.");
    note("Run: xcode-select --install   (macOS shows its own installer), then run ./install.sh again.");
    if (!options.dry) throw new Error("Xcode Command Line Tools are required.");
  }
  note(works("tesseract") ? "Tesseract: found" : "Tesseract: not found. Optional, for advice without the mod: brew install tesseract");
}

function nextSteps() {
  const start = MAC ? 'Double-click "Start HUD.command", or run: npm start'
    : WINDOWS ? 'Double-click "Start HUD.cmd", or run: npm start'
      : "Run: ./start-hud.sh";
  const keys = MAC ? "Ctrl+Option" : "Ctrl+Alt";
  return `
Next steps
  1. Start (or restart) Slay the Spire 2 and accept the prompt about mods.
     With mods on, the game uses SEPARATE save files. Your normal progress is not deleted:
     it is back as soon as mods are off. See README, "Mods and your saves".
  2. ${start}
  3. Start a run. Advice appears by itself. Quit the HUD: ${keys}+Q.
${MAC ? `
macOS permissions
  With the mod the HUD needs none. For Ctrl+Option+A on a screen without mod data (OCR), macOS asks
  for Screen Recording: allow it for your terminal, then restart the HUD.
` : `
The HUD does not follow the game window on this system: move it once with ${keys}+G, it stays there.
`}
After every game update run "npm run mod" again: Steam may remove the mods folder. Then npm run data:local.
If something is wrong: npm run doctor`;
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log(usage());
      return;
    }
    say("1/5 Tools");
    checkTools(options);

    say("2/5 Dependencies (npm ci, downloads Electron)");
    if (options.dry) note("would run: npm ci --no-fund --no-audit");
    else npmCi();

    say("3/5 Mod for the game");
    await installMod(options);

    say("4/5 Card texts and translations from your copy of the game");
    // Not in the repository: they belong to the game. The HUD works without them.
    if (options.dry) note("would run: npm run data:local   (reads the game, writes data/local/ here)");
    else node("build-local-data.js");

    say("5/5 Check");
    if (options.dry) note("would run: npm run doctor");
    else node("doctor.js");
    console.log(nextSteps());
  } catch (error) {
    console.error(`\nError: ${error.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { parseArgs, usage };
