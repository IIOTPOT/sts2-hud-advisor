// Finds the game, its mods folder and its settings. Read-only, no personal paths:
// everything starts from $HOME and Steam's own library list.
//
//   node scripts/lib/game-paths.js     prints <…>/SlayTheSpire2.app/Contents, exit code 1 if not found
//
// Override: STS2GamePath=<…>/SlayTheSpire2.app/Contents (the same variable mod/build.sh uses).

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const GAME_RELATIVE = path.join("steamapps", "common", "Slay the Spire 2", "SlayTheSpire2.app", "Contents");
const MOD_ID = "StsHudBridge";

// Steam keeps every library folder (external drives too) in libraryfolders.vdf: "path"  "/Volumes/…"
function parseLibraryFolders(text) {
  return [...String(text || "").matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, "$1"));
}

function steamLibraries(home = os.homedir()) {
  const main = path.join(home, "Library", "Application Support", "Steam");
  let extra = [];
  try {
    extra = parseLibraryFolders(fs.readFileSync(path.join(main, "steamapps", "libraryfolders.vdf"), "utf8"));
  } catch {
    // No Steam, or a single library.
  }
  return [...new Set([main, ...extra])];
}

function findGameContents({ home = os.homedir(), env = process.env } = {}) {
  const candidates = env.STS2GamePath ? [env.STS2GamePath] : steamLibraries(home).map((lib) => path.join(lib, GAME_RELATIVE));
  return candidates.find((dir) => fs.existsSync(path.join(dir, "Resources"))) || null;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function gameVersion(contents) {
  return contents ? readJson(path.join(contents, "Resources", "release_info.json"))?.version || null : null;
}

function installedMod(contents) {
  if (!contents) return null;
  const dir = path.join(contents, "MacOS", "mods", MOD_ID);
  const manifest = readJson(path.join(dir, `${MOD_ID}.json`));
  if (!manifest || !fs.existsSync(path.join(dir, `${MOD_ID}.dll`))) return null;
  return { dir, version: manifest.version || null, minGameVersion: manifest.min_game_version || null };
}

function gameDataDir(home = os.homedir()) {
  return path.join(home, "Library", "Application Support", "SlayTheSpire2");
}

// Whether mods (and this mod) are switched on in the game: true / false / null = unknown.
function modsEnabled(home = os.homedir()) {
  const root = path.join(gameDataDir(home), "steam");
  let newest = null;
  try {
    for (const account of fs.readdirSync(root)) {
      const file = path.join(root, account, "settings.save");
      if (!fs.existsSync(file)) continue;
      const mtime = fs.statSync(file).mtimeMs;
      if (!newest || mtime > newest.mtime) newest = { file, mtime };
    }
  } catch {
    return null;
  }
  const settings = newest && readJson(newest.file)?.mod_settings;
  if (!settings) return null;
  const own = (settings.mod_list || []).find((m) => m.id === MOD_ID);
  return settings.mods_enabled === true && own?.is_enabled !== false;
}

module.exports = {
  MOD_ID,
  findGameContents,
  gameDataDir,
  gameVersion,
  installedMod,
  modsEnabled,
  parseLibraryFolders,
  readJson,
  steamLibraries
};

if (require.main === module) {
  const found = findGameContents();
  if (found) console.log(found);
  else process.exitCode = 1;
}
