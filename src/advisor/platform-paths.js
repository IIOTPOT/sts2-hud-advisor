// Где на каждой системе лежат Steam и данные игры. Только пути и чтение, без записи.
//
// Папку данных игре даёт Godot (project.godot: use_custom_user_dir, имя SlayTheSpire2):
//   macOS    ~/Library/Application Support/SlayTheSpire2
//   Windows  %APPDATA%\SlayTheSpire2
//   Linux    ~/.local/share/SlayTheSpire2 (или $XDG_DATA_HOME); под Proton — та же папка Windows
//            внутри steamapps/compatdata/<appid>/pfx
//
// Во всех функциях можно задать { platform, home, env } — так тесты проверяют чужую систему.
// Если задан только home, переменные среды этого компьютера не читаются.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const GAME_DIR_NAME = "SlayTheSpire2";
const STEAM_APP_ID = "2868840";
const STATE_FILE = "sts-hud-state.json";

function context(options = {}) {
  return {
    platform: options.platform || process.platform,
    home: options.home || os.homedir(),
    env: options.env || (options.home ? {} : process.env)
  };
}

// Steam хранит список библиотек (в том числе на других дисках) в libraryfolders.vdf: "path"  "/Volumes/…"
function parseLibraryFolders(text) {
  return [...String(text || "").matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, "$1"));
}

// Ответ `reg query HKCU\Software\Valve\Steam /v SteamPath`.
function parseSteamRegistry(text) {
  return String(text || "").match(/SteamPath\s+REG_SZ\s+(.+?)\s*$/m)?.[1] || null;
}

let registrySteamPath;
function steamPathFromRegistry() {
  if (registrySteamPath === undefined) {
    try {
      registrySteamPath = parseSteamRegistry(childProcess.execFileSync(
        "reg", ["query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"],
        { encoding: "utf8", timeout: 3000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }));
    } catch {
      registrySteamPath = null; // Steam не установлен или reg недоступен
    }
  }
  return registrySteamPath;
}

// Папки, где может стоять сам Steam (существование не проверяется).
function steamRoots(options = {}) {
  const { platform, home, env } = context(options);
  if (platform === "darwin") return [path.join(home, "Library", "Application Support", "Steam")];
  if (platform === "win32") {
    const programs = [env["ProgramFiles(x86)"], env.ProgramFiles].filter(Boolean).map((dir) => path.join(dir, "Steam"));
    const registry = env === process.env && platform === process.platform ? steamPathFromRegistry() : null;
    return [...new Set([registry && path.normalize(registry), ...programs].filter(Boolean))];
  }
  return [
    path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "Steam"),
    path.join(home, ".steam", "steam"),
    path.join(home, ".steam", "root"),
    path.join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"),
    path.join(home, "snap", "steam", "common", ".local", "share", "Steam")
  ];
}

function realpath(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return dir;
  }
}

// Все библиотеки Steam. На Linux ~/.steam/steam — ссылка на ту же папку, поэтому без повторов.
function steamLibraries(options = {}) {
  const found = new Map();
  const add = (dir) => {
    const key = realpath(dir);
    if (!found.has(key)) found.set(key, dir);
  };
  for (const root of steamRoots(options)) {
    add(root);
    try {
      parseLibraryFolders(fs.readFileSync(path.join(root, "steamapps", "libraryfolders.vdf"), "utf8")).forEach(add);
    } catch {
      // Steam здесь нет или библиотека одна.
    }
  }
  return [...found.values()];
}

// Папки данных игры, где искать снимок мода, сейвы и настройки; первая — основная для этой системы.
function gameDataDirs(options = {}) {
  const { platform, home, env } = context(options);
  if (platform === "darwin") return [path.join(home, "Library", "Application Support", GAME_DIR_NAME)];
  if (platform === "win32") return [path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), GAME_DIR_NAME)];
  const flatpak = path.join(home, ".var", "app", "com.valvesoftware.Steam");
  return [
    path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), GAME_DIR_NAME),
    path.join(flatpak, ".local", "share", GAME_DIR_NAME),
    path.join(flatpak, "data", GAME_DIR_NAME),
    ...steamLibraries({ platform, home, env }).map((library) => path.join(
      library, "steamapps", "compatdata", STEAM_APP_ID,
      "pfx", "drive_c", "users", "steamuser", "AppData", "Roaming", GAME_DIR_NAME
    ))
  ];
}

// Файл с самым поздним временем записи; ни одного нет — null.
function newestFile(files) {
  let best = null;
  for (const file of files) {
    try {
      const mtime = fs.statSync(file).mtimeMs;
      if (!best || mtime > best.mtime) best = { file, mtime };
    } catch {
      // Файла нет — дальше.
    }
  }
  return best?.file || null;
}

module.exports = {
  STATE_FILE,
  STEAM_APP_ID,
  gameDataDirs,
  newestFile,
  parseLibraryFolders,
  parseSteamRegistry,
  steamLibraries,
  steamRoots
};
