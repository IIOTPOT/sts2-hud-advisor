require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Скрипты врагов в совете: прогноз ходов по автомату из кода игры (enemy-script.js) — выбор цели по
// предотвращённому урону за ближайшие ходы, причина с ходом врага, летал и выживание выше.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;

function advise(snap) {
  const analysis = buildModAnalysis(interpretSnapshot(snap, { now: TS + 1500 }), {});
  assert.ok(analysis, "combat advice");
  const { advice } = analysis;
  assert.ok(advice.recommendation.length <= 70, `headline ≤70: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= 230, `detail short: ${advice.detail}`);
  return advice;
}

const card = (id, name, type, cost, vars, extra = {}) => ({
  id, name, type, cost, canPlay: true, target: type === "Attack" ? "AnyEnemy" : "Self", keywords: [], vars, ...extra
});
const strike = (n = 6) => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: n, value: n, vs: [n, n] } });
const defend = (b = 5) => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: b, value: b } });
const attack = (n, hits = 1) => ({ type: "Attack", damage: n, hits, total: n * hits });

function scenario({ hp = 80, maxHp = 80, energy = 3, hand, enemies, powers = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp, block: 0, powers },
    drawPileCards: [strike(), strike(), strike(), defend(), defend()], discardPileCards: [], enemies
  });
  return snap;
}

const script = (state, followId, log, fields = {}) => ({ state, followId, mustPerformOnce: false, performedFirst: true, log, slot: null, fields });

// Byrdonis: клюёт 3×3 сейчас, в следующий ход — Swoop 17.
const byrdonis = (hp, index = 0) => ({
  index, id: "MONSTER.BYRDONIS", name: "Byrdonis", hp, maxHp: 84, block: 0, hittable: true,
  move: "PECK_MOVE", intents: [attack(3, 3)], powers: [], script: script("PECK_MOVE", "SWOOP_MOVE", ["SWOOP_MOVE", "PECK_MOVE"])
});
// Fogmog: Headbutt 14 сейчас, дальше — Swipe 8 (+1 силы).
const fogmog = (hp, index = 1) => ({
  index, id: "MONSTER.FOGMOG", name: "Fogmog", hp, maxHp: 74, block: 0, hittable: true,
  move: "HEADBUTT_MOVE", intents: [attack(14)], powers: [], script: script("HEADBUTT_MOVE", "SWIPE_MOVE", ["ILLUSION_MOVE", "SWIPE_MOVE", "SWIPE_RANDOM_MOVE", "HEADBUTT_MOVE"])
});

test("enemy scripts: no kill this turn — damage the enemy that hits harder next turn (Byrdonis Swoop 17 > Fogmog Swipe 8)", () => {
  const advice = advise(scenario({ hand: [strike(), strike(), strike()], enemies: [byrdonis(24), fogmog(24)] }));
  const targets = advice.plan.steps.map((s) => s.target);
  assert.ok(targets.every((t) => t === "Byrdonis"), JSON.stringify(advice.plan.steps));
  assert.equal(advice.plan.reason, "focus_threat");
  assert.match(advice.detail, /Сначала Byrdonis: в след\. ход бьёт 17/);
});

test("enemy scripts: forecast in the plan view — next moves per enemy", () => {
  const advice = advise(scenario({ hand: [strike(), strike(), strike()], enemies: [byrdonis(24), fogmog(24)] }));
  const view = advice.plan.lookahead.script;
  assert.ok(Array.isArray(view) && view.length === 2, JSON.stringify(advice.plan.lookahead));
  const b = view.find((v) => v.enemy === "Byrdonis");
  assert.equal(b.turns[0].text, "17");
  assert.equal(b.turns[0].move, "SWOOP_MOVE");
});

test("enemy scripts: a kill now still wins over future threat (Fogmog dies, its 14 is spared)", () => {
  const advice = advise(scenario({ hand: [strike(), strike(), strike()], enemies: [byrdonis(24), fogmog(18)] }));
  assert.deepEqual(advice.plan.kills, ["Fogmog"]);
});

test("enemy scripts: lethal on both stays lethal", () => {
  const advice = advise(scenario({ energy: 4, hand: [strike(), strike(), strike(), strike()], enemies: [byrdonis(12), fogmog(12)] }));
  assert.equal(advice.plan.status, "lethal");
});

test("enemy scripts: survival this turn stays above target choice", () => {
  const advice = advise(scenario({ hp: 22, energy: 2, hand: [strike(), strike(), defend(15)], enemies: [byrdonis(24), fogmog(24)] }));
  assert.ok(advice.plan.steps.some((s) => s.card === "Defend"), JSON.stringify(advice.plan.steps));
  assert.equal(advice.plan.survives, true);
});

test("enemy scripts: enemy buffs this turn — block is not needed, the reason names its move", () => {
  const beast = {
    index: 0, id: "MONSTER.CEREMONIAL_BEAST", name: "Ceremonial Beast", hp: 200, maxHp: 252, block: 0, hittable: true,
    move: "STAMP_MOVE", intents: [{ type: "Buff" }], powers: [], script: script("STAMP_MOVE", "PLOW_MOVE", ["STAMP_MOVE"])
  };
  const advice = advise(scenario({ energy: 1, hand: [strike(), defend()], enemies: [beast] }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Strike"]);
  assert.equal(advice.plan.reason, "no_block_needed");
  assert.match(advice.detail, /Блок не нужен: Ceremonial Beast бафается/);
  assert.match(advice.detail, /след\. ход/);
});

test("enemy scripts: old mod (no script) — forecast from the current move, same target choice", () => {
  const b = byrdonis(24);
  const f = fogmog(24);
  delete b.script;
  delete f.script;
  const advice = advise(scenario({ hand: [strike(), strike(), strike()], enemies: [b, f] }));
  assert.ok(advice.plan.steps.every((s) => s.target === "Byrdonis"), JSON.stringify(advice.plan.steps));
});

test("enemy scripts: Weak before the known heavy hit — next move from the script, not only from the mod's followUp", () => {
  const weaken = card("CARD.TEST_WEAKEN", "Test Weaken", "Skill", 1, { WeakPower: { base: 2 } }, { target: "AnyEnemy" });
  const b = byrdonis(84);
  const advice = advise(scenario({ energy: 1, hand: [strike(), weaken], enemies: [b] }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Test Weaken"]);
  assert.equal(advice.plan.reason, "weak_before_hit");
  assert.match(advice.detail, /удар 17/);
});

test("enemy scripts: don't finish a lone Decimillipede segment — it reattaches with HP while others live", () => {
  const reattach = [{ id: "POWER.REATTACH_POWER", name: "Reattach", amount: 25 }];
  const seg = (id, hp, index, move, follow) => ({
    index, id, name: id === "MONSTER.DECIMILLIPEDE_SEGMENT_FRONT" ? "Front" : "Back", hp, maxHp: 40, block: 0, hittable: true,
    move, intents: [attack(5, 2)], powers: reattach, script: script(move, follow, [move])
  });
  const advice = advise(scenario({
    energy: 2, hand: [strike(), strike()],
    enemies: [seg("MONSTER.DECIMILLIPEDE_SEGMENT_FRONT", 5, 0, "WRITHE_MOVE", "CONSTRICT_MOVE"), seg("MONSTER.DECIMILLIPEDE_SEGMENT_BACK", 30, 1, "WRITHE_MOVE", "CONSTRICT_MOVE")]
  }));
  assert.deepEqual(advice.plan.kills, [], JSON.stringify(advice.plan.steps));
  assert.equal(advice.plan.reason, "dont_kill");
  assert.match(advice.detail, /Не добивай Decimillipede Segment Front: встанет/);
});

test("enemy scripts: a heavy hit next turn is named in the detail when it fits", () => {
  const b = byrdonis(84);
  const advice = advise(scenario({ energy: 1, hand: [strike()], enemies: [b] }));
  assert.match(advice.detail, /Дальше: Byrdonis 17\./);
});

test("enemy scripts: the summoner first — Fabricator builds more enemies next turn, Fogmog only swipes", () => {
  const fab = {
    index: 0, id: "MONSTER.FABRICATOR", name: "Fabricator", hp: 24, maxHp: 150, block: 0, hittable: true,
    move: "FABRICATE_MOVE", intents: [{ type: "Summon" }], powers: [], script: script("FABRICATE_MOVE", "fabricateBranch", ["FABRICATE_MOVE"])
  };
  const advice = advise(scenario({ hand: [strike(), strike(), strike()], enemies: [fab, fogmog(24)] }));
  assert.ok(advice.plan.steps.every((s) => s.target === "Fabricator"), JSON.stringify(advice.plan.steps));
});

test("encounter plans: every encounter has a script rule or an explicit 'no special plan' with a reason", () => {
  const { scriptCoverage } = require("../src/advisor/encounter-scripts");
  const c = scriptCoverage();
  assert.ok(c.encounters.length >= 89, `encounters: ${c.encounters.length}`);
  assert.equal(c.without, 0, JSON.stringify(c.encounters.filter((e) => e.code === "no_model")));
  for (const e of c.encounters) assert.ok(e.text || (e.code === "plain" && e.reason), JSON.stringify(e));
  const hopper = c.encounters.find((e) => e.encounter === "ThievingHopperWeak");
  assert.equal(hopper.code, "escape");
  assert.equal(c.monsters.none, 0, JSON.stringify(c.monsters.noModel));
});

test("encounter plans: shown at the start of a fight without a power mechanic (Fabricator summons)", () => {
  const fab = {
    index: 0, id: "MONSTER.FABRICATOR", name: "Fabricator", hp: 150, maxHp: 150, block: 0, hittable: true,
    move: "FABRICATE_MOVE", intents: [{ type: "Summon" }], powers: [], script: script("FABRICATE_MOVE", "fabricateBranch", ["FABRICATE_MOVE"])
  };
  const snap = scenario({ energy: 1, hand: [strike()], enemies: [fab] });
  snap.combat.turn = 1;
  const advice = advise(snap);
  assert.match(advice.detail, /^План на бой: Fabricator призывает/);
  assert.equal(advice.plan.fightPlan.code, "script_summoner");
});

test("guard: every monster class of the game data has a move automaton", () => {
  const monsters = require("../data/generated-monsters-db.json");
  const list = Array.isArray(monsters) ? monsters : monsters.monsters;
  const moves = require("../data/generated-monster-moves.json").monsters;
  const classes = new Set(Object.values(moves).map((m) => m.class));
  const bases = new Set(Object.values(moves).flatMap((m) => m.base || []));
  const missing = list.map((m) => m.className).filter((c) => !classes.has(c) && !bases.has(c));
  assert.deepEqual(missing, [], `monsters without automaton (run npm run build:monster-moves): ${missing.join(", ")}`);
});
