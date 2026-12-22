"use strict";

// «Чего не хватает колоде» — правила из гайдов сильных игроков (Jorbs, Baalorlord,
// Untapped), проверенные на выгрузке Spire Codex (scripts/analyze-deck-roles.js →
// data/deck-role-effects.json). Для карты-кандидата с ролью R правило выбирает
// корзину профиля колоды (deck-profile.js), а таблица даёт Δ логита доли взятия
// против ожидаемой по акту и размеру колоды (с усадкой). Поправка к баллу
// включается флагом DECK_NEEDS_SCORE в reward-scorer.js (проверка на
// отложенных забегах — scripts/eval-codex-context.js --compare deck-needs).

const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");
const { tr } = require("./i18n");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_PATH = path.join(PROJECT_ROOT, "data", "deck-role-effects.json");

const DEFAULT_UPGRADE_PATH = path.join(PROJECT_ROOT, "data", "upgrade-effects.json");

function effectsPath() {
  return process.env.STS2_DECK_ROLE_EFFECTS_PATH || DEFAULT_PATH;
}

function upgradeEffectsPath() {
  return process.env.STS2_UPGRADE_EFFECTS_PATH || DEFAULT_UPGRADE_PATH;
}

// Поправка улучшения по конкретной карте (scripts/analyze-upgrade-effects.js):
// включена по умолчанию; STS2_UPGRADE_CARD_OFFSETS=0 — только общий бонус.
function cardOffsetsEnabled() {
  return process.env.STS2_UPGRADE_CARD_OFFSETS !== "0";
}

// Корзины правил: кандидат с ролью → корзина по профилю колоды (или null).
const BAND_RULES = {
  frontDamage: {
    applies: (c) => c.roles.includes("damage") && !c.roles.includes("aoe") && !c.basic,
    band: (p) => (p.damage >= 4 ? "4+" : String(p.damage))
  },
  aoe: {
    applies: (c) => c.roles.includes("aoe"),
    band: (p) => (p.aoe >= 2 ? "2+" : String(p.aoe))
  },
  block: {
    applies: (c) => c.roles.includes("block") && !c.basic,
    band: (p) => (p.blockShare < 0.25 ? "<25%" : p.blockShare < 0.33 ? "25–33%" : p.blockShare < 0.4 ? "33–40%" : "40%+")
  },
  scaling: {
    applies: (c) => c.roles.includes("scaling"),
    band: (p) => (p.scaling >= 2 ? "2+" : String(p.scaling))
  },
  draw: {
    applies: (c) => c.roles.includes("draw"),
    band: (p) => (p.cycleLength < 3 ? "<3" : p.cycleLength < 4 ? "3–4" : p.cycleLength < 5 ? "4–5" : "5+")
  },
  upgraded: {
    applies: () => true,
    band: (p, c) => (c.upgraded ? "upgraded" : "base")
  }
};

function bandFor(rule, candidate, profile) {
  const def = BAND_RULES[rule];
  if (!def || !def.applies(candidate)) return null;
  return def.band(profile, candidate);
}

// Правила, которые подтвердила выгрузка (scripts/analyze-deck-roles.js, a10,
// 2026-12-20), и акты, где эффект устойчив и совпадает по знаку с гайдом:
// - быстрый урон, акт 1: при 0–1 картах урона берут чаще (+0.13/+0.15 логита),
//   при 3+ — реже (−0.07/−0.08); в актах 2–3 зависимость обратная (отбор колод);
// - урон по группе, акт 1: без AoE +0.13, вторую AoE берут реже (−0.22/−0.25);
// - предложенная карта уже улучшена: против обычной +0.25 (акт 1), +0.82 (акт 2),
//   +0.82 (акт 3).
// Не подтвердились (|Δ| < 0.1 во всех корзинах): доля блока, усиление, длина цикла.
const CONFIRMED_RULES = { frontDamage: [1], aoe: [1], upgraded: [1, 2, 3] };

// Минимум показов, чтобы взять эффект своего акта, а не общий.
const MIN_ACT_OFFERED = 3000;
// Эффект подтверждённого правила меньше этого (логиты) в объяснение не идёт.
const MIN_EFFECT = 0.05;

let cached;
let cachedPath = null;

function loadEffects() {
  const current = effectsPath();
  if (cached === undefined || cachedPath !== current) {
    cachedPath = current;
    const raw = fs.existsSync(current) ? readJsonSafe(current, { fallback: null, label: "deck-role-effects", once: true }) : null;
    cached = raw && raw.effects ? raw.effects : null;
  }
  return cached;
}

let cachedUpgrade;
let cachedUpgradePath = null;

function loadUpgradeEffects() {
  const current = upgradeEffectsPath();
  if (cachedUpgrade === undefined || cachedUpgradePath !== current) {
    cachedUpgradePath = current;
    const raw = fs.existsSync(current) ? readJsonSafe(current, { fallback: null, label: "upgrade-effects", once: true }) : null;
    cachedUpgrade = raw && raw.characters ? raw.characters : null;
  }
  return cachedUpgrade;
}

function characterKey(value) {
  if (!value) return null;
  return String(value).toUpperCase().replace(/^CHARACTER\./, "").replace(/^THE\s+/, "").trim() || null;
}

// Поправка (логиты) к общему бонусу улучшения для этой карты этого персонажа:
// + — улучшение меняет карту сильнее среднего, − — почти ничего не даёт.
function upgradeOffsetFor(key, character) {
  if (!cardOffsetsEnabled() || !key) return 0;
  const row = loadUpgradeEffects()?.[characterKey(character)]?.cards?.[key];
  return row && Number.isFinite(row[3]) ? row[3] : 0;
}

function invalidateDeckNeedsCache() {
  cached = undefined;
  cachedPath = null;
  cachedUpgrade = undefined;
  cachedUpgradePath = null;
}

function effectFor(rule, band, act) {
  const effects = loadEffects();
  const byAct = effects?.[rule]?.[band];
  if (!byAct) return null;
  const own = byAct[`act${act}`];
  if (own && own.offered >= MIN_ACT_OFFERED) return { ...own, scope: `act${act}` };
  return byAct.all ? { ...byAct.all, scope: "all" } : null;
}

const ROLE_WORDS = {
  get frontDamage() { return tr("needs.frontLoadedDamage"); },
  get aoe() { return tr("needs.aoeDamage"); },
  get block() { return tr("needs.block"); },
  get scaling() { return tr("needs.scaling"); },
  get draw() { return tr("needs.draw"); }
};

// Баллы оценщика на 1 логит (reward-scorer.js SCORE_PER_LOGIT) и потолок
// поправки «чего не хватает» (DECK_NEEDS_CAP) — для «+N» в причине.
const SCORE_PER_LOGIT = 1.6;
const REASON_CAP = 0.8;

function formatPoints(delta) {
  const points = Math.round(Math.min(REASON_CAP, Math.max(-REASON_CAP, delta)) * SCORE_PER_LOGIT * 10) / 10;
  return `${points >= 0 ? "+" : "\u2212"}${Math.abs(points).toFixed(1)}`;
}

function needReason(rule, delta, profile, extra = {}) {
  const count = { frontDamage: profile.damage, aoe: profile.aoe, block: profile.block, scaling: profile.scaling }[rule];
  if (rule === "upgraded") {
    if (extra.band !== "upgraded") return null;
    if (delta < MIN_EFFECT) return tr("needs.alreadyUpgradedButTheUpgrade");
    if (extra.offset >= 0.15) return tr("needs.alreadyUpgradedTheUpgradeGives", { formatPoints: formatPoints(delta) });
    if (extra.offset <= -0.15) return tr("needs.alreadyUpgradedTheUpgradeGives2", { formatPoints: formatPoints(delta) });
    return tr("needs.alreadyUpgraded", { formatPoints: formatPoints(delta) });
  }
  if (rule === "draw") {
    return delta > 0
      ? tr("needs.longDeckTurnCycleDraw", { cycleLength: profile.cycleLength })
      : tr("needs.shortDeckTurnCycleDraw", { cycleLength: profile.cycleLength });
  }
  const word = ROLE_WORDS[rule];
  return delta > 0
    ? tr("needs.theDeckLacksOf", { word, count, size: profile.size })
    : tr("needs.enoughAlready", { word, count });
}

// evaluateDeckNeeds — сработавшие правила для карты: Δ логита и причина по-русски.
function evaluateDeckNeeds(candidate, profile, act, options = {}) {
  if (!loadEffects() || !candidate || !profile) return [];
  const out = [];
  for (const rule of Object.keys(BAND_RULES)) {
    if (!(CONFIRMED_RULES[rule] || []).includes(act)) continue;
    const band = bandFor(rule, candidate, profile);
    if (band === null) continue;
    let effect = effectFor(rule, band, act);
    // Улучшение. С контекстными таблицами (options.cellBased) ожидаемая доля
    // взятия из клетки смешивает улучшенные и обычные показы, поэтому обе
    // корзины берутся как есть: обычная карта в актах 2–3 получает небольшой
    // минус. Без них (ручные пороги) — только бонус улучшенной против обычной.
    if (rule === "upgraded" && !options.cellBased) {
      if (band !== "upgraded") continue;
      const base = effectFor(rule, "base", act);
      if (effect && base) effect = { ...effect, delta: Math.round((effect.delta - base.delta) * 1000) / 1000 };
    }
    // Улучшенная карта: общий бонус + поправка этой карты (усадка к общему).
    let offset = 0;
    if (rule === "upgraded" && band === "upgraded" && effect) {
      offset = upgradeOffsetFor(candidate.key, options.character);
      if (offset) effect = { ...effect, delta: Math.round((effect.delta + offset) * 1000) / 1000 };
    }
    if (!effect) continue;
    const weakUpgrade = rule === "upgraded" && band === "upgraded" && offset < 0;
    if (Math.abs(effect.delta) < MIN_EFFECT && !weakUpgrade) continue;
    const reason = needReason(rule, effect.delta, profile, { band, offset });
    out.push({ rule, band, delta: effect.delta, scope: effect.scope, offered: effect.offered, reason, ...(offset ? { cardOffset: offset } : {}) });
  }
  out.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return out;
}

module.exports = {
  BAND_RULES,
  CONFIRMED_RULES,
  bandFor,
  evaluateDeckNeeds,
  invalidateDeckNeedsCache,
  needReason,
  upgradeOffsetFor
};
