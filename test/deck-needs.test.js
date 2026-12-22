require("./helpers/ru");
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { evaluateDeckNeeds, invalidateDeckNeedsCache, needReason } = require("../src/advisor/deck-needs");
const { scoreRewardCard, scoreRewardCards } = require("../src/advisor/reward-scorer");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deck-needs-"));
const effectsPath = path.join(tmp, "effects.json");
const cell = (delta) => ({ offered: 50000, picked: 1, expected: 1, delta });
fs.writeFileSync(effectsPath, JSON.stringify({ effects: {
  frontDamage: { "1": { act1: cell(0.15), act2: cell(-0.2), all: cell(0.1) }, "4+": { act1: cell(-0.08), all: cell(-0.04) } },
  aoe: { "0": { act1: cell(0.13), all: cell(0.1) } },
  block: { "<25%": { act1: cell(0.5), all: cell(0.5) } },
  upgraded: { upgraded: { act1: cell(0.25), act2: cell(2), all: cell(0.5) }, base: { act1: cell(-0.01), all: cell(-0.07) } }
} }));

const upgradePath = path.join(tmp, "upgrade-effects.json");
fs.writeFileSync(upgradePath, JSON.stringify({ characters: { IRONCLAD: { globalLift: 0.5, cards: {
  INFERNO: [900, 5000, 1.1, 0.4],
  SPITE: [900, 5000, -0.3, -0.6]
} } } }));

function withEnv(vars, fn) {
  const previous = {};
  for (const [k, v] of Object.entries(vars)) { previous[k] = process.env[k]; process.env[k] = v; }
  invalidateDeckNeedsCache();
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    invalidateDeckNeedsCache();
  }
}

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const profile = { size: 16, damage: 1, aoe: 0, block: 2, blockShare: 0.125, scaling: 0, cycleLength: 3.2 };
const attack = { roles: ["damage"], basic: false, upgraded: false };

test("deck-needs: подтверждённое правило акта 1 даёт причину по-русски", () => {
  withEnv({ STS2_DECK_ROLE_EFFECTS_PATH: effectsPath }, () => {
    const needs = evaluateDeckNeeds(attack, profile, 1);
    assert.equal(needs.length, 1);
    assert.equal(needs[0].rule, "frontDamage");
    assert.equal(needs[0].reason, "колоде не хватает быстрого урона: 1 из 16 карт");
  });
});

test("deck-needs: неподтверждённые правила и акты не срабатывают", () => {
  withEnv({ STS2_DECK_ROLE_EFFECTS_PATH: effectsPath }, () => {
    const rules = (needs) => needs.map((n) => n.rule);
    assert.deepEqual(rules(evaluateDeckNeeds(attack, profile, 2)), [], "быстрый урон подтверждён только в акте 1; обычная карта без поправки");
    assert.deepEqual(rules(evaluateDeckNeeds({ roles: ["block"], basic: false }, profile, 1)), [], "доля блока не подтверждена");
  });
});

test("deck-needs: с контекстными таблицами обычная карта получает поправку своей корзины", () => {
  withEnv({ STS2_DECK_ROLE_EFFECTS_PATH: effectsPath }, () => {
    const needs = evaluateDeckNeeds(attack, profile, 2, { cellBased: true });
    assert.deepEqual(needs.map((n) => [n.rule, n.band, n.delta, n.reason]), [["upgraded", "base", -0.07, null]]);
    const up = evaluateDeckNeeds({ ...attack, upgraded: true }, profile, 2, { cellBased: true });
    assert.equal(up[0].delta, 2, "без вычитания обычной");
  });
});

test("deck-needs: нет таблицы — правил нет", () => {
  withEnv({ STS2_DECK_ROLE_EFFECTS_PATH: path.join(tmp, "missing.json") }, () => {
    assert.deepEqual(evaluateDeckNeeds(attack, profile, 1), []);
  });
});

test("deck-needs: тексты причин", () => {
  assert.equal(needReason("frontDamage", -0.1, { damage: 4, size: 20 }), "быстрого урона уже достаточно: 4 карты");
  assert.equal(needReason("aoe", 0.1, { aoe: 0, size: 21 }), "колоде не хватает урона по группе: 0 из 21 карты");
  assert.equal(needReason("upgraded", 0.3, {}, { band: "upgraded", offset: 0 }), "карта уже улучшена (+0.5)");
  assert.equal(needReason("upgraded", 1.2, {}, { band: "upgraded", offset: 0.4 }), "карта уже улучшена (+1.3), ей улучшение даёт больше обычного");
  assert.equal(needReason("upgraded", 0.2, {}, { band: "upgraded", offset: -0.3 }), "карта уже улучшена (+0.3), ей улучшение даёт меньше обычного");
  assert.equal(needReason("upgraded", 0.01, {}, { band: "upgraded", offset: -0.6 }), "карта улучшена, но этой карте улучшение почти ничего не даёт");
  assert.equal(needReason("upgraded", -0.1, {}, { band: "base", offset: 0 }), null);
});

test("deck-needs: поправка улучшения по конкретной карте", () => {
  withEnv({ STS2_DECK_ROLE_EFFECTS_PATH: effectsPath, STS2_UPGRADE_EFFECTS_PATH: upgradePath }, () => {
    const profile = { size: 17, damage: 2, aoe: 0, block: 3, blockShare: 0.2, scaling: 0, cycleLength: 3 };
    const need = (key, character = "Ironclad") =>
      evaluateDeckNeeds({ key, roles: [], basic: false, draw: 0, upgraded: true }, profile, 1, { character })
        .find((n) => n.rule === "upgraded");
    // Общий бонус акта 1 без контекста: 0.25 − (−0.01) = 0.26.
    assert.equal(need("POMMEL_STRIKE").delta, 0.26);
    assert.equal(need("INFERNO").delta, 0.66);
    assert.equal(need("INFERNO").cardOffset, 0.4);
    assert.equal(need("INFERNO", "CHARACTER.IRONCLAD").delta, 0.66);
    assert.equal(need("INFERNO", "Silent").delta, 0.26, "поправка своя у каждого персонажа");
    assert.equal(need("SPITE").delta, -0.34);
    assert.equal(need("SPITE").reason, "карта улучшена, но этой карте улучшение почти ничего не даёт");
  });
  withEnv({ STS2_DECK_ROLE_EFFECTS_PATH: effectsPath, STS2_UPGRADE_EFFECTS_PATH: upgradePath, STS2_UPGRADE_CARD_OFFSETS: "0" }, () => {
    const need = evaluateDeckNeeds({ key: "INFERNO", roles: [], basic: false, draw: 0, upgraded: true }, { size: 10 }, 1, { character: "Ironclad" });
    assert.equal(need.find((n) => n.rule === "upgraded").delta, 0.26);
  });
});

const state = { character: "CHARACTER.IRONCLAD", act: 2, floor: 20, hp: 60, maxHp: 80, deck: ["Strike", "Strike", "Defend", "Defend", "Bash"] };

test("reward-scorer: улучшенная карта — «+» в имени или флаг upgraded; без поправки только причина", () => {
  withEnv({ STS2_DECK_ROLE_EFFECTS_PATH: effectsPath, STS2_UPGRADE_CARD_OFFSETS: "0", STS2_DECK_NEEDS_SCORE: "0" }, () => {
    const plain = scoreRewardCard("Shrug It Off", state);
    const plus = scoreRewardCard("Shrug It Off+", state);
    assert.equal(plus.score, plain.score, "без поправки балл не меняется");
    assert.ok(plus.reasons.includes("карта уже улучшена (+1.3)"));
    assert.equal(plus.breakdown.deckNeeds, undefined);
    // У Shrug It Off есть контекстные таблицы → корзина «улучшена» берётся как есть.
    assert.deepEqual(plus.deckNeeds, [{ rule: "upgraded", band: "upgraded", delta: 2 }]);
  });
});

test("reward-scorer: с поправкой — балл растёт, но не больше ограничения", () => {
  withEnv({ STS2_DECK_ROLE_EFFECTS_PATH: effectsPath, STS2_UPGRADE_CARD_OFFSETS: "0", STS2_DECK_NEEDS_SCORE: "1" }, () => {
    const plain = scoreRewardCard("Shrug It Off", state);
    const plus = scoreRewardCard({ ...plain.card, upgraded: true }, state);
    assert.equal(plus.breakdown.deckNeeds, 1.3, "2 логита ограничены 0.8 × 1.6");
    assert.ok(plus.score > plain.score);
  });
});

test("reward-scorer: профиль колоды в ответе", () => {
  const advice = scoreRewardCards(["Twin Strike", "Inflame"], state);
  assert.equal(advice.deckProfile.size, 5);
  assert.equal(advice.deckProfile.damage, 1);
});
