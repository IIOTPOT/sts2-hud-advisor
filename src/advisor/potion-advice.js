// Зелья: сила по статистике Codex (магазин, экран наград) и короткие пометки «когда уместно»
// для боя. Чистые функции; читается только офлайн-снимок Codex и база зелий игры.
//
// Сила зелья (шкала 1–9, середина 5) — из среза A10 персонажа (→ все → общий):
//   5 + LIFT_WEIGHT · (lift' − медиана lift среза) + SCORE_WEIGHT · (score − медиана score),
// где lift' — прирост винрейта, усаженный к нулю при малой выборке (lift·n/(n+K)). lift уже
// скорректирован Codex на этаж и силу игрока, поэтому он главный; score (оценка Codex 0–100,
// сильно связан с винрейтом) — с малым весом. Нет данных — 5 («среднее зелье»).
//
// Боевые пометки (potionCombatNotes): тип зелья по описанию из базы игры (блок, лечение, урон,
// ослабление, усиление, темп) + положение в бою (входящий урон, HP, комната элиты/босса).

const { getPotionStats, normalizeCharacter } = require("./codex-extra");
const { getAllPotions } = require("./potion-db");
const { potionHasSignal } = require("./text-signals");
const { titleFromGameId } = require("./game-save");
const { decimal, tr } = require("./i18n");

const LIFT_PRIOR_SEATS = 3000;
const LIFT_WEIGHT = 0.7;
const SCORE_WEIGHT = 0.04;
const STRENGTH_MIN = 1;
const STRENGTH_MAX = 9;
const DEFAULT_STRENGTH = 5;
// Замена зелья на экране наград — только если новое сильнее худшего на столько.
const SWAP_MARGIN = 1;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function signed(value) {
  const v = round1(value);
  return `${v >= 0 ? "+" : ""}${decimal(v)}`;
}

function sliceMedianLift(slice, character) {
  // Медиана lift по срезу: считаем по всем зельям базы (их ~65, кэш не нужен).
  const values = getAllPotions()
    .map((p) => getPotionStats(p.id, character))
    .filter((s) => s && s.slice === slice && Number.isFinite(s.lift))
    .map((s) => s.lift)
    .sort((a, b) => a - b);
  return values.length ? values[Math.floor(values.length / 2)] : 0;
}

const medianLiftCache = new Map();
function medianLift(slice, character) {
  const key = `${slice}|${character}`;
  if (!medianLiftCache.has(key)) medianLiftCache.set(key, sliceMedianLift(slice, character));
  return medianLiftCache.get(key);
}

function tierFromStrength(strength) {
  if (strength >= 7.5) return "S";
  if (strength >= 6.3) return "A";
  if (strength >= 4.8) return "B";
  if (strength >= 3.5) return "C";
  return "D";
}

// potionStrength(potion, state) → { id, name, strength, tier, reason, stats }.
function potionStrength(potion = {}, state = {}) {
  const id = potion.id || null;
  const name = potion.name || (id ? titleFromGameId(id) : tr("potions.potion"));
  const character = normalizeCharacter(state.characterId || state.character);
  const stats = id ? getPotionStats(id, character) : null;
  if (!stats) {
    return { id, name, strength: DEFAULT_STRENGTH, tier: "B", reason: tr("potions.noCodexStats"), stats: null };
  }
  const n = stats.liftN || stats.picks || 0;
  const lift = Number.isFinite(stats.lift) ? stats.lift * n / (n + LIFT_PRIOR_SEATS) : 0;
  const center = medianLift(stats.slice, character);
  const score = Number.isFinite(stats.score) && Number.isFinite(stats.medianScore) ? stats.score - stats.medianScore : 0;
  const strength = Math.max(STRENGTH_MIN, Math.min(STRENGTH_MAX, DEFAULT_STRENGTH + LIFT_WEIGHT * (lift - center) + SCORE_WEIGHT * score));
  const who = String(stats.slice).startsWith("a10") ? tr("potions.strongPlayers") : tr("potions.players");
  const reason = Number.isFinite(stats.winRate)
    ? tr("potions.winRateWithItPp", { who, winRate: Math.round(stats.winRate), signed: signed(stats.lift ?? 0) })
    : tr("potions.codexScore", { score: stats.score });
  return { id, name, strength: round1(strength), tier: tierFromStrength(strength), reason, stats };
}

function slotInfo(state = {}) {
  const slots = Number(state.potionSlots);
  const held = asArray(state.potionIds).length || asArray(state.potions).length;
  return {
    slots: Number.isFinite(slots) ? slots : null,
    held,
    free: Number.isFinite(slots) ? Math.max(0, slots - held) : 0
  };
}

function heldPotions(state = {}) {
  const ids = asArray(state.potionIds);
  const names = asArray(state.potions);
  const list = ids.length ? ids.map((id, i) => ({ id, name: names[i] || titleFromGameId(id) })) : names.map((name) => ({ id: null, name }));
  return list.map((p) => potionStrength(p, state));
}

// --- Экран наград (screenType: rewards) ---

function rewardPotions(items) {
  const out = [];
  for (const item of asArray(items)) {
    if (item.skipped) continue;
    if (item.potion) out.push(item.potion);
    for (const sub of asArray(item.linked)) if (sub.potion) out.push(sub.potion);
  }
  return out;
}

// adviseRewards(rewards, state) → совет или null, если на экране нет зелий.
function adviseRewards(rewards = {}, state = {}) {
  const items = asArray(rewards.items);
  const potions = rewardPotions(items).map((p) => potionStrength(p, state)).sort((a, b) => b.strength - a.strength);
  if (!potions.length) return null;
  const { slots, held, free } = slotInfo(state);
  const others = [];
  if (items.some((i) => !i.skipped && /Gold/.test(i.type || ""))) others.push(tr("potions.theGold"));
  if (items.some((i) => !i.skipped && /Relic/.test(i.type || ""))) others.push(tr("potions.theRelic"));
  const cardNote = items.some((i) => !i.skipped && /CardReward/.test(i.type || "")) ? tr("potions.openTheCardRewardAdvice") : "";
  const otherNote = others.length ? tr("potions.take", { others: others.join(tr("potions.and")) }) : "";
  const slotLine = slots !== null ? tr("potions.potionSlots", { held, slots }) : "";

  let recommendation;
  let reason;
  const take = [];
  if (free > 0) {
    take.push(...potions.slice(0, free));
    recommendation = tr("potions.take2", { take: take.map((p) => p.name).join(", ") });
    reason = `${take[0].name}: ${take[0].reason}.`;
  } else {
    const mine = heldPotions(state).sort((a, b) => a.strength - b.strength);
    const worst = mine[0] || null;
    const bestNew = potions[0];
    if (worst && bestNew.strength >= worst.strength + SWAP_MARGIN) {
      take.push(bestNew);
      recommendation = tr("potions.swapFor", { worst: worst.name, bestNew: bestNew.name });
      reason = `${bestNew.name}: ${bestNew.reason}; ${worst.name}: ${worst.reason}.`;
    } else {
      recommendation = tr("potions.skipSlotsAreFull", { bestNew: bestNew.name });
      reason = worst
        ? tr("potions.isNoBetterThanYour", { bestNew: bestNew.name, worst: worst.name, reason: worst.reason })
        : `${bestNew.name}: ${bestNew.reason}.`;
    }
  }
  const ranked = potions.map((p) => ({
    kind: "potion",
    id: p.id,
    name: p.name,
    tier: p.tier,
    score: p.strength,
    take: take.includes(p),
    reasons: [p.reason]
  }));
  return {
    recommendation,
    detail: [slotLine, reason, otherNote, cardNote].filter(Boolean).join(" "),
    pick: null,
    ranked,
    potions: take.map((p) => ({ id: p.id, name: p.name })),
    confidence: 72
  };
}

// --- Бой: когда какое зелье уместно ---

// Тип зелья по описанию из базы игры. Порядок важен: лечение раньше блока и т. п.
// По порядку: первый подошедший признак текста (text-signals.js).
const KINDS = ["revive", "heal", "maxhp", "block", "damage", "debuff", "buff", "tempo"];

const NOTES = {
  get revive() { return tr("potions.keepItTriggersOnIts"); },
  get maxhp() { return tr("potions.drinkRightAwayMaxHp"); },
  get heal() { return tr("potions.keepItDrinkAtLow"); },
  get block() { return tr("potions.keepForAHeavyHit"); },
  get damage() { return tr("potions.keepForAnEliteOr"); },
  get debuff() { return tr("potions.keepForAnEliteOr"); },
  get buff() { return tr("potions.atTheStartOfAn"); },
  get tempo() { return tr("potions.onATurnWithYour"); },
  get refill() { return tr("potions.drinkWhenOtherSlotsAre"); },
  get other() { return tr("potions.keepForAnEliteOr"); }
};

// Описания части зелий в базе v0.111.1 без английского текста или с плейсхолдерами —
// их тип задан явно.
const KIND_OVERRIDES = {
  "POTION.FAIRY_IN_A_BOTTLE": "revive",
  "POTION.FLEX_POTION": "buff",
  "POTION.BEETLE_JUICE": "block",
  "POTION.GHOST_IN_A_JAR": "block",
  "POTION.HEART_OF_IRON": "block",
  "POTION.LUCKY_TONIC": "block",
  "POTION.REGEN_POTION": "heal",
  "POTION.POTION_OF_CAPACITY": "buff",
  "POTION.ESSENCE_OF_DARKNESS": "buff",
  "POTION.KINGS_COURAGE": "buff",
  "POTION.MAZALETHS_GIFT": "buff",
  "POTION.SOLDIERS_STEW": "buff",
  "POTION.BONE_BREW": "buff",
  "POTION.POWDERED_DEMISE": "damage",
  "POTION.POTION_OF_DOOM": "damage",
  "POTION.GIGANTIFICATION_POTION": "damage",
  "POTION.STAR_POTION": "tempo",
  "POTION.CUNNING_POTION": "tempo",
  "POTION.STABLE_SERUM": "tempo",
  "POTION.GAMBLERS_BREW": "tempo",
  "POTION.BOTTLED_POTENTIAL": "tempo",
  "POTION.ENTROPIC_BREW": "refill"
};

let kindCache = null;
function potionKind(id) {
  if (KIND_OVERRIDES[id]) return KIND_OVERRIDES[id];
  if (!kindCache) {
    kindCache = new Map();
    for (const p of getAllPotions()) {
      kindCache.set(p.id, KINDS.find((kind) => potionHasSignal(p, kind)) || "other");
    }
  }
  return kindCache.get(id) || "other";
}

function weakensAttack(id) {
  return potionHasSignal(getAllPotions().find((p) => p.id === id), "weakensAttack");
}

function varValue(potion, names) {
  for (const name of names) {
    const v = potion?.vars?.[name];
    const n = Number.isFinite(v?.value) ? v.value : v?.base;
    if (Number.isFinite(n)) return n;
  }
  return null;
}

// potionCombatNotes(combat, state) → [{ id, name, kind, note, useNow }]: по зелью игрока —
// короткая пометка, когда оно уместно в этом бою. useNow — уместно прямо сейчас.
function potionCombatNotes(combat, state = {}) {
  if (!combat) return [];
  const potions = asArray(combat.potions).length
    ? asArray(combat.potions)
    : asArray(state.potionIds).map((id) => ({ id, name: titleFromGameId(id), vars: {} }));
  if (!potions.length) return [];
  const hp = Number(combat.player?.hp);
  const maxHp = Number(combat.player?.maxHp);
  const block = Number(combat.player?.block) || 0;
  const enemies = asArray(combat.enemies);
  const incoming = enemies.reduce((sum, e) => sum + asArray(e.intents).reduce((s, it) => s + (Number(it.total) || 0), 0), 0);
  const unblocked = Math.max(0, incoming - block);
  const bigFight = /elite|boss/i.test(String(state.room || ""));
  const lethal = Number.isFinite(hp) && unblocked >= hp;
  const heavy = Number.isFinite(hp) && unblocked >= Math.max(6, hp * 0.3);
  const lowHp = Number.isFinite(hp) && Number.isFinite(maxHp) && maxHp > 0 && hp / maxHp < 0.3;
  const early = Number(combat.turn) <= 2;

  return potions.map((potion) => {
    const kind = potionKind(potion.id);
    let note = NOTES[kind];
    let useNow = false;
    if (kind === "block") {
      const amount = varValue(potion, ["Block"]);
      if (lethal) { note = tr("potions.drinkNowIncomingHp", { unblocked, hp }); useNow = true; }
      else if (heavy) { note = tr("potions.goodHereIncoming", { unblocked, extra: amount ? tr("potions.block", { amount }) : "" }); useNow = true; }
    } else if (kind === "heal") {
      if (lethal || lowHp) { note = tr("potions.drinkHp", { hp, extra: Number.isFinite(maxHp) ? `/${maxHp}` : "" }); useNow = true; }
    } else if (kind === "debuff") {
      // Входящий урон снижают Слабость и потеря Силы; Уязвимость только усиливает твои удары.
      if (weakensAttack(potion.id)) {
        if (lethal || (heavy && bigFight)) { note = tr("potions.goodHereIncomingWeakenThe", { unblocked }); useNow = true; }
        else if (bigFight) note = tr("potions.goodHereEliteBoss");
      } else note = tr("potions.beforeYourAttacksTheEnemy");
    } else if (kind === "damage") {
      const dmg = varValue(potion, ["Damage", "PoisonPower", "Poison"]);
      const killable = dmg ? enemies.filter((e) => e.hittable !== false && Number.isFinite(e.hp) && e.hp + (e.block || 0) <= dmg) : [];
      if (killable.length) { note = tr("potions.finishesDamage", { killable: killable[0].name, dmg }); useNow = true; }
      else if (bigFight) note = tr("potions.goodHereEliteBoss");
    } else if (kind === "buff") {
      if (bigFight && early) { note = tr("potions.drinkNowStartOfAn"); useNow = true; }
      else if (bigFight) note = tr("potions.goodHereEliteBoss");
    } else if (kind === "tempo" || kind === "other") {
      if (bigFight) note = tr("potions.goodHereEliteBoss");
    }
    return { id: potion.id, name: potion.name || titleFromGameId(potion.id), kind, note, useNow };
  });
}

module.exports = { adviseRewards, heldPotions, potionCombatNotes, potionKind, potionStrength, slotInfo };
