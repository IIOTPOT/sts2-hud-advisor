require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildModAnalysis, interpretSnapshot, mergeModState } = require("../src/advisor/mod-bridge");

// Живой случай: Ironclad A6, акт 2, этаж 19, награда Inferno+ / Spite / Pommel Strike.
// Мод пишет upgraded: true у Inferno, но признак терялся по дороге к оценщику:
// mod-bridge подставлял объект карты из базы без флага улучшения.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function analyze(snap) {
  const mod = interpretSnapshot(snap, { now: snap.ts + 1000 });
  return buildModAnalysis(mod, mergeModState({}, mod));
}

function rankedEntry(advice, name) {
  return advice.ranked.find((entry) => entry.card.name === name);
}

test("UPG-01: mod card reward passes Inferno+ upgrade to the scorer", () => {
  const analysis = analyze(fixture("card-reward-upgraded-inferno.json"));
  const inferno = rankedEntry(analysis.advice, "Inferno");
  const pommel = rankedEntry(analysis.advice, "Pommel Strike");
  const infernoUpgrade = inferno.deckNeeds.find((need) => need.rule === "upgraded");
  assert.equal(infernoUpgrade.band, "upgraded");
  assert.ok(infernoUpgrade.delta > 0, `Inferno+ upgrade delta ${infernoUpgrade.delta}`);
  assert.equal(pommel.deckNeeds.find((need) => need.rule === "upgraded").band, "base");
  assert.ok(
    inferno.reasons.some((reason) => /^карта уже улучшена \(\+\d+\.\d\)/.test(reason)),
    `reasons: ${inferno.reasons.join(" | ")}`
  );
});

test("UPG-02: deck upgrades from run.deck reach the deck profile", () => {
  const analysis = analyze(fixture("card-reward-upgraded-inferno.json"));
  assert.equal(analysis.advice.deckProfile.size, 17);
  assert.equal(analysis.advice.deckProfile.upgraded, 4);
});

test("UPG-03: mod shop passes card upgrade to the scorer", () => {
  const scoreOf = (upgraded) => {
    const snap = fixture("shop.json");
    // Uppercut: по выгрузке улучшение меняет её сильнее среднего (поправка > 0).
    const card = snap.shop.cards.find((entry) => entry.id === "CARD.UPPERCUT");
    card.upgraded = upgraded;
    card.upgrades = upgraded ? 1 : 0;
    const entry = analyze(snap).advice.ranked.find((item) => item.id === "CARD.UPPERCUT");
    return entry;
  };
  const base = scoreOf(false);
  const upgraded = scoreOf(true);
  // Совет магазина показывает свою первую причину; здесь важен балл.
  assert.ok(upgraded.score > base.score, `upgraded ${upgraded.score} vs base ${base.score}`);
});

// Живой случай 2: Taunt (Nimble) / Fiend Fire / Expect a Fight+ (Nimble), в колоде
// уже Taunt+ и Taunt, реликвия Fresnel Lens (Nimble 2 на карты с блоком).
function signedNumbers(text) {
  return [...text.matchAll(/\(([+−])(\d+(?:\.\d+)?)\)/g)].map((m) => (m[1] === "−" ? -1 : 1) * Number(m[2]));
}

test("UPG-04: decisive drop names the context part that gave the minus, parts add up", () => {
  const advice = analyze(fixture("card-reward-enchanted-taunt.json")).advice;
  const taunt = rankedEntry(advice, "Taunt");
  const first = taunt.reasons[0];
  const match = first.match(/^−(\d+(?:\.\d+)?): (.*)$/);
  assert.ok(match, first);
  const total = -Number(match[1]);
  // Первая подписанная часть — минус, и это не «с реликвией … берут в 43%».
  assert.match(match[2], /^с Taunt в колоде берут реже/);
  const parts = signedNumbers(match[2]);
  assert.ok(parts[0] < 0, first);
  assert.ok(Math.abs(parts.reduce((a, b) => a + b, 0) - total) <= 0.15, `${parts} vs ${total}`);
  // Строки, вошедшие в подпись, не повторяются ниже.
  assert.equal(taunt.reasons.filter((r) => r.startsWith("с реликвией Fresnel Lens")).length, 0);
  assert.equal(taunt.reasons.filter((r) => r.startsWith("с Taunt в колоде")).length, 0);
});

test("UPG-05: top card names the concrete deck-needs part once; enchantment shown without score change", () => {
  const snap = fixture("card-reward-enchanted-taunt.json");
  const advice = analyze(snap).advice;
  const top = advice.ranked[0];
  assert.equal(top.card.name, "Expect a Fight");
  assert.match(top.reasons[0], /^выше Taunt: карта уже улучшена \(\+\d\.\d\)$/);
  assert.equal(top.reasons.filter((r) => r.includes("улучшена")).length, 1, top.reasons.join(" | "));
  assert.ok(top.reasons.includes("с зачарованием Nimble: +2 блока"), top.reasons.join(" | "));
  for (const card of snap.cardReward.cards) card.enchantment = null;
  const plain = analyze(snap).advice;
  for (const entry of advice.ranked) assert.equal(rankedEntry(plain, entry.card.name).score, entry.score);
});
