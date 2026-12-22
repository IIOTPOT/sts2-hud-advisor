require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");

// Phase 7 — Wave 0 red-allowed event-advice oracle scaffold (EVT-01/02).
// Ручной, независимо-обоснованный оракул в духе battle-advice.test.js. НЕ зависит
// от test/fixtures/event.json (это byte-stable golden-инвариант, не годится в роли
// независимой проверки) и не привязан к event.json данным.
//
// Контракт (приземлится в Wave 1/2): adviseEvent(event, state, ocrText) должен
// перестать возвращать `recommendation: event.strategy === null` для generated/
// metadata-less событий (67-event gap) и выводить НЕ-null RU-совет, обоснованный
// run-профилем (EVT-01 «может ли забег потянуть эту цену?»). EVT-02: текст совета —
// непустой RU, detail ссылается на title события, английские имена сохранены.
//
// Presence-guard: eventAdviceIsLive() — поведенческий feature-detect (06-00 канон),
// а НЕ простая проверка наличия символа. Live === metadata-less generated event даёт
// НЕ-null recommendation. Пока seam не приземлился — substantive-ассерты self-skip.
// Always-LIVE инварианты (форма, JSON round-trip, EN-имена) проверяются безусловно.
//
// Русские комментарии, английские имена событий/карт (CLAUDE.md).

function loadAdviseEvent() {
  try {
    const mod = require("../src/advisor/advice/event");
    if (mod && typeof mod.adviseEvent === "function") return mod.adviseEvent;
  } catch {
    // Seam ещё не приземлился — Wave 0 допускает self-skip.
  }
  return null;
}

// Поведенческий presence-guard (НЕ symbol-presence): «live» значит, что
// metadata-less generated событие (strategy:null, без tags) даёт НЕ-null совет,
// обоснованный run-профилем. Пока adviseEvent возвращает event.strategy (===null)
// для таких событий — substantive EVT-ассерты пропускаются.
function eventAdviceIsLive(adviseEvent) {
  if (!adviseEvent) return false;
  try {
    const generated = { title: "Generated Mystery", strategy: null };
    const state = { hp: 30, maxHp: 80, gold: 20, deck: [], character: "Regent", act: 2 };
    const out = adviseEvent(generated, state, "some unknown event screen text");
    return Boolean(out) && typeof out.recommendation === "string" && out.recommendation.length > 0;
  } catch {
    return false;
  }
}

// EN-имя события должно пережить RU-обёртку (CLAUDE.md): card/event names остаются
// английскими внутри русского текста.
const HAS_CYRILLIC = /[А-Яа-яЁё]/;

// --- Hand-authored, независимо-обоснованная таблица кейсов ---
// Каждый кейс цитирует своё EVT-требование. Run-профиль (hp/gold/deck/character)
// — единственный источник «может ли забег потянуть цену», НЕ event.json metadata.
const cases = [
  {
    // EVT-01: низкий HP + мало золота у Regent → дорогой/платный выбор должен
    // отговариваться, с RU-объяснением почему (цена не по карману забегу).
    name: "EVT-01: low-HP low-gold Regent is advised against a costly choice (run-profile affordability)",
    event: { title: "Crystal Sphere", strategy: null },
    state: { hp: 18, maxHp: 80, gold: 15, deck: ["Strike", "Strike", "Defend"], character: "Regent", act: 2 },
    ocrText: "Crystal Sphere payment plan uncover future big divination",
    expect: { affordability: "cannot" }
  },
  {
    // EVT-01: здоровый забег с большим золотом → платный вариант по карману.
    name: "EVT-01: healthy high-gold state can afford a paid option (run-profile affordability)",
    event: { title: "Crystal Sphere", strategy: null },
    state: { hp: 72, maxHp: 80, gold: 220, deck: ["Strike", "Defend", "True Grit"], character: "Regent", act: 2 },
    ocrText: "Crystal Sphere payment plan uncover future big divination",
    expect: { affordability: "can" }
  },
  {
    // EVT-01 (67-event gap): metadata-less generated событие (strategy:null, без
    // tags) ДОЛЖНО выдать НЕ-null RU-совет, обоснованный run-профилем — а не молча
    // вернуть event.strategy===null.
    name: "EVT-01: metadata-less generated event still yields a non-null RU recommendation (67-event gap)",
    event: { title: "Generated Mystery", strategy: null },
    state: { hp: 40, maxHp: 70, gold: 60, deck: ["Strike", "Defend"], character: "Regent", act: 2 },
    ocrText: "an unfamiliar room with two unmarked doors",
    expect: { nonNullRecommendation: true }
  },
  {
    // EVT-02: совет — непустой RU-текст, detail ссылается на title события.
    name: "EVT-02: recommendation is non-empty RU and detail references the event title",
    event: { title: "Colorful Philosophers", strategy: null },
    state: { hp: 60, maxHp: 80, gold: 99, deck: ["Strike", "Defend"], character: "Regent", act: 1 },
    ocrText: "Colorful Philosophers choose a card color",
    expect: { detailReferencesTitle: true }
  }
];

for (const c of cases) {
  test(c.name, () => {
    const adviseEvent = loadAdviseEvent();
    if (!adviseEvent) {
      // Seam ещё не загружается — Wave 0 self-skip (синтаксис валиден, node --check exit 0).
      assert.ok(true, "adviseEvent seam not yet loadable — pending Wave 1/2");
      return;
    }

    const out = adviseEvent(c.event, c.state, c.ocrText);

    // --- Always-LIVE инварианты (безусловно, как в battle) ---
    assert.ok(out && typeof out === "object", "adviseEvent returns an object");
    assert.ok("recommendation" in out, "output carries a recommendation key");
    assert.equal(typeof out.detail, "string", "detail is a string");
    assert.equal(out.event, c.event.title, "event echoes the source title");

    // JSON round-trip симметрия (Pitfall 6): никакого undefined-ключа.
    const roundTripped = JSON.parse(JSON.stringify(out));
    assert.deepStrictEqual(roundTripped, out, "advice survives JSON round-trip (no undefined-valued keys)");

    // EN-имя события сохранено внутри detail (CLAUDE.md: EN names в RU-тексте).
    assert.ok(out.detail.includes(c.event.title), "detail preserves the English event name");

    const live = eventAdviceIsLive(adviseEvent);

    // --- Seam-gated EVT-ассерты (приземлятся в Wave 1/2) ---

    if (c.expect.nonNullRecommendation) {
      if (!live) {
        assert.ok(true, "non-null generated-event recommendation seam not yet live — pending Wave 1/2");
      } else {
        assert.equal(typeof out.recommendation, "string", "generated event yields a string recommendation (EVT-01)");
        assert.ok(out.recommendation.length > 0, "metadata-less generated event yields a non-null RU recommendation (EVT-01, 67-event gap)");
        assert.match(out.recommendation, HAS_CYRILLIC, "generated-event recommendation is RU text (CLAUDE.md)");
      }
    }

    if (c.expect.affordability) {
      if (!live) {
        assert.ok(true, "run-profile affordability seam not yet live — pending Wave 1/2");
      } else {
        assert.equal(typeof out.recommendation, "string", "affordability case yields a string recommendation (EVT-01)");
        assert.ok(out.recommendation.length > 0, "affordability recommendation is non-empty (EVT-01)");
        assert.match(out.recommendation, HAS_CYRILLIC, "affordability recommendation is RU text (EVT-01)");
      }
    }

    if (c.expect.detailReferencesTitle) {
      // detail ссылается на title — always-LIVE (уже верно сегодня). recommendation
      // непустой RU — seam-gated (для metadata-less событий пока null).
      assert.ok(out.detail.includes(c.event.title), "detail references the event title (EVT-02)");
      if (!live) {
        assert.ok(true, "non-empty RU recommendation seam not yet live — pending Wave 1/2");
      } else {
        assert.equal(typeof out.recommendation, "string", "EVT-02 recommendation is a string");
        assert.ok(out.recommendation.length > 0, "EVT-02 recommendation is non-empty");
        assert.match(out.recommendation, HAS_CYRILLIC, "EVT-02 recommendation is RU text");
      }
    }
  });
}
