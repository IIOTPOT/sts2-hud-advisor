require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildModAnalysis, interpretSnapshot } = require("../src/advisor/mod-bridge");
const { adviseRest } = require("../src/advisor/advice/rest");
const { potionCombatNotes, potionStrength } = require("../src/advisor/potion-advice");
const { invalidateCodexExtraCache } = require("../src/advisor/codex-extra");

// Костёр, зелья и статистика событий по снимку мода 0.3.3 (фикстуры test/fixtures/mod-bridge/*.json)
// и офлайн-снимку Codex data/codex-extra-metrics.json.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const NOW = TS + 1500;

function load(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function analyze(snap) {
  const mod = interpretSnapshot(snap, { now: NOW });
  assert.equal(mod.status, "ok");
  return buildModAnalysis(mod, {});
}

function restState(snap) {
  return interpretSnapshot(snap, { now: NOW });
}

// ---------- костёр ----------

test("rest: low HP before the boss → rest, the reason names HP and floors to the boss", () => {
  const { advice, screenType } = analyze(load("rest-low-hp.json"));
  assert.equal(screenType, "rest");
  assert.equal(advice.restAction, "HEAL");
  assert.equal(advice.recommendation, "Отдохни: +24 HP");
  assert.match(advice.detail, /HP 24\/80: на босса нужно ~\d+ \(через 2 этажа\)/);
  assert.equal(advice.ranked.length, 3, "still shows the top-3 upgrades for reference");
});

test("rest: full HP → upgrade the card with the best Upgrade Elo (Uppercut), not a basic", () => {
  const { advice } = analyze(load("rest-full-hp.json"));
  assert.equal(advice.restAction, "SMITH");
  assert.equal(advice.recommendation, "Улучши Uppercut");
  assert.equal(advice.ranked[0].name, "Uppercut");
  assert.ok(advice.ranked.length === 3);
  assert.ok(!advice.ranked.some((r) => /^(Strike|Defend)$/.test(r.name)), "starters are not in the top 3");
  assert.ok(!advice.ranked.some((r) => r.name === "Inflame"), "already upgraded Inflame+ is not a candidate");
  assert.match(advice.ranked[0].reasons[0], /Elo улучшения \d+/);
});

test("rest: what is ahead decides — boss next vs nothing close (HP cost by threat)", () => {
  const mod = restState(load("rest-full-hp.json"));
  // 40/80: перед боссом — отдых; когда до костра пара этажей, а босс далеко — улучшение.
  const state = { ...mod.state, hp: 40 };
  assert.equal(adviseRest({ ...mod.offer, ahead: { bossIn: 1 } }, state).restAction, "HEAL");
  assert.equal(adviseRest({ ...mod.offer, ahead: { bossIn: 9, restIn: 3 } }, state).restAction, "SMITH");
  // Неизбежная элита через этаж при 45/80 — отдых, с причиной.
  const elite = adviseRest({ ...mod.offer, ahead: { bossIn: 9, eliteIn: 1, eliteAvoidable: false } }, { ...mod.state, hp: 45 });
  assert.equal(elite.restAction, "HEAL");
  assert.match(elite.detail, /на элиту нужно ~\d+ \(через 1 этаж\)/);
});

test("rest: unavailable options and used campfire", () => {
  const mod = restState(load("rest-low-hp.json"));
  const noSmith = mod.offer.options.map((o) => (o.id === "SMITH" ? { ...o, enabled: false } : o));
  const healthy = { ...mod.state, hp: 80 };
  assert.equal(adviseRest({ ...mod.offer, options: noSmith }, healthy).restAction, "HEAL");
  const noHeal = mod.offer.options.map((o) => (o.id === "HEAL" ? { ...o, enabled: false } : o));
  assert.equal(adviseRest({ ...mod.offer, options: noHeal }, mod.state).restAction, "SMITH");
  const used = adviseRest({ ...mod.offer, options: [] }, mod.state);
  assert.equal(used.restAction, null);
  assert.match(used.recommendation, /использован/);
});

test("rest: a relic action with a clearly better community lift (Dig) replaces the upgrade at healthy HP", () => {
  const mod = restState(load("rest-full-hp.json"));
  const options = [...mod.offer.options, { id: "DIG", title: "Копать", enabled: true }];
  const advice = adviseRest({ ...mod.offer, options }, mod.state);
  assert.equal(advice.restAction, "DIG");
  assert.match(advice.detail, /винрейт \+[\d,]+ п\.п\. против/);
  // При низком HP отдых важнее.
  const low = adviseRest({ ...mod.offer, options, ahead: { bossIn: 1 } }, { ...mod.state, hp: 20 });
  assert.equal(low.restAction, "HEAL");
});

test("rest: without the Codex snapshot the upgrade falls back to rarity/type rules", () => {
  const previous = process.env.STS2_CODEX_EXTRA_PATH;
  process.env.STS2_CODEX_EXTRA_PATH = path.join(FIXTURES, "does-not-exist.json");
  invalidateCodexExtraCache();
  try {
    const mod = restState(load("rest-full-hp.json"));
    const advice = adviseRest(mod.offer, mod.state);
    assert.equal(advice.restAction, "SMITH");
    assert.equal(advice.ranked[0].source, "rule");
    assert.match(advice.ranked[0].reasons[0], /нет статистики/);
    assert.equal(advice.ranked[0].rarity, "Uncommon", "uncommon Uppercut over commons and basics");
    assert.ok(!advice.ranked.some((r) => /^(Strike|Defend|Bash)$/.test(r.name)), "basics last");
  } finally {
    if (previous === undefined) delete process.env.STS2_CODEX_EXTRA_PATH;
    else process.env.STS2_CODEX_EXTRA_PATH = previous;
    invalidateCodexExtraCache();
  }
});

test("rest: old mod without the rest block → no advice (status line)", () => {
  const snap = load("rest-low-hp.json");
  delete snap.rest;
  assert.equal(analyze(snap), null);
});

// ---------- события ----------

test("event: statistics pick among unlocked options only; locked one stays unrecommended", () => {
  const { advice } = analyze(load("event-stats-locked.json"));
  assert.equal(advice.bestOption, 1);
  assert.equal(advice.recommendation, "Выбери: loc:Read Passage");
  assert.match(advice.detail, /выбирают «loc:Read Passage» в \d+%/);
  assert.match(advice.detail, /Недоступно: loc:Read Entire Book/);
  assert.equal(advice.eventStats.matched, 2);
  const locked = advice.ranked.find((r) => r.index === 2);
  assert.equal(locked.locked, true);
  assert.notEqual(advice.ranked[0].index, 2);
});

test("event: clearly better win rate beats raw popularity; a deadly option is never advised", () => {
  const open = analyze(load("event-stats-open.json")).advice;
  assert.equal(open.recommendation, "Выбери: loc:Read Entire Book");

  const snap = load("event-stats-open.json");
  snap.event.options[2].wouldKill = true;
  const deadly = analyze(snap).advice;
  assert.notEqual(deadly.bestOption, 2);
  assert.match(deadly.detail, /Смертельно сейчас: loc:Read Entire Book/);
});

test("event: no Codex row → previous behaviour (no stats, curated/affordability text)", () => {
  const snap = load("event-stats-open.json");
  snap.event.id = "EVENT.TEZCATARA";
  const { advice } = analyze(snap);
  assert.equal(advice.eventStats, undefined);
  assert.equal(advice.bestOption, undefined);
});

// ---------- зелья ----------

test("shop: potion with full slots → do not buy, reason says the slots are full", () => {
  const { advice } = analyze(load("shop-potions-full.json"));
  assert.equal(advice.recommendation, "Ничего не покупай, копи золото");
  assert.deepEqual(advice.purchases, []);
  const potions = advice.ranked.filter((r) => r.kind === "potion");
  assert.equal(potions.length, 2);
  for (const p of potions) {
    assert.equal(p.buy, false);
    assert.match(p.reasons[0], /слоты зелий заняты \(3\/3\)/);
  }
});

test("shop: with a free slot potions are valued by Codex stats, stronger first", () => {
  const { advice } = analyze(load("shop-potions-free.json"));
  const potions = advice.ranked.filter((r) => r.kind === "potion");
  assert.equal(potions[0].name, "Foul Potion");
  assert.ok(potions[0].value > potions[1].value);
  assert.match(potions[0].reasons[0], /винрейт сильных игроков/);
  assert.ok(advice.purchases.length <= 2, "no more potions than free slots");
});

test("rewards: full slots → swap the weakest potion only for a clearly better one", () => {
  const { advice, screenType } = analyze(load("rewards-potion-full.json"));
  assert.equal(screenType, "rewards");
  assert.equal(advice.recommendation, "Замени Glowwater Potion на Foul Potion");
  assert.match(advice.detail, /Слоты зелий 2\/2/);

  const snap = load("rewards-potion-full.json");
  snap.run.potions = [{ id: "POTION.FIRE_POTION", name: "x" }];
  assert.equal(analyze(snap).advice.recommendation, "Забери Foul Potion");

  snap.rewards.items = [{ type: "GoldReward", skipped: false, amount: 10 }];
  assert.equal(analyze(snap), null, "no potion on the screen → status line");
});

test("potion strength: unknown potion is average; known ones carry a Codex reason", () => {
  assert.equal(potionStrength({ id: "POTION.NOT_A_POTION" }, {}).strength, 5);
  const foul = potionStrength({ id: "POTION.FOUL_POTION" }, { characterId: "CHARACTER.IRONCLAD" });
  const glow = potionStrength({ id: "POTION.GLOWWATER_POTION" }, { characterId: "CHARACTER.IRONCLAD" });
  assert.ok(foul.strength > glow.strength);
});

test("combat: payload carries potion notes; block potion is flagged for a lethal hit", () => {
  const block = analyze(load("combat-block.json"));
  assert.ok(Array.isArray(block.potionNotes));
  assert.equal(block.potionNotes[0].id, "POTION.FIRE_POTION");
  assert.equal(typeof block.potionNotes[0].note, "string");

  const combat = {
    turn: 3,
    player: { hp: 10, maxHp: 80, block: 0 },
    potions: [{ id: "POTION.BLOCK_POTION", name: "Block Potion", vars: { Block: { base: 12 } } }, { id: "POTION.FIRE_POTION", name: "Fire Potion", vars: { Damage: { base: 20 } } }],
    enemies: [{ id: "MONSTER.X", name: "Jaw Worm", hp: 15, block: 0, hittable: true, intents: [{ type: "Attack", total: 14 }] }]
  };
  const notes = potionCombatNotes(combat, { room: "Monster" });
  assert.equal(notes[0].useNow, true);
  assert.match(notes[0].note, /пей сейчас: входящий 14 ≥ HP 10/);
  assert.equal(notes[1].useNow, true);
  assert.match(notes[1].note, /добьёт Jaw Worm/);
});
