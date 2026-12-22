require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { scoreRelicChoice, runConditionTags } = require("../src/advisor/relic-scorer");
const { buildRunProfile } = require("../src/advisor/reward-scorer");

// Оракул relic-scorer'а: чистый контракт (offeredRelicNames, state) → ranked
// advice, зеркалит scoreRewardCards SHAPE (recommendation/detail/pick/ranked/
// skipReasons/confidence). Никакого I/O, OCR, мутации state. State-объекты —
// вручную-собранные. RU причины, английские имена реликвий.

// (a) Низко-блочный защитный профиль Act-3: Sai должен быть топом, EN-имя в RU detail.
test("relic-scorer/a: low-block Act-3 deck ranks Sai top and keeps the English name in RU detail", () => {
  const state = {
    act: 3,
    hp: 40,
    maxHp: 80,
    deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Strike"]
  };
  const advice = scoreRelicChoice(["Sai", "Throwing Axe", "Claws"], state);
  assert.equal(advice.ranked[0].name, "Sai", "Sai ranks top for a low-block Act-3 profile");
  assert.equal(typeof advice.detail, "string", "detail is a string");
  assert.match(advice.detail, /Sai/, "EN relic name preserved in the RU detail");
});

// (b) Раздутая колода (deckSize ~30): Meat Cleaver топ.
test("relic-scorer/b: bloated ~30-card deck ranks Meat Cleaver top", () => {
  const state = {
    act: 2,
    deck: Array(30).fill(0).map((_, i) => (i % 2 ? "Defend" : "Strike"))
  };
  const advice = scoreRelicChoice(["Meat Cleaver", "Tanx's Whistle", "Crossbow"], state);
  assert.equal(advice.ranked[0].name, "Meat Cleaver", "Meat Cleaver ranks top for a bloated deck");
});

// (c) Неизвестная реликвия: нейтральный score, без исключений.
test("relic-scorer/c: unknown relic name scores neutral and never throws", () => {
  let advice;
  assert.doesNotThrow(() => {
    advice = scoreRelicChoice(["Totally Made Up Relic"], { act: 1, deck: ["Strike"] });
  }, "unknown relic does not throw");
  const top = advice.ranked[0];
  assert.ok(Number.isFinite(top.score), "unknown relic has a finite numeric score");
  assert.ok(typeof top.tier === "string" && top.tier.length > 0, "unknown relic has a non-empty tier");
});

// (d) Инвариант no-empty-reason: каждая причина непуста, advice строки непусты.
test("relic-scorer/d: every surfaced reason and advice string is non-empty (no '' drop)", () => {
  const states = [
    { act: 3, hp: 40, maxHp: 80, deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Strike"], offer: ["Sai", "Throwing Axe", "Claws"] },
    { act: 2, deck: Array(30).fill("Strike"), offer: ["Meat Cleaver", "Tanx's Whistle", "Crossbow"] }
  ];
  for (const s of states) {
    const advice = scoreRelicChoice(s.offer, s);
    assert.ok(advice.recommendation && advice.recommendation.length > 0, "recommendation non-empty");
    assert.ok(advice.detail && advice.detail.length > 0, "detail non-empty");
    for (const r of advice.ranked) {
      for (const reason of r.reasons) {
        assert.notEqual(String(reason).trim(), "", "no reason is an empty string");
      }
    }
  }
});

// (e) runConditionTags sanity: low-block Act-3 профиль даёт block:low и act:3.
test("relic-scorer/e: runConditionTags derives block:low and act:3 from a low-block Act-3 profile", () => {
  const profile = buildRunProfile({ act: 3, deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Strike"] });
  const tags = runConditionTags(profile);
  assert.ok(Array.isArray(tags), "runConditionTags returns an array");
  assert.ok(tags.includes("block:low"), "block:low present for a no-block deck");
  assert.ok(tags.includes("act:3"), "act:3 present for an Act-3 profile");
});

// Shape parity с scoreRewardCards.
test("relic-scorer: scoreRelicChoice mirrors the scoreRewardCards shape", () => {
  const advice = scoreRelicChoice(["Sai", "Meat Cleaver", "Crossbow"], { act: 3, deck: ["Strike"] });
  assert.equal(typeof advice.recommendation, "string", "recommendation is a string");
  assert.equal(typeof advice.detail, "string", "detail is a string");
  assert.ok(Array.isArray(advice.ranked), "ranked is an array");
  assert.ok(Array.isArray(advice.skipReasons), "skipReasons is an array");
  assert.ok("pick" in advice, "pick key present");
  assert.equal(typeof advice.confidence, "number", "confidence is a number");
});

// Codex: обычная реликвия с данными выбора оценивается по статистике сообщества,
// Ancient (Neow/Tanx) и реликвии без данных — по ручным приорам.
test("relic-scorer/codex: common relic with choice data uses community stats and a short RU reason", () => {
  const { scoreRelic } = require("../src/advisor/relic-scorer");
  const anchor = scoreRelic({ id: "RELIC.ANCHOR", name: "Anchor" }, { character: "Ironclad", act: 1 });
  assert.ok(anchor.community, "community stats attached");
  assert.equal(anchor.community.rarity, "Common");
  assert.ok(Number.isFinite(anchor.score) && anchor.score >= 1 && anchor.score <= 9.8);
  assert.match(anchor.reasons[0], /^Anchor: .*к средней/);
  assert.ok(anchor.reasons[0].length <= 60, "reason fits the HUD");
});

test("relic-scorer/codex: Ancient Tanx/Neow relics keep curated priors (no choice data in Codex)", () => {
  const { scoreRelic } = require("../src/advisor/relic-scorer");
  const sai = scoreRelic("Sai", { character: "Ironclad", act: 1 });
  assert.equal(sai.community, undefined);
  assert.equal(sai.relic.key, "SAI");
  const scissors = scoreRelic({ id: "RELIC.PRECISE_SCISSORS", name: "Precise Scissors" }, {});
  assert.equal(scissors.community, undefined);
});

test("relic-scorer/codex: without a snapshot falls back to priors / neutral", () => {
  const { scoreRelic } = require("../src/advisor/relic-scorer");
  const { invalidateCodexCache } = require("../src/advisor/codex-metrics");
  const previous = process.env.STS2_CODEX_METRICS_PATH;
  process.env.STS2_CODEX_METRICS_PATH = "/nonexistent/codex-metrics.json";
  invalidateCodexCache();
  try {
    const anchor = scoreRelic({ id: "RELIC.ANCHOR", name: "Anchor" }, { character: "Ironclad" });
    assert.equal(anchor.community, undefined);
    assert.equal(anchor.score, 5, "unknown to priors → neutral base");
  } finally {
    if (previous === undefined) delete process.env.STS2_CODEX_METRICS_PATH;
    else process.env.STS2_CODEX_METRICS_PATH = previous;
    invalidateCodexCache();
  }
});
