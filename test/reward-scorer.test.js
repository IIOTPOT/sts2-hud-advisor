require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { scoreRewardCards, scoreRewardCard, buildRunProfile } = require("../src/advisor/reward-scorer");

// Phase 4 — REW-06 adversarial multi-deck oracle (fully activated, Wave 3).
//
// Это независимый, вручную-обоснованный оракул scorer'а: НЕ зависит от
// analyzeScreen golden masters (которые на Wave 3 осознанно перегенерированы и
// потому не годятся в роли независимой проверки). Этот оракул — независимая
// перекрёстная проверка машинно-перегенерированных фикстур (Pitfall 2).
//
// Контракт scorer'а — чистая leaf-функция (cardNames, state) → ranked advice:
// никакого I/O, OCR или мутаций. Все state-объекты ниже — вручную-собранные
// (REW-06: >=2 архетипа [Stars/Exhaust vs off-archetype junk], >=2 акта [Act 1 / Act 3]).
//
// Wave 3: все ранее seam-gated assert'ы (presence-guard'ы плана 04-00) теперь
// hard live — seam'ы приземлились в планах 04-01 (buildRunProfile поля
// character/relicTags/archetypeCounts/dominantArchetypes; breakdown.archetypeSynergy)
// и 04-02 (breakdown.dilutionPenalty; advice.skipReasons). Никаких assert.ok(true)
// заглушек для Phase-4 seam'ов не осталось.

// MIN_DELTA — минимальная measurable разница score между on-archetype и
// off-archetype для одной и той же карты (REW-04 "measurably changes rank").
// Реальная дельта на Falling Star кейсе = 0.5; порог 0.1 строго положителен и
// не хрупок.
const MIN_DELTA = 0.1;

// topRanked — верхняя (наивысший score) запись ranked.
function topRanked(advice) {
  return (advice.ranked && advice.ranked[0]) || null;
}

// detailKeepsEnglishName — REW-05: EN card name сохранён в RU detail (латиница
// присутствует), surfaced reasons не схлопываются в пустую строку.
function detailKeepsEnglishName(advice) {
  return typeof advice.detail === "string" && /[A-Za-z]/.test(advice.detail);
}

// --- Hand-authored adversarial fixture table (REW-06) ---
// >=2 архетипа: Stars-пакет (Venerate/Falling Star) и off-archetype junk-колода
// плюс Exhaust-пакет (Dark Embrace). >=2 акта: Act 1 early и Act 3 late.
const cases = [
  {
    // Архетип 1 (Stars), Акт 1 early. On-archetype reward должен подходить.
    name: "REW-06/REW-04: Act 1 Stars deck — Falling Star fits the Stars package (top pick)",
    state: {
      act: 1,
      floor: 4,
      hp: 70,
      maxHp: 80,
      deck: ["Strike", "Strike", "Defend", "Defend", "Venerate", "Falling Star"]
    },
    cardNames: ["Falling Star", "Strike", "Defend"],
    expect: { topPick: "Falling Star", skip: false, archetype: "stars" }
  },
  {
    // Архетип 2 (off-archetype junk), Акт 1 early. Тот же кандидат, но без
    // Stars-синергии — должен набрать СТРОГО меньше, чем в Stars-колоде (REW-04
    // "measurably changes rank": on-archetype > off-archetype на MIN_DELTA).
    name: "REW-06/REW-04: Act 1 off-archetype junk deck — same card scores lower than on-archetype",
    state: {
      act: 1,
      floor: 4,
      hp: 70,
      maxHp: 80,
      deck: ["Strike", "Strike", "Strike", "Defend", "Defend", "Defend"]
    },
    cardNames: ["Falling Star", "Strike", "Defend"],
    expect: { skip: false, offArchetype: true }
  },
  {
    // Архетип 3 (Exhaust), Акт 3 late, крупная колода. Exhaust-кандидат к
    // Exhaust-носителю; Act 3 ценит consistency/scaling.
    name: "REW-06: Act 3 Exhaust/Power deck — Dark Embrace (exhaust+draw+scaling) preferred",
    state: {
      act: 3,
      floor: 36,
      hp: 50,
      maxHp: 75,
      deck: [
        "Strike", "Strike", "Strike", "Strike", "Strike", "Strike",
        "Defend", "Defend", "Defend", "Defend",
        "Bash", "True Grit", "Dark Embrace"
      ]
    },
    cardNames: ["Dark Embrace", "Strike", "Defend"],
    expect: { topPick: "Dark Embrace", skip: false }
  },
  {
    // REW-02/REW-03 probe: Акт 3, раздутая 26-карточная колода предлагается
    // слабый filler. Сильная/консистентная колода → Skip; dilution-штраф виден.
    name: "REW-02/REW-03: Act 3 26-card bloat deck offered weak filler — Skip is the call",
    state: {
      act: 3,
      floor: 40,
      hp: 60,
      maxHp: 80,
      deck: Array(24).fill("Strike").concat(["Bash", "Dark Embrace"])
    },
    cardNames: ["Strike", "Defend", "Strike"],
    expect: { skip: true, dilution: true }
  },
  {
    // REW-01 probe: профиль для Act 1 early Stars-колоды — все поля (включая
    // приземлившиеся в Wave 1 character/relicTags/archetypeCounts/dominantArchetypes)
    // присутствуют и корректно сформированы.
    name: "REW-01: buildRunProfile exposes the full cross-phase run model",
    state: {
      act: 1,
      floor: 6,
      hp: 60,
      maxHp: 75,
      deck: ["Strike", "Strike", "Defend", "Venerate", "Falling Star"]
    },
    cardNames: ["Venerate", "Strike", "Defend"],
    expect: { profileProbe: true }
  },
  {
    // Garbage-state: пустая колода / null hp / отсутствующий act. Должен вернуть
    // вменяемый результат (Skip) без исключений.
    name: "Garbage state: empty deck / null hp / missing act returns sane Skip without throwing",
    state: { deck: [], hp: null, act: undefined },
    cardNames: ["Strike"],
    expect: { skip: true, garbage: true }
  }
];

for (const c of cases) {
  test(c.name, () => {
    const advice = scoreRewardCards(c.cardNames, c.state);

    // --- Базовые инварианты ---
    assert.ok(advice && typeof advice === "object", "advice is an object");
    assert.ok(Array.isArray(advice.ranked), "ranked is an array");
    assert.equal(typeof advice.recommendation, "string", "recommendation is a string");

    // REW-05: EN card name сохранён в RU detail; surfaced reasons не пусты.
    assert.ok(detailKeepsEnglishName(advice), "EN card name preserved in RU detail (REW-05)");
    assert.ok(advice.detail.length > 0, "detail is non-empty");

    // REW-02 (LIVE): skipReasons всегда присутствует как массив; ни одна
    // причина не схлопывается в пустую строку (REW-05).
    assert.ok(Array.isArray(advice.skipReasons), "advice.skipReasons is always an array (REW-02)");
    for (const r of advice.skipReasons) {
      assert.notEqual(String(r).trim(), "", "no skip reason is an empty string (REW-05)");
    }

    // REW-SKIP-SCORE: advice.skipThreshold — конечное число для любого scored
    // offer (1-decimal rounding of effectiveSkipThreshold; чистое exposure).
    assert.ok(Number.isFinite(advice.skipThreshold), "advice.skipThreshold is a finite number (REW-SKIP-SCORE)");

    // Decision invariant (REW-SKIP-SCORE): shouldSkip ⟺ (no best) OR
    // best.score < skipThreshold. take-case → best.score >= skipThreshold;
    // skip-case → no best OR best.score < skipThreshold.
    const bestEntry = topRanked(advice);
    if (advice.pick !== null) {
      assert.ok(
        bestEntry && bestEntry.score >= advice.skipThreshold,
        `take-case: best.score (${bestEntry && bestEntry.score}) >= skipThreshold (${advice.skipThreshold}) (REW-SKIP-SCORE)`
      );
    } else {
      assert.ok(
        !bestEntry || bestEntry.score < advice.skipThreshold,
        `skip-case: no best OR best.score (${bestEntry && bestEntry.score}) < skipThreshold (${advice.skipThreshold}) (REW-SKIP-SCORE)`
      );
    }

    // --- Per-case expectations ---

    if (c.expect.skip === true) {
      // Скип = pick === null И recommendation начинается с "Пропусти".
      assert.equal(advice.pick, null, "skip case: pick is null");
      assert.match(advice.recommendation, /Пропусти/, "skip case: recommendation says Skip");
      // REW-02 (LIVE): explainable Skip — non-empty skipReasons объясняют ПОЧЕМУ.
      assert.ok(advice.skipReasons.length > 0, "skip case: skipReasons explains why (REW-02)");
    }

    if (c.expect.skip === false) {
      assert.notEqual(advice.pick, null, "take case: pick is not null");
    }

    if (c.expect.topPick) {
      const top = topRanked(advice);
      assert.ok(top, "ranked has a top entry");
      assert.equal(top.card.name, c.expect.topPick, "expected top pick by score");
    }

    if (c.expect.garbage === true) {
      // Пустая колода → Skip, без throw (мы уже здесь, значит не бросило).
      assert.equal(advice.pick, null, "garbage state resolves to Skip");
      assert.equal(advice.confidence >= 0, true, "garbage state has a numeric confidence");
    }

    if (c.expect.profileProbe === true) {
      const profile = buildRunProfile(c.state);
      // REW-01 (LIVE): существующие поля.
      assert.equal(typeof profile.act, "number", "profile.act exists");
      assert.equal(typeof profile.actPhase, "string", "profile.actPhase exists");
      assert.equal(typeof profile.deckSize, "number", "profile.deckSize exists");
      assert.equal(profile.hasStars, true, "Stars deck flagged hasStars");

      // REW-01 (LIVE Wave 1): cross-phase run-model поля приземлились.
      // relicTags — всегда массив (пустой при отсутствии реликвий).
      assert.ok(Array.isArray(profile.relicTags), "profile.relicTags is an array (REW-01)");
      // archetypeCounts — объект-перепись по закрытому словарю архетипов.
      assert.equal(typeof profile.archetypeCounts, "object", "profile.archetypeCounts is an object (REW-01)");
      assert.notEqual(profile.archetypeCounts, null, "profile.archetypeCounts is non-null (REW-01)");
      // Stars-колода (Venerate + Falling Star) → census насчитывает >=2 stars.
      assert.ok(profile.archetypeCounts.stars >= 2, "Stars package counted in archetypeCounts (REW-01)");
      // dominantArchetypes — массив; при 2 Stars (>= floor) stars доминирует.
      assert.ok(Array.isArray(profile.dominantArchetypes), "profile.dominantArchetypes is an array (REW-01)");
      assert.ok(
        profile.dominantArchetypes.includes("stars"),
        "committed Stars deck marks stars dominant (REW-01)"
      );
      // character — present-only поле (04-01 Rule 1): этот state не задаёт
      // character, поэтому ключ не должен присутствовать (null/undefined ломает
      // typeof-string presence-gate потребителей).
      assert.ok(
        !Object.prototype.hasOwnProperty.call(profile, "character"),
        "profile.character is present-only and absent when state has no character (REW-01)"
      );
    }

    if (c.expect.archetype) {
      // REW-04 (LIVE): archetypeSynergy breakdown-ключ присутствует и численный;
      // для on-archetype top pick он строго положителен.
      const top = topRanked(advice);
      assert.ok(top, "ranked has a top entry");
      assert.equal(typeof top.breakdown.archetypeSynergy, "number", "archetypeSynergy is numeric (REW-04)");
      assert.ok(top.breakdown.archetypeSynergy > 0, "on-archetype top pick gets positive archetypeSynergy (REW-04)");
      // Pitfall 3: архетипный элемент в committed deck НЕ штрафуется dilution.
      assert.equal(top.breakdown.dilutionPenalty, 0, "archetype piece in committed deck has dilutionPenalty === 0 (Pitfall 3)");
    }

    if (c.expect.offArchetype === true) {
      // REW-04 (LIVE): тот же кандидат набирает в on-archetype Stars-колоде
      // СТРОГО больше (на MIN_DELTA), чем в off-archetype junk-колоде.
      const onArchetypeState = {
        act: 1,
        floor: 4,
        hp: 70,
        maxHp: 80,
        deck: ["Strike", "Strike", "Defend", "Defend", "Venerate", "Falling Star"]
      };
      const onArch = scoreRewardCard("Falling Star", onArchetypeState);
      const offArch = scoreRewardCard("Falling Star", c.state);
      const delta = onArch.score - offArch.score;
      assert.equal(typeof onArch.breakdown.archetypeSynergy, "number", "archetypeSynergy present on scored card (REW-04)");
      assert.ok(
        delta >= MIN_DELTA,
        `on-archetype score (${onArch.score}) > off-archetype (${offArch.score}) by >= ${MIN_DELTA} (REW-04)`
      );
      // off-archetype колода не должна давать synergy бонус этой карте.
      assert.equal(offArch.breakdown.archetypeSynergy, 0, "off-archetype deck gives no archetypeSynergy (REW-04)");
    }

    if (c.expect.dilution === true) {
      // REW-03 (LIVE): dilutionPenalty ненулевой для bloat-колоды со слабым filler.
      const top = topRanked(advice);
      assert.ok(top, "ranked has a top entry");
      assert.equal(typeof top.breakdown.dilutionPenalty, "number", "dilutionPenalty is numeric (REW-03)");
      assert.notEqual(top.breakdown.dilutionPenalty, 0, "26-card bloat deck incurs dilutionPenalty (REW-03)");
    }
  });
}

// REW-05 regression (code-review CR-01): a card whose ONLY explanation is its own
// English `notes` must surface that note, NOT silently drop it to "" and collapse to
// the generic fallback. The earlier detailKeepsEnglishName probe could not catch this
// (the card NAME always supplies latin chars), so this is a dedicated guard.
// Synthetic no-signal card → no archetype/dilution/synergy reason fires → notes path.
const NEUTRAL_STATE = { deck: ["Strike", "Defend"], act: 1, hp: 70, maxHp: 80, relics: [], potions: [] };
const GENERIC_FALLBACK = /лучший взвешенный вариант для текущего состояния забега/;

test("REW-05/CR-01: a notes-only card surfaces its description instead of dropping to the generic fallback", () => {
  const card = { name: "Zztest Widget", baseScore: 5, tags: [], mechanicTags: [], notes: "Solid all-around value." };
  const scored = scoreRewardCard(card, NEUTRAL_STATE);
  assert.ok(
    scored.reasons.some((r) => r.startsWith("по описанию:")),
    "notes-only card carries its description as an explainable reason (not raw English that drops to '')"
  );
  const advice = scoreRewardCards([card], NEUTRAL_STATE);
  assert.doesNotMatch(advice.detail, GENERIC_FALLBACK, "notes-bearing card must not collapse to the generic fallback");
  assert.match(advice.detail, /по описанию: Solid all-around value\./, "the card's note surfaces in the RU detail (REW-05)");
});

test("REW-05: a card with no signals AND no notes still degrades gracefully to the generic RU fallback (no empty detail)", () => {
  const bare = { name: "Zzbare", baseScore: 5, tags: [], mechanicTags: [] };
  const advice = scoreRewardCards([bare], NEUTRAL_STATE);
  assert.ok(advice.detail && advice.detail.length > 0, "detail is non-empty even with no reasons");
  assert.match(advice.detail, GENERIC_FALLBACK, "no-notes no-signal card uses the generic RU fallback (never empty/English)");
});

// REW-03 deepening (Task 1): the dilution penalty is now act/floor-scaled via
// dilutionActFactor. The SAME weak filler card in the SAME >LEAN_TARGET deck size
// must hurt strictly more in act3 (late filler erodes a finished deck) than in
// act1_early (early filler is cheap insurance). Synthetic baseScore<DILUTION_FLOOR
// card with no tags avoids DB coupling. Assert the behavioral delta (helper stays
// module-private) plus the Pitfall-3 archetype guard intact in act3.
test("REW-03/Task1: same weak filler dilutes strictly harder in act3 than act1_early (act-scaled)", () => {
  const filler = { name: "Zzfiller", baseScore: 3, tags: [], mechanicTags: [] };
  // Identical >LEAN_TARGET deck size (16 cards); only act/floor differ.
  const bigDeck = Array(16).fill("Strike");

  const earlyState = { act: 1, floor: 4, hp: 70, maxHp: 80, deck: bigDeck };
  const lateState = { act: 3, floor: 40, hp: 70, maxHp: 80, deck: bigDeck };

  const early = scoreRewardCard(filler, earlyState);
  const late = scoreRewardCard(filler, lateState);

  assert.ok(early.breakdown.dilutionPenalty < 0, "act1_early weak filler still penalized (penalty < 0)");
  assert.ok(late.breakdown.dilutionPenalty < 0, "act3 weak filler penalized (penalty < 0)");
  assert.ok(
    Math.abs(late.breakdown.dilutionPenalty) > Math.abs(early.breakdown.dilutionPenalty),
    `act3 dilution (${late.breakdown.dilutionPenalty}) is strictly harder than act1_early (${early.breakdown.dilutionPenalty})`
  );

  // Pitfall 3 guard intact: an archetype engine piece in a committed deck is
  // NEVER dilution-penalized, even in act3. Build a committed stars deck and
  // offer a stars-tagged card.
  const committedStarsDeck = ["Venerate", "Falling Star"].concat(Array(15).fill("Strike"));
  const archPiece = { name: "Zzstar", baseScore: 3, tags: ["stars"], mechanicTags: [] };
  const archScored = scoreRewardCard(archPiece, { act: 3, floor: 40, hp: 70, maxHp: 80, deck: committedStarsDeck });
  assert.equal(archScored.breakdown.dilutionPenalty, 0, "archetype piece in committed deck has dilutionPenalty === 0 in act3 (Pitfall 3)");
});

// REW-02 deepening (Task 2): a strong, mature deck raises its skip bar so a
// marginal card that a weak early deck would TAKE is SKIPPED to avoid dilution.
// The marginal card's baseScore (6) sits above the early bar (4.2) and above the
// base act3 bar (5.8) but BELOW the deckStrength-raised act3 bar (5.8 + 0.6).
// Synthetic no-tag card avoids DB coupling; assert the two-state difference.
test("REW-02/Task2: strong mature deck skips a marginal card a weak early deck takes (deck-strength)", () => {
  const marginal = { name: "Zzmarginal", baseScore: 6, tags: [], mechanicTags: [] };

  // State A: weak early deck — small, no dominant archetype, low scaling, act1 early.
  const weakEarly = { act: 1, floor: 4, hp: 70, maxHp: 80, deck: ["Strike", "Strike", "Defend"] };
  const adviceA = scoreRewardCards([marginal], weakEarly);
  assert.notEqual(adviceA.pick, null, "weak early deck TAKES the marginal card");

  // State B: strong mature deck — >LEAN_TARGET with a committed stars archetype, act3.
  const strongDeck = ["Venerate", "Falling Star"].concat(Array(16).fill("Strike"));
  const strongMature = { act: 3, floor: 40, hp: 70, maxHp: 80, deck: strongDeck };
  const adviceB = scoreRewardCards([marginal], strongMature);
  assert.equal(adviceB.pick, null, "strong mature deck SKIPS the marginal card");
  assert.match(adviceB.recommendation, /Пропусти/, "strong mature deck recommendation says Skip");
  assert.ok(
    adviceB.skipReasons.includes("колода уже собрана — пропусти, чтобы не разбавлять сильную деку"),
    "strong-deck skip surfaces the deck-strength skip reason"
  );

  // Synergy protection: a card WITH archetypeSynergy > 0 in a strong deck is
  // still TAKEN — the raise never skips a real synergy pick. Falling Star carries
  // the stars tag the strong deck is committed to.
  const adviceSynergy = scoreRewardCards(["Falling Star"], strongMature);
  const topSyn = adviceSynergy.ranked[0];
  assert.ok(topSyn && topSyn.breakdown.archetypeSynergy > 0, "synergy pick has positive archetypeSynergy");
  assert.notEqual(adviceSynergy.pick, null, "synergy pick is never skipped by the deck-strength raise");
});

// --- Пропуск на данных сообщества (Spire Codex) --------------------------------
// Реальные карты Ironclad из снимка data/codex-metrics.json (срез a10:IRONCLAD):
// Iron Wave ~8%, Setup Strike ~9%, Twin Strike ~11% — их почти не берут;
// Offering ~63% — берут почти всегда; Molten Fist ~24%, Thunderclap ~11%,
// Anger ~12% — средненький набор. Оценка пропуска сообщества: 1 − Σ доли взятия.
const IRONCLAD_FORMED_DECK = [
  "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash",
  "Pommel Strike", "Shrug It Off", "Inflame", "Demon Form", "Battle Trance", "Uppercut",
  "Flame Barrier", "Burning Pact", "Feel No Pain", "Bloodletting", "Headbutt", "True Grit", "Taunt"
];
const IRONCLAD_STARTER = [
  "Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash"
];
const WEAK_SET = ["Iron Wave", "Setup Strike", "Twin Strike"];
const MIDDLING_SET = ["Molten Fist", "Thunderclap", "Anger"];

function act3Formed(extra = {}) {
  return { character: "CHARACTER.IRONCLAD", act: 3, floor: 40, hp: 60, maxHp: 80, deck: IRONCLAD_FORMED_DECK, ...extra };
}

function assertSkipThresholdInvariant(advice) {
  const best = advice.ranked[0];
  if (advice.pick !== null) {
    assert.ok(best.score >= advice.skipThreshold, `take: best ${best.score} >= threshold ${advice.skipThreshold}`);
  } else {
    assert.ok(!best || best.score < advice.skipThreshold, `skip: best ${best && best.score} < threshold ${advice.skipThreshold}`);
  }
}

test("SKIP-DATA: weak set in Act 3 formed deck → skip with a short community reason", () => {
  const advice = scoreRewardCards(WEAK_SET, act3Formed());
  assert.equal(advice.pick, null, "all three cards are rarely taken → skip");
  assert.match(advice.recommendation, /Пропусти/);
  // С контекстными таблицами (data/codex-context.json) доли взятия берутся по
  // клетке «акт 3 × большая колода» и могут совпасть до процента.
  assert.ok(["community", "context"].includes(advice.skipModel.source), advice.skipModel.source);
  assert.ok(advice.skipModel.communitySkip > 0.6, `community skips such a set often (${advice.skipModel.communitySkip})`);
  assert.match(advice.skipReasons[0], /^все три берут редко \(\d+(–\d+)?%\)/, advice.skipReasons[0]);
  assert.match(advice.skipReasons[0], /колода уже собрана/, "formed deck is named in the reason");
  assertSkipThresholdInvariant(advice);
});

test("SKIP-DATA: a strong card in the same Act 3 deck → take it", () => {
  const advice = scoreRewardCards(["Offering", "Iron Wave", "Twin Strike"], act3Formed());
  assert.equal(advice.pick, "Offering", "a card the community takes ~63% of the time is taken");
  assert.equal(advice.skipReasons.length, 0);
  assertSkipThresholdInvariant(advice);
});

test("SKIP-DATA: Act 1 takes even a middling (or weak) set", () => {
  const act1 = { character: "CHARACTER.IRONCLAD", act: 1, floor: 3, hp: 75, maxHp: 80, deck: IRONCLAD_STARTER };
  const middling = scoreRewardCards(MIDDLING_SET, act1);
  assert.notEqual(middling.pick, null, "act 1: middling set is still taken");
  assertSkipThresholdInvariant(middling);
  const weak = scoreRewardCards(WEAK_SET, act1);
  assert.notEqual(weak.pick, null, "act 1 starter deck: even the weak set is taken");
  assertSkipThresholdInvariant(weak);
});

test("SKIP-DATA: same middling set is skipped more readily late than early", () => {
  const act1 = scoreRewardCards(MIDDLING_SET, { character: "CHARACTER.IRONCLAD", act: 1, floor: 3, hp: 75, maxHp: 80, deck: IRONCLAD_STARTER });
  const act3 = scoreRewardCards(MIDDLING_SET, act3Formed());
  assert.ok(act3.skipModel.contextSkip > act1.skipModel.contextSkip,
    `late formed deck values the same cards less (act3 ${act3.skipModel.contextSkip} > act1 ${act1.skipModel.contextSkip})`);
  assert.ok(act3.skipModel.bar <= act1.skipModel.bar, "skip bar is not stricter late than early");
});

test("SKIP-DATA: two-card reward names both cards in the reason", () => {
  const advice = scoreRewardCards(["Iron Wave", "Setup Strike"], act3Formed());
  assert.equal(advice.pick, null);
  assert.match(advice.skipReasons[0], /^обе берут редко \(\d+(–\d+)?%\)/, advice.skipReasons[0]);
});
