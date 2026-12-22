const path = require("node:path");
const { readJsonSafe } = require("./safe-json");
const { buildRunProfile, tierFromScore } = require("./reward-scorer");
const { findRelicByName } = require("./relic-db");
const { getRelicCommunityStats, formatRelicCommunityReason } = require("./codex-metrics");
const { relicSignal } = require("./advice/relic-signals");
const { evaluateSynergy, formatSynergyReason } = require("./synergy");
const { dataText, tr } = require("./i18n");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const PRIORS_PATH = path.join(PROJECT_ROOT, "data", "relic-priors.json");

// Named scoring constants (FND-04 magic-number discipline). Conservative so a
// single matched tag never alone flips a clearly-better relic below a worse one.
// RELIC_NEUTRAL_BASE — score for a relic with no curated prior (unknown relic):
// a mid 0-10 baseline so it lands at a neutral tier, never wins or loses by default.
const RELIC_NEUTRAL_BASE = 5;
// RELIC_GOOD_BONUS — additive reward per goodWhen tag matched in the run profile.
// Small (1.2) so even two matches (~+2.4) keep ranking close to baseScore gaps.
const RELIC_GOOD_BONUS = 1.2;
// RELIC_BAD_PENALTY — additive penalty per badWhen tag matched. Symmetric with
// the good bonus so good/bad tags are weighed evenly and stay conservative.
const RELIC_BAD_PENALTY = 1.2;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

// normalizeName — identical in behavior to relic-db.normalizeName so the prior
// Map joins on the same normalized relic name relic-db.findRelicByName uses.
function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

let cachedPriorMap = null;

// loadPriorMap — cached load of data/relic-priors.json into a Map keyed by BOTH
// the bare prior key (e.g. "SAI") and the normalized relic name (e.g. "sai") so
// callers can resolve a prior from either an offered display name or a key.
function loadPriorMap() {
  if (cachedPriorMap) return cachedPriorMap;
  const priors = readJsonSafe(PRIORS_PATH, { fallback: [], label: "relic-scorer", once: true });
  const map = new Map();
  for (const prior of asArray(priors)) {
    if (prior && prior.key) map.set(String(prior.key), prior);
    if (prior && prior.name) map.set(normalizeName(prior.name), prior);
  }
  cachedPriorMap = map;
  return map;
}

function invalidateRelicPriorCache() {
  cachedPriorMap = null;
}

// runConditionTags(profile) — derive the closed-vocabulary run condition tags
// from buildRunProfile fields. NaN-safe: every numeric comparison is guarded by
// Number.isFinite; tags whose value is indeterminable are simply omitted (no
// crash, no false signal).
function runConditionTags(profile = {}) {
  const tags = [];

  const blockCount = Number(profile.blockCount);
  if (Number.isFinite(blockCount) && blockCount < 3) tags.push("block:low");

  const deckSize = Number(profile.deckSize);
  if (Number.isFinite(deckSize) && deckSize > 0) {
    tags.push(deckSize > 14 ? "deck:large" : "deck:lean");
  }

  const attackCount = Number(profile.attackCount);
  if (Number.isFinite(attackCount)) {
    if (attackCount >= 5) tags.push("attacks:many");
    else if (attackCount < 3) tags.push("attacks:few");
  }

  const act = Number(profile.act);
  if (act === 1 || act === 2 || act === 3) tags.push(`act:${act}`);

  const hpRatio = profile.hpRatio;
  if (hpRatio != null && Number.isFinite(Number(hpRatio))) {
    tags.push(Number(hpRatio) <= 0.4 ? "hp:low" : "hp:healthy");
  }

  for (const archetype of asArray(profile.dominantArchetypes)) {
    const mapped = archetype === "orb" ? "orbs" : archetype;
    tags.push(`archetype:${mapped}`);
  }

  if (profile.character) tags.push(`char:${profile.character}`);

  return tags;
}

// shouldUsePrior — ручной приор важнее статистики Codex, когда у Codex нет данных
// о выборе этой реликвии: Ancient-реликвии (Neow, Tanx) предлагают на особых экранах,
// у них ~20 показов и смещённый lift; приоры с ancientPools описаны именно для этих
// экранов; при малом числе показов доля взятия не говорит ничего.
const RELIC_MIN_CHOICE_OFFERED = 40;
function shouldUsePrior(prior, community) {
  if (!prior) return false;
  if (!community) return true;
  if (asArray(prior.ancientPools).length) return true;
  if (community.rarity === "Ancient") return true;
  return Number(community.offered) < RELIC_MIN_CHOICE_OFFERED;
}

// scoreRelic(relicNameOrInput, state, runTags) — pure scorer for one offered
// relic. relicNameOrInput: имя или { id, name } (id из мода точнее имени).
// База: статистика Codex (lift + доля взятия, с усадкой) → ручной приор (Neow/Tanx,
// нет данных выбора) → нейтральная. Теги goodWhen/badWhen приора добавляются сверху.
// Never throws on a missing relic.
function scoreRelic(relicNameOrInput, state = {}, runTags = []) {
  const name = typeof relicNameOrInput === "string"
    ? relicNameOrInput
    : String(relicNameOrInput?.name || "");
  const id = typeof relicNameOrInput === "object" && relicNameOrInput ? relicNameOrInput.id || null : null;
  const priorMap = loadPriorMap();
  const idKey = id ? String(id).replace(/^RELIC\./, "") : null;
  const prior = (idKey && priorMap.get(idKey)) || priorMap.get(name) || priorMap.get(normalizeName(name)) || null;
  const community = getRelicCommunityStats({ id, name }, state.character || state.characterId);
  const usePrior = shouldUsePrior(prior, community);
  const tagSet = new Set(asArray(runTags));
  const reasons = [];

  let score;
  let relicMeta;
  if (prior && usePrior) {
    score = Number(prior.baseScore);
    if (!Number.isFinite(score)) score = RELIC_NEUTRAL_BASE;
    for (const tag of asArray(prior.goodWhen)) {
      if (tagSet.has(tag)) {
        score += RELIC_GOOD_BONUS;
        reasons.push(tr("relics.fitsThisRun", { name, tag }));
      }
    }
    for (const tag of asArray(prior.badWhen)) {
      if (tagSet.has(tag)) {
        score -= RELIC_BAD_PENALTY;
        reasons.push(tr("relics.weakerInThisRun", { name, tag }));
      }
    }
    // No good/bad tag matched → fall back to the prior's curated RU note so a
    // reason is always surfaced (never an empty reasons array for a known relic).
    if (!reasons.length && prior.notes) reasons.push(dataText(String(prior.notes)));
    relicMeta = { name, key: prior.key };
  } else if (community) {
    score = community.base;
    const communityReason = formatRelicCommunityReason(community);
    if (communityReason) reasons.push(`${name}: ${communityReason}`);
    for (const tag of asArray(prior?.goodWhen)) {
      if (tagSet.has(tag)) {
        score += RELIC_GOOD_BONUS;
        reasons.push(tr("relics.fitsThisRun", { name, tag }));
      }
    }
    for (const tag of asArray(prior?.badWhen)) {
      if (tagSet.has(tag)) {
        score -= RELIC_BAD_PENALTY;
        reasons.push(tr("relics.weakerInThisRun", { name, tag }));
      }
    }
    if (!reasons.length) reasons.push(tr("relics.ratedByCommunityStats", { name }));
    relicMeta = { name, key: community.key };
  } else {
    score = RELIC_NEUTRAL_BASE;
    const relic = findRelicByName(name);
    relicMeta = { name };
    reasons.push(tr("relics.noPriorityDataNeutralRating", { name }));
  }

  // Сигнал/ловушка по колоде (advice/relic-signals.js): поправка к оценке и причина
  // первой — HUD показывает одну. Ловушки — только предупреждение (delta 0).
  const signal = relicSignal({ id: id || (relicMeta.key ? `RELIC.${relicMeta.key}` : null), name }, state);
  if (signal) {
    score += signal.delta;
    reasons.unshift(signal.reason);
  }

  // Пакет колоды (synergy.js): реликвия-часть пакета («масштаб») — только в
  // объяснение, балл не меняет. Сигнал направления важнее: при нём — второй.
  const synergyReason = formatSynergyReason(evaluateSynergy({ id, name }, state, { kind: "relic" }));
  if (synergyReason) {
    if (signal) reasons.splice(1, 0, synergyReason);
    else reasons.unshift(synergyReason);
  }

  const roundedScore = Math.round(score * 10) / 10;
  const result = {
    relic: relicMeta,
    name,
    score: roundedScore,
    tier: tierFromScore(roundedScore),
    reasons
  };
  // Поле signal — только когда сработало (форма golden-записей не меняется).
  if (signal) result.signal = { kind: signal.kind, delta: signal.delta, warning: signal.warning };
  // Поле community только на пути Codex: форма записи на пути приоров не меняется
  // (golden-фикстуры relic_choice сравниваются побайтно).
  if (community && !(prior && usePrior)) {
    result.community = {
      slice: community.slice,
      rarity: community.rarity,
      base: community.base,
      pickRate: community.pickRate,
      offered: community.offered,
      lift: community.lift,
      relativeLift: community.relativeLift,
      liftN: community.liftN,
      priorBase: prior ? Number(prior.baseScore) : null
    };
  }
  return result;
}

// formatRussianDetail — RU detail line from the best-ranked relic, preserving
// the English relic name. Falls back to a generic RU line when no reasons exist.
function formatRussianDetail(best) {
  if (!best) return tr("relics.relicsWerentRecognizedReliably");
  const reasons = asArray(best.reasons).slice(0, 3).filter(Boolean);
  const detail = reasons.length
    ? reasons.join("; ")
    : tr("relics.bestRelicForTheCurrent");
  const suffix = /[.!?。]$/.test(detail) ? "" : ".";
  return tr("relics.tier", { best: best.name, tier: best.tier, detail, suffix });
}

// scoreRelicChoice(offeredRelicNames, state) — rank the 3 offered relics (names or
// { id, name } objects) against
// the current run profile. Mirrors scoreRewardCards' RETURN SHAPE
// (recommendation/detail/pick/ranked/skipReasons/confidence). Pure, no mutation.
function scoreRelicChoice(offeredRelicNames = [], state = {}) {
  const profile = buildRunProfile(state);
  const runTags = runConditionTags(profile);
  const ranked = asArray(offeredRelicNames)
    .map((n) => scoreRelic(n, state, runTags))
    .sort((a, b) => b.score - a.score);

  const best = ranked[0] || null;
  return {
    recommendation: best ? tr("relics.take", { best: best.name }) : tr("relics.relicsNotRecognized"),
    detail: formatRussianDetail(best),
    pick: best ? best.name : null,
    ranked,
    // Relic-choice (Tanx) has no Skip option — keep [] for shape parity.
    skipReasons: [],
    confidence: ranked.length >= 3 ? 78 : ranked.length ? 55 : 20
  };
}

module.exports = { scoreRelicChoice, scoreRelic, runConditionTags, invalidateRelicPriorCache };
