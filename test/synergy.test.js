"use strict";

require("./helpers/ru");

// Связки и пакеты (src/advisor/synergy.js) на синтетическом data/synergy.json:
// роли частей, «половина связки», антисвязка (только подтверждённое смешение),
// подтверждённая собранность, причины в оценщике награды, реликвиях и магазине.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SYNTHETIC = {
  schema: 1,
  characters: {
    SILENT: {
      winRate: 0.55,
      starters: [],
      packages: [
        { id: "shiv", name: "Shiv-ы", default: false, verified: false, assembled: [0.21, 0.15, 0.27, 0.19], orphan: [0, 0, 0, 0], members: [] },
        { id: "poison", name: "яд (Poison)", default: false, verified: false, assembled: [0.36, 0.19, 0.41, 0.18], orphan: [0, 0, 0, 0], members: [] },
        { id: "discard", name: "сброс и Sly", default: false, verified: false, assembled: [0, 0.1, 0, 0], orphan: [0, 0, 0, 0], members: [] }
      ],
      cross: [
        ["shiv", "poison", -0.31, 0.06, -0.32, -0.29, true],
        ["shiv", "discard", -0.19, 0.07, -0.17, -0.18, false]
      ]
    },
    REGENT: {
      winRate: 0.56,
      starters: ["C:VENERATE"],
      packages: [
        { id: "create", name: "создание карт", default: false, verified: true, assembled: [0.86, 0.3, 0.59, 1.11], orphan: [0, 0, 0, 0], members: [] }
      ],
      cross: []
    }
  }
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-synergy-"));
const dataPath = path.join(tmpDir, "synergy.json");
fs.writeFileSync(dataPath, JSON.stringify(SYNTHETIC));
process.env.STS2_SYNERGY_PATH = dataPath;

const synergy = require("../src/advisor/synergy");

function withEnv(vars, fn) {
  const previous = {};
  for (const [k, v] of Object.entries(vars)) {
    previous[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("SYN-01 packageStatus: части по ролям и чего не хватает", () => {
  const status = synergy.packageStatus({ character: "SILENT", deck: ["Strike", "Blade Dance", "Accuracy+", "Deadly Poison"] });
  const shiv = status.find((p) => p.id === "shiv");
  assert.deepEqual(shiv.have.enabler, ["Blade Dance"]);
  assert.deepEqual(shiv.have.payoff, ["Accuracy"]);
  assert.equal(shiv.started, true);
  assert.deepEqual(shiv.missing, ["scaling"]);
  const poison = status.find((p) => p.id === "poison");
  assert.equal(poison.count, 1);
  assert.deepEqual(poison.missing, ["payoff", "scaling"]);
  assert.ok(poison.suggestions.payoff.includes("Accelerant"));
});

test("SYN-02 половина связки: выгода без включателей", () => {
  const result = synergy.evaluateSynergy("Accuracy", { character: "SILENT", deck: ["Strike", "Defend"] });
  assert.equal(result.packages[0].half, true);
  assert.match(synergy.formatSynergyReason(result), /^половина связки: без включателей пакета «Shiv-ы» \(Blade Dance, Cloak and Dagger/);
  assert.equal(result.winDelta, 0);
});

test("SYN-03 связка: выгода к включателям в колоде", () => {
  const result = synergy.evaluateSynergy("Accuracy", { character: "SILENT", deck: ["Blade Dance", "Cloak and Dagger"] });
  assert.equal(synergy.formatSynergyReason(result), "связка с Blade Dance, Cloak and Dagger в колоде (пакет «Shiv-ы»)");
  const detail = synergy.formatSynergyDetail(result).join(" ");
  assert.match(detail, /эта карта: выгода/);
  assert.match(detail, /Не хватает: масштаб \(Infinite Blades/);
});

test("SYN-04 антисвязка: только подтверждённое смешение, логит — со второй части", () => {
  const state = { character: "SILENT", deck: ["Blade Dance", "Accuracy", "Cloak and Dagger"] };
  const first = synergy.evaluateSynergy("Deadly Poison", state);
  assert.equal(first.anti.length, 1);
  assert.equal(first.anti[0].activates, false);
  assert.equal(first.winDelta, 0);
  assert.match(synergy.formatSynergyReason(first), /^антисвязка с Blade Dance, Cloak and Dagger и ещё 1: яд \(Poison\) \+ Shiv-ы — винрейт −8 п\.п\.$/);
  const second = synergy.evaluateSynergy("Deadly Poison", { ...state, deck: [...state.deck, "Poisoned Stab"] });
  assert.equal(second.anti[0].activates, true);
  assert.equal(second.winDelta, -0.31);
  // Смешение Shiv × сброс не подтверждено — антисвязки нет.
  const discard = synergy.evaluateSynergy("Acrobatics", state);
  assert.equal(discard.anti.length, 0);
});

test("SYN-05 подтверждённая собранность пакета: логит и причина с п.п.", () => {
  const result = synergy.evaluateSynergy("Arsenal", { character: "REGENT", deck: ["Quasar", "Bundle of Joy", "Manifest Authority", "Venerate"] });
  const pkg = result.packages[0];
  assert.equal(pkg.verified, true);
  // 3 включателя: собранность 0 → 0.5 (одна выгода/масштаб из двух).
  assert.ok(Math.abs(result.winDelta - 0.43) < 1e-9);
  assert.match(synergy.formatSynergyReason(result), /^пакет «создание карт»: уже есть Manifest Authority, Bundle of Joy и ещё 1 — собранный \+\d+ п\.п\. к винрейту$/);
});

test("SYN-06 нет персонажа, карты вне пакетов или данных — null/пусто", () => {
  assert.equal(synergy.evaluateSynergy("Accuracy", { deck: [] }), null);
  assert.equal(synergy.evaluateSynergy("Neutralize", { character: "SILENT", deck: [] }), null);
  assert.deepEqual(synergy.packageStatus({ character: "WATCHER" }), []);
});

test("SYN-07 оценщик награды: причина связки, балл не меняется без STS2_SYNERGY_SCORE", () => {
  const { scoreRewardCards } = require("../src/advisor/reward-scorer");
  const state = { character: "SILENT", act: 2, floor: 20, deck: ["Strike", "Defend", "Blade Dance", "Accuracy", "Cloak and Dagger", "Poisoned Stab"] };
  const off = withEnv({ STS2_SYNERGY_SCORE: "0", STS2_SYNERGY_PIECE_BONUS: "0" }, () => scoreRewardCards(["Deadly Poison", "Leading Strike"], state));
  const poison = off.ranked.find((e) => e.card.name === "Deadly Poison");
  assert.ok(poison.reasons.some((r) => r.startsWith("антисвязка с")));
  assert.equal(poison.breakdown.synergy, undefined);
  assert.equal(poison.synergy.winDelta, -0.31);
  const on = withEnv({ STS2_SYNERGY_SCORE: "1", STS2_SYNERGY_PIECE_BONUS: "0" }, () => scoreRewardCards(["Deadly Poison", "Leading Strike"], state));
  const poisonOn = on.ranked.find((e) => e.card.name === "Deadly Poison");
  assert.equal(poisonOn.breakdown.synergy, -0.5);
  assert.ok(Math.abs(poisonOn.score - poison.score - -0.5) < 0.11);
});

test("SYN-07b собранность: бонус за части своего пакета, минус за начатый чужой", () => {
  const { scoreRewardCard } = require("../src/advisor/reward-scorer");
  const state = { character: "SILENT", act: 2, floor: 20, deck: ["Strike", "Defend", "Blade Dance", "Cloak and Dagger", "Leading Strike"] };
  const shiv = withEnv({ STS2_SYNERGY_PIECE_BONUS: "0.2" }, () => scoreRewardCard("Accuracy", state));
  assert.equal(shiv.breakdown.synergy, 1); // 3 части × 0.2 логита × 1.6
  const poison = withEnv({ STS2_SYNERGY_PIECE_BONUS: "0.2" }, () => scoreRewardCard("Noxious Fumes", state));
  assert.equal(poison.breakdown.synergy, -0.3); // чужой пакет Shiv начат
  const offState = withEnv({ STS2_SYNERGY_PIECE_BONUS: "0" }, () => scoreRewardCard("Accuracy", state));
  assert.equal(offState.breakdown.synergy, undefined);
});

test("SYN-08 реликвия-часть пакета: причина без изменения балла", () => {
  const { scoreRelic } = require("../src/advisor/relic-scorer");
  const withPkg = scoreRelic({ id: "RELIC.SHURIKEN", name: "Shuriken" }, { character: "IRONCLAD", deck: ["Inflame", "Twin Strike"], relics: [] });
  assert.ok(withPkg.reasons.some((r) => /связка с|пакет/.test(r)), withPkg.reasons.join(" | "));
  const none = scoreRelic({ id: "RELIC.SHURIKEN", name: "Shuriken" }, { character: "IRONCLAD", deck: ["Bash"], relics: [] });
  assert.equal(withPkg.score - (withPkg.signal?.delta || 0), none.score - (none.signal?.delta || 0));
});

test("SYN-09 магазин: «почему» у карты — связка с колодой", () => {
  const { adviseShop } = require("../src/advisor/advice/shop");
  const state = {
    character: "Silent", act: 2, floor: 20, hp: 50, maxHp: 70, gold: 300,
    deck: ["Strike", "Defend", "Blade Dance", "Cloak and Dagger", "Accuracy"],
    deckCards: [], potions: [], potionSlots: 3
  };
  const offer = {
    cards: [{ id: "CARD.DEADLY_POISON", name: "Deadly Poison", displayName: "Deadly Poison", cost: 50, affordable: true }],
    relics: [], potions: [], cardRemoval: { available: false }
  };
  const advice = adviseShop(offer, state);
  const item = advice.ranked.find((r) => r.name === "Deadly Poison");
  assert.match(item.reasons[0], /^антисвязка с /);
});

test("SYN-10 data/synergy.json: форма и подтверждение только при совпадении знака половин", () => {
  const real = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "synergy.json"), "utf8"));
  assert.equal(real.schema, 1);
  const text = JSON.stringify(real);
  assert.ok(!/player_token|run_hash|seed/.test(text));
  for (const [character, stats] of Object.entries(real.characters)) {
    assert.ok(stats.runs > 1000, character);
    for (const pkg of stats.packages) {
      if (!pkg.verified) continue;
      const [coef, , h0, h1] = pkg.assembled;
      assert.ok(coef * h0 > 0 && coef * h1 > 0, `${character}:${pkg.id}`);
      assert.equal(pkg.default, false);
    }
    for (const [a, b, coef, , h0, h1, verified] of stats.cross) {
      if (verified) assert.ok(coef * h0 > 0 && coef * h1 > 0, `${character}:${a}×${b}`);
    }
  }
});
