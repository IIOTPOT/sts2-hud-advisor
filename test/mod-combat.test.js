require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { adviseModCombat } = require("../src/advisor/advice/mod-combat");
const { autoKey, buildStatusAnalysis } = require("../src/advisor/auto-hud");

// Совет «как ходить» по боевому снимку мода (схема sts-hud-bridge/0.3, блок combat).
// Фикстуры повторяют форму JSON из mod/Snapshot.cs (ReadCombat).

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const NOW = TS + 1500;

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function modFrom(snap) {
  return interpretSnapshot(snap, { now: NOW });
}

function analysisFor(name) {
  const mod = modFrom(fixture(name));
  assert.equal(mod.status, "ok", JSON.stringify(mod.errors));
  const analysis = buildModAnalysis(mod, {});
  assert.ok(analysis, "combat with a combat block gives advice");
  assert.equal(analysis.screenType, "combat");
  assert.equal(analysis.source, "mod");
  return analysis;
}

function assertFitsHud(advice) {
  assert.ok(advice.recommendation.length <= 70, `headline ≤70: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= 230, `detail short: ${advice.detail}`);
  assert.equal(advice.pick, null);
}

test("mod-combat/normalize: 0.3 combat block is read, 0.2 snapshots stay valid", () => {
  const mod = modFrom(fixture("combat-lethal.json"));
  assert.equal(mod.combat.energy, 3);
  assert.equal(mod.combat.hand.length, 4);
  assert.equal(mod.combat.hand[0].name, "Strike");
  assert.equal(mod.combat.enemies[0].name, "Nibbit");
  assert.equal(mod.combat.enemies[0].intents[0].total, 12);
  assert.equal(modFrom(fixture("card-reward.json")).status, "ok", "0.2 still accepted");
});

test("mod-combat/lethal: enough damage in hand → finish the enemy", () => {
  const { advice } = analysisFor("combat-lethal.json");
  assertFitsHud(advice);
  assert.match(advice.recommendation, /Убийство|Добей/);
  assert.equal(advice.plan.lethal, true);
  const played = advice.plan.steps.map((s) => s.card);
  assert.deepEqual(played.filter((c) => c === "Strike").length, 2);
  assert.ok(!played.includes("Defend"), "no block needed when the only attacker dies");
  assert.match(advice.detail, /10/);
});

test("mod-combat/block: dangerous hit on low HP → block first, say how much", () => {
  const { advice } = analysisFor("combat-block.json");
  assertFitsHud(advice);
  assert.match(advice.recommendation, /^Урон 6, блок 10: /, "the headline names what the move does");
  assert.equal(advice.plan.lethal, false);
  assert.equal(advice.plan.incoming, 11);
  assert.equal(advice.plan.needBlock, 11);
  const defends = advice.plan.steps.filter((s) => s.card === "Defend").length;
  assert.equal(defends, 2, "both Defends at 30/80 HP");
  assert.match(advice.detail, /Входящий урон 11/);
  assert.match(advice.detail, /нужно 11 блока/);
});

test("mod-combat/multi: kill the enemy that dies this turn, powers before attacks", () => {
  const { advice } = analysisFor("combat-multi.json");
  assertFitsHud(advice);
  const steps = advice.plan.steps;
  const firstAttack = steps.find((s) => s.card === "Strike");
  assert.equal(firstAttack.target, "Nibbit", "killable attacker first");
  assert.ok(advice.plan.kills.includes("Nibbit"));
  const inflame = steps.findIndex((s) => s.card === "Inflame");
  if (inflame >= 0) {
    assert.ok(inflame < steps.findIndex((s) => s.card === "Strike"), "Inflame before Strikes");
  }
  assert.match(advice.recommendation, /Nibbit/);
});

test("mod-combat/no-energy: nothing playable → end turn, show expected HP loss", () => {
  const { advice } = analysisFor("combat-noenergy.json");
  assertFitsHud(advice);
  assert.match(advice.recommendation, /Энергии нет|нечем/i);
  assert.equal(advice.plan.incoming, 10);
  assert.equal(advice.plan.hpLoss, 7);
  assert.match(advice.detail, /потеряешь 7 HP \(останется 33\)/);
});

test("mod-combat/vulnerable: Vulnerable is applied before other attacks", () => {
  const snap = fixture("combat-block.json");
  snap.combat.player.hp = 80;
  snap.run.hp = 80;
  snap.combat.enemies[0].intents = [{ type: "Buff", kind: "BuffIntent" }];
  const { advice } = buildModAnalysis(modFrom(snap), {});
  const names = advice.plan.steps.map((s) => s.card);
  assert.ok(names.includes("Bash"), names.join(","));
  assert.equal(names[0], "Bash", "Bash (Vulnerable) first");
  assert.equal(advice.plan.incoming, 0);
  assert.match(advice.detail, /не атакуют/);
});

test("mod-combat/honest: no card numbers → still incoming damage and needed block", () => {
  const snap = fixture("combat-block.json");
  snap.combat.hand = snap.combat.hand.map((card) => ({ ...card, vars: {} }));
  const advice = adviseModCombat(modFrom(snap).combat, {});
  assertFitsHud(advice);
  assert.match(advice.recommendation, /11/);
  assert.match(advice.detail, /числ/i);
});

test("mod-combat/enemy turn: waits for the player's turn", () => {
  const snap = fixture("combat-block.json");
  snap.combat.side = "Enemy";
  const advice = adviseModCombat(modFrom(snap).combat, {});
  assert.match(advice.recommendation, /Ход врага/);
});

test("mod-combat/auto: hand, energy and intents changes recompute; combat without block is a status", () => {
  const a = fixture("combat-block.json");
  const key = autoKey(modFrom(a));
  const lessEnergy = fixture("combat-block.json");
  lessEnergy.combat.energy = 2;
  assert.notEqual(autoKey(modFrom(lessEnergy)), key);
  const played = fixture("combat-block.json");
  played.combat.hand = played.combat.hand.slice(1);
  assert.notEqual(autoKey(modFrom(played)), key);
  const intent = fixture("combat-block.json");
  intent.combat.enemies[0].intents = [{ type: "Defend", kind: "DefendIntent" }];
  assert.notEqual(autoKey(modFrom(intent)), key);
  // Подсветка карты при наведении меняет только preview — это не повод пересчитывать.
  const hover = fixture("combat-block.json");
  hover.combat.hand[0].vars.Damage.preview = 9;
  assert.equal(autoKey(modFrom(hover)), key);

  const old = fixture("combat-block.json");
  old.schema = "sts-hud-bridge/0.2";
  delete old.combat;
  const mod = modFrom(old);
  assert.equal(buildModAnalysis(mod, {}), null);
  const status = buildStatusAnalysis(mod, { gameRunning: true });
  assert.match(status.advice.detail, /перезапусти игру/);
});
