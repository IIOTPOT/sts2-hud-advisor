const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gameProcessProbe } = require("../src/advisor/game-process");
const { STRINGS, platformEntry } = require("../src/advisor/i18n");
const { gameDataDirs, newestFile, parseSteamRegistry, steamLibraries, steamRoots } = require("../src/advisor/platform-paths");
const { clampGeometry } = require("../src/advisor/settings");

// What differs between macOS, Windows and Linux. Each system is checked on every system.

const HOME = path.join(path.sep, "h");
const under = (dirs, root = HOME) => dirs.map((dir) => path.relative(root, dir).split(path.sep).join("/"));

test("platform: the game's data folder on each system", () => {
  assert.deepEqual(under(gameDataDirs({ platform: "darwin", home: HOME })), ["Library/Application Support/SlayTheSpire2"]);
  assert.deepEqual(under(gameDataDirs({ platform: "win32", home: HOME })), ["AppData/Roaming/SlayTheSpire2"]);
  assert.deepEqual(under(gameDataDirs({ platform: "win32", home: HOME, env: { APPDATA: path.join(HOME, "Other") } })), ["Other/SlayTheSpire2"]);
  const linux = under(gameDataDirs({ platform: "linux", home: HOME }));
  assert.equal(linux[0], ".local/share/SlayTheSpire2");
  assert.ok(linux.includes(".local/share/Steam/steamapps/compatdata/2868840/pfx/drive_c/users/steamuser/AppData/Roaming/SlayTheSpire2"), "Proton");
  assert.equal(under(gameDataDirs({ platform: "linux", home: HOME, env: { XDG_DATA_HOME: path.join(HOME, "xdg") } }))[0], "xdg/SlayTheSpire2");
});

test("platform: where Steam is; the registry answer", () => {
  assert.deepEqual(under(steamRoots({ platform: "darwin", home: HOME })), ["Library/Application Support/Steam"]);
  const env = { "ProgramFiles(x86)": path.join(HOME, "x86"), ProgramFiles: path.join(HOME, "x64") };
  assert.deepEqual(under(steamRoots({ platform: "win32", home: HOME, env })), ["x86/Steam", "x64/Steam"]);
  assert.ok(under(steamRoots({ platform: "linux", home: HOME })).includes(".var/app/com.valvesoftware.Steam/.local/share/Steam"), "Flatpak");
  const answer = "\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    d:/games/my steam\r\n\r\n";
  assert.equal(parseSteamRegistry(answer), "d:/games/my steam");
  assert.equal(parseSteamRegistry("ERROR: not found"), null);
});

test("platform: a Steam library reached by two paths is listed once", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-steam-"));
  try {
    const real = path.join(home, ".local", "share", "Steam");
    fs.mkdirSync(real, { recursive: true });
    fs.mkdirSync(path.join(home, ".steam"));
    fs.symlinkSync(real, path.join(home, ".steam", "steam"), "junction");
    const same = steamLibraries({ platform: "linux", home }).filter((dir) => fs.existsSync(dir));
    assert.deepEqual(same, [real]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("platform: of several state files the newest one is used", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-newest-"));
  try {
    const [a, b] = ["a", "b"].map((name) => path.join(dir, name));
    fs.writeFileSync(a, "");
    fs.writeFileSync(b, "");
    fs.utimesSync(a, 1000, 1000);
    assert.equal(newestFile([a, b, path.join(dir, "none")]), b);
    assert.equal(newestFile([path.join(dir, "none")]), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("platform: is the game running", () => {
  const mac = gameProcessProbe("darwin");
  assert.deepEqual([mac.command, ...mac.args], ["pgrep", "-x", "Slay the Spire 2"]);
  assert.deepEqual([0, 1, "ENOENT"].map((code) => mac.isRunning({ code })), [true, false, null]);
  const win = gameProcessProbe("win32");
  assert.equal(win.isRunning({ code: 0, stdout: '"System","4"\r\n"SlayTheSpire2.exe","812","Console"\r\n' }), true);
  assert.equal(win.isRunning({ code: 0, stdout: '"SlayTheSpire.exe","812"\r\n"notes slaythespire2.exe","9"\r\n' }), false);
  assert.equal(win.isRunning({ code: "ENOENT", stdout: "" }), null);
  const linux = gameProcessProbe("linux");
  for (const name of ["SlayTheSpire2", "SlayTheSpire2.e", "Slay the Spire 2", "Slay the Spire "]) {
    assert.equal(linux.isRunning({ code: 0, stdout: `bash\n${name}\nps\n` }), true, name);
  }
  assert.equal(linux.isRunning({ code: 0, stdout: "SlayTheSpire\nsteam\n" }), false);
});

test("platform: texts name the keys and commands of the system", () => {
  const files = fs.readdirSync(path.join(__dirname, "..", "src", "advisor", "strings"));
  const entries = files.flatMap((file) => Object.entries(require(`../src/advisor/strings/${file}`)));
  for (const [key, entry] of entries) {
    assert.equal(platformEntry(entry, "darwin"), entry);
    for (const text of Object.values(platformEntry(entry, "win32"))) {
      assert.doesNotMatch(text, /Ctrl\+Option|build\.sh/, key);
    }
  }
  const { theGameIsRunningWithout: noMod } = require("../src/advisor/strings/status");
  assert.match(platformEntry(noMod, "linux").en, /npm run mod/);
  assert.doesNotMatch(platformEntry(noMod, "linux").en, /OCR/);
  assert.equal(STRINGS["status.theGameIsRunningWithout"].en, platformEntry(noMod).en);
});

test("platform: the chosen monitor survives in the settings, junk does not", () => {
  assert.equal(clampGeometry({ displayId: 2528732444 }).displayId, 2528732444);
  assert.equal(clampGeometry({}).displayId, null);
  assert.equal(clampGeometry({ displayId: "left" }).displayId, null);
});
