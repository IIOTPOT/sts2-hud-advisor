// Finds the game, its mods folder and its settings. Read-only, no personal paths:
// everything starts from the home folder and Steam's own library list (src/advisor/platform-paths.js).
//
//   node scripts/lib/game-paths.js            prints the game folder, exit code 1 if not found
//   node scripts/lib/game-paths.js --dll      prints the folder with sts2.dll for this computer
//
// The "game folder" is
//   macOS            <…>/Slay the Spire 2/SlayTheSpire2.app/Contents
//   Windows, Linux   <…>/steamapps/common/Slay the Spire 2
// Override: STS2GamePath=<game folder>.

const fs = require("node:fs");
const path = require("node:path");
const { gameDataDirs, newestFile, parseLibraryFolders, steamLibraries } = require("../../src/advisor/platform-paths");

const GAME_RELATIVE = path.join("steamapps", "common", "Slay the Spire 2");
const MAC_RELATIVE = path.join("SlayTheSpire2.app", "Contents");
const MOD_ID = "StsHudBridge";

// What to put into STS2GamePath, for hints.
const GAME_PATH_EXAMPLE = {
  darwin: "<…>/SlayTheSpire2.app/Contents",
  win32: "D:\\SteamLibrary\\steamapps\\common\\Slay the Spire 2"
}[process.platform] || "<…>/steamapps/common/Slay the Spire 2";

function list(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function isMacBundle(gameDir) {
  return fs.existsSync(path.join(gameDir, "Resources"));
}

function hasGame(gameDir) {
  return isMacBundle(gameDir) || list(gameDir).some((name) => /^data_sts2_/.test(name) || /\.pck$/i.test(name));
}

function findGame(options = {}) {
  const env = options.env || (options.home ? {} : process.env);
  const candidates = env.STS2GamePath
    ? [env.STS2GamePath]
    : steamLibraries(options).map((library) => path.join(library, GAME_RELATIVE));
  // The game's own code decides this layout: "mods" is next to the executable everywhere,
  // on macOS the resources are in ../Resources, elsewhere next to the executable too.
  return candidates.flatMap((dir) => [path.join(dir, MAC_RELATIVE), dir]).find(hasGame) || null;
}

function resourcesDir(gameDir) {
  return isMacBundle(gameDir) ? path.join(gameDir, "Resources") : gameDir;
}

function modDir(gameDir) {
  return path.join(gameDir, ...(isMacBundle(gameDir) ? ["MacOS"] : []), "mods", MOD_ID);
}

// The archive with the game's data: "Slay the Spire 2.pck" on macOS, the name elsewhere may differ.
function findPck(resources) {
  const names = list(resources).filter((name) => /\.pck$/i.test(name));
  const name = names.find((n) => /slay\s*the\s*spire/i.test(n)) || names[0];
  return name ? path.join(resources, name) : null;
}

// Folders with sts2.dll, data_sts2_<system>_<processor>; the one for this processor first.
function assemblyDirs(gameDir, arch = process.arch) {
  const wanted = arch === "arm64" ? "_arm64" : "_x86_64";
  const resources = resourcesDir(gameDir);
  return list(resources)
    .filter((name) => /^data_sts2_/.test(name) && fs.existsSync(path.join(resources, name, "sts2.dll")))
    .sort((a, b) => Number(b.endsWith(wanted)) - Number(a.endsWith(wanted)) || a.localeCompare(b))
    .map((name) => path.join(resources, name));
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function gameVersion(gameDir) {
  return gameDir ? readJson(path.join(resourcesDir(gameDir), "release_info.json"))?.version || null : null;
}

function installedMod(gameDir) {
  if (!gameDir) return null;
  const dir = modDir(gameDir);
  const manifest = readJson(path.join(dir, `${MOD_ID}.json`));
  if (!manifest || !fs.existsSync(path.join(dir, `${MOD_ID}.dll`))) return null;
  return { dir, version: manifest.version || null, minGameVersion: manifest.min_game_version || null };
}

// Whether mods (and this mod) are switched on in the game: true / false / null = unknown.
function modsEnabled(options = {}) {
  const newest = newestFile(gameDataDirs(options).flatMap((dir) => {
    const root = path.join(dir, "steam");
    return list(root).map((account) => path.join(root, account, "settings.save"));
  }));
  const settings = newest && readJson(newest)?.mod_settings;
  if (!settings) return null;
  const own = (settings.mod_list || []).find((m) => m.id === MOD_ID);
  return settings.mods_enabled === true && own?.is_enabled !== false;
}

module.exports = {
  GAME_PATH_EXAMPLE,
  MOD_ID,
  assemblyDirs,
  findGame,
  findPck,
  gameVersion,
  installedMod,
  modDir,
  modsEnabled,
  parseLibraryFolders,
  readJson,
  resourcesDir
};

if (require.main === module) {
  const game = findGame();
  const found = process.argv.includes("--dll") ? game && assemblyDirs(game)[0] : game;
  if (found) console.log(found);
  else process.exitCode = 1;
}
