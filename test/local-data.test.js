const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Texts of the game are optional: npm run data:local builds them, the advice does not depend on them.

const { buildLocalData } = require("../scripts/build-local-data");
const { localMeta, localNames } = require("../src/advisor/local-data");
const { cardTextFacts, hasGameText, hasSignal, potionHasSignal, potionTextFacts, textNumber } = require("../src/advisor/text-signals");
const { classifyCard } = require("../src/advisor/deck-profile");
const { analyzeScreen } = require("../src/advisor/analyzer");
const { invalidateCardCache, findCardByName } = require("../src/advisor/card-db");

const SYNTHETIC = path.join(__dirname, "fixtures", "local-data");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-local-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withLocalDir(dir, run) {
  const before = process.env.STS2_LOCAL_DATA_DIR;
  process.env.STS2_LOCAL_DATA_DIR = dir;
  invalidateCardCache();
  try {
    return run();
  } finally {
    if (before === undefined) delete process.env.STS2_LOCAL_DATA_DIR;
    else process.env.STS2_LOCAL_DATA_DIR = before;
    invalidateCardCache();
  }
}

// A Godot 4 archive (GDPC v3) with the given files.
function writePck(file, files) {
  const entries = Object.entries(files).map(([name, value]) => [Buffer.from(name), Buffer.from(typeof value === "string" ? value : JSON.stringify(value))]);
  const header = Buffer.alloc(112);
  header.write("GDPC", 0, "ascii");
  header.writeUInt32LE(3, 4);
  header.writeUInt32LE(2, 20); // offsets from the start of the data
  header.writeBigUInt64LE(112n, 24);
  const data = Buffer.concat(entries.map(([, body]) => body));
  header.writeBigUInt64LE(BigInt(112 + data.length), 32);
  const count = Buffer.alloc(4);
  count.writeUInt32LE(entries.length, 0);
  const list = [count];
  let offset = 0;
  for (const [name, body] of entries) {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(name.length, 0);
    const meta = Buffer.alloc(36);
    meta.writeBigUInt64LE(BigInt(offset), 0);
    meta.writeBigUInt64LE(BigInt(body.length), 8);
    list.push(size, name, meta);
    offset += body.length;
  }
  fs.writeFileSync(file, Buffer.concat([header, data, ...list]));
}

test("data:local: texts and names from a .pck, colour marks removed", (t) => {
  const dir = tempDir(t);
  const pckPath = path.join(dir, "game.pck");
  writePck(pckPath, {
    "localization/eng/cards.json": { "TEST_CARD.title": "Test", "TEST_CARD.description": "Gain {Block:diff()} [gold]Block[/gold].", "TEST_CARD.other": "no" },
    "localization/rus/cards.json": { "TEST_CARD.title": "ru:Test" },
    "localization/rus/monsters.json": { "FOE.name": "ru:Foe", "FOE.moves.BITE.title": "ru:Bite" },
    "localization/completion.json": {}
  });
  fs.writeFileSync(path.join(dir, "release_info.json"), JSON.stringify({ version: "v-test" }));
  const outDir = path.join(dir, "local");
  const meta = buildLocalData({ pckPath, outDir });
  assert.equal(meta.gameVersion, "v-test");
  assert.deepEqual(meta.languages, ["rus"]);
  withLocalDir(outDir, () => {
    assert.equal(localMeta().cards, 1);
    assert.deepEqual(localNames("rus"), { cards: { TEST_CARD: "ru:Test" }, monsters: { FOE: "ru:Foe" }, moves: { "FOE.BITE": "ru:Bite" } });
    assert.equal(localNames("../x"), null);
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, "descriptions.json"), "utf8")), { cards: { TEST_CARD: "Gain {Block:diff()} Block." } });
});

test("data:local: no game or an unknown format is a clear error, the old result stays", (t) => {
  const dir = tempDir(t);
  assert.throws(() => buildLocalData({ pckPath: path.join(dir, "none.pck"), outDir: dir }), /no \.pck file/);
  const bad = path.join(dir, "bad.pck");
  fs.writeFileSync(bad, Buffer.alloc(200, 1));
  assert.throws(() => buildLocalData({ pckPath: bad, outDir: dir }), /not a Godot/);
  const empty = path.join(dir, "empty.pck");
  writePck(empty, { "localization/eng/other.json": {} });
  assert.throws(() => buildLocalData({ pckPath: empty, outDir: dir }), /new to this version/);
  assert.equal(fs.existsSync(path.join(dir, "meta.json")), false);
});

test("text signals: stored facts give the same answers as the text", () => {
  const text = "Deal {Damage:diff()} damage 3 times.\nGain {Energy:energyIcons()}.\nDraw 2 cards.";
  const stored = { id: "CARD.X", name: "X", type: "Attack", ...cardTextFacts(text) };
  const raw = { id: "CARD.X", name: "X", type: "Attack", description: text };
  assert.deepEqual(classifyCard(stored), classifyCard(raw));
  assert.deepEqual(classifyCard(stored).roles, ["damage", "draw"]);
  for (const card of [stored, raw]) {
    assert.equal(textNumber(card, "times"), 3);
    assert.equal(textNumber(card, "draw"), 2);
    assert.equal(hasSignal(card, "energyOnPlay"), true);
    assert.equal(hasSignal(card, "nextTurn"), false);
    assert.equal(hasGameText(card), true);
  }
  assert.deepEqual(cardTextFacts(""), {});
  assert.equal(hasGameText({}), false);
  assert.equal(hasSignal(null, "poison"), false);
  assert.throws(() => hasSignal(raw, "tpyo"), /unknown signal/);
  assert.equal(potionHasSignal(potionTextFacts("Gain {Block} Block."), "block"), true);
});

test("local texts: used by the card base, not needed by the advice", () => {
  const fixtures = fs.readdirSync(path.join(__dirname, "fixtures")).filter((name) => name.startsWith("card-reward"));
  assert.ok(fixtures.length >= 4);
  const picks = (dir) => withLocalDir(dir, () => fixtures.map((name) => {
    const { ocrInput } = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8"));
    const { advice } = analyzeScreen(ocrInput);
    return [name, advice.pick, (advice.ranked || []).map((r) => [r.card.name, r.score, r.reasons])];
  }));
  assert.deepEqual(picks(path.join(SYNTHETIC, "missing")), picks(SYNTHETIC));
  withLocalDir(SYNTHETIC, () => assert.match(findCardByName("Tremble").description, /Vulnerable/));
  withLocalDir(path.join(SYNTHETIC, "missing"), () => assert.equal(findCardByName("Tremble").description, undefined));
});
