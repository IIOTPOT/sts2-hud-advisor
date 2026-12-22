require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gameDataDirs } = require("../src/advisor/platform-paths");
const {
  DEFAULT_MAX_AGE_MS,
  buildModAnalysis,
  interpretSnapshot,
  mergeModState,
  readModState,
  validateSnapshot
} = require("../src/advisor/mod-bridge");

// Детерминированные тесты моста к моду StsHudBridge (схема sts-hud-bridge/0.2).
// Фикстуры повторяют форму JSON, который пишет mod/Snapshot.cs; время фиксировано через
// options.now, файловый ввод — во временном каталоге.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const NOW = TS + 1500;

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function tempStateFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mod-bridge-test-"));
  const file = path.join(dir, "sts-hud-state.json");
  if (content !== undefined) fs.writeFileSync(file, content);
  return file;
}

test("mod-bridge/validate: accepts a 0.2 snapshot and rejects wrong schema / ts / gameplay flag", () => {
  assert.deepEqual(validateSnapshot(fixture("card-reward.json")), { ok: true, errors: [] });

  const legacy = validateSnapshot(fixture("legacy-0.1-heartbeat.json"));
  assert.equal(legacy.ok, false);
  assert.ok(legacy.errors.some((e) => /unsupported schema version: 0\.1/.test(e)));

  const noTs = { ...fixture("card-reward.json"), ts: undefined };
  assert.ok(validateSnapshot(noTs).errors.includes("missing or invalid ts"));

  const gameplay = { ...fixture("card-reward.json"), affects_gameplay: true };
  assert.ok(validateSnapshot(gameplay).errors.includes("affects_gameplay must be false"));

  assert.equal(validateSnapshot(null).ok, false);
  assert.equal(validateSnapshot({ schema: "other/0.2", ts: TS, screenType: "menu", affects_gameplay: false }).ok, false);
  // Патч-версия схемы совместима.
  assert.equal(validateSnapshot({ ...fixture("menu.json"), schema: "sts-hud-bridge/0.2.3" }).ok, true);
});

test("mod-bridge/freshness: ts older than maxAge is stale, far-future ts is stale, fresh is ok", () => {
  const snap = fixture("card-reward.json");
  assert.equal(interpretSnapshot(snap, { now: NOW }).status, "ok");
  assert.equal(interpretSnapshot(snap, { now: TS + DEFAULT_MAX_AGE_MS + 1 }).status, "stale");
  assert.equal(interpretSnapshot(snap, { now: TS + 5000, maxAgeMs: 4000 }).status, "stale");
  assert.equal(interpretSnapshot(snap, { now: TS - DEFAULT_MAX_AGE_MS - 1 }).status, "stale");
  // ts в секундах (как в спайке 0.1) понимается как секунды, а не 1970 год.
  const seconds = { ...snap, ts: TS / 1000 };
  assert.equal(interpretSnapshot(seconds, { now: NOW }).status, "ok");
  assert.equal(interpretSnapshot(snap, { now: NOW }).ageMs, 1500);
});

test("mod-bridge/card_reward: offered ids map to English names with upgrade marks and canSkip", () => {
  const mod = interpretSnapshot(fixture("card-reward.json"), { now: NOW });
  assert.equal(mod.status, "ok");
  assert.equal(mod.screenType, "card_reward");
  assert.deepEqual(mod.offeredIds, ["CARD.INFLAME", "CARD.SHRUG_IT_OFF", "CARD.ANGER"]);
  assert.deepEqual(mod.offered, ["Inflame", "Shrug It Off+", "Anger"]);
  assert.equal(mod.canSkip, true);
  assert.equal(mod.offer.canReroll, false);
  assert.equal(mod.offer.cards[1].localizedName, "loc:Shrug It Off");

  const s = mod.state;
  assert.equal(s.character, "Ironclad");
  assert.equal(s.characterId, "CHARACTER.IRONCLAD");
  assert.equal(s.act, 1);
  assert.equal(s.floor, 3);
  assert.equal(s.hp, 62);
  assert.equal(s.maxHp, 80);
  assert.equal(s.gold, 131);
  assert.equal(s.deck.length, 10);
  assert.ok(s.deck.includes("Bash+"), "upgraded deck card keeps the + suffix like game-save.js");
  assert.deepEqual(s.relics, ["Burning Blood"]);
  assert.deepEqual(s.relicIds, ["RELIC.BURNING_BLOOD"]);
  assert.deepEqual(s.potionIds, ["POTION.FIRE_POTION"]);
});

test("mod-bridge/analysis: card_reward builds an OCR-free analysis with a pick from the offer", () => {
  const mod = interpretSnapshot(fixture("card-reward.json"), { now: NOW });
  const analysis = buildModAnalysis(mod, { acceptedRewards: [], notes: [] });
  assert.equal(analysis.source, "mod");
  assert.equal(analysis.screenType, "card_reward");
  assert.equal(analysis.confidence, 100);
  assert.deepEqual(analysis.detectedCards.map((c) => c.id), mod.offeredIds);
  assert.ok(Array.isArray(analysis.advice.ranked) && analysis.advice.ranked.length === 3);
  const names = ["Inflame", "Shrug It Off", "Anger"];
  if (analysis.advice.pick !== null) assert.ok(names.includes(analysis.advice.pick));
  assert.equal(analysis.observed.hp, 62);
  assert.equal(analysis.canSkip, true);
  // Детерминизм: тот же вход → тот же совет.
  const again = buildModAnalysis(mod, { acceptedRewards: [], notes: [] });
  assert.deepEqual(again.advice, analysis.advice);
});

test("mod-bridge/analysis: non-skippable card choice always yields a pick", () => {
  const mod = interpretSnapshot(fixture("card-choice-noskip.json"), { now: NOW });
  assert.equal(mod.canSkip, false);
  const analysis = buildModAnalysis(mod, {});
  assert.equal(analysis.modScreenType, "card_choice");
  assert.equal(analysis.screenType, "card_reward");
  assert.ok(["Cinder", "Tremble", "Evil Eye"].includes(analysis.advice.pick));
});

test("mod-bridge/analysis: relic_choice routes offered relics through the relic scorer", () => {
  const mod = interpretSnapshot(fixture("relic-choice.json"), { now: NOW });
  assert.deepEqual(mod.offer.relics.map((r) => r.name), ["Anchor", "Akabeko", "Bag of Marbles"]);
  const analysis = buildModAnalysis(mod, {});
  assert.equal(analysis.screenType, "relic_choice");
  assert.equal(analysis.advice.ranked.length, 3);
  assert.deepEqual(analysis.detectedCards.map((c) => c.id), ["RELIC.ANCHOR", "RELIC.AKABEKO", "RELIC.BAG_OF_MARBLES"]);
});

test("mod-bridge/shop+event: exported, normalized and advised from the snapshot (no OCR)", () => {
  const shop = interpretSnapshot(fixture("shop.json"), { now: NOW });
  assert.equal(shop.status, "ok");
  assert.deepEqual(shop.offer.cards.map((c) => [c.name, c.cost, c.onSale]), [["Uppercut", 75, false], ["Battle Trance", 38, true]]);
  assert.deepEqual(shop.offer.relics.map((r) => [r.name, r.cost, r.affordable]), [["Anchor", 150, false]]);
  assert.deepEqual(shop.offer.cardRemoval, { available: true, cost: 75 });
  assert.ok(shop.state.deckCards.some((c) => c.id === "CARD.STRIKE_IRONCLAD" && c.type === "Attack"));
  const shopAnalysis = buildModAnalysis(shop, {});
  assert.equal(shopAnalysis.source, "mod");
  assert.equal(shopAnalysis.screenType, "shop");
  assert.ok(shopAnalysis.advice.recommendation.startsWith("Купи: "));
  assert.ok(shopAnalysis.advice.spent <= 131, "never spends more gold than the run has");
  assert.ok(!shopAnalysis.advice.purchases.some((p) => p.name === "Anchor"), "unaffordable relic is never advised");

  const event = interpretSnapshot(fixture("event.json"), { now: NOW });
  assert.equal(event.offer.id, "EVENT.BIG_FISH");
  assert.equal(event.offer.options.length, 2);
  assert.equal(event.offer.options[1].title, "loc:Box");
  const eventAnalysis = buildModAnalysis(event, {});
  assert.equal(eventAnalysis.screenType, "event");
  assert.equal(eventAnalysis.detectedEvent.id, "EVENT.BIG_FISH");
  assert.ok(eventAnalysis.advice.recommendation.length > 0);
  assert.match(eventAnalysis.advice.detail, /Big Fish/);
});

test("mod-bridge/event: empty event block falls back to the OCR path", () => {
  const snap = fixture("event.json");
  const mod = interpretSnapshot({ ...snap, event: { id: null, options: [] } }, { now: NOW });
  assert.equal(buildModAnalysis(mod, {}), null);
});

test("mod-bridge/merge: live mod context overrides save fields; unusable states change nothing", () => {
  const saved = { hp: 70, maxHp: 80, gold: 99, deck: ["Strike"], acceptedRewards: [{ card: "X" }], notes: [] };
  const mod = interpretSnapshot(fixture("card-reward.json"), { now: NOW });
  const merged = mergeModState(saved, mod);
  assert.equal(merged.hp, 62);
  assert.equal(merged.gold, 131);
  assert.equal(merged.deck.length, 10);
  assert.deepEqual(merged.acceptedRewards, [{ card: "X" }], "local-only fields survive");
  assert.equal(merged.stateSource, "mod");

  const menu = interpretSnapshot(fixture("menu.json"), { now: NOW });
  assert.equal(menu.status, "ok");
  assert.equal(menu.inRun, false);
  assert.equal(mergeModState(saved, menu), saved);
  assert.equal(buildModAnalysis(menu, saved), null);

  const stale = interpretSnapshot(fixture("card-reward.json"), { now: NOW + 60000 });
  assert.equal(mergeModState(saved, stale), saved);
  assert.equal(buildModAnalysis(stale, saved), null);
});

test("mod-bridge/readModState: missing, corrupt, BOM and valid files", () => {
  const missing = readModState({ path: tempStateFile(), now: NOW });
  assert.equal(missing.status, "missing");

  const corrupt = readModState({ path: tempStateFile("{ half-written"), now: NOW });
  assert.equal(corrupt.status, "invalid");
  assert.ok(corrupt.errors[0].startsWith("bad JSON"));

  const raw = fs.readFileSync(path.join(FIXTURES, "card-reward.json"), "utf8");
  const ok = readModState({ path: tempStateFile(`\uFEFF${raw}`), now: NOW });
  assert.equal(ok.status, "ok");
  assert.equal(ok.offered.length, 3);
  assert.ok(ok.statePath.endsWith("sts-hud-state.json"));

  const legacy = readModState({
    path: tempStateFile(fs.readFileSync(path.join(FIXTURES, "legacy-0.1-heartbeat.json"), "utf8")),
    now: NOW
  });
  assert.equal(legacy.status, "invalid");
});

test("game-save/modded: current_run.save from <steamId>/modded/profileN is a candidate", () => {
  const { listCurrentRunSaveCandidates } = require("../src/advisor/game-save");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mod-bridge-home-"));
  const base = path.join(gameDataDirs({ home })[0], "steam", "76561198000000000");
  const plain = path.join(base, "profile1", "saves");
  const modded = path.join(base, "modded", "profile1", "saves");
  fs.mkdirSync(plain, { recursive: true });
  fs.mkdirSync(modded, { recursive: true });
  fs.writeFileSync(path.join(plain, "current_run.save"), "{}");
  fs.writeFileSync(path.join(modded, "current_run.save"), "{}");
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(plain, "current_run.save"), old, old);
  const candidates = listCurrentRunSaveCandidates({ homeDir: home });
  assert.equal(candidates.length, 2);
  assert.ok(candidates[0].path.includes(`${path.sep}modded${path.sep}`), "newest (modded) save sorts first");
});

test("run-history/modded: history from <steamId>/modded/profileN is scanned too", () => {
  const { historyDirs } = require("../src/advisor/review/run-history");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mod-bridge-history-"));
  const base = path.join(gameDataDirs({ home })[0], "steam", "76561198000000000");
  fs.mkdirSync(path.join(base, "profile1", "saves", "history"), { recursive: true });
  fs.mkdirSync(path.join(base, "modded", "profile2", "saves", "history"), { recursive: true });
  const dirs = historyDirs(home);
  assert.ok(dirs.includes(path.join(base, "profile1", "saves", "history")));
  assert.ok(dirs.includes(path.join(base, "modded", "profile2", "saves", "history")));
  assert.ok(!dirs.some((d) => d.endsWith(`${path.sep}modded${path.sep}saves${path.sep}history`)), "the modded folder itself is not a profile");
});
