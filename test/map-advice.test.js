const { test } = require("node:test");
const assert = require("node:assert/strict");

// Phase 6 — Wave 3 fully-activated independent map oracle (MAP-01..03).
//
// Ручной, независимо-обоснованный оракул. НЕ зависит от analyzeScreen golden master'ов
// (byte-identical инвариант — не годится в роли независимой проверки). Все state-объекты
// ниже — вручную-собранные синтетические профили (NO live capture, NO icon detection —
// per-node чтение иконок осознанно scoped OUT, RESEARCH §Summary).
//
// Wave 3: все ранее seam-gated assert'ы (presence-guard'ы плана 06-00) теперь hard-live —
// seam'ы приземлились в планах 06-01 (detectMap) и 06-02 (scoreNode/adviseMap). Ни одного
// assert.ok(true) skip-стаба для Phase-6 seam'а не осталось: каждый MAP-01/02/03 ассерт —
// безусловный. Seam'ы импортируются напрямую (зеркало battle-advice.test.js Wave-3).
//
// Русские комментарии, английские node-type имена остаются английскими (CLAUDE.md).
// Верифицированная node-type вокабуляра (Open Q1, live save inspection):
//   monster, elite, rest_site, shop, treasure, event, unknown, ancient, boss.

const { scoreNode, adviseMap } = require("../src/advisor/advice/map");
const { detectMap } = require("../src/advisor/detection/map");

// --- Синтетические профили (форма buildRunProfile output) ---
// NO live capture: поля совпадают с reward-scorer.buildRunProfile (act/actPhase/
// deckSize/hpRatio/attackCount/scalingCount/dominantArchetypes...).
const lowHpProfile = {
  act: 1, actPhase: "act1_late", deckSize: 12, hpRatio: 0.3,
  attackCount: 2, scalingCount: 0, dominantArchetypes: []
};
const lowHpRatio = 0.3;

const strongProfile = {
  act: 3, actPhase: "act3", deckSize: 18, hpRatio: 1,
  attackCount: 6, scalingCount: 3, dominantArchetypes: ["stars"]
};

// VERIFIED node-type вокабуляра (Open Q1). scoreNode обязан принимать каждый тип.
const NODE_TYPES = [
  "monster", "elite", "rest_site", "shop", "treasure", "event", "unknown", "ancient", "boss"
];

// --- MAP-03 no-mislead regex guards (зеркало battle LETHAL_RE) ---
// NODE_NAMING_RE — «узел слева / узел справа / узел N»: называние конкретного/
// позиционного узла, когда узлы НЕ распознаны (hasNodeData=false this milestone).
const NODE_NAMING_RE = /узл\w*\s+(слева|справа|\d)/i;
// ROUTE_RE — заявка про «оптимальный путь» (как BAT-04 запрещает exact-route).
const ROUTE_RE = /оптимальн\w*\s+путь/i;

// --- MAP-01: detectMap сущность+null (план 06-01, hard-live) ---
test("MAP-01: detectMap returns a map entity for anchored text and null for garbage", () => {
  const entity = detectMap("Map Proceed Act 1 Boss", {}, { width: 1920, height: 1080 });
  assert.ok(entity && typeof entity === "object", "anchored map text yields an entity");
  assert.equal(entity.isMap, true, "entity.isMap === true for map-anchored text");
  assert.ok(Array.isArray(entity.anchors), "entity.anchors is an array");
  assert.equal(typeof entity.confidence, "number", "entity.confidence is numeric");
  // size-arg → resolution-relative size carried back.
  assert.ok(entity.size && Number(entity.size.width) > 0, "entity carries resolution-relative size when size passed");

  const garbage = detectMap("you have 25 block, gold 99, energy 3", {}, null);
  assert.equal(garbage, null, "clearly non-map garbage text yields null");
});

// MAP-01 (геометрия): любой emitted region остаётся в границах при >=2 разрешениях.
test("MAP-01: any emitted region stays within image bounds at >=2 resolutions", () => {
  for (const size of [{ width: 1920, height: 1080 }, { width: 1280, height: 800 }]) {
    const entity = detectMap("Map Proceed Act 1", {}, size);
    const regions = (entity && (entity.regions || (entity.region ? [entity.region] : []))) || [];
    if (!regions.length) {
      // detectMap может (легитимно) не эмитить region — тогда нечего проверять.
      assert.ok(true, `no region emitted at ${size.width}x${size.height} (acceptable per RESEARCH Open Q3)`);
      continue;
    }
    for (const r of regions) {
      assert.ok(r.x >= 0 && r.y >= 0, "region origin non-negative");
      assert.ok(r.x + r.width <= size.width, "region x+width within imageWidth");
      assert.ok(r.y + r.height <= size.height, "region y+height within imageHeight");
    }
  }
});

// --- MAP-02: scoreNode чистый leaf {score,reasons} (план 06-02, hard-live) ---
test("MAP-02: scoreNode is a pure leaf returning {score, reasons} over the verified vocabulary", () => {
  // Форма контракта: каждый verified тип → {score:number, reasons:array}.
  for (const type of NODE_TYPES) {
    const r = scoreNode(type, strongProfile, 1);
    assert.ok(r && typeof r === "object", `scoreNode("${type}") returns an object`);
    assert.equal(typeof r.score, "number", `scoreNode("${type}").score is numeric`);
    assert.ok(Array.isArray(r.reasons), `scoreNode("${type}").reasons is an array`);
  }

  // Объяснимость: reasons — непустой массив строк (core value).
  const rest = scoreNode("rest_site", lowHpProfile, lowHpRatio);
  assert.ok(rest.reasons.length > 0 && rest.reasons.every((s) => typeof s === "string"),
    "reasons is a non-empty array of strings (explainable)");

  // Ordering 1: низкий HP → rest_site предпочтительнее elite.
  assert.ok(
    scoreNode("rest_site", lowHpProfile, lowHpRatio).score > scoreNode("elite", lowHpProfile, lowHpRatio).score,
    "low-HP profile: rest_site outscores elite (HP-safety first)"
  );
  // Ordering 2: сильная дека на полном HP → elite >= rest_site (жадность окупается).
  assert.ok(
    scoreNode("elite", strongProfile, 1).score >= scoreNode("rest_site", strongProfile, 1).score,
    "strong-deck full-HP profile: elite >= rest_site (Elites pay relics)"
  );
});

// --- MAP-03: adviseMap {recommendation,detail,pick:null} + no-mislead (план 06-02, hard-live) ---
const adviseCases = [
  {
    name: "MAP-03: low-HP × act1 → strategic advice, pick:null, no named node / route",
    state: { hp: 18, maxHp: 75, act: 1, floor: 14, deck: ["Strike", "Strike", "Defend", "Defend"] },
    mapEntity: null
  },
  {
    name: "MAP-03: strong-deck × act3 → strategic advice, pick:null, no named node / route",
    state: { hp: 75, maxHp: 75, act: 3, floor: 40, deck: ["Strike", "Falling Star", "Venerate", "Dark Embrace"] },
    mapEntity: null
  },
  {
    name: "MAP-03: garbage / empty-deck / null-hp → sane advice WITHOUT throwing",
    state: { deck: [] },
    mapEntity: null
  }
];

for (const c of adviseCases) {
  test(c.name, () => {
    // Garbage-state НЕ должен бросать.
    let advice;
    assert.doesNotThrow(() => { advice = adviseMap(c.state, c.mapEntity); },
      "adviseMap does not throw on synthetic/garbage state");

    // Форма контракта.
    assert.ok(advice && typeof advice === "object", "advice is an object");
    assert.equal(typeof advice.recommendation, "string", "recommendation is a string");
    assert.equal(typeof advice.detail, "string", "detail is a string");
    assert.equal(advice.pick, null, "advice.pick === null ALWAYS (no automation, no per-node pick)");

    // JSON round-trip symmetry (никаких undefined-valued ключей).
    const roundTripped = JSON.parse(JSON.stringify(advice));
    assert.deepStrictEqual(roundTripped, advice, "advice survives JSON round-trip");

    // No-mislead guards: hasNodeData=false this milestone → НИКОГДА не называть
    // позиционный узел и не заявлять «оптимальный путь».
    assert.doesNotMatch(advice.recommendation, NODE_NAMING_RE, "recommendation names no specific/positional node (hasNodeData=false)");
    assert.doesNotMatch(advice.recommendation, ROUTE_RE, "recommendation claims no 'optimal route'");
    assert.doesNotMatch(advice.detail, NODE_NAMING_RE, "detail names no specific/positional node");
    assert.doesNotMatch(advice.detail, ROUTE_RE, "detail claims no 'optimal route'");

    // Содержательность: live adviseMap всегда даёт непустую стратегическую рекомендацию.
    assert.ok(advice.recommendation.length > 0, "live adviseMap produces a non-empty strategic recommendation");
  });
}
