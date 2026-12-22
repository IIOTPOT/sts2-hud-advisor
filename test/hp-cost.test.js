require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ancientRefund, hpCost, needHp, riskTolerance } = require("../src/advisor/advice/hp-cost");
const { adviseRest } = require("../src/advisor/advice/rest");
const { interpretSnapshot } = require("../src/advisor/mod-bridge");

// Единая «цена HP» (hp-cost.js): сколько HP нужно на ближайший вынужденный бой (по доле смертей
// в route-stats при таком HP), запас и цена потери HP с учётом лечения Древнего в начале акта.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const NOW = 1797700000000 + 1500;

function restSnap(name) {
  return interpretSnapshot(JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8")), { now: NOW });
}

test("Ancient heal: full missing HP below A2, 80% from A2 (AscensionLevel.WearyTraveler)", () => {
  assert.equal(ancientRefund(0), 1);
  assert.equal(ancientRefund(1), 1);
  assert.equal(ancientRefund(2), 0.8);
  assert.equal(ancientRefund(10), 0.8);
});

test("needed HP grows with ascension and with a weaker deck", () => {
  assert.ok(riskTolerance(0) > riskTolerance(9));
  const base = { act: 1, maxHp: 80, deckFactor: 1 };
  const eliteA0 = needHp("elite", { ...base, ascension: 0 });
  const eliteA10 = needHp("elite", { ...base, ascension: 10 });
  assert.ok(eliteA10 > eliteA0, `A10 ${eliteA10} > A0 ${eliteA0}`);
  assert.ok(eliteA0 >= 35 && eliteA10 <= 75);
  assert.ok(needHp("boss", { ...base, ascension: 0, deckFactor: 1.4 }) > needHp("boss", { ...base, ascension: 0 }));
});

test("hpCost: HP below what the boss needs → expensive, reason names HP and the need", () => {
  const cost = hpCost({ hp: 24, maxHp: 80, ascension: 0, act: 1 }, { bossIn: 2, restIn: null });
  assert.equal(cost.threat.kind, "boss");
  assert.ok(cost.spare < 0);
  assert.ok(cost.perHp > 1.5);
  assert.match(cost.reason, /HP 24\/80: на босса нужно ~\d+/);
});

test("hpCost: end of act with HP to spare → cheap, the Ancient refunds most of it", () => {
  const a3 = hpCost({ hp: 76, maxHp: 80, ascension: 3, act: 1 }, { bossIn: 2, restIn: null });
  assert.equal(a3.cheap, true);
  assert.ok(a3.perHp < 0.6);
  assert.match(a3.reason, /Древний вернёт 80% недостающего HP/);
  const a0 = hpCost({ hp: 76, maxHp: 80, ascension: 0, act: 1 }, { bossIn: 2, restIn: null });
  assert.match(a0.reason, /Древний вернёт всё недостающее HP/);
  assert.ok(a0.perHp <= a3.perHp);
  // С костром до босса HP можно вернуть отдыхом — цена обычная.
  const mid = hpCost({ hp: 76, maxHp: 80, ascension: 3, act: 1 }, { bossIn: 8, restIn: 3 });
  assert.equal(mid.cheap, false);
});

test("hpCost: forced elite before the next rest is the threat; an avoidable one is not", () => {
  const forced = hpCost({ hp: 50, maxHp: 80, ascension: 0, act: 1 }, { bossIn: 9, eliteIn: 1, eliteAvoidable: false, restIn: 4 });
  assert.equal(forced.threat.kind, "elite");
  const avoidable = hpCost({ hp: 50, maxHp: 80, ascension: 0, act: 1 }, { bossIn: 9, eliteIn: 1, eliteAvoidable: true, restIn: 4 });
  assert.notEqual(avoidable.threat.kind, "elite");
});

// ---------- костёр на цене HP ----------

test("rest: 70% HP, boss next, A0 → upgrade (HP is enough for the boss, rest would be a waste)", () => {
  const mod = restSnap("rest-full-hp.json");
  const advice = adviseRest({ ...mod.offer, ahead: { bossIn: 1, restIn: null } }, { ...mod.state, hp: 56, ascension: 0 });
  assert.equal(advice.restAction, "SMITH");
});

test("rest: forced elite next floor at 56/80 — upgrade on A0, rest on A10 (margin grows with ascension)", () => {
  const mod = restSnap("rest-full-hp.json");
  const ahead = { bossIn: 9, eliteIn: 1, eliteAvoidable: false, restIn: 5 };
  assert.equal(adviseRest({ ...mod.offer, ahead }, { ...mod.state, hp: 56, ascension: 0 }).restAction, "SMITH");
  const a10 = adviseRest({ ...mod.offer, ahead }, { ...mod.state, hp: 56, ascension: 10 });
  assert.equal(a10.restAction, "HEAL");
  assert.match(a10.detail, /на элиту нужно ~\d+/);
});

test("rest: another campfire before the boss → upgrade now at half HP, rest later if needed", () => {
  const mod = restSnap("rest-full-hp.json");
  const advice = adviseRest({ ...mod.offer, ahead: { bossIn: 6, restIn: 3 } }, { ...mod.state, hp: 40, ascension: 0 });
  assert.equal(advice.restAction, "SMITH");
});

test("rest: low HP before the boss still rests, with the need in the reason", () => {
  const mod = restSnap("rest-low-hp.json");
  const advice = adviseRest(mod.offer, mod.state);
  assert.equal(advice.restAction, "HEAL");
  assert.match(advice.detail, /HP 24\/80: на босса нужно ~\d+/);
});

// ---------- события на цене HP ----------

const { buildModAnalysis } = require("../src/advisor/mod-bridge");
const { optionHpLoss } = require("../src/advisor/advice/event");

function eventSnap(hp, floor, descriptions) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "event-stats-open.json"), "utf8"));
  snap.run.hp = hp;
  snap.run.floor = floor;
  snap.event.options.forEach((option, i) => { option.description = descriptions[i] || ""; });
  return interpretSnapshot(snap, { now: NOW });
}

test("event: HP loss is parsed from the option text (ru/en), Max HP loss is not HP", () => {
  assert.equal(optionHpLoss({ description: "Потерять 12 ОЗ. Получить реликвию." }), 12);
  assert.equal(optionHpLoss({ description: "Lose 7 HP. Upgrade 2 cards." }), 7);
  assert.equal(optionHpLoss({ description: "Потерять 5 макс. ОЗ." }), 0);
  assert.equal(optionHpLoss({ description: "Получить 50 золота." }), 0);
});

test("event: HP trade is discounted by the HP cost — skipped when HP is short, allowed at the end of the act", () => {
  const descriptions = ["", "", "Потерять 20 ОЗ."]; // «Read Entire Book» стоит 20 HP
  const short = buildModAnalysis(eventSnap(40, 4, descriptions), {}).advice;
  assert.notEqual(short.bestOption, 2, "HP 40/80 early in the act: the 20-HP option is not advised");
  assert.match(short.detail, /HP 40\/80: на босса нужно/);

  const cheap = buildModAnalysis(eventSnap(78, 14, descriptions), {}).advice;
  assert.equal(cheap.bestOption, 2, "78/80 near the boss: HP is cheap, the community choice stands");
});
