const { test } = require("node:test");
const assert = require("node:assert/strict");
const { cardEffect, loadEffects } = require("../src/advisor/card-effects");
const { classifyRelic } = require("../src/advisor/advice/relic-model");

// Защита покрытия: карта или боевая реликвия без модели (approx/unknown) — только из списка известных
// пробелов data/combat-model-gaps.json. Новая карта без модели → тест падает; карта получила
// модель → убрать её из списка (тест падает, пока список не сократят). Цель — пустой список.
const GAPS = require("../data/combat-model-gaps.json");

// Зелья и силы врагов — в том же файле: ключи Potion / EnemyPower (тоже только сокращаются).
function currentGaps() {
  const { classifyPotion } = require("../src/advisor/advice/potion-model");
  const { monsterPowerCoverage } = require("../src/advisor/power-effects");
  const out = {
    Potion: require("../data/generated-potions-db.json").potions.filter((p) => classifyPotion(p.id).category === "unknown").map((p) => p.key),
    EnemyPower: monsterPowerCoverage().byCategory.unknown
  };
  for (const [id, e] of Object.entries(loadEffects())) {
    const c = cardEffect(id).category;
    if (c !== "approx" && c !== "unknown") continue;
    for (const pool of e.pools || []) (out[pool] = out[pool] || []).push(id.replace(/^CARD\./, ""));
  }
  return out;
}

test("guard: no card without a model outside the known-gaps list", () => {
  const now = currentGaps();
  const added = [];
  for (const [pool, ids] of Object.entries(now)) {
    const known = new Set(GAPS[pool] || []);
    for (const id of ids) if (!known.has(id)) added.push(`${pool}:${id}`);
  }
  assert.deepEqual(added, [], `new cards without a model: ${added.join(", ")}`);
});

test("guard: the known-gaps list shrinks as cards get models (no stale entries)", () => {
  const now = currentGaps();
  const stale = [];
  for (const [pool, ids] of Object.entries(GAPS)) {
    const cur = new Set(now[pool] || []);
    for (const id of ids) if (!cur.has(id)) stale.push(`${pool}:${id}`);
  }
  assert.deepEqual(stale, [], `modeled now — remove from data/combat-model-gaps.json: ${stale.join(", ")}`);
});

test("guard: every combat relic has a model", () => {
  const hooks = require("../data/generated-relic-hooks.json").relics;
  const missing = Object.keys(hooks).filter((id) => ["approx", "unknown"].includes(classifyRelic(id).category));
  assert.deepEqual(missing, []);
});

test("guard: every potion of the game has a model (exact / avg / none)", () => {
  assert.deepEqual(currentGaps().Potion, []);
});

test("guard: every enemy power (monster powers + those you put on enemies) has a model", () => {
  assert.deepEqual(currentGaps().EnemyPower, []);
});
