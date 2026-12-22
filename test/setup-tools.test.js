const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { assemblyDirs, findGame, findPck, gameVersion, installedMod, modDir, modsEnabled, parseLibraryFolders, resourcesDir } = require("../scripts/lib/game-paths");
const { titleFromGameId } = require("../src/advisor/game-save");
const { compareVersions, sourceModVersion } = require("../scripts/doctor");

// Setup helpers: finding the game, the mod and its version. A fake $HOME, no real game needed.

function fakeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-home-"));
  const write = (rel, value) => {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  };
  return { home, write, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}

test("setup: Steam library list, escaped characters included", () => {
  const vdf = '"libraryfolders"\n{\n "0"\n {\n  "path"  "/a/Steam"\n }\n "1"\n {\n  "path"  "/Volumes/My \\"SSD\\""\n }\n}';
  assert.deepEqual(parseLibraryFolders(vdf), ["/a/Steam", '/Volumes/My "SSD"']);
  assert.deepEqual(parseLibraryFolders(""), []);
});

// The same checks for the three systems on any of them: platform, home and env are parameters.
const SYSTEMS = {
  darwin: { steam: "Library/Application Support/Steam", data: "Library/Application Support/SlayTheSpire2", game: "SlayTheSpire2.app/Contents/", mods: "MacOS/mods", resources: "Resources/" },
  win32: { steam: "Programs/Steam", data: "AppData/Roaming/SlayTheSpire2", game: "", mods: "mods", resources: "" },
  linux: { steam: ".local/share/Steam", data: ".local/share/SlayTheSpire2", game: "", mods: "mods", resources: "" }
};

for (const [platform, where] of Object.entries(SYSTEMS)) {
  test(`setup: ${platform}: game in a second Steam library, its version, its files and the installed mod`, () => {
    const { home, write, cleanup } = fakeHome();
    const options = { platform, home, env: { "ProgramFiles(x86)": path.join(home, "Programs") } };
    try {
      assert.equal(findGame(options), null);
      const game = `Drive/steamapps/common/Slay the Spire 2/${where.game}`;
      write(`${where.steam}/steamapps/libraryfolders.vdf`, `"path" "${path.join(home, "Drive").replace(/\\/g, "\\\\")}"`);
      write(`${game}${where.resources}release_info.json`, { version: "v0.111.1" });
      write(`${game}${where.resources}SlayTheSpire2.pck`, "GDPC");
      for (const arch of ["arm64", "x86_64"]) write(`${game}${where.resources}data_sts2_any_${arch}/sts2.dll`, "x");
      const found = findGame(options);
      assert.equal(found, path.join(home, game, "."));
      assert.equal(findGame({ ...options, env: { STS2GamePath: path.join(home, "nowhere") } }), null);
      assert.equal(gameVersion(found), "v0.111.1");
      assert.equal(path.basename(findPck(resourcesDir(found))), "SlayTheSpire2.pck");
      assert.deepEqual(assemblyDirs(found, "x64").map((dir) => path.basename(dir)), ["data_sts2_any_x86_64", "data_sts2_any_arm64"]);
      assert.match(assemblyDirs(found, "arm64")[0], /arm64$/);
      assert.equal(modDir(found), path.join(home, game, where.mods, "StsHudBridge"));
      assert.equal(installedMod(found), null);
      write(`${game}${where.mods}/StsHudBridge/StsHudBridge.json`, { version: "0.3.17" });
      assert.equal(installedMod(found), null, "a manifest without the dll is not an installed mod");
      write(`${game}${where.mods}/StsHudBridge/StsHudBridge.dll`, "x");
      assert.equal(installedMod(found).version, "0.3.17");
    } finally {
      cleanup();
    }
  });

  test(`setup: ${platform}: mods switched on / off / unknown in the game settings`, () => {
    const { home, write, cleanup } = fakeHome();
    const settings = `${where.data}/steam/1/settings.save`;
    try {
      assert.equal(modsEnabled({ platform, home }), null);
      write(settings, { mod_settings: { mods_enabled: true, mod_list: [{ id: "StsHudBridge", is_enabled: true }] } });
      assert.equal(modsEnabled({ platform, home }), true);
      write(settings, { mod_settings: { mods_enabled: true, mod_list: [{ id: "StsHudBridge", is_enabled: false }] } });
      assert.equal(modsEnabled({ platform, home }), false);
    } finally {
      cleanup();
    }
  });
}

test("setup: a folder without the game is not the game", () => {
  const { home, write, cleanup } = fakeHome();
  try {
    write(".local/share/Steam/steamapps/common/Slay the Spire 2/readme.txt", "left after uninstall");
    assert.equal(findGame({ platform: "linux", home }), null);
  } finally {
    cleanup();
  }
});

test("setup: versions compare as numbers; the mod version is the same everywhere", () => {
  assert.equal(compareVersions("0.3.9", "0.3.17"), -1);
  assert.equal(compareVersions("v0.111.1", "0.111.1"), 0);
  assert.equal(compareVersions("0.4", "0.3.17"), 1);
  const read = (file) => fs.readFileSync(path.join(__dirname, "..", "mod", file), "utf8");
  const version = sourceModVersion();
  assert.equal(read("ModEntry.cs").match(/ModVersion = "([^"]+)"/)[1], version);
  assert.equal(read("Snapshot.cs").match(/Schema = "sts-hud-bridge\/([^"]+)"/)[1], version,
    "schema and mod version move together: npm run doctor tells an old mod by its version");
});

test("setup: English names come from committed data, not from the local extract", () => {
  assert.equal(titleFromGameId("CARD.STRIKE_IRONCLAD"), "Strike");
  assert.equal(titleFromGameId("CARD.PERFECTED_STRIKE"), "Perfected Strike");
  assert.equal(titleFromGameId("RELIC.LOST_WISP"), "Lost Wisp");
  assert.equal(titleFromGameId("CARD.NO_SUCH_CARD"), "No Such Card");
});

test("doctor: local game texts are optional; another game version asks for a rebuild", () => {
  const { localDataRow } = require("../scripts/doctor");
  const meta = { gameVersion: "v1", cards: 5, languages: ["rus", "fra"] };
  assert.equal(localDataRow(null, "v1")[0], "info");
  assert.match(localDataRow(null, "v1")[3], /npm run data:local/);
  assert.deepEqual(localDataRow(meta, "v1"), ["ok", "Local game texts", "built for v1, 5 cards, 2 languages"]);
  assert.equal(localDataRow(meta, "v2")[0], "warn");
  assert.equal(localDataRow(meta, null)[0], "ok");
});

test("mod install: files are replaced, no temporary files are left; options", () => {
  const { install, parseArgs } = require("../scripts/build-mod");
  const { home, write, cleanup } = fakeHome();
  try {
    write("from/StsHudBridge.dll", "new");
    write("from/StsHudBridge.json", "{}");
    write("mods/StsHudBridge/StsHudBridge.dll", "old");
    const target = path.join(home, "mods", "StsHudBridge");
    install(["StsHudBridge.dll", "StsHudBridge.json"].map((name) => path.join(home, "from", name)), target);
    assert.deepEqual(fs.readdirSync(target).sort(), ["StsHudBridge.dll", "StsHudBridge.json"]);
    assert.equal(fs.readFileSync(path.join(target, "StsHudBridge.dll"), "utf8"), "new");
  } finally {
    cleanup();
  }
  assert.deepEqual(parseArgs([], { MODS_DIR: "x" }), { modsDir: "x", from: null });
  assert.equal(parseArgs(["--from", "ready"], {}).from, path.resolve("ready"));
  assert.throws(() => parseArgs(["--from"], {}), /needs a folder/);
  assert.throws(() => parseArgs(["--what"], {}), /unknown option/);
});

test("installer: options and help", () => {
  const { parseArgs, usage } = require("../scripts/install");
  assert.deepEqual(parseArgs(["--dry-run", "--mod-from", "ready"], {}), { dry: true, skipMod: false, yes: false, help: false, modFrom: "ready", modsDir: null });
  assert.throws(() => parseArgs(["--mods-dir"], {}), /needs a folder/);
  assert.throws(() => parseArgs(["--sudo"], {}), /unknown option/);
  for (const flag of ["--dry-run", "--skip-mod", "--mod-from", "--mods-dir", "--yes"]) assert.ok(usage().includes(flag), flag);
});
