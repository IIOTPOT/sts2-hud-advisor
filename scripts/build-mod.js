#!/usr/bin/env node
// Builds the STS2 HUD Bridge mod against your copy of the game and puts it into the game.
// macOS, Windows, Linux. Needs the .NET SDK (9 or 10). Godot is not needed.
//
//   npm run mod                       build and install
//   npm run mod -- --mods-dir DIR     install to DIR instead of the game
//   npm run mod -- --from DIR         install a ready StsHudBridge.dll + .json from DIR, no build
//
// Environment: STS2GamePath=<game folder> (see scripts/lib/game-paths.js), MODS_DIR=<dir>.
// The game is only read. Written: mods/StsHudBridge/ next to the executable of the game.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { GAME_PATH_EXAMPLE, MOD_ID, assemblyDirs, findGame, modDir } = require("./lib/game-paths");

const MOD_SOURCE = path.resolve(__dirname, "..", "mod");
const FILES = [`${MOD_ID}.dll`, `${MOD_ID}.json`];

function build(assemblyDir, output) {
  const result = childProcess.spawnSync("dotnet", [
    "build", `${MOD_ID}.csproj`, "-c", "Release", "--no-incremental",
    `-p:GameDataDir=${assemblyDir}`, "-p:SkipInstall=true", "-o", output, "-nologo", "-v:q"
  ], { cwd: MOD_SOURCE, stdio: "inherit" });
  if (result.error?.code === "ENOENT") throw new Error("the .NET SDK was not found. Install SDK 9 or 10: https://dotnet.microsoft.com/download (macOS: brew install dotnet)");
  if (result.error || result.status !== 0) throw new Error("the build failed, see the messages above.");
}

// Temp file + rename: a running game keeps the copy it has loaded (Windows locks it instead).
function install(sources, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const source of sources) {
    const file = path.join(target, path.basename(source));
    const temp = path.join(target, `.${path.basename(source)}.tmp`);
    try {
      fs.copyFileSync(source, temp);
      fs.renameSync(temp, file);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      if (["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw new Error(`cannot replace ${path.basename(file)} (${error.code}). Close the game and try again.`);
      throw error;
    }
  }
}

function parseArgs(argv, env = process.env) {
  const options = { modsDir: env.MODS_DIR || null, from: null };
  for (let i = 0; i < argv.length; i += 1) {
    const key = { "--mods-dir": "modsDir", "--from": "from" }[argv[i]];
    if (!key) throw new Error(`unknown option: ${argv[i]}`);
    i += 1;
    if (!argv[i]) throw new Error(`${argv[i - 1]} needs a folder`);
    options[key] = path.resolve(argv[i]);
  }
  return options;
}

function buildMod({ modsDir = null, from = null } = {}) {
  const game = findGame();
  if (!game && !(from && modsDir)) throw new Error(`Slay the Spire 2 was not found. Install it through Steam, or set STS2GamePath to ${GAME_PATH_EXAMPLE}`);
  const target = modsDir || modDir(game);
  let sources;
  if (from) {
    sources = FILES.map((name) => path.join(from, name));
    const missing = sources.find((file) => !fs.existsSync(file));
    if (missing) throw new Error(`${missing} not found`);
  } else {
    const [native, ...others] = assemblyDirs(game);
    if (!native) throw new Error(`sts2.dll was not found in ${game}. The game may have a new layout: please open an issue.`);
    // A Mac runs the game as arm64 or, under Rosetta, as x86_64: both must compile.
    for (const dir of process.arch === "arm64" ? others : []) {
      console.log(`==> compile check against ${path.basename(dir)}`);
      build(dir, path.join("bin", "check"));
    }
    console.log(`==> build against ${path.basename(native)}`);
    build(native, path.join("bin", "install"));
    sources = [path.join(MOD_SOURCE, "bin", "install", FILES[0]), path.join(MOD_SOURCE, FILES[1])];
  }
  install(sources, target);
  return target;
}

function main() {
  try {
    const target = buildMod(parseArgs(process.argv.slice(2)));
    console.log(`==> installed: ${target}`);
    console.log("    A running game keeps the old version until you restart it.");
    console.log("    Check: npm run doctor");
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { buildMod, install, parseArgs };
