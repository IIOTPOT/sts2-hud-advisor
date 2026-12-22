require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// «Лучше ничего не играть», хотя Taunt+ снимет заряд Artifact (живой случай, этаж 48, босс 476/512,
// блок 33, Artifact 3, намерение 11×2; игрок HP 68/83, блок 43, энергия 1). Энергия всё равно сгорит:
// снятый заряд — польза на будущее (следующий дебафф ляжет), тем больше, чем длиннее бой и чем больше
// дебаффов в колоде. Удар в блок врага бесполезен: код игры (Creature.AfterTurnStart → ClearBlock) снимает
// блок врага в начале его хода.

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
const taunt = () => card("CARD.TAUNT", "Taunt+", "Skill", 1, { Block: { base: 7, value: 7 }, VulnerablePower: { base: 2 } },
  { target: "AnyEnemy", upgraded: true });
const pommel = () => card("CARD.POMMEL_STRIKE", "Pommel Strike+", "Attack", 1,
  { Damage: { base: 10, value: 16, vs: [16] }, Cards: { base: 2 } }, { upgraded: true });
const secondWind = () => card("CARD.SECOND_WIND", "Second Wind+", "Skill", 1, { Block: { base: 7, value: 7 } }, { upgraded: true });
const defend = () => card("CARD.DEFEND_IRONCLAD", "Defend+", "Skill", 1, { Block: { base: 8, value: 8 } }, { upgraded: true });
const bash = () => card("CARD.BASH", "Bash", "Attack", 2, { Damage: { base: 8, value: 14, vs: [14] }, VulnerablePower: { base: 2 } });

function scenario({ hand, energy = 1, artifact = 3, enemyBlock = 33, drawPileCards = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = 68;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp: 68, maxHp: 83, block: 43, powers: [{ id: "POWER.STRENGTH_POWER", name: "Strength", amount: 6 }] },
    drawPile: drawPileCards.length, drawPileCards, discardPile: 5, discardPileCards: [],
    enemies: [{
      id: "MONSTER.AEONGLASS", name: "Aeonglass", hp: 476, maxHp: 512, block: enemyBlock, hittable: true,
      intents: [{ type: "Attack", damage: 11, hits: 2, total: 22 }],
      powers: artifact ? [{ id: "POWER.ARTIFACT_POWER", name: "Artifact", amount: artifact }] : []
    }]
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);

test("artifact/strip: 1 energy, block covers the hit → Taunt+ strips an Artifact charge, not 'nothing'", () => {
  const advice = advise(scenario({ hand: [secondWind(), pommel(), taunt(), defend()], drawPileCards: [bash(), taunt()] }));
  assert.deepEqual(steps(advice), ["Taunt+"], advice.recommendation);
  assert.doesNotMatch(advice.recommendation, /ничего не играть/);
  assert.match(advice.detail, /Taunt\+ — снимет заряд Artifact: 3 → 2/);
  assert.match(advice.detail, /энергия всё равно сгорит/);
  const strip = advice.plan.future.find((f) => f.kind === "artifact");
  assert.ok(strip && strip.from === 3 && strip.to === 2, JSON.stringify(advice.plan.future));
});

test("artifact/cheap first: with 2 energy and Bash in hand, the cheap Taunt+ takes the charge before Bash's Vulnerable", () => {
  const advice = advise(scenario({ hand: [bash(), taunt()], energy: 3, artifact: 1, enemyBlock: 0 }));
  const cards = steps(advice);
  assert.ok(cards.indexOf("Taunt+") >= 0 && cards.indexOf("Taunt+") < cards.indexOf("Bash"), cards.join(","));
});

test("artifact/none: no Artifact, enemy block soaks the only hit, block not needed → a concrete reason per card", () => {
  const advice = advise(scenario({ hand: [pommel(), defend()], artifact: 0, drawPileCards: [] }));
  // Колода добора пуста: добор Pommel Strike+ перемешает сброс, а играть добранное нечем (энергия 0).
  assert.match(advice.recommendation, /ничего не играть/);
  assert.match(advice.detail, /Pommel Strike\+ — удар уйдёт в блок 33/);
  assert.match(advice.detail, /Defend\+ — блока и так хватает/);
  assert.doesNotMatch(advice.detail, /без пользы в этот ход/);
});
