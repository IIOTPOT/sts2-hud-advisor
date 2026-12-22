require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildModAnalysis, interpretSnapshot } = require("../src/advisor/mod-bridge");
const { bonesBreakdown, OUTCOMES, TRIAL_OUTCOMES, rankEventOptions } = require("../src/advisor/advice/event-options");
const { load } = require("../src/advisor/event-options");
const { withLanguage } = require("../src/advisor/i18n");

// Оценка вариантов Нью и событий по забегам (data/event-options.json).

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const NOW = 1797700001500;
const data = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "event-options.json"), "utf8"));

function snapshot(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function advise(snap) {
  const mod = interpretSnapshot(snap, { now: NOW });
  assert.equal(mod.status, "ok");
  return buildModAnalysis(mod, {}).advice;
}

// Событие с заданными вариантами поверх колоды Некробиндера.
function eventSnap(event, page, keys, { run = {}, descriptions = {}, kill = [] } = {}) {
  const snap = snapshot("event-neow-necrobinder.json");
  snap.event = {
    id: `EVENT.${event}`,
    name: event,
    finished: false,
    options: keys.map((key, index) => ({
      index, key: `${event}.pages.${page}.options.${key}`, title: key, description: descriptions[key] || "",
      locked: false, proceed: false, relic: null, wouldKill: kill.includes(key)
    }))
  };
  Object.assign(snap.run, { floor: 6, totalFloor: 6 }, run);
  return snap;
}

const row = (advice, name) => advice.ranked.find((r) => r.name === name);

// ---------- экран игрока: Некробиндер, этаж 1, 52/66 HP, 99 золота ----------

test("neow: Scroll Boxes / New Leaf / Neow's Bones get different scores with reasons to the point", () => {
  const advice = advise(snapshot("event-neow-necrobinder.json"));
  assert.equal(advice.recommendation, "Возьми New Leaf");
  assert.equal(advice.bestOption, 1);
  assert.deepEqual(advice.ranked.map((r) => r.name), ["New Leaf", "Neow's Bones", "Scroll Boxes"]);
  const scores = advice.ranked.map((r) => r.score);
  assert.equal(new Set(scores).size, 3);
  assert.ok(scores[0] - scores[2] >= 3, `spread ${scores}`);
  assert.match(row(advice, "New Leaf").reasons[0], /^трансформируй Strike: \+\d,\d п\.п\. к победе$/);
  assert.match(row(advice, "Neow's Bones").reasons[0], /проклятие \(≈ −\d,\d\) съедает 2 реликвии \(≈ \+\d,\d\)/);
  assert.match(row(advice, "Neow's Bones").reasons[1], /Проклятие уберёшь в магазине за 75 золота/);
  assert.match(row(advice, "Scroll Boxes").reasons[0], /^\+3 карты сразу, из них полезных ≈ \d,\d: −/);
  assert.match(row(advice, "Scroll Boxes").reasons[1], /2 обычные и 1 необычная/);
  for (const r of advice.ranked) assert.doesNotMatch(r.reasons.join(" "), /к средней|нейтральная/);
});

test("neow: the same screen reads in English, with no Russian left", () => {
  const text = withLanguage("en", () => JSON.stringify((({ recommendation, detail, ranked }) => ({ recommendation, detail, ranked }))(advise(snapshot("event-neow-necrobinder.json")))));
  assert.match(text, /Take New Leaf/);
  assert.doesNotMatch(text, /[А-Яа-яЁё]/);
});

test("neow: the price of removing the curse follows the ascension", () => {
  const snap = snapshot("event-neow-necrobinder.json");
  snap.run.ascension = 10;
  assert.match(row(advise(snap), "Neow's Bones").reasons[1], /за 100 золота/);
});

test("neow: 2 relics minus the curse minus one usual relic gives the total", () => {
  const b = bonesBreakdown({ characterId: "CHARACTER.NECROBINDER" });
  assert.ok(b.curse > 2 && b.two > b.one && b.total < 0);
});

test("neow: the score depends on the character", () => {
  const score = (id) => {
    const snap = snapshot("event-neow-necrobinder.json");
    snap.run.characterId = `CHARACTER.${id}`;
    return row(advise(snap), "New Leaf").score;
  };
  assert.ok(score("NECROBINDER") > score("SILENT") + 1);
});

test("neow: transform and removal lose value when there is nothing weak to change", () => {
  const snap = snapshot("event-neow-necrobinder.json");
  const usual = row(advise(snap), "New Leaf").score;
  snap.run.deck = snap.run.deck.filter((card) => card.id === "CARD.UNLEASH" || card.id === "CARD.BODYGUARD");
  assert.ok(row(advise(snap), "New Leaf").score < usual);
});

// ---------- типы вариантов ----------

test("event: an HP payment is fine with HP to spare and dear without it", () => {
  const keys = ["RIP", "SHARE_KNOWLEDGE"];
  const descriptions = { RIP: "Потерять 5 ОЗ. Выбрать бесцветную карту." };
  const rich = advise(eventSnap("BRAIN_LEECH", "INITIAL", keys, { descriptions, run: { hp: 64, maxHp: 66 } }));
  assert.equal(rich.recommendation, "Выбери: RIP");
  assert.match(row(rich, "RIP").reasons[0], /^−5 HP, бесцветная карта на выбор: \+/);
  const poor = advise(eventSnap("BRAIN_LEECH", "INITIAL", keys, { descriptions, run: { hp: 14, maxHp: 66 } }));
  assert.ok(row(poor, "RIP").score < row(rich, "RIP").score);
  assert.match(row(poor, "RIP").reasons[0], /^−5 HP сейчас дорого: HP 14\/66/);
});

test("event: an option that kills is last and has no score", () => {
  const advice = advise(eventSnap("BRAIN_LEECH", "INITIAL", ["RIP", "SHARE_KNOWLEDGE"], { kill: ["RIP"], run: { hp: 4 } }));
  assert.equal(advice.bestOption, 1);
  assert.equal(advice.ranked[1].tier, "D");
  assert.match(advice.ranked[1].reasons[0], /убьёт/);
});

test("event: a curse is named with its price; gold and relics are named", () => {
  const treasury = advise(eventSnap("SUNKEN_TREASURY", "INITIAL", ["FIRST_CHEST", "SECOND_CHEST"]));
  assert.match(row(treasury, "SECOND_CHEST").reasons[0], /^\+333 золота, проклятие Greed \(≈ −4,1\)/);
  assert.match(row(treasury, "FIRST_CHEST").reasons[0], /^\+60 золота/);
  const punch = advise(eventSnap("PUNCH_OFF", "INITIAL", ["NAB", "I_CAN_TAKE_THEM"]));
  assert.equal(punch.recommendation, "Выбери: I_CAN_TAKE_THEM");
  assert.match(row(punch, "NAB").reasons[0], /^случайная реликвия, проклятие Injury/);
});

test("event: the pick is the option with more wins, not the popular one", () => {
  const holes = advise(eventSnap("FIELD_OF_MAN_SIZED_HOLES", "INITIAL", ["RESIST", "ENTER_YOUR_HOLE"]));
  assert.equal(holes.recommendation, "Выбери: RESIST");
  assert.ok(data.pages["FIELD_OF_MAN_SIZED_HOLES|INITIAL"].options.RESIST.share < 0.3);
  assert.match(holes.detail, /Гайд 3djuegos советует другое/);
});

test("event: chains compare going on with the way out of the same step", () => {
  const first = advise(eventSnap("SLIPPERY_BRIDGE", "INITIAL", ["OVERCOME", "HOLD_ON_0"]));
  assert.equal(first.recommendation, "Выбери: HOLD_ON_0");
  const snap = eventSnap("SLIPPERY_BRIDGE", "HOLD_ON_0", ["OVERCOME", "HOLD_ON_1"]);
  snap.event.options[0].key = "SLIPPERY_BRIDGE.pages.INITIAL.options.OVERCOME";
  assert.equal(advise(snap).recommendation, "Выбери: OVERCOME");
});

test("event: thin data shows no number — a guide decides, otherwise «нет данных»", () => {
  const snap = eventSnap("SLIPPERY_BRIDGE", "HOLD_ON_5", ["OVERCOME", "HOLD_ON_6"]);
  const deep = row(advise(snap), "HOLD_ON_6");
  assert.equal(deep.score, null);
  assert.match(deep.reasons[0], /гайд советует другое/);
  const mixed = advise(eventSnap("BRAIN_LEECH", "INITIAL", ["RIP", "SOMETHING_NEW"]));
  assert.equal(row(mixed, "SOMETHING_NEW").score, null);
  assert.match(row(mixed, "SOMETHING_NEW").reasons[0], /^нет данных/);
});

test("event: Relic Trader slots have no score — the relic decides, not the slot", () => {
  const advice = advise(eventSnap("RELIC_TRADER", "INITIAL", ["TOP", "MIDDLE", "BOTTOM"]));
  assert.ok(advice.ranked.every((r) => r.score === null && /решает сама реликвия/.test(r.reasons[0])));
  assert.equal(advice.bestOption, null);
});

test("event: Guilty leaves by itself, so it has no price", () => {
  const advice = advise(eventSnap("WELLSPRING", "INITIAL", ["BATHE", "BOTTLE"]));
  assert.match(row(advice, "BATHE").reasons[0], /проклятие Guilty \(уйдёт само\)/);
});

test("ancient: an unknown Ancient with unknown relics never shows a fake 5.0", () => {
  const snap = snapshot("event-neow-necrobinder.json");
  snap.event.id = "EVENT.NEW_ANCIENT";
  snap.event.options.forEach((o, i) => { o.relic = `RELIC.NOT_IN_DATA_${i}`; });
  const advice = advise(snap);
  assert.ok(advice.ranked.every((r) => r.score === null && r.tier === "?"));
  assert.equal(advice.bestOption, null);
  assert.equal(advice.recommendation, "Нет данных — решай по HP и колоде");
});

// ---------- покрытие ----------

// Пул Нью из кода игры v0.111.1 (Neow.AllPossibleOptions).
const NEOW_POOL = `CURSED_PEARL DOWSING_ROD HEFTY_TABLET LARGE_CAPSULE LEAFY_POULTICE NEOWS_BONES NEOWS_SACRIFICE
  PRECARIOUS_SHEARS SILKEN_TRESS SILVER_CRUCIBLE ARCANE_SCROLL BOOMING_CONCH FISHING_ROD GOLDEN_PEARL KALEIDOSCOPE
  LEAD_PAPERWEIGHT LOST_COFFER MASSIVE_SCROLL NEOWS_TORMENT NEW_LEAF PHIAL_HOLSTER PRECISE_SCISSORS SCROLL_BOXES
  WINGED_BOOTS LAVA_ROCK NEOWS_TALISMAN NUTRITIOUS_OYSTER POMANDER SMALL_CAPSULE STONE_HUMIDIFIER`.split(/\s+/);
const NO_NEOW_DATA = { MASSIVE_SCROLL: "co-op only" };
// События без строк в данных — с причиной.
const NO_EVENT_DATA = {
  DEPRECATED_ANCIENT_EVENT: "removed from the game",
  DEPRECATED_EVENT: "removed from the game",
  FAKE_MERCHANT: "a shop, not a choice",
  THE_ARCHITECT: "the final scene, no choice"
};

test("coverage: every Neow option has a score and a description, or a reason for none", () => {
  const options = data.pages["NEOW|"].options;
  const state = { characterId: "CHARACTER.IRONCLAD", character: "IRONCLAD", gold: 99, hp: 80, maxHp: 80, deckCards: interpretSnapshot(snapshot("event-neow-relics.json"), { now: NOW }).state.deckCards };
  for (const key of NEOW_POOL) {
    if (NO_NEOW_DATA[key]) { assert.equal(options[key], undefined, key); continue; }
    assert.ok(options[key].n >= 2000 && Number.isFinite(options[key].pp), key);
    assert.equal(options[key].c.filter(Number.isFinite).length, 5, `${key}: all characters`);
    const { ranked } = rankEventOptions({ id: "EVENT.NEOW", options: [{ index: 0, key, relic: { id: `RELIC.${key}`, name: key } }] }, state, { label: () => key, hpLoss: () => 0 });
    assert.match(ranked[0].reasons[0], /: /, `${key} has a description`);
  }
  assert.deepEqual(Object.keys(options).filter((key) => !NEOW_POOL.includes(key)), []);
});

test("coverage: every game event has options in the data or an explicit reason", () => {
  const { events } = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "generated-events-db.json"), "utf8"));
  const covered = new Set(Object.keys(data.pages).map((id) => id.split("|")[0]));
  const missing = events.map((e) => e.key).filter((key) => !covered.has(key) && !NO_EVENT_DATA[key]);
  assert.deepEqual(missing, []);
});

test("coverage: every option in the data has a number or a mark, and event options have a description", () => {
  const nameless = [];
  for (const [id, page] of Object.entries(data.pages)) {
    const [event, name] = id.split("|");
    for (const [key, option] of Object.entries(page.options)) {
      assert.ok(Number.isFinite(option.pp) || ["few", "single", "positional"].includes(option.none), `${id} ${key}`);
      if (page.ancient || event === "TINKER_TIME" || /^HOLD_ON/.test(key) || id === "TRIAL|REJECT") continue;
      if (!OUTCOMES[`${event}.${key}`] && !TRIAL_OUTCOMES[`${name}.${key}`]) nameless.push(`${id} ${key}`);
    }
  }
  assert.deepEqual(nameless, []);
});

test("guides: every pick points to a known source and a known option", () => {
  const { guides } = load();
  for (const [id, picks] of Object.entries(guides.picks)) {
    for (const [source, option] of Object.entries(picks)) {
      assert.ok(guides.sources[source]?.url, `${id}: ${source}`);
      const page = data.pages[id];
      if (page) assert.ok(page.options[option], `${id}: ${option}`);
    }
  }
});
