const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { findGameContents, gameVersion, installedMod, modsEnabled, parseLibraryFolders } = require("../scripts/lib/game-paths");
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

test("setup: game in a second Steam library, its version and the installed mod", () => {
  const { home, write, cleanup } = fakeHome();
  try {
    assert.equal(findGameContents({ home, env: {} }), null);
    const contents = "Drive/steamapps/common/Slay the Spire 2/SlayTheSpire2.app/Contents";
    write("Library/Application Support/Steam/steamapps/libraryfolders.vdf", `"path" "${home}/Drive"`);
    write(`${contents}/Resources/release_info.json`, { version: "v0.111.1" });
    const found = findGameContents({ home, env: {} });
    assert.equal(found, path.join(home, contents));
    assert.equal(gameVersion(found), "v0.111.1");
    assert.equal(installedMod(found), null);
    write(`${contents}/MacOS/mods/StsHudBridge/StsHudBridge.json`, { version: "0.3.17" });
    assert.equal(installedMod(found), null, "a manifest without the dll is not an installed mod");
    write(`${contents}/MacOS/mods/StsHudBridge/StsHudBridge.dll`, "x");
    assert.equal(installedMod(found).version, "0.3.17");
  } finally {
    cleanup();
  }
});

test("setup: mods switched on / off / unknown in the game settings", () => {
  const { home, write, cleanup } = fakeHome();
  const settings = "Library/Application Support/SlayTheSpire2/steam/1/settings.save";
  try {
    assert.equal(modsEnabled(home), null);
    write(settings, { mod_settings: { mods_enabled: true, mod_list: [{ id: "StsHudBridge", is_enabled: true }] } });
    assert.equal(modsEnabled(home), true);
    write(settings, { mod_settings: { mods_enabled: true, mod_list: [{ id: "StsHudBridge", is_enabled: false }] } });
    assert.equal(modsEnabled(home), false);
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
