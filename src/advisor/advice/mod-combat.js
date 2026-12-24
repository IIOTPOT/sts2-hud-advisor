// «Как ходить» в бою по снимку мода (схема sts-hud-bridge/0.3.x, блок combat).
//
// Объяснимая эвристика, не перебор ходов игры. Перебираем все наборы играбельных карт в пределах
// энергии (рука ≤ 10 карт → ≤ 1024 набора) и все стартовые цели, разыгрываем набор в разумном
// порядке (силы → дебаффы → атаки → блок) и выбираем по одной функции полезности:
//
//   польза = урон по выжившим × CHIP (× RAMP_BONUS по наращивающим)
//          + убийство: KILL_BASE + KILL_FUTURE × его урон сейчас (+ RAMP_KILL, если наращивает)
//          + Vulnerable/Weak/сила/силы-карты (небольшие фиксированные бонусы)
//          − потеря HP × цена HP
//   цена HP = 0,6 + 2,4 × (1 − HP/maxHP)²  (полное HP → 0,6; 10 % HP → ~2,5)
//             × 1,25 в элите/у босса × 1,15 в длинном бою (врагов много HP — каждый HP дороже).
//
// Выживание — первый приоритет: если без защиты ход смертелен, рассматриваются только наборы, после
// которых HP > 0 (с учётом зелий — только в этом случае), а заголовок прямо пишет «Опасно» или
// «Смертельно». Убийство лидера с прислужниками (POWER.MINION_POWER: «Minions abandon combat without
// their leader») снимает и прислужников. Числа урона/блока — из снимка мода (игра уже учла силы,
// слабость, уязвимость, реликвии). Эффекты без чисел (добор, экзост, особые свойства) не моделируем —
// отсюда осторожные формулировки.

const { findCardByName } = require("../card-db");
const { hasSignal, textNumber } = require("../text-signals");
const { monsterDangerSignal, findMonsterByName } = require("../monster-db");
const { hpCost } = require("./hp-cost");
const { fightPlanFor } = require("../fight-plans");
const { titleFromGameId } = require("../game-save");
const { classifyPower, powerNote, turnHooks } = require("../power-effects");
const { END_TURN, RANDOM_EXHAUST, PLAY_CAP, VULN_ATTACKERS_HALVED, ORB_CARDS, SHIV_CARDS, cardEffect, loadEffects } = require("../card-effects");
const { cardPowerGains, powerKey, deckProfile, perTurnUnits, TURN_ONLY, APPLY } = require("./power-model");
const { playerRelics, relicValue, relicN } = require("./relic-model");
const { classifyPotion, potionFx } = require("./potion-model");
const { forecast: scriptForecast, moveKind, moveText } = require("../enemy-script");
const { scriptPlanFor } = require("../encounter-scripts");
const { capitalize, each, tr } = require("../i18n");

// Реликвии, меняющие разбор карт руки (Chemical X: X +2). Ставится на время одного совета.
let PARSE_FX = { xBonus: 0 };

const MAX_HEADLINE = 70;
const MAX_DETAIL = 230;
const VULN_MULT = 1.5;
const WEAK_MULT = 0.75;
// Параметры функции выбора (см. шапку).
const CHIP = 0.7;
const CHIP_LONG = 0.55;
const RAMP_BONUS = 1.3;
const KILL_BASE = 3;
const KILL_FUTURE = 1.5;
const RAMP_KILL = 6;
// Доля оценки «урон за ход», которую наш следующий ход нанесёт наверняка (добор неизвестен).
const SURE_TURN = 0.75;
const POTION_COST = 4;
const DEATH = 1000;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function num(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function hasPower(creature, re) {
  return asArray(creature?.powers).some((p) => re.test(String(p.id || "")) && num(p.amount, 1) > 0);
}

function isMinion(enemy) {
  return hasPower(enemy, /MINION/i);
}

function varNumber(v) {
  if (!v) return null;
  if (Number.isFinite(v.value)) return v.value;
  if (Number.isFinite(v.base)) return v.base;
  return null;
}

// База карт проверяет даты своих файлов при каждом поиске; за один совет она не меняется — ищем имя один раз.
let DB_CARDS = null;
function dbCard(card) {
  if (DB_CARDS && DB_CARDS.has(card.name)) return DB_CARDS.get(card.name);
  let found = null;
  try {
    found = findCardByName(card.name) || null;
  } catch {
    // базы нет — карта без описания
  }
  if (DB_CARDS) DB_CARDS.set(card.name, found);
  return found;
}

// Карта руки → то, что нужно эвристике: стоимость, урон (по каждому врагу), удары, блок, дебаффы.
// Карты, сжигающие руку (код игры): SecondWind — все карты руки, кроме Attack, блок за каждую.
const EXHAUST_HAND = { "CARD.SECOND_WIND": "nonAttack", "CARD.FIEND_FIRE": "all" };
// Сброс всей руки (CardCmd.Discard / DiscardAndDraw по PileType.Hand): что карта делает потом.
const DISCARD_HAND = { "CARD.CALCULATED_GAMBLE": "draw", "CARD.STORM_OF_STEEL": "shivs", "CARD.SHADOW_STEP": "none" };
// Сжечь карту руки на выбор (CardSelectCmd.FromHand → CardCmd.Exhaust). True Grit — выбор только улучшенная,
// иначе случайная карта руки (Rng.CombatCardSelection).
// Грубая ценность карты руки для выбора «что сжечь»: урон + блок на энергию, талант — дорого.
function cardWorth(c) {
  if (c.isPower) return 100;
  const dmg = c.perHit ? Math.max(...c.perHit) * c.hits : 0;
  return dmg + c.block + 4 * (c.draw || 0) + 6 * (c.energyGain || 0) + 5 * ((c.powerGains || []).length + (c.vuln || 0) + (c.weak || 0));
}
const EXHAUST_CHOICE = new Set(["CARD.BURNING_PACT", "CARD.BRAND", "CARD.TRUE_GRIT", "CARD.SCAVENGE", "CARD.PURITY"]);
// Бесцветные: карты в руку (пересчёт совета) — сколько; Secret Technique/Weapon, Seeker Strike — из колоды добора.
const HAND_MADE = { "CARD.ANOINTED": 1, "CARD.DISCOVERY": 1, "CARD.JACKPOT": 3, "CARD.JACK_OF_ALL_TRADES": 1, "CARD.SPLASH": 1,
  "CARD.SECRET_TECHNIQUE": 1, "CARD.SECRET_WEAPON": 1, "CARD.SEEKER_STRIKE": 1, "CARD.ALCHEMIZE": 0,
  "CARD.ABUNDANCE": 1, "CARD.DISTRACTION": 1, "CARD.DUAL_WIELD": 1, "CARD.WISH": 1 };
// Defect: статусы, которые карта кладёт в сброс (Smokestack, Trash to Treasure, Rocket Punch).
const STATUS_MADE = { "CARD.TURBO": 1, "CARD.BOOST_AWAY": 1, "CARD.OVERCLOCK": 1, "CARD.GUNK_UP": 1, "CARD.FIGHT_THROUGH": 2 };

// Necrobinder: сколько Soul карта кладёт в колоду добора/сброс (var или X) и запасное число.
const SOULS_TO_DRAW = {
  "CARD.GRAVE_WARDEN": "Cards", "CARD.CAPTURE_SPIRIT": "Cards", "CARD.REAVE": "Cards", "CARD.GLIMPSE_BEYOND": "Cards",
  "CARD.SEVERANCE": 2, "CARD.DIRGE": "X"
};
const SOULS_TO_DRAW_DEFAULT = { "CARD.GRAVE_WARDEN": 1, "CARD.CAPTURE_SPIRIT": 3, "CARD.REAVE": 1, "CARD.GLIMPSE_BEYOND": 3 };
// Energy у этих карт — не энергия сейчас (Banshee's Cry/Melancholy/Right Hand Hand — скидки и условия).
const NO_ENERGY_NOW = new Set(["CARD.BANSHEES_CRY", "CARD.MELANCHOLY", "CARD.RIGHT_HAND_HAND", "CARD.FRIENDSHIP", "CARD.DANSE_MACABRE", "CARD.DEMESNE",
  "CARD.TRANSFIGURE"]);

// Mad Science (событие Tinker Time): тип выбран в событии (Attack/Skill/Power — поле type), а бонус — rider (мод
// ≥ 0.3.12). Оставляем только vars, которые эта сборка карты реально применяет (MadScience.OnPlay).
function madScienceCard(card) {
  if (String(card.id) !== "CARD.MAD_SCIENCE") return card;
  const v = card.vars || {};
  const rider = String(card.rider || "None");
  const out = {};
  if (card.type === "Attack") {
    out.Damage = v.Damage;
    if (rider === "Violence") out.Repeat = { base: num(varNumber(v.ViolenceHits), 3) };
  } else if (card.type === "Skill") out.Block = v.Block;
  else if (rider === "Expertise") {
    out.StrengthPower = v.ExpertiseStrength;
    out.DexterityPower = v.ExpertiseDexterity;
  } else if (rider === "Curious") out.CuriousReduction = v.CuriousReduction;
  if (rider === "Sapping") {
    out.WeakPower = v.SappingWeak;
    out.VulnerablePower = v.SappingVulnerable;
  } else if (rider === "Choking") out.StranglePower = v.ChokingDamage;
  else if (rider === "Energized") out.Energy = v.EnergizedEnergy;
  else if (rider === "Wisdom") out.Cards = v.WisdomCards;
  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return { ...card, vars: out, madRider: rider };
}

// Карты, которые дают новые карты в руку (случайные или на выбор), кроме добора и makesCards.
const NEW_CARD_IDS = new Set(["CARD.DISCOVERY", "CARD.DISTRACTION", "CARD.JACK_OF_ALL_TRADES", "CARD.JACKPOT", "CARD.SPLASH", "CARD.ABUNDANCE"]);

// Сколько новых карт приносит карта: после них план всё равно пересчитается.
function newCardsOf(c) {
  if (c.potion) return 0;
  return num(c.draw) + num(c.makesCards) + (NEW_CARD_IDS.has(String(c.id || "")) ? 1 : 0);
}

// Зачарования с эффектом при розыгрыше (EnchantmentModel.OnPlay): Swift — добор N и Sown — N энергии, оба один
// раз за бой (потом Status = Disabled); Adroit — блок N; Corrupted — 2 урона себе; Inky — 1 Слабости.
// Мод ≥ 0.3.16 отдаёт число и статус. Старый мод: Swift бывает с 2 (событие и Wing Charm); уже сыграна ли карта
// в этом бою, он не говорит, поэтому добор верим только Силам — их играют один раз.
function enchantOnPlay(card) {
  const out = { draw: 0, energy: 0, block: 0, selfHpLoss: 0, weak: 0 };
  const key = String(card.enchantment || "").replace(/^ENCHANTMENT\./, "");
  if (!key) return out;
  const known = Number.isFinite(card.enchantmentAmount);
  const active = card.enchantmentActive !== false;
  if (key === "SWIFT" && active) out.draw = known ? card.enchantmentAmount : card.type === "Power" ? 2 : 0;
  else if (key === "SOWN" && active && known) out.energy = card.enchantmentAmount;
  else if (key === "ADROIT" && known) out.block = card.enchantmentAmount;
  else if (key === "CORRUPTED") out.selfHpLoss = 2;
  else if (key === "INKY") out.weak = 1;
  return out;
}

// Unleash и Protector бьют от Osty: база + HP (макс. HP) Osty. Моды до 0.3.16 считали их от игрока — с его
// Силой, Vigor и Слабостью, которых у Osty нет: убираем.
const OSTY_SCALED = { "CARD.UNLEASH": "hp", "CARD.PROTECTOR": "max" };
let OWNER_FX = { strength: 0, vigor: 0, weak: false };
function ostyScaledDamage(v, enemy) {
  const vm = hasPower(enemy, /VULNERABLE/i) ? VULN_MULT : 1;
  const raw = v / vm / (OWNER_FX.weak ? WEAK_MULT : 1) - OWNER_FX.strength - OWNER_FX.vigor;
  return Math.max(0, Math.floor(raw * vm + 1e-6));
}

function parseHandCard(card0, index, energy, enemies, stars = Infinity) {
  const card = madScienceCard(card0);
  const ench = enchantOnPlay(card);
  const vars = card.vars || {};
  const db = dbCard(card);
  const tags = new Set([...(db?.tags || []), ...(db?.mechanicTags || [])].map(String));
  const id = String(card.id || db?.id || "");
  // Статус/проклятие с эффектом в конце хода: его Damage — урон по тебе, а не атака.
  const endRule = END_TURN[id] || null;
  const endTurn = endRule
    ? { ...endRule, amount: endRule.var ? num(varNumber(vars[endRule.var]), endRule.fallback) : 0 }
    : null;
  // Атаки Osty (OstyDamageVar: Snap, Flatten, High Five…) — урон Osty (мод ≥ 0.3.11 отдаёт его по врагам);
  // Cacophony держит Damage для силы (66 за 33 добранные), а не удар сейчас.
  const damageVar = endRule || id === "CARD.CACOPHONY" ? null : (vars.Damage || vars.CalculatedDamage || vars.OstyDamage || null);
  // Demonic Shield: блок = текущий блок — считает simulate (превью мода — блок на момент снимка).
  // Sacrifice: блок = 3 × макс. HP Osty на момент розыгрыша — тоже считает simulate.
  const blockVar = id === "CARD.DEMONIC_SHIELD" || id === "CARD.SACRIFICE" ? null : (vars.Block || vars.CalculatedBlock || null);

  let hits = Number.isFinite(vars.Repeat?.base) ? vars.Repeat.base : 1;
  // «twice» — только про урон (Debilitate: «twice as effective», Shatter: «Evoke … twice» — не удары).
  if (!vars.Repeat && hasSignal(db, "damageTwice")) hits = 2;
  // Flak Cannon: ударов — статусов в бою (CalculatedHits мода).
  if (id === "CARD.FLAK_CANNON") hits = num(varNumber(vars.CalculatedHits));
  // Rattle: ударов — 1 + атак Osty в этом ходу (на момент снимка; атаки плана добавит simulate).
  if (id === "CARD.RATTLE") hits = num(varNumber(vars.CalculatedHits), 1);
  if (!vars.Repeat) hits = textNumber(db, "times") || hits;
  // X-стоимость (Whirlwind, Skewer): ударов — сколько энергии потрачено (ResolveEnergyXValue).
  if (card.costsX && card.type === "Attack" && !vars.Repeat) hits = Math.max(0, energy + PARSE_FX.xBonus);
  // Heavenly Drill: X ≥ var Energy (4) — ударов вдвое.
  if (card.costsX && String(card.id) === "CARD.HEAVENLY_DRILL" && hits >= num(varNumber(vars.Energy), 4)) hits *= 2;

  const genericPower = Number.isFinite(vars.Power?.base) ? vars.Power.base : 0;
  const vuln = Number.isFinite(vars.VulnerablePower?.base)
    ? vars.VulnerablePower.base
    : (tags.has("vulnerable") || hasSignal(db, "vulnerable")) ? genericPower : 0;
  const weak = ench.weak + (Number.isFinite(vars.WeakPower?.base)
    ? vars.WeakPower.base
    : (tags.has("weak") || hasSignal(db, "weakWord")) ? genericPower : 0);
  // Сила сейчас — только PowerCmd.Apply<StrengthPower> (токен Power:Strength). Rupture/Demon Form/Setup Strike
  // держат var StrengthPower для своей силы — это не Сила сейчас.
  const strengthKnown = cardEffect(String(card.id || db?.id || "")).known;
  const strength = card.type !== "Attack" && Number.isFinite(vars.StrengthPower?.base)
    && (!strengthKnown || cardEffect(String(card.id || db?.id || "")).tokens.includes("Power:Strength"))
    ? (id === "CARD.FRIENDSHIP" ? -vars.StrengthPower.base : vars.StrengthPower.base)
    : id === "CARD.COORDINATE" || id === "CARD.FEEDING_FRENZY" ? num(varNumber(vars.StrengthPower)) : 0;

  const perHit = damageVar
    ? enemies.map((_, i) => {
        const vs = asArray(damageVar.vs)[i];
        const v = Number.isFinite(vs) ? vs : num(varNumber(damageVar));
        return OSTY_SCALED[id] && damageVar.osty !== true ? ostyScaledDamage(v, enemies[i]) : v;
      })
    : null;

  // Ресурсы: энергия сейчас (Luminesce, Bloodletting), добор (Pommel Strike, Shrug It Off), своя потеря HP.
  const nextTurn = hasSignal(db, "nextTurn");
  const energyVar = varNumber(vars.Energy);
  // Энергия при розыгрыше — только из безусловного «Gain {Energy}». Условные («When this card is
  // Exhausted» — Drum of Battle, «If this kills» — Sunder, «Every N you spend», «Another player») — не в этот
  // розыгрыш: иначе план тратил несуществующую энергию (живой случай: Drum + 5 карт на 4 энергии).
  const energyGain = ench.energy + (energyVar > 0 && (card.type !== "Power" || id === "CARD.NEUROSURGE") && !nextTurn
    && (!db || hasSignal(db, "energyOnPlay") || id === "CARD.NEUROSURGE" || card.madRider === "Energized") && !NO_ENERGY_NOW.has(id) ? energyVar : 0);
  const cardsVar = varNumber(vars.Cards);
  const tokens = cardEffect(id).tokens;
  const has = (t) => tokens.includes(t);
  // Добор сейчас — только если карта добирает в этот ход (CardPileCmd.Draw); «Next turn, draw» (Guiding
  // Star, Predator) — ресурс следующего хода (DrawCardsNextTurnPower).
  const drawNextOnly = has("Power:DrawCardsNextTurn") && !has("CardPileCmd.Draw");
  // Добор — по коду игры (CardPileCmd.Draw), если карта известна: var Cards бывает и числом Shiv (Blade Dance).
  const knownEffect = cardEffect(id).known;
  const draw = ench.draw + (cardsVar > 0 && !drawNextOnly && (knownEffect ? has("CardPileCmd.Draw") : (!db || tags.has("draw") || hasSignal(db, "drawWord"))) ? cardsVar : 0);
  // Следующий ход (EnergyNextTurn/StarNextTurn/DrawCardsNextTurn/BlockNextTurn): числа из var карты.
  const next = {
    energy: has("Power:EnergyNextTurn") ? num(varNumber(vars.Energy)) : 0,
    stars: has("Power:StarNextTurn") ? num(varNumber(vars.StarNextTurnPower) || (has("PlayerCmd.GainStars") ? 0 : varNumber(vars.Stars))) : 0,
    draw: has("Power:DrawCardsNextTurn") ? num(cardsVar || (id === "CARD.PREDATOR" ? 2 : 0)) : 0,
    block: has("Power:BlockNextTurn") ? num(varNumber(vars.BlockNextTurn)) : 0
  };
  // Звёзды: получить сейчас (GainStars) и цена в звёздах (мод отдаёт starCost).
  const starGain = has("PlayerCmd.GainStars") ? num(varNumber(vars.Stars)) : 0;
  const starCost = Number.isFinite(card.starCost) && card.starCost > 0 ? card.starCost : 0;
  // Forge: +урон всем Sovereign Blade (ForgeCmd.Forge).
  // Beat into Shape: закалка = база + N за каждый удар по цели раньше в этом ходу (свой не считается).
  const beat = id === "CARD.BEAT_INTO_SHAPE" ? {
    base: num(varNumber(vars.CalculationBase), 5), extra: num(varNumber(vars.CalculationExtra), 5),
    vs: enemies.map((_, i) => asArray(vars.CalculatedForge?.vs)[i])
  } : null;
  const forge = beat ? beat.base : has("ForgeCmd.Forge") ? num(varNumber(vars.Forge)) : 0;
  // Necrobinder: Doom на цель/всех (DoomVar), призыв Osty (SummonVar); SummonNextTurn — призыв в начале хода.
  const doom = has("Power:Doom") && id !== "CARD.NO_ESCAPE" ? num(varNumber(vars.DoomPower) || varNumber(vars.Doom)) : 0;
  // Dirge: X раз призыв (X = вся энергия).
  const xTimes = card.costsX ? Math.max(0, energy + PARSE_FX.xBonus) : 1;
  const summon = has("OstyCmd.Summon") ? num(varNumber(vars.Summon)) * (id === "CARD.DIRGE" ? xTimes : 1) : 0;
  next.summon = has("Power:SummonNextTurn") ? num(varNumber(vars.Summon)) : 0;
  // Silent: яд на цель (PoisonPower), Ловкость себе (силой/картой), −Сила врагам на ход (Piercing Wail),
  // сброс из руки (FromHandForDiscard; Prepared — по Cards), Shiv в руку (Shiv: 4 урона, 0 энергии).
  const poison = has("Power:Poison") ? num(varNumber(vars.PoisonPower) || varNumber(vars.Poison)) : 0;
  const dexterity = has("Power:Dexterity") ? num(varNumber(vars.DexterityPower) || varNumber(vars.Dexterity)) : 0;
  const wail = has("Power:PiercingWail") ? num(varNumber(vars.StrengthLoss)) : 0;
  const discard = has("CardSelectCmd.FromHandForDiscard") ? (id === "CARD.PREPARED" ? num(cardsVar, 1) : 1) : 0;
  const shivs = SHIV_CARDS[id] ? num(varNumber(vars[SHIV_CARDS[id]]), 1) : 0;
  const sly = asArray(card.keywords).includes("Sly");
  // Силы, которые карта даёт (power-model: модель на силу, по коду игры).
  // Mad Science: Improvement — только у сборки «Сила + Improvement».
  const powerGains = cardPowerGains(card, tokens)
    .filter((g) => g.key !== "IMPROVEMENT" || !card.madRider || (card.type === "Power" && card.madRider === "Improvement"));
  // Shiv в руке: урон считаем сами (Accuracy, Phantom Blades, Fan of Knives — как у созданных).
  const shivCard = id === "CARD.SHIV";
  const shivBase = shivCard ? num(varNumber({ base: vars.Damage?.base }), 4) : 0;
  // Blade of Ink: Shiv с чарами Inky (1 Слабость цели при розыгрыше).
  const shivWeak = id === "CARD.BLADE_OF_INK" ? 1 : 0;
  // Expose: снимает весь блок и Artifact цели, затем Уязвимость (var Power).
  const expose = id === "CARD.EXPOSE";
  // Echoing Slash: удар по всем повторяется, пока каждый повтор кого-то убивает (+1 повтор за убийство).
  const echo = id === "CARD.ECHOING_SLASH";
  // Яд случайным врагам N раз (Bouncing Flask: RepeatVar).
  const poisonRepeat = poison > 0 && /Random/i.test(card.target || "") ? Math.max(1, num(varNumber(vars.Repeat), 1)) : 1;
  // Dodge and Roll: блок сейчас и столько же в начале следующего хода (BlockNextTurnPower = полученный блок).
  if (id === "CARD.DODGE_AND_ROLL" && blockVar) next.block = num(varNumber(blockVar));
  const selfHpLoss = ench.selfHpLoss + (varNumber(vars.HpLoss) > 0 && id !== "CARD.HAUNT" && (!db || hasSignal(db, "losesHp") || has("CreatureCmd.Damage")) ? varNumber(vars.HpLoss) : 0);
  // Лечение (Not Yet: CreatureCmd.Heal, var Heal).
  const heal = has("CreatureCmd.Heal") ? num(varNumber(vars.Heal)) : 0;
  const upgraded = Boolean(card.upgraded);
  const exhaustChoice = EXHAUST_CHOICE.has(id) && (id !== "CARD.TRUE_GRIT" || upgraded);
  const retaliate = num(varNumber(vars.DamageBack));

  // Статус/проклятие без Unplayable и со стоимостью ≥ 0 играется (Toxic: 1 энергия, сжигается).
  const hardUnplayable = asArray(card.keywords).includes("Unplayable")
    || ((card.type === "Status" || card.type === "Curse") && !(Number.isFinite(card.cost) && card.cost >= 0));
  const cost = card.costsX ? energy : (Number.isFinite(card.cost) ? card.cost : 1);
  // canPlay=false при нехватке энергии — не приговор: энергию может дать карта раньше в плане.
  // Не хватает звёзд сейчас — карту можно сыграть после карт со звёздами (проверяет energyWalk).
  const starLocked = starCost > 0 && starCost > stars;
  // Clash: играется, только когда в руке одни атаки (IsPlayable) — проверяет simulate по руке на момент розыгрыша.
  const unplayable = hardUnplayable || (card.canPlay === false && cost <= energy && !starLocked && id !== "CARD.CLASH");
  const target = card.target || "";
  // Сферы: число каналов/вызовов из var (Repeat) или X (вся энергия).
  const orbRule = ORB_CARDS[id] || null;
  const orbCount = (v) => (v === "X" ? Math.max(0, energy + PARSE_FX.xBonus) : typeof v === "string" ? num(varNumber(vars[v]), 1) : num(v, 1));
  const orb = orbRule ? {
    channel: orbRule.channel ? Array.from({ length: orbRule.repeat ? orbCount(orbRule.repeat) : 1 }, () => orbRule.channel).flat() : [],
    evoke: orbRule.evoke ? orbCount(orbRule.evoke) : 0,
    slots: orbRule.slots ? orbCount(orbRule.slots) : 0
  } : null;
  const hasNumbers = Boolean(damageVar || blockVar || vuln || weak || strength || energyGain || draw || retaliate || endTurn
    || orb || starGain || forge || doom || summon || next.energy || next.stars || next.draw || next.block || next.summon
    || poison || dexterity || wail || shivs || powerGains.length || shivCard || expose || heal || exhaustChoice
    || DISCARD_HAND[id] || ["CARD.HAND_TRICK", "CARD.MALAISE", "CARD.KNIFE_TRAP", "CARD.ARMAMENTS", "CARD.HAVOC", "CARD.CASCADE",
      "CARD.INFERNAL_BLADE", "CARD.STOKE", "CARD.PRIMAL_FORCE", "CARD.DEMONIC_SHIELD", "CARD.TUTOR", "CARD.GRAVEBLAST",
      "CARD.DREDGE", "CARD.TRANSFIGURE", "CARD.NO_ESCAPE", "CARD.SACRIFICE", "CARD.GLIMPSE_BEYOND", "CARD.SEANCE",
      "CARD.CLEANSE", "CARD.HOLOGRAM", "CARD.WHITE_NOISE", "CARD.COMPACT", "CARD.CHILL", "CARD.DARKNESS", "CARD.SHATTER",
      "CARD.CHAOS", "CARD.VOLTAIC", "CARD.ALL_FOR_ONE", "CARD.REBOOT", "CARD.SYNCHRONIZE", "CARD.SCAVENGE", "CARD.DEFRAGMENT",
      "CARD.BIASED_COGNITION", "CARD.TESLA_COIL", "CARD.BULK_UP", "CARD.SPINNER", "CARD.ALCHEMIZE", "CARD.ANOINTED",
      "CARD.DISCOVERY", "CARD.JACK_OF_ALL_TRADES", "CARD.SPLASH", "CARD.SECRET_TECHNIQUE", "CARD.SECRET_WEAPON", "CARD.PROLONG",
      "CARD.PURITY", "CARD.ABUNDANCE", "CARD.APOTHEOSIS", "CARD.DISTRACTION", "CARD.DUAL_WIELD", "CARD.ENLIGHTENMENT", "CARD.WISH"].includes(id)
    || ["CARD.FRANTIC_ESCAPE", "CARD.BEGONE", "CARD.GUARDS", "CARD.CHARGE", "CARD.COLLISION_COURSE", "CARD.CRASH_LANDING",
      "CARD.MANIFEST_AUTHORITY", "CARD.LARGESSE", "CARD.QUASAR", "CARD.BUNDLE_OF_JOY", "CARD.SUMMON_FORTH", "CARD.PHOTON_CUT",
      "CARD.GLIMMER", "CARD.COSMIC_INDIFFERENCE"].includes(id));
  const effect = cardEffect(id);

  return {
    index,
    name: card.displayName || card.name,
    type: card.type,
    cost: Math.max(0, cost),
    // X-карта забирает всю энергию в момент розыгрыша: xAt(k) — она же при k энергии (числа X считаются заново).
    costsX: Boolean(card.costsX),
    xAt: card.costsX ? (k) => (k === energy ? null : parseHandCard(card0, index, k, enemies, stars)) : null,
    playable: !unplayable,
    harmful: hardUnplayable || card.type === "Status" || card.type === "Curse",
    endTurn,
    randomExhaust: RANDOM_EXHAUST[id] || (id === "CARD.TRUE_GRIT" && !upgraded ? { attacksOnly: false } : null),
    exhaustChoice,
    // Spur лечит Osty (CreatureCmd.Heal(Osty)), а не игрока.
    heal: id === "CARD.SPUR" ? 0 : heal,
    ostyHeal: id === "CARD.SPUR" ? num(varNumber(vars.Heal), 5) : 0,
    upgraded,
    // Stomp: −1 к цене за каждую Атаку, сыгранную в этом ходу (BeforeCardPlayed: ReduceCostBy).
    cheaperPerAttack: id === "CARD.STOMP",
    // Pinpoint: −1 к цене за каждый Навык хода (AfterCardPlayed: EnergyCost.AddThisTurn; прошлые — в цене мода).
    cheaperPerSkill: id === "CARD.PINPOINT",
    // Silent: сбросить всю руку (Calculated Gamble — добрать столько же, Storm of Steel — столько же Shiv,
    // Storm of Steel+ — улучшенные; Shadow Step — только сброс); Hand Trick — Sly на Навык руки до конца хода;
    // Malaise — X (+1 у улучшенной): −X Силы и X Слабости цели; Knife Trap — сыграть все Shiv из сожжённых
    // (CalculatedShivs мода — сколько их в сожжённых сейчас; улучшенная улучшает их); Grand Finale — только при
    // пустой колоде добора (canPlay мода): первой, до любого добора.
    discardHand: DISCARD_HAND[id] || null,
    stormUp: id === "CARD.STORM_OF_STEEL" && upgraded,
    grantSly: id === "CARD.HAND_TRICK",
    malaise: id === "CARD.MALAISE" ? Math.max(0, energy + PARSE_FX.xBonus) + (upgraded ? 1 : 0) : 0,
    knifeTrap: id === "CARD.KNIFE_TRAP" ? { count: num(varNumber(vars.CalculatedShivs)), up: upgraded } : null,
    grandFinale: id === "CARD.GRAND_FINALE",
    // Ironclad, по коду игры. Armaments: улучшить карту руки (выбор; Armaments+ — все), числа улучшения — из
    // мода 0.3.10 (hand[].upgrade); Havoc/Cascade — сыграть верхние карты колоды добора (порядок скрыт —
    // ожидание по составу); Infernal Blade — случайная Атака пула даром (ожидание по пулу); Stoke — сжечь руку,
    // столько же случайных карт (в руку — ценность); Primal Force — Атаки руки → Giant Rock; Midnight — −1 цена
    // за каждую сожжённую карту боя; Howl from Beyond — в конце хода сыграется из сожжённых; Feed — убийство:
    // +макс. HP; Demonic Shield — блок = твой текущий блок.
    upgradeHand: id === "CARD.ARMAMENTS" ? (upgraded ? "all" : "one") : id === "CARD.APOTHEOSIS" ? "all" : null,
    autoTop: id === "CARD.HAVOC" ? 1 : id === "CARD.CASCADE" ? Math.max(0, energy + PARSE_FX.xBonus) + (upgraded ? 1 : 0) : 0,
    randomAttack: id === "CARD.INFERNAL_BLADE",
    stoke: id === "CARD.STOKE",
    primalForce: id === "CARD.PRIMAL_FORCE",
    cheaperPerExhaust: id === "CARD.MIDNIGHT",
    howl: id === "CARD.HOWL_FROM_BEYOND",
    feedMaxHp: id === "CARD.FEED" ? num(varNumber(vars.MaxHp), 3) : 0,
    demonicShield: id === "CARD.DEMONIC_SHIELD",
    // Regent, по коду игры: Void Form — заканчивает ход (последней); Knockout Blow — убийство: звёзды;
    // Heirloom Hammer — копия карты руки в руку (выбор; в план не входит — пересчёт); Tutor — карта из колоды
    // добора на выбор в руку; Make It So — каждый 3-й Навык хода возвращает её из колоды/сброса в руку (0 энергии).
    endsTurn: id === "CARD.VOID_FORM",
    killStars: id === "CARD.KNOCKOUT_BLOW" ? num(varNumber(vars.Stars), 5) : 0,
    copyToHand: id === "CARD.HEIRLOOM_HAMMER" ? num(varNumber(vars.Repeat), 1) : id === "CARD.TUTOR" ? 1 : 0,
    makeItSo: id === "CARD.MAKE_IT_SO",
    makeItSoEvery: id === "CARD.MAKE_IT_SO" ? num(cardsVar, 3) : 0,
    // Headbutt: карта из сброса наверх колоды добора (выбор); Anger: копия в сброс.
    headbutt: id === "CARD.HEADBUTT" || id === "CARD.COSMIC_INDIFFERENCE" || id === "CARD.SHINING_STRIKE",
    // Regent: Begone — карта руки → Minion Strike (0, 6 урона, добор 1; Begone+ — Minion Strike+ +3);
    // Charge — 2 карты колоды добора → Minion Dive Bomb (будущее); Collision Course — Debris (статус) в руку;
    // Photon Cut/Glimmer — после добора карта из руки наверх колоды (выбор).
    begone: id === "CARD.BEGONE" ? { damage: upgraded ? 9 : 6, draw: 1 } : null,
    transformsDraw: id === "CARD.CHARGE" ? num(cardsVar, 2) : 0,
    makesDebris: id === "CARD.COLLISION_COURSE" ? 1 : 0,
    // Crash Landing: Debris до лимита руки. Случайные бесцветные карты в руку (Manifest Authority, Largesse,
    // Quasar — выбор из 3, Bundle of Joy — Cards): ценность — как добор неизвестной карты.
    fillDebris: id === "CARD.CRASH_LANDING",
    makesCards: ["CARD.MANIFEST_AUTHORITY", "CARD.LARGESSE", "CARD.QUASAR", "CARD.WHITE_NOISE"].includes(id) ? 1 : id === "CARD.BUNDLE_OF_JOY" ? num(cardsVar, 3) : 0,
    // Particle Wall: после розыгрыша — снова в руку (GetResultLocationForCardPlay → Hand).
    returnsToHand: id === "CARD.PARTICLE_WALL",
    // Guards: любые карты руки → Minion Sacrifice (0, блок 7, Guards+ — +3), сразу в ход.
    guards: id === "CARD.GUARDS" ? { block: upgraded ? 10 : 7 } : null,
    // Summon Forth: Sovereign Blade из колоды/сброса в руку (+Forge — по токену).
    summonsBlade: id === "CARD.SUMMON_FORTH",
    // Атака Osty (OstyDamageVar: Snap, Flatten, High Five) — для Bone Flute.
    ostyAttack: Boolean(vars.OstyDamage) || Boolean(OSTY_SCALED[id]),
    ostyScale: OSTY_SCALED[id] || null,
    rattle: id === "CARD.RATTLE",
    // Swift сработает только при первом розыгрыше: повтор карты его не добирает.
    enchDraw: ench.draw,
    putBack: id === "CARD.PHOTON_CUT" || id === "CARD.GLIMMER" ? num(varNumber(vars.PutBack), 1) : 0,
    cloneToDiscard: id === "CARD.ANGER",
    halvesVulnAttackers: VULN_ATTACKERS_HALVED.has(id),
    playCap: PLAY_CAP[id] ? num(varNumber(vars[PLAY_CAP[id].var]), PLAY_CAP[id].fallback) : null,
    turnRisk: effect.known && effect.turnRisk,
    retain: asArray(card.keywords).includes("Retain"),
    // Лишние розыгрыши карты (GetEnchantedReplayCount: Transfigure, Hidden Gem, Glam, Spiral) — мод ≥ 0.3.15.
    replays: Math.max(0, num(card.replays)),
    localCost: Number.isFinite(card.localCost) ? card.localCost : null,
    exhausts: asArray(card.keywords).includes("Exhaust"),
    // Frantic Escape (бой с The Insatiable): +1 к счётчику Sandpit.
    sandEscape: id === "CARD.FRANTIC_ESCAPE" ? 1 : 0,
    aoe: /AllEnemies/i.test(target),
    random: /Random/i.test(target),
    perHit,
    hits: Math.max(1, hits),
    // Second Wind: блок — за каждую сожжённую карту, считается в simulate по тому, что останется в руке.
    // Block у силы (Pillar of Creation) — величина силы, а не блок сейчас.
    block: blockVar && !EXHAUST_HAND[id] && !powerGains.some((g) => (APPLY[g.key]?.vars || []).includes("Block")) ? num(varNumber(blockVar)) + ench.block : ench.block,
    exhaustHand: EXHAUST_HAND[id] || null,
    exhaustBlock: EXHAUST_HAND[id] && blockVar ? num(varNumber(blockVar)) : 0,
    // Энергия при сжигании (Drum of Battle: AfterCardExhausted).
    exhaustEnergy: id === "CARD.DRUM_OF_BATTLE" ? energyVar : 0,
    // Hex: карты Hexed — Ethereal (TryModifyKeywordsInCombat; мод может отдать ключевые слова без него).
    ethereal: asArray(card.keywords).includes("Ethereal") || /HEXED/i.test(String(card.affliction || "")),
    basic: /^CARD\.(STRIKE|DEFEND)_/.test(String(id)),
    vuln,
    weak,
    strength,
    isPower: card.type === "Power",
    potion: false,
    hasNumbers,
    energyGain,
    draw,
    selfHpLoss,
    retaliate,
    orb,
    next,
    starGain,
    starCost,
    forge,
    beat,
    doom,
    summon,
    poison,
    dexterity,
    wail,
    discard,
    shivs,
    sly,
    powerGains,
    shivCard,
    shivBase,
    shivWeak,
    expose,
    echo,
    poisonRepeat,
    sovereignBlade: id === "CARD.SOVEREIGN_BLADE",
    // Necrobinder, по коду игры. Soul (0, добрать 2, сжечь) в колоду добора/сброс — будущие карты; в руку
    // (Severance) — сразу сыграть; из сброса в руку (Graveblast, Dredge — выбор) — пересчёт после.
    soulsToDraw: SOULS_TO_DRAW[id] === "X" ? xTimes : typeof SOULS_TO_DRAW[id] === "number" ? SOULS_TO_DRAW[id] : SOULS_TO_DRAW[id] ? num(varNumber(vars[SOULS_TO_DRAW[id]]), SOULS_TO_DRAW_DEFAULT[id]) : 0,
    soulToHand: id === "CARD.SEVERANCE" ? 1 : 0,
    isSoul: id === "CARD.SOUL",
    fromDiscard: id === "CARD.NEOWS_FURY" ? num(cardsVar, 2) : id === "CARD.GRAVEBLAST" || id === "CARD.HOLOGRAM" ? 1 : id === "CARD.DREDGE" ? num(cardsVar, 3) : 0,
    unblockableHit: id === "CARD.CAPTURE_SPIRIT",
    // Bone Shards и Sacrifice убивают Osty (Sacrifice: блок = 3 × макс. HP Osty); High Five без Osty не играется.
    killsOsty: id === "CARD.BONE_SHARDS" || id === "CARD.SACRIFICE",
    sacrifice: id === "CARD.SACRIFICE",
    sacPreview: id === "CARD.SACRIFICE" ? num(varNumber(vars.CalculatedBlock)) : 0,
    needsOsty: id === "CARD.HIGH_FIVE",
    // Flatten: 0 после атаки Osty в этом ходу; Banshee's Cry: −2 за каждую сыгранную Ethereal; Melancholy: −1
    // за каждую смерть; Right Hand Hand: из сброса в руку после карты ценой ≥ 2 (сыграть снова даром).
    zeroAfterOsty: id === "CARD.FLATTEN",
    cheaperPerEthereal: id === "CARD.BANSHEES_CRY" ? num(energyVar, 2) : 0,
    cheaperPerDeath: id === "CARD.MELANCHOLY" ? num(energyVar, 1) : 0,
    rightHand: id === "CARD.RIGHT_HAND_HAND" ? num(energyVar, 2) : 0,
    // Transfigure: карта руки +1 к цене и сыграется дважды (выбор — следующая карта плана).
    transfigure: id === "CARD.TRANSFIGURE",
    // Misery: дебаффы цели — всем остальным врагам; No Escape: Doom = база + 5 за каждые 10 Doom цели;
    // Hang: урон Hang по цели ×N (N удваивается, минимум 2).
    misery: id === "CARD.MISERY",
    noEscape: id === "CARD.NO_ESCAPE" ? {
      base: num(varNumber(vars.CalculationBase), 10), extra: num(varNumber(vars.CalculationExtra), 5), threshold: num(varNumber(vars.DoomThreshold), 10)
    } : null,
    hang: id === "CARD.HANG",
    // Defect, по коду игры: Focus сейчас (FocusPower), статусы в сброс, Rocket Punch (−1 за созданный статус),
    // Chill (Frost на врага), Darkness (пассив тёмных ×1/×2), Tesla Coil (пассив Lightning по цели ×1/×2),
    // Shatter (вызвать все сферы дважды), Chaos (случайные сферы), Voltaic (Lightning за каждую за бой),
    // Compact (статусы руки → Fuel), All For One (карты за 0 из сброса), Bulk Up (−ячейка), Spinner+ (Glass),
    // Dismantle (второй удар — по Уязвимой цели), Reboot (рука в колоду, добрать N).
    focusGain: has("Power:Focus") ? num(varNumber(vars.FocusPower)) : 0,
    statusMade: STATUS_MADE[id] || 0,
    cheaperPerStatus: id === "CARD.ROCKET_PUNCH" ? 1 : 0,
    chill: id === "CARD.CHILL",
    darkness: id === "CARD.DARKNESS" ? (upgraded ? 2 : 1) : 0,
    teslaCoil: id === "CARD.TESLA_COIL" ? (upgraded ? 2 : 1) : 0,
    shatter: id === "CARD.SHATTER",
    chaos: id === "CARD.CHAOS" ? num(varNumber(vars.Repeat), 1) : 0,
    voltaic: id === "CARD.VOLTAIC" ? Math.max(0, num(varNumber(vars.CalculatedChannels))) : null,
    compact: id === "CARD.COMPACT",
    allForOne: id === "CARD.ALL_FOR_ONE",
    removeSlots: id === "CARD.BULK_UP" ? num(varNumber(vars.OrbSlots), 1) : 0,
    spinnerGlass: id === "CARD.SPINNER" && upgraded,
    dismantle: id === "CARD.DISMANTLE",
    reboot: id === "CARD.REBOOT" ? num(cardsVar, 4) : 0,
    synchronize: id === "CARD.SYNCHRONIZE",
    // Бесцветные: карты в руку, Omnislice (урон цели — остальным врагам), Coordinate (временная Сила), Dark
    // Shackles (−Сила цели до конца хода), Prolong (блок сейчас → блок в следующий ход).
    handMade: id === "CARD.JACK_OF_ALL_TRADES" || id === "CARD.JACKPOT" || id === "CARD.DUAL_WIELD" ? num(cardsVar, HAND_MADE[id])
      : card.madRider === "Chaos" ? 1 : HAND_MADE[id] || 0,
    omnislice: id === "CARD.OMNISLICE",
    tempStrength: id === "CARD.COORDINATE" || id === "CARD.FEEDING_FRENZY" ? num(varNumber(vars.StrengthPower)) : 0,
    darkShackles: id === "CARD.DARK_SHACKLES" ? num(varNumber(vars.StrengthLoss)) : 0,
    prolong: id === "CARD.PROLONG",
    isDefend: /^CARD\.DEFEND(_|$)/.test(id),
    // События: Enlightenment (цена карт руки → 1), Whistle (оглушение цели), Clash (только при руке из атак),
    // Toric Toughness (тот же блок ещё 2 хода), Mad Science (бонус Chaos — карта в руку).
    enlighten: id === "CARD.ENLIGHTENMENT",
    stun: id === "CARD.WHISTLE",
    clash: id === "CARD.CLASH",
    toric: id === "CARD.TORIC_TOUGHNESS" ? num(varNumber(vars.Turns), 2) : 0,
    // Проклятие карты от силы врага (мод ≥ 0.3.13): Bound (Chains of Binding), Galvanized, Hexed, …
    affliction: typeof card.affliction === "string" ? card.affliction : null,
    afflictionAmount: Number.isFinite(card.afflictionAmount) ? card.afflictionAmount : null,
    id: card.id || null
  };
}

// Зелье → «карта» стоимостью 0 по модели зелий (potion-model.js, код игры). Без модели или вне хода — null.
// Fairy in a Bottle — не шаг плана, а спасение от смерти (player.fairy).
function parsePotion(potion, index, enemies, ctx = {}) {
  const c = classifyPotion(potion.id);
  if (c.category === "none" || c.category === "unknown" || c.auto) return null;
  const fx = potionFx(potion, ctx);
  if (!fx) return null;
  const damage = num(fx.damage);
  const card = {
    index: 100 + index,
    id: potion.id || null,
    name: potion.name || titleFromGameId(potion.id),
    type: "Potion",
    cost: 0,
    playable: true,
    aoe: Boolean(fx.aoe),
    random: false,
    perHit: damage ? enemies.map(() => damage) : null,
    hits: 1,
    block: num(fx.block),
    vuln: num(fx.vuln),
    weak: num(fx.weak),
    strength: num(fx.strength),
    isPower: false,
    potion: true,
    potionCategory: c.category,
    hasNumbers: true,
    dexterity: num(fx.dexterity),
    energyGain: num(fx.energyGain),
    draw: 0,
    selfHpLoss: 0,
    retaliate: 0
  };
  for (const key of ["powerGains", "next", "orb", "upgradeHand"]) if (fx[key]) card[key] = fx[key];
  for (const key of ["poison", "doom", "wail", "starGain", "forge", "summon", "shivs", "makesCards", "autoTop", "heal",
    "focusGain", "selfDamage", "blockTimes", "potionDraw", "soulsToHand", "stew", "shrink", "demise", "ritual", "regen",
    "extraTurn", "maxHpGain"]) if (fx[key]) card[key] = num(fx[key]);
  for (const key of ["shivUpgraded", "exhaustJunk", "redrawJunk", "touch", "choice", "refresh", "darkAll"]) if (fx[key]) card[key] = fx[key];
  return card;
}

function intentDamage(enemy) {
  let total = 0;
  let perHit = 0;
  let hits = 0;
  for (const it of asArray(enemy.intents)) {
    if (it.type !== "Attack" && !Number.isFinite(it.total)) continue;
    const h = Math.max(1, num(it.hits, 1));
    const d = num(it.damage, Number.isFinite(it.total) ? it.total / h : 0);
    total += Number.isFinite(it.total) ? it.total : d * h;
    perHit = Math.max(perHit, d);
    hits += h;
  }
  return { total, perHit, hits };
}

function isRamping(enemy) {
  try {
    return monsterDangerSignal(enemy.name).priority === true;
  } catch {
    return false;
  }
}

// Порядок розыгрыша внутри набора: силы → дебаффы без урона → урон+дебафф (Bash) → атаки (сильные
// раньше) → блок. Зелья — по тому же правилу, что и их эффект.
// Энергия «чистой выгоды» — самой первой; добор — сразу за ней (больше информации до решений), но
// под смертельной угрозой — после блока: сначала гарантированное выживание, добор — на остаток.
function makePlayOrder(threatened, blockFirst = false) {
  // Thrash/Cinder сжигают случайную карту руки — нужные плану карты играем раньше них.
  const pre = (c) => {
    // Monologue: +1 Силы после каждой карты, сыгранной после него, — самым первым (энергию он не тратит).
    if (c.cost === 0 && (c.powerGains || []).some((g) => g.key === "MONOLOGUE")) return -1;
    // Grand Finale играется только при пустой колоде добора — до любого добора (он перетасует сброс).
    if (c.grandFinale) return -0.5;
    // Hand Trick — до карт, которые сбрасывают (Sly сыграется даром); сброс всей руки — последним.
    if (c.grantSly) return 0.5;
    // Зелья: Touch of Insanity — до карты, которую удешевляет; Fortifier — после всего блока; новая рука
    // (Bottled Potential, Glowwater, Snecko Oil) и Gambler's Brew/Ashwater (мусор вне плана) — после плана.
    if (c.touch || c.stew) return 0.3;
    if (c.blockTimes) return 4.6;
    if (c.refresh || c.redrawJunk) return 4.9;
    if (c.discardHand || c.stoke || c.primalForce) return 4;
    if (c.endsTurn) return 5;
    // Necrobinder: Veilpiercer/Transfigure — до карт, которые удешевляют/удваивают; Flatten — после атак Osty;
    // Banshee's Cry — после Ethereal-карт.
    if ((c.powerGains || []).some((g) => g.key === "VEILPIERCER") || c.transfigure) return 0.5;
    // Panic Button: после неё блок карт — 0, играется последней из блока.
    if ((c.powerGains || []).some((g) => g.key === "NO_BLOCK")) return 4.4;
    // Clash — после всех не-атак руки (иначе её нельзя сыграть).
    if (c.clash) return 4.8;
    // Enlightenment — до карт, которые она удешевляет.
    if (c.enlighten) return 0.4;
    // Synthesis (следующая Сила даром) — до Сил, которые она удешевляет.
    if ((c.powerGains || []).some((g) => g.key === "FREE_POWER")) return 0.5;
    if (c.cheaperPerEthereal) return 3.9;
    // Призыв — до атак Osty: мёртвый Osty не бьёт, а Unleash/Protector сильнее от его HP.
    if (c.summon > 0 && !c.perHit) return 0.6;
    if (c.zeroAfterOsty || c.rattle) return 2.2;
    // Bone Shards/Sacrifice убивают Osty — после призыва и атак Osty.
    if (c.killsOsty) return 3.8;
    // Armaments — до карт, которые улучшает; Demonic Shield — после всего блока.
    if (c.upgradeHand) return 0.5;
    if (c.energyGain > 0 && c.energyGain >= c.cost) return 0;
    // Звёзды и Forge — до карт, которые их тратят/используют (Sovereign Blade).
    if ((c.starGain > 0 || c.forge > 0) && !c.perHit) return 0.5;
    if (c.draw > 0) return threatened ? 3 : 1;
    if (c.randomExhaust) return 2.5;
    // Second Wind сжигает не-атаки руки — сыгранные планом карты идут до него.
    if (c.exhaustHand) return 4;
    return 2;
  };
  return (a, b) => {
    const pa = pre(a);
    const pb = pre(b);
    if (pa !== pb) return pa - pb;
    if (pa === 2) return playOrder(a, b, blockFirst);
    return a.cost - b.cost || a.index - b.index;
  };
}

// Хватает ли энергии на набор в этом порядке (энергия от карт приходит по ходу плана).
// Сила Orbit (из снимка): +N энергии за каждые 4 потраченные; left — сколько ещё потратить до срабатывания
// (displayAmount мода). Ставится на время одного совета.
let WALK_FX = null;
// Transfigure: кого удвоить — карта сразу после неё; пробуем её перед каждой картой плана (первый вариант —
// обычный порядок, его считает основной проход).
function transfigureVariants(subset) {
  const tf = subset.find((c) => c.transfigure);
  if (!tf) return [];
  const rest = subset.filter((c) => c !== tf);
  const out = [];
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i].potion) continue;
    const v = [...rest.slice(0, i), tf, ...rest.slice(i)];
    if (v.some((c, k) => c !== subset[k])) out.push(v);
  }
  return out;
}

// X-карта в наборе: остальные карты платят первыми и дают энергию, X — всё, что осталось. Возвращает порядки: X на
// своём обычном месте (если после него энергия не приходит и не тратится) и X последней; null — X = 0, играть незачем.
function xOrders(sorted, energy, stars) {
  const x = sorted.find((c) => c.costsX && !c.potion);
  const rest = sorted.filter((c) => c !== x);
  if (rest.some((c) => c.costsX && !c.potion)) return null;
  const walk = energyWalk(rest, energy, stars);
  if (!walk || walk.left + PARSE_FX.xBonus <= 0) return null;
  const xv = x.xAt(walk.left) || x;
  const at = sorted.indexOf(x);
  const last = [...rest, xv];
  const before = at < rest.length ? energyWalk(rest.slice(0, at), energy, stars) : null;
  const usual = [...rest.slice(0, at), xv, ...rest.slice(at)];
  if (before && before.left === walk.left && energyWalk(usual, energy, stars)) return [usual, last];
  return energyWalk(last, energy, stars) ? [last] : null;
}

// Beat into Shape закаляет тем сильнее, чем больше ударов цель уже получила: прочие атаки — до неё, клинок — после.
function beatVariants(subset) {
  const beat = subset.find((c) => c.beat);
  const hits = subset.filter((c) => c.perHit && c !== beat && !c.sovereignBlade && !c.potion);
  if (!beat || !hits.length) return [];
  const blades = subset.filter((c) => c.sovereignBlade);
  const rest = subset.filter((c) => c !== beat && !hits.includes(c) && !blades.includes(c));
  return [[...rest, ...hits, beat, ...blades]];
}

// Клинки не из руки (ForgeCmd, SummonForth): лежащие в стопках (и сожжённые) вернёт Summon Forth; если клинка нет
// нигде, кроме сожжённых, его создаст в руке первая закалка — 10 урона, 2 энергии. Мод отдаёт у карт стопок урон
// без цели, поэтому Уязвимость и Conqueror цели добавляем сами.
function bladesOutside(hand, combat, player, enemies, energy, stars) {
  const canSummon = hand.some((c) => c.playable && c.summonsBlade);
  if (!canSummon && !hand.some((c) => c.playable && c.forge > 0) && !asArray(combat.potions).some((p) => /KINGS_COURAGE/.test(p.id))) return [];
  const amount = (key) => powerAmountOf(player.powers, key);
  const isBlade = (c) => String(c.id) === "CARD.SOVEREIGN_BLADE";
  const live = [...asArray(combat.drawPileCards), ...asArray(combat.discardPileCards)].filter(isBlade);
  const burnt = asArray(combat.exhaustPileCards).filter(isBlade);
  const build = (raw, k, needsBlade) => {
    const value = num(varNumber(raw.vars?.Damage), 10);
    const onEnemy = enemies.map((e) => Math.floor(value * (hasPower(e, /VULNERABLE/i) ? VULN_MULT + amount("CRUELTY") / 100 : 1)
      * (hasPower(e, /CONQUEROR/i) ? 2 : 1)));
    const c = parseHandCard({ ...raw, canPlay: null, vars: { ...raw.vars, Damage: { ...raw.vars?.Damage, value, vs: onEnemy } } }, 400 + k, energy, enemies, stars);
    return { ...c, needsBlade };
  };
  if (canSummon && live.length + burnt.length) return [...live, ...burnt].map((c, k) => build(c, k, "summon"));
  if (live.length || hand.some((c) => c.sovereignBlade)) return [];
  const value = Math.floor((10 + amount("STRENGTH") + amount("VIGOR")) * (amount("WEAK") > 0 ? WEAK_MULT : 1));
  const parry = amount("PARRY");
  return [build({
    id: "CARD.SOVEREIGN_BLADE", name: "Sovereign Blade", type: "Attack", cost: 2, target: amount("SEEKING_EDGE") > 0 ? "AllEnemies" : "AnyEnemy",
    keywords: ["Retain"], vars: { Damage: { base: 10, value }, Repeat: { base: 1, value: 1 },
      ...(parry > 0 ? { CalculatedBlock: { base: 0, value: Math.max(0, parry + amount("DEXTERITY")) } } : {}) }
  }, 0, "forge")];
}

// Зелье в другого врага, чем карты: по варианту на каждого врага для первого зелья с целью (урон или дебафф).
function potionAimVariants(subset, enemies) {
  if (enemies.length < 2 || subset.length < 2) return [];
  const p = subset.find((c) => c.potion && !c.aoe && (c.perHit || c.vuln > 0 || c.weak > 0 || c.poison > 0 || c.doom > 0));
  if (!p) return [];
  const out = [];
  enemies.forEach((e, i) => {
    if (num(e.hp) > 0 && e.hittable !== false) out.push(subset.map((c) => (c === p ? { ...p, aimAt: i } : c)));
  });
  return out;
}

function energyWalk(cards, energy, stars = Infinity) {
  // Клинок, которого ещё нет в руке: только после карты, которая его вернёт или создаст.
  if (cards.some((c) => c.needsBlade)) {
    for (let i = 0; i < cards.length; i += 1) {
      const need = cards[i].needsBlade;
      if (need && !cards.slice(0, i).some((c) => (need === "summon" ? c.summonsBlade : c.forge > 0))) return null;
    }
  }
  let orbitAmt = WALK_FX?.orbit?.amount || 0;
  let orbitLeft = WALK_FX?.orbit?.left || 4;
  let e = energy;
  let s = stars;
  let gained = 0;
  // FreeSkillPower (Pounce): следующий Навык в этом ходу — за 0; FreeAttackPower (Unrelenting) — Атака.
  // Stomp дешевле на 1 за каждую Атаку, сыгранную раньше в ходу (цена из мода — уже за прошлые).
  let freeSkill = 0;
  let freeAttack = 0;
  let attacks = 0;
  // Реликвии: Nunchaku (+1 энергии за каждую 10-ю Атаку боя, Shiv тоже), Ivory Tile (карта за ≥3 — +1
  // энергии), Brilliant Scarf (5-я карта хода — даром).
  const rfx = WALK_FX?.relics || null;
  const rfxPw = WALK_FX?.powers || null;
  let nunLeft = rfx?.nunchaku ? rfx.nunchaku.left : null;
  let cardNo = 0;
  let skills = 0;
  let exhausted = 0;
  let corruption = false;
  let sealed = rfxPw?.sealed || 0;
  let voidFree = rfxPw?.voidFree ?? null;
  // Necrobinder: Borrowed Time (+N к цене карт после неё), Veilpiercer (следующая Ethereal — даром; мод с силой
  // из снимка показывает 0 у всех Ethereal), Flatten (0 после атаки Osty), Banshee's Cry (−2 за каждую
  // Ethereal), Transfigure (+1 к цене следующей карты — она сыграется дважды).
  let borrowed = 0;
  let veil = rfxPw?.veil || 0;
  const veilShown = veil > 0;
  let ostyAttacked = false;
  let ethereals = 0;
  let transfig = false;
  // Defect: Subroutine (+N энергии за сыгранную Силу), Synthesis (следующая Сила даром), Rocket Punch (−1 за
  // созданный статус).
  let subroutine = rfxPw?.subroutine || 0;
  let freePower = 0;
  let statuses = 0;
  // Enlightenment: цена карт руки — не больше 1 (до конца хода); Curious (Mad Science): Силы дешевле на N.
  let enlightened = false;
  let curious = 0;
  // Touch of Insanity: самая дорогая карта после зелья — за 0 (SetToFreeThisCombat).
  const touchAt = cards.findIndex((c) => c.touch);
  const touchTarget = touchAt >= 0 ? cards.slice(touchAt + 1).filter((c) => !c.potion && !c.costsX && c.cost > 0)
    .reduce((a, b) => (!a || b.cost > a.cost ? b : a), null) : null;
  for (const c of cards) {
    // The Sealed Throne: звёзды перед каждой картой (BeforeCardPlayed).
    if (sealed > 0 && !c.potion) s += sealed;
    let cost = c.cheaperPerAttack ? Math.max(0, c.cost - attacks) : c.cheaperPerSkill ? Math.max(0, c.cost - skills)
      : c.cheaperPerExhaust ? Math.max(0, c.cost - exhausted) : c.cost;
    if (c.cheaperPerEthereal) cost = Math.max(0, cost - c.cheaperPerEthereal * ethereals);
    if (c.cheaperPerStatus) cost = Math.max(0, cost - c.cheaperPerStatus * statuses);
    if (enlightened && !c.potion && !c.costsX) cost = Math.min(cost, 1);
    if (curious > 0 && c.type === "Power" && !c.potion && cost > 0) cost = Math.max(0, cost - curious);
    if (freePower > 0 && c.type === "Power" && !c.potion) {
      cost = 0;
      freePower -= 1;
    }
    if (c.zeroAfterOsty && ostyAttacked) cost = 0;
    if (c === touchTarget) cost = 0;
    if (!c.potion && c.ethereal && (veil > 0 || veilShown)) {
      if (veil > 0) {
        cost = 0;
        veil -= 1;
      } else cost = Number.isFinite(c.realCost) ? c.realCost : cost;
    }
    if (!c.potion) {
      cost += borrowed;
      if (transfig && !c.transfigure) {
        cost += 1;
        transfig = false;
      }
    }
    // Corruption, сыгранная раньше в ходу: Навыки — за 0 (цена из мода — без неё).
    if (corruption && c.type === "Skill" && !c.potion) cost = 0;
    // Void Form: первые N карт хода — даром (мод показывает 0 у всех); дальше — каноническая цена.
    if (voidFree !== null && !c.potion) {
      if (voidFree > 0) {
        cost = 0;
        voidFree -= 1;
      } else cost = Number.isFinite(c.realCost) ? c.realCost : cost;
    }
    if (!c.potion) {
      if (rfx && rfx.scarfAt === cardNo) cost = 0;
      cardNo += 1;
    }
    if (freeSkill > 0 && c.type === "Skill" && !c.potion) {
      cost = 0;
      freeSkill -= 1;
    } else if (freeAttack > 0 && c.type === "Attack" && !c.potion) {
      cost = 0;
      freeAttack -= 1;
    }
    if (cost > e) return null;
    if ((c.starCost || 0) > s) return null;
    // Orbit: энергия приходит после траты (AfterEnergySpent) — на следующие карты.
    let orbitGain = 0;
    if (orbitAmt > 0 && cost > 0) {
      let spent = cost;
      while (spent >= orbitLeft) {
        spent -= orbitLeft;
        orbitLeft = 4;
        orbitGain += orbitAmt;
      }
      orbitLeft -= spent;
    }
    e += orbitGain;
    gained += orbitGain;
    for (const g of c.powerGains || []) {
      if (g.key !== "ORBIT") continue;
      if (orbitAmt === 0) orbitLeft = 4;
      orbitAmt += g.amount;
    }
    if ((c.powerGains || []).some((g) => g.key === "FREE_SKILL")) freeSkill += 1;
    if ((c.powerGains || []).some((g) => g.key === "FREE_ATTACK")) freeAttack += 1;
    if (c.type === "Attack" && !c.potion) attacks += 1;
    if (c.type === "Skill" && !c.potion) skills += 1;
    // Midnight: сожжённые картами плана раньше (Exhaust, Shiv, выбор сжечь) — нижняя оценка.
    if (!c.potion) exhausted += (c.exhausts || (corruption && c.type === "Skill") ? 1 : 0) + (c.shivs || 0) + (c.exhaustChoice ? 1 : 0);
    if ((c.powerGains || []).some((g) => g.key === "CORRUPTION")) corruption = true;
    for (const g of c.powerGains || []) {
      if (g.key === "THE_SEALED_THRONE") sealed += g.amount;
      if (g.key === "BORROWED_TIME") borrowed += g.amount;
      if (g.key === "VEILPIERCER") veil += g.amount;
    }
    if (c.ostyAttack && !c.potion) ostyAttacked = true;
    if (c.ethereal && !c.potion) ethereals += 1;
    if (c.transfigure) transfig = true;
    statuses += c.statusMade || 0;
    if (c.enlighten) enlightened = true;
    if (c.type === "Power" && !c.potion && subroutine > 0) {
      e += subroutine;
      gained += subroutine;
    }
    for (const g of c.powerGains || []) {
      if (g.key === "SUBROUTINE") subroutine += g.amount;
      if (g.key === "FREE_POWER") freePower += 1;
      if (g.key === "CURIOUS") curious += g.amount;
    }
    e += c.energyGain - cost;
    s += (c.starGain || 0) - (c.starCost || 0);
    gained += c.energyGain;
    if (rfx && !c.potion) {
      if (rfx.ivory && cost >= rfx.ivory.n) {
        e += rfx.ivory.amount;
        gained += rfx.ivory.amount;
      }
      if (nunLeft !== null) {
        const hits = (c.type === "Attack" ? 1 : 0) + (c.shivs || 0);
        for (let k = 0; k < hits; k += 1) {
          nunLeft -= 1;
          if (nunLeft <= 0) {
            e += rfx.nunchaku.amount;
            gained += rfx.nunchaku.amount;
            nunLeft = rfx.nunchaku.n;
          }
        }
      }
    }
  }
  return { left: e, gained, starsLeft: s };
}

const BOOSTS_LATER = new Set(["MONOLOGUE", "PANACHE", "BURST", "ANTICIPATE", "ACCURACY", "PHANTOM_BLADES", "FAN_OF_KNIVES", "AFTERIMAGE", "SERPENT_FORM",
  "ENVENOM", "TRACKING", "SPEEDSTER", "FREE_SKILL", "FEEL_NO_PAIN", "CRUELTY", "VICIOUS", "RUPTURE", "RAGE", "INFERNO",
  "UNMOVABLE", "DARK_EMBRACE", "ONE_TWO_PUNCH", "JUGGERNAUT", "VIGOR", "CHILD_OF_THE_STARS", "BLACK_HOLE", "PILLAR_OF_CREATION",
  "ARSENAL", "PARRY", "CONQUEROR", "MONARCHS_GAZE", "ORBIT", "PALE_BLUE_DOT", "SHADOWMELD", "CONCOCT", "CORROSIVE_WAVE", "FADE", "INTANGIBLE",
  "OBLIVION", "CALCIFY", "LETHALITY", "REAPER_FORM", "SLEIGHT_OF_FLESH", "DANSE_MACABRE", "SPIRIT_OF_ASH", "SHROUD", "HAUNT",
  "DEVOUR_LIFE", "NECRO_MASTERY", "SOULBOUND", "DEBILITATE", "SIC_EM"]);
// Силы игрока, которые симуляция считает сама помимо APPLY (Focus — сферы Defect).
// Guarded (Tank союзника, кооператив): −50% урона атак по тебе — намерения мода уже посчитаны с ним.
const PLAYER_SIM_POWERS = new Set(["FOCUS", "STRENGTH", "DEXTERITY", "LETHALITY", "GUARDED", "DISINTEGRATION"]);
// Атаки, чья сила усиливает следующие атаки хода (Setup Strike — Сила, Unrelenting — следующая Атака даром).
const ATTACK_BOOSTS = new Set(["SETUP_STRIKE", "FREE_ATTACK", "SIC_EM"]);

const isAttack0 = (c) => c.type === "Attack" && !c.potion;

function playOrder(a, b, blockFirst = false) {
  // Slow (Bygone Effigy): каждая карта усиливает следующие атаки — блок и прочее до атак.
  const rank = (c) => {
    if (c.strength > 0 || (c.isPower && !c.perHit)) return 0;
    // Силы, усиливающие следующие карты хода (Burst, Anticipate, Accuracy навыком и т. п.), — раньше них.
    if (!c.perHit && (c.powerGains || []).some((g) => BOOSTS_LATER.has(g.key))) return 0;
    if ((c.vuln > 0 || c.weak > 0) && !c.perHit) return 1;
    if (blockFirst && !c.perHit) return 1.5;
    if ((c.vuln > 0 || c.weak > 0) && c.perHit) return 2;
    if (c.perHit && (c.powerGains || []).some((g) => ATTACK_BOOSTS.has(g.key))) return 2.5;
    // Атака с Forge (Wrought in War) — до Sovereign Blade, который она усиливает.
    if (c.perHit && c.forge > 0) return 2.5;
    // Stomp дешевеет за каждую Атаку раньше — после них.
    if (c.cheaperPerAttack) return 3.5;
    // Pinpoint дешевеет за каждый Навык раньше — после навыков и блока; Demonic Shield удваивает блок — после него.
    if (c.cheaperPerSkill || c.demonicShield) return 4.5;
    if (c.cheaperPerExhaust) return 4.6;
    if (c.perHit) return 3;
    if (c.block > 0) return 4;
    return 5;
  };
  const diff = rank(a) - rank(b);
  if (diff) return diff;
  // Карты, создающие Shiv, — раньше прочих атак: Shiv нужно место в руке (лимит 10).
  if (Boolean(a.shivs) !== Boolean(b.shivs)) return a.shivs ? -1 : 1;
  if (a.perHit && b.perHit) return Math.max(...b.perHit) * b.hits - Math.max(...a.perHit) * a.hits;
  return a.index - b.index;
}

function powerTotal(creature, re) {
  return asArray(creature?.powers)
    .filter((p) => re.test(String(p.id || "")))
    .reduce((sum, p) => sum + Math.max(0, num(p.displayAmount, num(p.amount, 1))), 0);
}

function powerAmount(power) {
  return num(power.displayAmount, num(power.amount, 1));
}

// Эффекты сил одного существа, которые советник моделирует сам (см. power-effects.js).
function modeledEffects(creature) {
  const fx = {};
  for (const power of asArray(creature?.powers)) {
    const c = classifyPower(power.id);
    if (c.category !== "modeled") continue;
    fx[c.kind] = (fx[c.kind] || 0) + powerAmount(power);
  }
  return fx;
}

// Сферы (код игры, Models/Orbs): пассив/вызов с Focus (Hook.ModifyOrbValue); Plasma Focus не меняет;
// у Dark вызов — накопленное, пассив копит +6+Focus. Урон сфер Unpowered: без Силы и Уязвимости.
const ORB_BASE = {
  LIGHTNING: { passive: 3, evoke: 8 },
  FROST: { passive: 2, evoke: 5 },
  DARK: { passive: 6, evoke: 6, fixedEvoke: true },
  PLASMA: { passive: 1, evoke: 2, noFocus: true },
  GLASS: { passive: 4, evoke: 8, evokeDouble: true }
};

function orbType(id) {
  const m = String(id || "").match(/ORB\.([A-Z]+)_ORB|^([A-Z]+)$/);
  return m ? (m[1] || m[2]) : null;
}

function newOrb(type, focus) {
  const base = ORB_BASE[type];
  if (!base) return null;
  const f = base.noFocus ? 0 : focus;
  const passive = Math.max(0, base.passive + f);
  const evoke = base.fixedEvoke ? base.evoke : base.evokeDouble ? passive * 2 : Math.max(0, base.evoke + f);
  return { type, passive, evoke };
}

function orbsOf(player) {
  return asArray(player.orbs).map((o) => {
    const type = orbType(o.id);
    const base = newOrb(type, 0);
    if (!base) return null;
    return { type, passive: Number.isFinite(o.passive) ? o.passive : base.passive, evoke: Number.isFinite(o.evoke) ? o.evoke : base.evoke };
  }).filter(Boolean);
}

// Разыграть упорядоченный набор: только факты (урон, убийства, блок, потеря HP), без оценки.
// Начальное состояние врага в simulate — из снимка, одно на все варианты хода (входные враги не меняются):
// разбор сил (классификация, регулярки) — один раз на врага, а не на каждый из ~1000 вызовов.
const ENEMY_INIT = new WeakMap();
function enemyInit(e) {
  const cached = ENEMY_INIT.get(e);
  if (cached && cached.hp0 === e.hp && cached.block0 === e.block && cached.powers0 === e.powers) return cached.init;
  const init = Object.freeze(buildEnemyInit(e));
  ENEMY_INIT.set(e, { hp0: e.hp, block0: e.block, powers0: e.powers, init });
  return init;
}

function buildEnemyInit(e) {
    const fx = modeledEffects(e);
    return {
      hp: num(e.hp),
      block: num(e.block),
      alive: num(e.hp) > 0,
      hitsTaken: 0,
      hadVuln: hasPower(e, /VULNERABLE/i),
      hadWeak: hasPower(e, /WEAK/i),
      // Счётчики дебаффов (убывают на 1 в конце хода врага): сколько висит сейчас и после плана.
      vulnStart: powerTotal(e, /VULNERABLE/i),
      weakStart: powerTotal(e, /WEAK/i),
      vulnAmt: powerTotal(e, /VULNERABLE/i),
      weakAmt: powerTotal(e, /WEAK/i),
      vuln: false,
      weak: false,
      dealt: 0,
      hitCap: fx.hitCap1 ? 1 : fx.hitCap || Infinity,
      slippery: fx.slippery || 0,
      buffer: fx.buffer || 0,
      turnCap: Number.isFinite(fx.turnCap) ? fx.turnCap : Infinity,
      thorns: fx.thorns || 0,
      curlUp: fx.curlUp || 0,
      skittish: fx.skittish || 0,
      artifact: fx.artifact || 0,
      artifactStart: fx.artifact || 0,
      enrage: fx.enrage || 0,
      wasHit: false,
      // Механики элит/боссов.
      stunAt: fx.stunAt || fx.stunTerror || 0,
      terror: Boolean(fx.stunTerror),
      stunned: false,
      rage: (fx.rage || 0) > 0,
      rageStr: 0,
      slow0: fx.slow !== undefined ? fx.slow / 10 : null,
      hive: fx.hive || 0,
      stabs: fx.stabs || 0,
      asleep: fx.asleep || 0,
      woke: false,
      sandpit: fx.sandpit || 0,
      taint: fx.taint || 0,
      doom: powerTotal(e, /^POWER\.DOOM/i),
      doomStart: powerTotal(e, /^POWER\.DOOM/i),
      poison: powerTotal(e, /^POWER\.POISON/i),
      poisonStart: powerTotal(e, /^POWER\.POISON/i),
      poisonDealt: 0,
      wail: 0,
      // Зелья: Shrink (урон врага −30%, новый — в намерениях ещё нет), Demise (урон в конце его хода).
      shrink: 0,
      demise: powerTotal(e, /^POWER\.DEMISE/i),
      // Силы врагов, сверенные с кодом игры (power-effects.js): Burrowed, Slumber, Ravenous, Imbalanced,
      // Paper Cuts, Suck, Withering Presence.
      burrowed: Boolean(fx.burrowed) && num(e.block) > 0,
      slumber: fx.slumber || 0,
      ravenous: fx.ravenous || 0,
      imbalanced: Boolean(fx.imbalanced),
      paperCuts: fx.paperCuts || 0,
      suck: fx.suck || 0,
      galvanic: fx.galvanic || 0,
      wither: fx.wither || 0,
      strangle: powerTotal(e, /^POWER\.STRANGLE/i),
      // Necrobinder: Sic 'Em (удар Osty — призыв), Oblivion (каждая карта — Doom), Hang (×урон Hang),
      // Debilitate (Уязвимость ×2 к атакам, Слабость врага ×0,5) — из снимка и наложенные в ходу.
      sicEm: powerTotal(e, /^POWER\.SIC_EM/i),
      oblivion: powerTotal(e, /^POWER\.OBLIVION/i),
      hang: powerTotal(e, /^POWER\.HANG/i),
      hang0: powerTotal(e, /^POWER\.HANG/i),
      debil: powerTotal(e, /^POWER\.DEBILITATE/i) > 0,
      debil0: powerTotal(e, /^POWER\.DEBILITATE/i) > 0
    };
}

// Сколько раз считали simulate — мера объёма перебора: одна на любой машине, в отличие от времени (для тестов).
let simulationRuns = 0;
const simulationCount = () => simulationRuns;

function simulate(cards, enemies, player, priorityOrder, startTarget, hand = []) {
  simulationRuns += 1;
  const st = enemies.map((e) => ({ ...enemyInit(e) }));
  // Surrounded: куда смотрит игрок; краб за спиной бьёт ×1,5, цель карты разворачивает.
  const surround = asArray(player.powers).find((p) => /SURROUNDED/i.test(String(p.id || "")));
  const facing0 = surround && typeof surround.facing === "string" ? surround.facing : null;
  let facing = facing0;
  let hiveAdded = 0;
  let escapes = 0;
  const raged = [];
  const pfx = modeledEffects(player);
  // Силы игрока (power-model): из снимка + полученные в этом ходу. pwStart — уже учтённое превью мода.
  const pw = {};
  for (const p of asArray(player.powers)) {
    const k = powerKey(p.id);
    // Orbit показывает «сколько энергии до срабатывания», а величина — amount.
    // Monologue: каждый экземпляр силы (Instanced) — +1 Силы за карту; число на значке — уже набранная Сила.
    const shown = k === "MONOLOGUE" ? 1 : k === "ORBIT" || k === "PALE_BLUE_DOT" ? num(p.amount, 1) : num(p.displayAmount, num(p.amount, 1));
    pw[k] = (pw[k] || 0) + Math.max(0, shown);
  }
  const pwStart = { ...pw };
  // Panache (PanachePower, Instanced): N урона всем каждые 5 карт хода; displayAmount — сколько карт осталось.
  const panache = asArray(player.powers).filter((p) => powerKey(p.id) === "PANACHE")
    .map((p) => ({ dmg: num(p.amount, 10), left: Math.max(1, num(p.displayAmount, 5)), skip: false }));
  // Урон, который считаем сами (Shiv), — без превью мода: Сила из начала хода и Слабость игрока — здесь.
  const startStrength = asArray(player.powers).filter((p) => powerKey(p.id) === "STRENGTH").reduce((a, p) => a + num(p.amount), 0);
  const selfWeakMult = (asArray(player.powers).some((p) => powerKey(p.id) === "WEAK" && num(p.amount) > 0) ? 0.75 : 1)
    // Double Damage (Shadow Step, на этот ход): атаки ×2 — превью мода уже учло, наш расчёт (Shiv) — нет.
    * (asArray(player.powers).some((p) => powerKey(p.id) === "DOUBLE_DAMAGE" && num(p.amount) > 0) ? 2 : 1);
  const powerGained = [];
  const randomMulti = [];
  const powerLog = { panache: 0, monologue: 0, afterimage: 0, serpent: 0, strangle: 0, envenom: 0, thorns: 0, burst: [], twice: [], feelNoPain: 0,
    rage: 0, inferno: 0, juggernaut: 0, plating: 0, stampede: [] };
  let shivsPlayed = 0;
  // Shiv, сожжённые в этом ходу планом (Shiv — Exhaust): Knife Trap сыграет и их.
  let shivsExhausted = 0;
  // Hand Trick: Навыки руки, получившие Sly до конца хода (индексы карт руки).
  const slyGranted = new Set();
  // Armaments: улучшенные в ходу карты руки (индексы); Juggling: Атаки хода (3-я → копия в руку).
  const upgradedIdx = new Set();
  let jugglingAttacks = num(player.playedThisTurn?.attacks);
  let maxHpGain = 0;
  // Howl from Beyond в сожжённых (мод 0.3.10 + сыгранные в ходу) — сыграется в конце хода.
  let howlsExhausted = 0;
  // Regent: звёзды за убийство (Knockout Blow); Make It So вне руки и счётчик Навыков хода; вернувшиеся карты.
  let killStars = 0;
  const makeItSoOut = asArray(player.makeItSoOut).slice();
  let skillsThisTurn = num(player.playedThisTurn?.skills);
  const returned = [];
  let strength = 0;
  let blockGained = 0;
  let powers = 0;
  let unknown = 0;
  let potions = 0;
  let thornsTaken = 0;
  let skills = 0;
  let played = 0;
  let selfLoss = 0;
  let retaliate = 0;
  let strengthPerm = 0;
  let thinned = 0;
  const burned = [];
  const playedSet = new Set(cards.map((c) => c.index));
  // Ход по шагам: сыгранные карты (doneIdx), добор от сил (Vicious, Dark Embrace), лечение, автоигра (Stampede),
  // сжечь карту плана, которую ещё играть (Fiend Fire, выбор без свободной карты), — план невозможен.
  const doneIdx = new Set();
  let extraDraws = 0;
  let healed = 0;
  let forcedBurn = false;
  let blockEvents = 0;
  const autoPlayed = [];
  // Regent: превращённые/возвращённые наверх карты руки (уходят из руки без сжигания), Debris в руке.
  const transformed = [];
  let generatedNow = 0;
  let debris = 0;
  let putBacks = 0;
  let madeCards = 0;
  let madePaid = 0;
  // Pale Blue Dot: добор следующего хода, когда Атак за ход станет 5 (displayAmount мода — сколько ещё).
  const pbd = asArray(player.powers).find((p) => powerKey(p.id) === "PALE_BLUE_DOT");
  let pbdLeft = pbd ? Math.max(0, num(pbd.displayAmount, 5)) : null;
  let pbdDraw = pbd ? Math.max(0, num(pbd.amount, 1)) : 0;
  let pbdFired = false;
  let nextDrawExtra = 0;
  // Сферы: очередь (передняя — первой), ячейки. Старый мод (orbs нет): пусто, у Defect 3 ячейки.
  const orbs = orbsOf(player);
  const focus = powerTotal(player, /FOCUS/i);
  let orbSlots = Number.isFinite(player.orbSlots) ? player.orbSlots : (cards.some((c) => c.orb) ? 3 : 0);
  let orbEnergy = 0;
  // Defect: Focus, изменённый в ходу (временный и постоянный), Lightning за бой (Voltaic), созданные статусы,
  // Echo Form (первые N карт хода — дважды), Feral (0-атака — снова в руку).
  let focusDelta = 0;
  let prolongBlock = 0;
  // Зелья: Soldier's Stew (Strike — ещё раз), Ritual/Regen (будущее), Ambergris (лишний ход), Fairy (спасение).
  let strikeReplay = 0;
  // Силы врагов на твои действия: Galvanic (урон за Силу), Withering Presence (Wither за каждую 6-ю карту).
  let galvanic = null;
  let galvanicTaken = 0;
  let ritualGain = 0;
  let regenGain = 0;
  let extraTurn = 0;
  let focusPerm = 0;
  let lightningChanneled = 0;
  const stormBefore = new Map();
  // Gravity: после каждой карты — урон всем; Gigantification: следующая атака ×3 (превью мода с силой из начала
  // хода ×3 у всех атак); Duplication: следующие N карт — дважды; Sloth: не больше N карт за ход.
  const gravityBefore = new Map();
  const gigaShown = (pwStart.GIGANTIFICATION || 0) > 0 ? 3 : 1;
  const slothPw = asArray(player.powers).find((p) => powerKey(p.id) === "SLOTH");
  const slothLeft = slothPw ? Math.max(0, num(slothPw.amount) - num(slothPw.displayAmount)) : Infinity;
  let cardsThisPlan = 0;
  let statusesMade = 0;
  let echoLeft = Math.max(0, powerAmountOf(player.powers, "ECHO_FORM") - num(player.playedThisTurn?.cards));
  const feralPw = asArray(player.powers).find((p) => powerKey(p.id) === "FERAL");
  let feralLeft = feralPw ? Math.max(0, num(feralPw.displayAmount, num(feralPw.amount))) : 0;
  const orbsTouched = cards.some((c) => c.orb);
  const orbLog = { evoked: [], endDamage: 0, endBlock: 0 };
  // Osty (мод ≥ 0.3.7): HP питомца; призыв — +макс. HP (живой) или оживление с HP = призыв.
  const osty0 = player.osty || null;
  let ostyHp = osty0 && osty0.alive ? num(osty0.hp) : 0;
  let ostyMax = osty0 && osty0.alive ? Math.max(ostyHp, num(osty0.maxHp, ostyHp)) : 0;
  const ostyMax0 = ostyMax;
  let summoned = 0;
  // Necrobinder: атакует ли сейчас Osty (урон без Силы игрока, +Calcify), смерти Osty в ходу (Melancholy),
  // Soul в колоду (будущие карты), Right Hand Hand в сбросе, Transfigure (следующая карта — дважды).
  const ostyHp0 = ostyHp;
  let ostyDealing = false;
  let ostyAttacks = 0;
  let ostyDeaths = 0;
  let soulsMade = 0;
  let melancholyRefund = 0;
  let transfigPending = false;
  const rhhOut = asArray(player.rhhOut).slice();
  const enemyAlive0 = enemies.map((e) => num(e.hp) > 0);
  const summonOsty = (amount) => {
    if (!(amount > 0)) return;
    if (ostyHp > 0) {
      ostyHp += amount;
      ostyMax += amount;
    } else {
      ostyHp = amount;
      ostyMax = amount;
    }
    summoned += amount;
  };
  // Forge: +урон Sovereign Blade, сыгранным позже в этом ходу (ForgeCmd.IncreaseSovereignBladeDamage).
  let forged = 0;
  let forgeUsed = false;
  const outBlades = asArray(player.outBlades);
  let bladesCame = false;
  const bladesHit = new Set();
  // Ловкость, полученная в этом ходу, — к блоку следующих карт (превью мода её ещё не знает).
  let dexNow = 0;
  let dexPerm = 0;
  const discarded = [];
  const slyPlayed = [];
  // Размер руки по ходу плана — для Shiv.CreateInHand: сверх лимита (10) карта уходит в сброс
  // (CardPileCmd: isFullHandAdd → Discard). Добор — оценка сверху (сколько влезет).
  const handLimit = num(player.handLimit, 10);
  let fromHand = 0;
  let drawnNow = 0;
  const handNow = () => hand.length - fromHand - burned.length - discarded.length + drawnNow - transformed.length + generatedNow;
  const steps = [];
  const potionSteps = [];
  let current = startTarget;

  // Реликвии (relic-model.js, по коду игры). Мод ≥ 0.3.9 отдаёт счётчики (counter), статус и флаги (state);
  // старый снимок — только id: счётчики хода берём из сыгранного, счётчики боя и флаги «раз за бой» — как
  // уже израсходованные (не обещаем того, чего не знаем).
  const ptt = player.playedThisTurn || null;
  const relicLog = [];
  const relicNote = (r, amount) => {
    const e = relicLog.find((x) => x.key === r.key);
    if (e) e.amount += amount;
    else relicLog.push({ key: r.key, name: r.name, amount });
  };
  const relRun = asArray(player.relics).filter((r) => r.rule && r.category !== "game" && r.category !== "none").map((r) => {
    const rule = r.rule;
    const x = { r, rule, n: relicN(r), value: relicValue(r), count: 0, used: false };
    if (rule.kind === "counter" || rule.kind === "exhaustDraw" || rule.kind === "starsBlock" || rule.kind === "orbCount") {
      if (Number.isFinite(r.counter)) x.count = r.counter;
      else if (rule.scope === "turn" && ptt) x.count = rule.type === "Attack" ? num(ptt.attacks) : rule.type === "Skill" ? num(ptt.skills) : num(ptt.cards);
      else if (rule.scope !== "turn" && rule.kind === "counter") x.unknown = true;
    }
    if (rule.status) x.used = r.status ? r.status !== rule.status : true;
    else if (rule.kind === "rainbow") x.used = r.state ? num(r.state.activationCountThisTurn) > 0 : false;
    else if (rule.flag) x.used = r.state && typeof r.state[rule.flag] === "boolean" ? r.state[rule.flag] : r.status === "Disabled" || !r.known;
    if (rule.kind === "firstDebuffDouble") x.used = r.status ? r.status !== "Active" : true;
    if (rule.kind === "firstBlockDouble" && !rule.status) x.used = r.status ? r.status !== "Active" : true;
    if (rule.kind === "lowHpStr") x.used = r.status === "Active";
    if (rule.kind === "revive") x.used = r.status === "Disabled";
    return x;
  });
  const relOf = (kind) => relRun.find((x) => x.rule.kind === kind && !x.used) || null;
  const handDrill = relOf("blockBreak");
  const boot = relOf("boot") ? { ...relOf("boot"), min: num(varNumber(relOf("boot").r.vars.DamageMinimum), 5) } : null;
  const bd = relOf("firstBlockDouble");
  const blockDouble = bd ? { r: bd.r, done: false } : null;
  const noMidDraw = Boolean(relOf("noMidDraw"));
  const minionDouble = Boolean(relOf("minionDouble"));
  const snecko = relOf("poisonPlus");
  // Pen Nib: 10-я Атака за бой ×2. Счётчик (attacks % 10) = 9 — превью мода уже удвоило атаки руки.
  const penX = relRun.find((x) => x.rule.kind === "penNib") || null;
  const penAt = penX && Number.isFinite(penX.r.counter) ? 9 - (penX.r.counter % 10) : null;
  const penMult = () => (penAt !== null && attacksDone === penAt ? 2 : 1);
  const penPreviewScale = () => (penAt === 0 ? (attacksDone === 0 ? 1 : 0.5) : penMult());
  let relicEnergy = 0;
  const relicFx = (x, fx, value) => {
    if (!(value > 0)) return;
    if (fx === "block") gainBlock(value);
    else if (fx === "str") {
      strength += value;
      strengthPerm += x.rule.kind === "onPotion" ? 0 : value;
    } else if (fx === "dex") {
      dexNow += value;
      if (x.rule.kind !== "each") dexPerm += value;
    } else if (fx === "draw") drawMore(value);
    else if (fx === "dmgAll") st.forEach((e, i) => { if (e.alive) hit(i, value, 1, false, true); });
    else if (fx === "dmgRandom") {
      if (st.filter((e) => e.alive).length > 1 && !randomMulti.includes(x.r.name)) randomMulti.push(x.r.name);
      orbRandom(value);
    } else if (fx === "freeRandom") madeCards += 1;
    else if (fx === "energy") relicEnergy += value;
    relicNote(x.r, value);
  };
  // Сыгранная карта (AfterCardPlayed): счётчики «каждые N», «за каждую карту типа», «раз за бой», Rainbow Ring.
  const relicOnCard = (type, isShiv) => {
    for (const x of relRun) {
      const kind = x.rule.kind;
      const want = x.rule.type;
      const match = want === "Any" || want === type || (want === "Shiv" && isShiv);
      if (kind === "counter" && match && !x.unknown) {
        x.count += 1;
        const fire = x.rule.reset ? x.count >= x.n : x.count % x.n === 0;
        if (fire) {
          if (x.rule.reset) x.count = 0;
          relicFx(x, x.rule.fx, x.value);
        }
      } else if (kind === "each" && match) relicFx(x, x.rule.fx, x.value);
      else if (kind === "once" && match && !x.used) {
        x.used = true;
        relicFx(x, x.rule.fx, x.value);
      } else if (kind === "rainbow" && !x.used) {
        x.seen = x.seen || { Attack: num(ptt?.attacks), Skill: num(ptt?.skills), Power: num(ptt?.powers) };
        x.seen[type] = (x.seen[type] || 0) + 1;
        if (x.seen.Attack > 0 && x.seen.Skill > 0 && x.seen.Power > 0) {
          x.used = true;
          strength += x.value;
          strengthPerm += x.value;
          dexNow += x.value;
          dexPerm += x.value;
          relicNote(x.r, x.value);
        }
      } else if (kind === "copyFirstAttack" && type === "Attack" && !x.used) {
        x.used = true;
        madeCards += 1;
        relicNote(x.r, 1);
      }
    }
  };

  // Урон сферы по случайному врагу: один живой — точно; несколько — ожидание (доля каждому), без убийства.
  const orbRandom = (value) => {
    const alive = st.map((e, i) => (e.alive ? i : -1)).filter((i) => i >= 0);
    if (alive.length === 1) hit(alive[0], value, 1, false, true);
    else for (const i of alive) {
      const e = st[i];
      const share = Math.floor(value / alive.length);
      const absorbed = Math.min(e.block, share);
      e.block -= absorbed;
      const real = Math.min(Math.max(0, e.hp - 1), share - absorbed);
      e.hp -= real;
      e.dealt += real;
    }
  };
  const ORB_EFFECT = { get LIGHTNING() { return tr("combat.damage"); }, get FROST() { return tr("combat.block"); }, get PLASMA() { return tr("combat.energy"); }, get GLASS() { return tr("combat.damageToAll"); }, get DARK() { return tr("combat.damage"); }, get RANDOM() { return tr("combat.random"); } };
  // Focus, изменённый в ходу (Defragment, Hotfix, Synchronize…), меняет значения всех сфер (Hook.ModifyOrbValue):
  // значения сфер хранятся при Focus снимка, focusDelta прибавляется при пассиве/вызове. Plasma Focus не меняет,
  // вызов Dark — накопленное. Случайная сфера (Chaos, Trash to Treasure) — среднее пяти (OrbModel._validOrbs).
  const fAdj = (o) => (o.type === "PLASMA" ? 0 : focusDelta);
  const pv = (o) => Math.max(0, o.passive + fAdj(o));
  const ev = (o) => (o.type === "DARK" || o.type === "PLASMA" ? o.evoke : o.type === "GLASS" ? Math.max(0, o.evoke + 2 * focusDelta) : Math.max(0, o.evoke + fAdj(o)));
  const randomOrbFx = (kind) => {
    const f = Math.max(0, focus + focusDelta);
    if (kind === "passive") {
      orbRandom((3 + f) / 5);
      blockGained += (2 + f) / 5;
      st.forEach((_, i) => hit(i, (4 + f) / 5, 1, false, true));
    } else {
      orbRandom((8 + f) / 5);
      blockGained += (5 + f) / 5;
      orbEnergy += 2 / 5;
      st.forEach((_, i) => hit(i, 2 * (4 + f) / 5, 1, false, true));
      const alive = st.map((e, i) => (e.alive ? i : -1)).filter((i) => i >= 0);
      if (alive.length) hit(alive.reduce((a, b) => (st[b].hp < st[a].hp ? b : a)), 6 / 5, 1, false, true);
    }
  };
  const evokeOrb = (o, times) => {
    orbLog.evoked.push(`${capitalizeFirst(o.type.toLowerCase())} +${o.type === "RANDOM" ? "?" : ev(o) * times} ${ORB_EFFECT[o.type]}`);
    for (let k = 0; k < times; k += 1) {
      if (o.type === "LIGHTNING") {
        orbRandom(ev(o));
        // Thunder: вызванная Lightning — ещё урон её цели (Unpowered).
        if ((pw.THUNDER || 0) > 0) orbRandom(pw.THUNDER);
      } else if (o.type === "FROST") blockGained += ev(o);
      else if (o.type === "PLASMA") orbEnergy += ev(o);
      else if (o.type === "GLASS") st.forEach((_, i) => hit(i, ev(o), 1, false, true));
      else if (o.type === "RANDOM") randomOrbFx("evoke");
      else if (o.type === "DARK") {
        const alive = st.map((e, i) => (e.alive ? i : -1)).filter((i) => i >= 0);
        if (alive.length) hit(alive.reduce((a, b) => (st[b].hp < st[a].hp ? b : a)), ev(o), 1, false, true);
      }
    }
  };
  const channelOrb = (type) => {
    if (orbSlots <= 0) return;
    if (orbs.length >= orbSlots) evokeOrb(orbs.shift(), 1);
    const o = type === "RANDOM" ? { type: "RANDOM", passive: 0, evoke: 0 } : newOrb(type, focus);
    if (o) orbs.push(o);
    if (type === "LIGHTNING") lightningChanneled += 1;
    for (const x of relRun) if (x.rule.kind === "orbCount" && x.count < x.n) {
      x.count += 1;
      if (x.count === x.n) relicFx(x, "dmgAll", x.value);
    }
  };
  const playOrbs = (c) => {
    orbSlots = Math.min(10, orbSlots + c.orb.slots);
    if (c.orb.evoke > 0 && orbs.length) evokeOrb(orbs.shift(), c.orb.evoke);
    for (const type of c.orb.channel) {
      if (orbSlots <= 0) break;
      if (orbs.length >= orbSlots) evokeOrb(orbs.shift(), 1);
      const o = newOrb(type, focus);
      if (o) orbs.push(o);
      if (type === "LIGHTNING") lightningChanneled += 1;
      // Metronome: 7-я сфера за бой — урон всем.
      for (const x of relRun) if (x.rule.kind === "orbCount" && x.count < x.n) {
        x.count += 1;
        if (x.count === x.n) relicFx(x, "dmgAll", x.value);
      }
    }
  };

  const pickTarget = (c = null) => {
    // Зелье со своей целью (план пробует его в другого врага) — общую цель карт не меняет.
    if (c && Number.isInteger(c.aimAt) && st[c.aimAt]?.alive) return c.aimAt;
    if (current !== null && st[current]?.alive) return current;
    current = priorityOrder.find((i) => st[i].alive) ?? null;
    return current;
  };
  // Урон мимо блока (Unblockable | Unpowered: Strangle, яд, шипы в ход врага).
  const pierce = (i, amount) => {
    const e = st[i];
    if (!e.alive || !(amount > 0)) return;
    const saved = e.block;
    e.block = 0;
    hit(i, amount, 1, false, true);
    e.block += saved;
  };
  const applyWeak = (i, amount) => {
    const e = st[i];
    if (!e.alive || !(amount > 0)) return;
    if (e.artifact > 0) {
      e.artifact -= 1;
      return;
    }
    e.weakAmt += amount;
    if (!e.hadWeak) e.weak = true;
    onDebuff(i);
  };
  // Sleight of Flesh: твой дебафф врагу (не временный) — урон (Unpowered, блок врага его гасит).
  const onDebuff = (i) => {
    if ((pw.SLEIGHT_OF_FLESH || 0) > 0 && st[i].alive) hit(i, pw.SLEIGHT_OF_FLESH, 1, false, true);
  };
  // Doom от тебя (дебафф — Artifact снимает): Shroud — блок за каждое наложение.
  const applyDoom = (i, amount) => {
    const e = st[i];
    if (!e || !e.alive || !(amount > 0)) return;
    if (e.artifact > 0) {
      e.artifact -= 1;
      return;
    }
    e.doom += amount;
    if ((pw.SHROUD || 0) > 0) gainBlock(pw.SHROUD);
    onDebuff(i);
  };
  // Haunt / Devour Life: сыгранная Soul — урон случайному врагу (мимо блока; в среднем поровну) и призыв.
  const onSoulPlayed = () => {
    if ((pw.HAUNT || 0) > 0) {
      const alive = st.map((e, i) => (e.alive ? i : -1)).filter((i) => i >= 0);
      if (alive.length > 1 && !randomMulti.includes("Haunt")) randomMulti.push("Haunt");
      for (const i of alive) pierce(i, pw.HAUNT / alive.length);
    }
    if ((pw.DEVOUR_LIFE || 0) > 0) summonOsty(pw.DEVOUR_LIFE);
  };
  // Наложить силу карты на врага (Strangle, Mangle/Enfeebling Touch, Conqueror, Sic 'Em, Debilitate, Oblivion).
  const applyTargetPower = (t, g) => {
    const e = st[t];
    if (!e || !e.alive) return;
    if (g.key === "CONQUEROR") e.conqueredNow = true;
    else if (g.key === "MANGLE" || g.key === "ENFEEBLING_TOUCH") {
      if (e.artifact > 0) e.artifact -= 1;
      else e.wail += g.amount;
    } else if (g.key === "SIC_EM") e.sicEm += g.amount;
    else if (g.key === "DEBILITATE" || g.key === "OBLIVION") {
      if (e.artifact > 0) {
        e.artifact -= 1;
        return;
      }
      if (g.key === "DEBILITATE") e.debil = true;
      else e.oblivion += g.amount;
      onDebuff(t);
    } else if (g.key === "HANG") { /* Hang — по урону карты (ниже) */ } else e.strangle += g.amount;
  };
  // Розыгрыш карты (не зелья) — триггеры сил: Afterimage (блок), Serpent Form (урон случайному врагу),
  // Strangle на врагах (урон мимо блока). Величины — снятые до розыгрыша (BeforeCardPlayed).
  const onCardPlayed = (before, type = null, isShiv = false) => {
    if (type) relicOnCard(type, isShiv);
    // Juggling (BeforeCardPlayed): 3-я Атака хода — её копия в руку (N копий); в план не входит — пересчёт.
    if (type === "Attack" && (pw.JUGGLING || 0) > 0) {
      jugglingAttacks += 1;
      if (jugglingAttacks === 3) madeCards += pw.JUGGLING;
    }
    // Monologue (MonologuePower.AfterCardPlayed): +1 Силы после каждой карты, сыгранной после Monologue.
    if (before.monologue > 0) {
      strength += before.monologue;
      powerLog.monologue += before.monologue;
    }
    // Panache: −1 к счётчику за карту (не считая самой Panache), на 0 — урон всем (Unpowered), счётчик снова 5.
    for (const pn of panache) {
      if (pn.skip) { pn.skip = false; continue; }
      pn.left -= 1;
      if (pn.left <= 0) {
        st.forEach((e, i) => { if (e.alive) hit(i, pn.dmg, 1, false, true); });
        powerLog.panache += pn.dmg;
        pn.left = 5;
      }
    }
    if (before.afterimage > 0) {
      blockGained += before.afterimage;
      powerLog.afterimage += before.afterimage;
    }
    if (before.serpent > 0 && st.some((e) => e.alive)) {
      orbRandom(before.serpent);
      powerLog.serpent += before.serpent;
    }
    st.forEach((e, i) => {
      if (before.strangle[i] > 0 && e.alive) {
        pierce(i, before.strangle[i]);
        powerLog.strangle += before.strangle[i];
      }
      // Oblivion: карта, начатая после наложения, — Doom на того врага.
      if ((before.oblivion?.[i] || 0) > 0 && e.alive) applyDoom(i, before.oblivion[i]);
    });
  };
  // Получение блока — событие: Unmovable (блок карт ×2, пока за ход было меньше N получений блока от карт;
  // превью мода уже удвоено, если сила лежала с начала хода), Juggernaut (урон случайному врагу).
  const gainBlock = (amount, fromCard = false) => {
    if (!(amount > 0)) return;
    let a = amount;
    if (fromCard) {
      const shown = (pwStart.UNMOVABLE || 0) > 0 ? 2 : 1;
      const now = blockEvents < (pw.UNMOVABLE || 0) ? 2 : 1;
      a = Math.floor((a / shown) * now);
      blockEvents += 1;
      // Shadowmeld: блок ×2^N (ModifyBlockMultiplicative) — превью мода уже учло силу из начала хода.
      const meld = (pw.SHADOWMELD || 0) - (pwStart.SHADOWMELD || 0);
      if (meld > 0) a *= 2 ** meld;
      // Vambrace / Pael's Legion: блок первой карты с блоком ×2 — превью мода удваивает все, пока не сработало.
      if (blockDouble && a > 0) {
        if (blockDouble.done) a = Math.floor(a / 2);
        else {
          blockDouble.done = true;
          relicNote(blockDouble.r, Math.floor(a / 2));
        }
      }
    }
    blockGained += a;
    if ((pw.JUGGERNAUT || 0) > 0 && st.some((e) => e.alive)) {
      if (st.filter((e) => e.alive).length > 1 && !randomMulti.includes("Juggernaut")) randomMulti.push("Juggernaut");
      orbRandom(pw.JUGGERNAUT);
      powerLog.juggernaut += pw.JUGGERNAUT;
    }
  };
  // Добор посреди хода от сил (Battle Trance: NoDraw — больше не добирать).
  // Добранные в ход карты (AfterCardDrawn): Corrosive Wave — яд всем врагам за каждую.
  const onDrawn = (got) => {
    // Hellraiser: добранный Strike сразу играется (случайная цель) — ожидание по доле Strike в колоде добора.
    if ((pw.HELLRAISER || 0) > 0 && player.strikeAvg && got > 0) {
      const dmg = got * player.strikeAvg.share * (player.strikeAvg.damage + strength);
      if (dmg > 0) {
        if (!randomMulti.includes("Hellraiser")) randomMulti.push("Hellraiser");
        orbRandom(dmg);
      }
    }
    if (!((pw.CORROSIVE_WAVE || 0) > 0)) return;
    for (let k = 0; k < got; k += 1) st.forEach((e) => {
      if (!e.alive) return;
      if (e.artifact > 0) e.artifact -= 1;
      else e.poison += pw.CORROSIVE_WAVE + (snecko ? snecko.value : 0);
    });
  };
  const drawMore = (n) => {
    if ((pw.NO_DRAW || 0) > 0 || noMidDraw || !(n > 0)) return;
    const got = Math.max(0, Math.min(n, handLimit - handNow()));
    drawnNow += got;
    extraDraws += got;
    onDrawn(got);
  };
  // Сожжённые карты (AfterCardExhausted): Feel No Pain — блок, Dark Embrace — добор.
  const onExhaust = (list) => {
    for (let k = 0; k < list.length; k += 1) {
      if ((pw.FEEL_NO_PAIN || 0) > 0) {
        gainBlock(pw.FEEL_NO_PAIN);
        powerLog.feelNoPain += pw.FEEL_NO_PAIN;
      }
      if ((pw.DARK_EMBRACE || 0) > 0 && !list[k].ethereal) drawMore(pw.DARK_EMBRACE);
      // Реликвии на сожжение: Charon's Ashes — урон всем, Forgotten Soul — случайному, Joss Paper — счёт к
      // добору в конце хода, Burning Sticks — копия первого сожжённого навыка в руку.
      for (const x of relRun) {
        const kind = x.rule.kind;
        if (kind === "onExhaust") relicFx(x, x.rule.fx, x.value);
        else if (kind === "exhaustDraw") x.count += 1;
        else if (kind === "copyFirstSkillExhaust" && !x.used && list[k].type === "Skill") {
          x.used = true;
          madeCards += 1;
          relicNote(x.r, 1);
        }
      }
    }
  };
  const isSly = (h) => h.sly || slyGranted.has(h.index);
  const freeInHand = (c) => hand.filter((h) => h.index !== c.index && !doneIdx.has(h.index) && !burned.includes(h)
    && !discarded.includes(h) && !autoPlayed.includes(h) && !transformed.includes(h));
  // Созданная в бой карта (AfterCardGeneratedForCombat): Pillar of Creation — блок, Arsenal — Сила.
  const onGenerated = (n = 1) => {
    for (let k = 0; k < n; k += 1) {
      if ((pw.PILLAR_OF_CREATION || 0) > 0) gainBlock(pw.PILLAR_OF_CREATION);
      for (const x of relRun) if (x.rule.kind === "onGenerate" && !x.used) {
        x.used = true;
        relicFx(x, "block", x.value);
      }
      if ((pw.ARSENAL || 0) > 0) {
        strength += pw.ARSENAL;
        strengthPerm += pw.ARSENAL;
      }
    }
  };
  // Vigor: прибавка ко всем ударам первой Атаки, потом сгорает. Превью мода уже включает Vigor из начала хода
  // в каждую атаку руки — поправка для второй и дальше.
  const vigorShown = pwStart.VIGOR || 0;
  const takeVigor = (computed) => {
    const now = pw.VIGOR || 0;
    pw.VIGOR = 0;
    return computed ? now : now - vigorShown;
  };
  // Токен-атака, созданная картой и сразу сыгранная (Minion Strike от Begone).
  const tokenAttack = (name, base, draw) => {
    const t = pickTarget();
    if (t === null) return null;
    const before = beforeOf();
    hit(t, base + takeVigor(true), 1, true, false, penMult() * (minionDouble ? 2 : 1), true);
    attacksDone += 1;
    played += 1;
    onCardPlayed(before, "Attack");
    onExhaust([{ ethereal: false }]);
    drawMore(draw);
    const step = { card: name, target: enemies[t].name, generated: true };
    if (enemies.length > 1) {
      step.targetLabel = enemies[t].targetLabel || enemies[t].name;
      step.targetTo = enemies[t].targetTo || enemies[t].name;
    }
    return step;
  };
  const beforeOf = () => ({ afterimage: pw.AFTERIMAGE || 0, serpent: pw.SERPENT_FORM || 0, monologue: pw.MONOLOGUE || 0,
    strangle: st.map((e) => e.strangle || 0), oblivion: st.map((e) => e.oblivion || 0) });
  // Shiv (0 энергии, 4 урона, Атака): Accuracy и Phantom Blades (первый Shiv хода) — прибавкой, как Сила;
  // Fan of Knives — по всем врагам; Lethality — если это первая Атака хода. generated — созданный картой (свой
  // розыгрыш, свои триггеры). Возвращает цель или "all".
  const shivHit = (base, weakOnHit, generated) => {
    const fan = (pw.FAN_OF_KNIVES || 0) > 0;
    const before = generated ? beforeOf() : null;
    const one = fan ? null : pickTarget();
    const targets = fan ? st.map((e, i) => (e.alive ? i : -1)).filter((i) => i >= 0) : one === null ? [] : [one];
    if (!targets.length) return null;
    const amount = base + (pw.ACCURACY || 0) + (shivsPlayed === 0 ? (pw.PHANTOM_BLADES || 0) : 0) + takeVigor(true);
    const shivMult = (lethality && lethality.inPreview && attacksDone === 0 ? lethality.mult : 1) * penMult();
    for (const i of targets) hit(i, amount, 1, true, false, shivMult, true);
    if (weakOnHit) for (const i of targets) applyWeak(i, weakOnHit);
    shivsPlayed += 1;
    shivsExhausted += 1;
    attacksDone += 1;
    if (generated) {
      played += 1;
      onCardPlayed(before, "Attack", true);
    }
    return fan ? "all" : targets[0];
  };

  // computed — урон посчитан нами (Shiv), а не взят из превью мода: модификаторы сил игрока ещё не в нём.
  // Уязвимость цели из снимка уже в уроне мода; прибавку этого хода (Сила, закалка) умножаем на неё сами.
  const startVuln = (e) => (e.hadVuln ? (e.debil0 ? 2 * (VULN_MULT + (pwStart.CRUELTY || 0) / 100) - 1 : VULN_MULT + (pwStart.CRUELTY || 0) / 100) : 1);
  const hit = (i, amountPerHit, hits, isAttack, raw = false, extraMult = 1, computed = false) => {
    const e = st[i];
    if (!e.alive) return;
    // Уязвимость (+Cruelty: +N% к множителю атак). Превью мода уже учло Уязвимость, что висела до хода, и
    // Cruelty из начала хода; наш расчёт (Shiv) — нет.
    let vm = 1;
    if (!raw) {
      const cr = isAttack ? (pw.CRUELTY || 0) / 100 : 0;
      const cr0 = isAttack ? (pwStart.CRUELTY || 0) / 100 : 0;
      // Debilitate: множитель Уязвимости к атакам m → 2m − 1 (превью мода знает Debilitate из снимка).
      const vNow = isAttack && e.debil ? 2 * (VULN_MULT + cr) - 1 : VULN_MULT + cr;
      const vStart = isAttack && e.debil0 ? 2 * (VULN_MULT + cr0) - 1 : VULN_MULT + cr0;
      if (e.vuln && !e.hadVuln) vm = vNow;
      else if (e.hadVuln) vm = computed ? vNow : vNow / vStart;
    }
    let mult = vm * extraMult * (computed && isAttack ? selfWeakMult : 1);
    // Tracking (TrackingPower): ×(1 + N/100) атаке по цели со Слабостью — если превью это ещё не учло.
    if (isAttack && !raw && (pw.TRACKING || 0) > 0 && (e.weak || e.hadWeak)
      && (computed || !((pwStart.TRACKING || 0) > 0 && e.hadWeak))) mult *= 1 + pw.TRACKING / 100;
    if (e.slow0 !== null && isAttack) mult *= (1 + 0.1 * (e.slow0 + played)) / (1 + 0.1 * e.slow0);
    const tender = raw ? 0 : (pfx.tender || 0) * played;
    // Удар Osty: Сила игрока не прибавляется (дилер — Osty); Calcify, полученный в ходу, — прибавкой.
    const bonus = raw ? 0 : ostyDealing ? (pw.CALCIFY || 0) - (pwStart.CALCIFY || 0) : computed ? strength + startStrength : strength * (isAttack ? selfWeakMult * startVuln(e) : 1);
    for (let h = 0; h < hits && e.alive; h += 1) {
      if (isAttack && !raw && !ostyDealing) e.hitsTaken += 1;
      // Потолок урона за удар (Hard To Kill, Intangible) — последним, как ModifyDamageCap в игре.
      let dmg = Math.min(e.hitCap, Math.floor(Math.max(0, amountPerHit + bonus - tender) * mult));
      if (isAttack && dmg > 0 && e.hive) hiveAdded += e.hive;
      // Reaper Form (AfterDamageGiven): урон атаки (вместе с погашенным блоком) — столько же Doom цели.
      const reaperDoom = isAttack && !raw && dmg > 0 && (pw.REAPER_FORM || 0) > 0 ? dmg * pw.REAPER_FORM : 0;
      const absorbed = Math.min(e.block, dmg);
      e.block -= absorbed;
      dmg -= absorbed;
      // Burrowed: сломан весь блок — враг оглушён (AfterBlockBroken → Stun).
      if (e.burrowed && absorbed > 0 && e.block === 0) {
        e.stunned = true;
        e.burrowed = false;
      }
      // Hand Drill: сломанный блок врага — Уязвимость (Artifact снимает).
      if (handDrill && absorbed > 0 && e.block === 0) {
        if (e.artifact > 0) e.artifact -= 1;
        else {
          e.vulnAmt += handDrill.value;
          if (!e.hadVuln) e.vuln = true;
          relicNote(handDrill.r, handDrill.value);
        }
      }
      // The Boot: удар атакой, снимающий 1–4 HP, снимает 5 (ModifyHpLostAfterOstyLate).
      if (boot && isAttack && !raw && dmg >= 1 && dmg < boot.min) dmg = boot.min;
      // Concoct (ConcoctPower.AfterDamageGiven): непогашенный урон атаки → яд цели (Artifact снимает).
      if (isAttack && !raw && dmg > 0 && (pw.CONCOCT || 0) > 0 && e.hp > dmg) {
        if (e.artifact > 0) e.artifact -= 1;
        else e.poison += pw.CONCOCT + (snecko ? snecko.value : 0);
      }
      // Envenom (EnvenomPower.AfterDamageGiven): непогашенный урон атаки → яд цели (Artifact снимает).
      if (isAttack && !raw && dmg > 0 && (pw.ENVENOM || 0) > 0 && e.hp > dmg) {
        if (e.artifact > 0) e.artifact -= 1;
        else {
          e.poison += pw.ENVENOM + (snecko ? snecko.value : 0);
          powerLog.envenom += pw.ENVENOM;
        }
      }
      let real = Math.min(e.hp, dmg);
      if (real >= 1 && e.slippery > 0) {
        real = 1;
        e.slippery -= 1;
      }
      if (real > 0 && e.buffer > 0) {
        real = 0;
        e.buffer -= 1;
      }
      real = Math.min(real, e.turnCap);
      if (Number.isFinite(e.turnCap)) e.turnCap -= real;
      e.hp -= real;
      e.dealt += real;
      if (isAttack && e.thorns) thornsTaken += e.thorns;
      if (reaperDoom > 0 && e.hp > 0) applyDoom(i, reaperDoom);
      // Sic 'Em: удар Osty по цели с Sic 'Em — призыв (AfterDamageGiven).
      if (ostyDealing && e.sicEm > 0) summonOsty(e.sicEm);
      // Monarch's Gaze: каждый удар атакой — −N Силы цели до конца её хода.
      if (isAttack && !raw && (pw.MONARCHS_GAZE || 0) > 0) {
        if (e.artifact > 0) e.artifact -= 1;
        else e.wail += pw.MONARCHS_GAZE;
      }
      if (real > 0 && e.curlUp) {
        e.block += e.curlUp;
        e.curlUp = 0;
      }
      if (!e.wasHit && e.skittish) e.block += e.skittish;
      e.wasHit = true;
      if (real > 0 && e.asleep > 0) e.woke = true;
      // Slumber: каждый удар по HP −1, на 0 — проснётся (Stun → WakeUpMove).
      if (real > 0 && e.slumber > 0) {
        e.slumber -= 1;
        if (e.slumber <= 0) e.woke = true;
      }
      if (e.hp <= 0) {
        e.alive = false;
        // Crab Rage: смерть краба — выживший получает силу и 99 блока сразу.
        st.forEach((o, j) => {
          if (j !== i && o.alive && o.rage) {
            o.rage = false;
            o.rageStr += 6;
            o.block += 99;
            raged.push(j);
          }
        });
      } else if (real > 0 && e.stunAt > 0 && e.hp <= e.stunAt) {
        // Plow/Shriek: непрогнанный урон довёл до порога — оглушение, ход врага пропал.
        e.stunned = true;
        e.stunAt = 0;
      }
    }
  };

  let shivPlays = [];
  let attacksDone = 0;
  const lethality = player.lethality || null;
  const applyCard = (c, replay = false, auto = false) => {
    // Armaments улучшил эту карту раньше в ходу — числа улучшенной (мод 0.3.10: hand[].upgrade).
    if (!c.potion && upgradedIdx.has(c.index) && c.upVariant) c = c.upVariant;
    // Seeking Edge, полученный в ходу: Sovereign Blade бьёт всех (TargetType по силе).
    if (c.sovereignBlade && !c.aoe && (pw.SEEKING_EDGE || 0) > 0) c = { ...c, aoe: true };
    // Osty мёртв (Bone Shards/Sacrifice раньше в ходу, или не призван): атака Osty и Sacrifice — без эффекта
    // (Osty.CheckMissingWithAnim); High Five без Osty не играется — порядок невозможен.
    if (!c.potion && (c.ostyAttack || c.sacrifice) && ostyHp <= 0) {
      if (c.needsOsty && !replay) forcedBurn = true;
      c = { ...c, perHit: null, block: 0, vuln: 0, killsOsty: false, sacrifice: false };
    }
    if (!c.potion) doneIdx.add(c.index);
    if (c.potion) potions += 1;
    else if (!slyPlayed.includes(c) && !replay && !c.returnsToHand) fromHand += 1;
    let shivPlay = null;
    // До розыгрыша: триггеры BeforeCardPlayed и Burst (ModifyCardPlayCount считается до эффектов карты).
    const before = c.potion ? null : beforeOf();
    // BeforeCardPlayed: Danse Macabre — блок за карту ценой ≥ 2; Spirit of Ash — блок за Ethereal; Storm — сколько
    // Lightning даст эта Сила.
    if (!c.potion && c.type === "Power") stormBefore.set(c, pw.STORM || 0);
    if (!c.potion && !replay) gravityBefore.set(c, pw.GRAVITY || 0);
    if (!c.potion) {
      if ((pw.DANSE_MACABRE || 0) > 0 && c.cost >= 2) gainBlock(pw.DANSE_MACABRE);
      if ((pw.SPIRIT_OF_ASH || 0) > 0 && c.ethereal) gainBlock(pw.SPIRIT_OF_ASH);
    }
    const burstBefore = !c.potion && !replay && c.type === "Skill" ? (pw.BURST || 0) : 0;
    // One-Two Punch: следующая Атака — дважды (ModifyCardPlayCount).
    const twiceBefore = !c.potion && !replay && c.type === "Attack" ? (pw.ONE_TWO_PUNCH || 0) : 0;
    // Реликвии до розыгрыша: Intimidating Helmet (карта за ≥2 энергии — блок), Throwing Axe (первая карта боя
    // — дважды), Unsettling Lamp (дебаффы первой карты с дебаффами ×2).
    let axeBefore = false;
    let lampNow = 1;
    if (!c.potion && !replay && !auto) {
      for (const x of relRun) {
        if (x.rule.kind === "costAtLeast" && x.rule.before && num(c.cost) >= x.n) relicFx(x, "block", x.value);
        if (x.rule.kind === "costAtLeast" && !x.rule.before && num(c.cost) >= x.n) relicNote(x.r, x.value);
        if (x.rule.kind === "replayFirst" && !x.used) {
          x.used = true;
          axeBefore = true;
          relicNote(x.r, 1);
        }
        if (x.rule.kind === "firstDebuffDouble" && !x.used && (c.vuln > 0 || c.weak > 0 || c.poison > 0 || c.doom > 0 || c.wail > 0)) {
          x.used = true;
          lampNow = 2;
          relicNote(x.r, 1);
        }
      }
    }
    if (c.potion) {
      // Reptile Trinket: +3 Силы на ход за зелье; Belt Buckle: зелий не осталось — +2 Ловкости.
      for (const x of relRun) {
        if (x.rule.kind === "onPotion") relicFx(x, "str", x.value);
        if (x.rule.kind === "lastPotionDex" && potions >= num(player.potionCount)) relicFx(x, "dex", x.value);
      }
    }
    let ruptureGain = 0;
    let choiceText = null;
    // Силы карты — в момент розыгрыша (до Shiv той же карты: Fan of Knives даёт силу, потом Shiv).
    for (const g of c.powerGains || []) {
      powerGained.push(g);
      if (g.scope === "target" || g.after) continue; // Strangle/Mangle — на цель, ниже; after — после эффектов
      pw[g.key] = (pw[g.key] || 0) + g.amount;
      if (g.key === "ANTICIPATE" || g.key === "FADE") dexNow += g.amount;
      if (g.key === "PANACHE") panache.push({ dmg: g.amount, left: 5, skip: true });
    }
    // Friendship: −Сила себе (до конца боя).
    if (c.strength < 0) {
      strength += c.strength;
      strengthPerm += c.strength;
    }
    if (c.strength > 0) {
      // Ruined Helmet: первое получение Силы за бой ×2.
      const helmet = relOf("firstStrengthDouble");
      if (helmet) {
        helmet.used = true;
        strength += c.strength;
        if (!c.potion) strengthPerm += c.strength;
        relicNote(helmet.r, c.strength);
      }
      strength += c.strength;
      // StrengthPower — до конца боя (Inflame, Brand); у зелий — тоже, но зелье в будущее не считаем.
      if (!c.potion) strengthPerm += c.strength;
    } else if (c.isPower && !c.perHit && !(c.powerGains || []).some((g) => !TURN_ONLY.has(g.key))) powers += 1;
    // Сыгранный и сожжённый статус/проклятие больше не придёт в руку — колода чище.
    if ((c.type === "Status" || c.type === "Curse") && c.exhausts && !c.endTurn) thinned += 1;
    const isAttack = c.type === "Attack";
    const t = !c.aoe && (c.perHit || c.vuln || c.weak || c.doom || c.poison || c.shivs || c.malaise || c.knifeTrap || c.noEscape || c.shrink || c.demise
      || (c.powerGains || []).some((g) => g.scope === "target")) ? pickTarget(c) : null;
    if (facing && t !== null) {
      if (facing === "Right" && hasPower(enemies[t], /BACK_ATTACK_LEFT/i)) facing = "Left";
      else if (facing === "Left" && hasPower(enemies[t], /BACK_ATTACK_RIGHT/i)) facing = "Right";
    }
    if (c.sandEscape) escapes += c.sandEscape;
    const debuffTargets = c.aoe ? st.map((_, i) => i) : t !== null ? [t] : [];
    if (c.summon > 0) summonOsty(c.summon);
    if (c.ostyHeal > 0 && ostyHp > 0) ostyHp = Math.min(ostyMax, ostyHp + c.ostyHeal);
    // Клинок в руку: Summon Forth возвращает все, первая закалка боя создаёт новый (созданная карта). Рука полна
    // (10) — клинок в неё не попадёт, такой план невозможен.
    if (outBlades.length && !bladesCame && (outBlades[0].needsBlade === "summon" ? c.summonsBlade : c.forge > 0)) {
      bladesCame = true;
      if (handNow() + outBlades.length > handLimit && cards.some((x) => x.needsBlade)) forcedBurn = true;
      generatedNow += outBlades.length;
      if (outBlades[0].needsBlade === "forge") onGenerated(1);
    }
    if (c.beat && t !== null) forged += c.beat.extra * st[t].hitsTaken + Math.max(0, num(c.beat.vs[t], c.beat.base) - c.beat.base);
    if (c.forge) forged += c.forge;
    if (c.sovereignBlade) bladesHit.add(c.index);
    // Закалка — в базу урона: на неё действуют Слабость игрока, Уязвимость цели и Conqueror, как на всю карту.
    const blade = (i) => (c.sovereignBlade && forged ? Math.floor(forged * selfWeakMult * startVuln(st[i])
      * (hasPower(enemies[i], /CONQUEROR/i) && !st[i].conqueredNow ? 2 : 1)) : 0);
    if (c.sovereignBlade && forged) forgeUsed = true;
    // Lethality (LethalityPower): ×(1 + N/100) только первой Атаке хода. Превью мода даёт его каждой атаке
    // руки, пока атак не было, — у второй и дальше множитель снимаем.
    const lethalScale = isAttack && lethality && lethality.inPreview && attacksDone > 0 ? 1 / lethality.mult : 1;
    // Удар Osty Vigor игрока не берёт и не тратит (VigorPower: Owner != dealer).
    const vigorAdj = isAttack && c.perHit && !c.potion && !c.shivCard && !c.ostyAttack ? takeVigor(false) : 0;
    // Unleash/Protector: HP (макс. HP) Osty изменилось с момента снимка — столько же к урону.
    const ostyAdj = c.ostyScale === "hp" ? ostyHp - ostyHp0 : c.ostyScale === "max" ? ostyMax - ostyMax0 : 0;
    // Conqueror (наложенный в этом ходу): Sovereign Blade по этой цели ×2 (превью мода его ещё не знает).
    const conq = (i) => (c.sovereignBlade && st[i].conqueredNow ? 2 : 1);
    const penScale = isAttack && !c.potion ? penPreviewScale() : 1;
    // Lethality, полученная в этом ходу: ×(1 + N/100) первой Атаке хода (превью мода её ещё не знает).
    const lethalNow = isAttack && !c.potion && !lethality && (pw.LETHALITY || 0) > 0 && attacksDone === 0 ? 1 + pw.LETHALITY / 100 : 1;
    // Hang: урон Hang по цели ×N (HangPower цели; превью мода — с N из снимка).
    const hangScale = c.hang && t !== null ? Math.max(1, st[t].hang) / Math.max(1, st[t].hang0) : 1;
    const cardScale = lethalScale * penScale * lethalNow * hangScale;
    // One For All, полученная в ходу: +N атакам за 0 энергии (превью мода её ещё не знает).
    const ofaAdj = isAttack && !c.potion && c.cost === 0 ? (pw.ONE_FOR_ALL || 0) - (pwStart.ONE_FOR_ALL || 0) : 0;
    const gigaF = isAttack && !c.potion ? ((pw.GIGANTIFICATION || 0) > 0 ? 3 : 1) / gigaShown : 1;
    const dmgOf = (i) => Math.max(0, ((cardScale === 1 ? c.perHit[i] : Math.round(c.perHit[i] * cardScale)) + blade(i) + vigorAdj + ofaAdj
      + (ostyAdj ? Math.floor(ostyAdj * (st[i].hadVuln ? VULN_MULT : 1)) : 0)) * conq(i) * gigaF);
    // Expose: снять весь блок и Artifact цели до Уязвимости.
    if (c.expose && t !== null && st[t].alive) {
      st[t].block = 0;
      st[t].artifact = 0;
    }
    if (c.shivCard) shivHit(c.shivBase, 0, false);
    // Fiend Fire: сжечь всю руку, удар за каждую сожжённую карту. Карта плана, которую ещё играть, сгорит —
    // такой порядок невозможен.
    let hitsNow = c.hits;
    // Rattle: по удару за каждую атаку Osty раньше в этом ходу.
    if (c.rattle) hitsNow += ostyAttacks;
    // Dismantle: второй удар — если цель Уязвима.
    if (c.dismantle) hitsNow = t !== null && (st[t].vuln || st[t].hadVuln) ? 2 : 1;
    if (c.exhaustHand === "all") {
      const gone = freeInHand(c);
      if (gone.some((h) => playedSet.has(h.index))) forcedBurn = true;
      burned.push(...gone);
      thinned += gone.filter((h) => (h.type === "Status" || h.type === "Curse") && !h.ethereal).length;
      onExhaust(gone);
      hitsNow = gone.length;
    }
    const aliveBefore = st.map((e) => e.alive);
    // Misery: дебаффы цели до удара — потом всем остальным врагам.
    const miserySnap = c.misery && t !== null ? { ...st[t] } : null;
    ostyDealing = Boolean(c.ostyAttack);
    // Capture Spirit: урон мимо блока (Unblockable | Unpowered).
    if (c.unblockableHit && c.perHit && t !== null) pierce(t, dmgOf(t));
    // Урон карты с дебаффом идёт до наложения дебаффа (как у Bash).
    else if (c.perHit && !c.shivCard) {
      // Урон зелий — ValueProp.Unpowered (Fire Potion): без Силы и Уязвимости.
      if (hitsNow <= 0) { /* Fiend Fire без карт в руке — урона нет */ } else if (c.aoe) st.forEach((_, i) => hit(i, dmgOf(i), hitsNow, isAttack, Boolean(c.potion)));
      else if (c.random) {
        const alive = st.map((e, i) => (e.alive ? i : -1)).filter((i) => i >= 0);
        if (alive.length === 1) hit(alive[0], dmgOf(alive[0]), hitsNow, isAttack);
        else if (alive.length > 1) {
          // Случайные цели (TargetingRandomOpponents): в среднем удары поровну; остаток — по порядку целей.
          randomMulti.push(c.name);
          const order = priorityOrder.filter((i) => alive.includes(i));
          const per = Math.floor(c.hits / order.length);
          order.forEach((i, k) => {
            const n = per + (k < c.hits % order.length ? 1 : 0);
            if (n > 0) hit(i, dmgOf(i), n, isAttack);
          });
        }
      } else if (t !== null) {
        hit(t, dmgOf(t), hitsNow, isAttack, Boolean(c.potion));
        // Omnislice: весь урон по цели (с избытком) — остальным врагам (Unpowered).
        if (c.omnislice) st.forEach((e, i) => { if (i !== t && e.alive) hit(i, dmgOf(t), 1, false, true); });
      }
      // Feed: убил цель — +макс. HP (и столько же HP).
      if (c.feedMaxHp > 0 && t !== null && aliveBefore[t] && !st[t].alive) maxHpGain += c.feedMaxHp;
      // Echoing Slash: за каждое убийство повтора — ещё повтор по всем живым.
      if (c.echo) {
        // Счётчик как в OnPlay: каждый удар −1, каждое убийство +1.
        let pending = st.filter((e, i) => !e.alive && aliveBefore[i]).length;
        while (pending > 0 && st.some((e) => e.alive)) {
          pending -= 1;
          const aliveNow = st.map((e) => e.alive);
          st.forEach((_, i) => hit(i, dmgOf(i), 1, isAttack));
          pending += st.filter((e, i) => !e.alive && aliveNow[i]).length;
        }
      }
    }
    if (c.ostyAttack && c.perHit) ostyAttacks += 1;
    ostyDealing = false;
    if (miserySnap) st.forEach((e, j) => { if (j !== t && e.alive) copyDebuffs(miserySnap, j); });
    // Hang: N цели удваивается (минимум 2) — дебафф, Artifact снимает.
    if (c.hang && t !== null && st[t].alive) {
      if (st[t].artifact > 0) st[t].artifact -= 1;
      else {
        st[t].hang += Math.max(2, st[t].hang);
        onDebuff(t);
      }
    }
    if (isAttack && !c.shivCard) attacksDone += 1;
    for (const i of debuffTargets) {
      if (!st[i].alive) continue;
      // Doom/яд — тоже дебаффы: Artifact их снимает.
      for (const [amount, key] of [[c.doom * lampNow, "doom"], [c.poison * lampNow, "poison"]]) {
        if (!(amount > 0)) continue;
        if (key === "poison" && c.poisonRepeat > 1) continue; // случайные цели — ниже
        if (key === "doom") {
          applyDoom(i, amount);
          continue;
        }
        if (st[i].artifact > 0) st[i].artifact -= 1;
        else {
          st[i][key] += amount + (key === "poison" && snecko ? snecko.value : 0);
          onDebuff(i);
        }
      }
      for (const [amount, flag, had, amt] of [[c.vuln * lampNow, "vuln", "hadVuln", "vulnAmt"], [c.weak * lampNow, "weak", "hadWeak", "weakAmt"]]) {
        if (!(amount > 0)) continue;
        if (st[i].artifact > 0) {
          st[i].artifact -= 1; // Artifact снимает дебафф
          continue;
        }
        st[i][amt] += amount;
        if (!st[i][had]) st[i][flag] = true;
        onDebuff(i);
        // Vicious: добор за каждое наложение Уязвимости игроком.
        if (flag === "vuln" && !c.potion && (pw.VICIOUS || 0) > 0) drawMore(pw.VICIOUS);
      }
    }
    // Яд случайным врагам N раз (Bouncing Flask): в среднем поровну; один враг — точно.
    if (c.poison > 0 && c.poisonRepeat > 1) {
      const alive = st.map((e, i) => (e.alive ? i : -1)).filter((i) => i >= 0);
      if (alive.length > 1) randomMulti.push(c.name);
      const order = priorityOrder.filter((i) => alive.includes(i));
      order.forEach((i, k) => {
        const n = Math.floor(c.poisonRepeat / order.length) + (k < c.poisonRepeat % order.length ? 1 : 0);
        for (let a = 0; a < n; a += 1) {
          if (st[i].artifact > 0) st[i].artifact -= 1;
          else st[i].poison += c.poison * lampNow + (snecko ? snecko.value : 0);
        }
      });
    }
    // Sacrifice: блок = 3 × макс. HP Osty сейчас (+модификаторы блока из превью мода и Ловкость хода).
    if (c.sacrifice && ostyHp > 0) gainBlock(Math.max(0, 3 * ostyMax + (c.sacPreview > 0 ? c.sacPreview - 3 * ostyMax0 : 0) + dexNow), true);
    if (c.block > 0) {
      if (c.potion) blockGained += c.block;
      else {
        const shown = (pwStart.UNMOVABLE || 0) > 0 ? 2 : 1;
        // Fasten, полученный в ходу: +N блока картам Defend (превью мода знает только силу из начала хода);
        // No Block (Panic Button): блок карт — 0.
        const fasten = c.isDefend ? (pw.FASTEN || 0) - (pwStart.FASTEN || 0) : 0;
        const noBlock = (pw.NO_BLOCK || 0) > 0 && !((pwStart.NO_BLOCK || 0) > 0);
        if (!noBlock) gainBlock(Math.max(0, c.block / shown + dexNow + fasten - (pfx.tender || 0) * played) * shown, true);
      }
    }
    // Звёзды: Child of the Stars — блок за потраченные; Black Hole — урон всем за трату и за получение.
    if (!c.potion && (c.starCost || 0) > 0) {
      // Galactic Dust: каждые 10 потраченных звёзд — блок; Mini Regent: первая трата за ход — +1 Силы.
      for (const x of relRun) {
        if (x.rule.kind === "starsBlock") {
          const before = Math.floor(x.count / x.n);
          x.count += c.starCost;
          const fired = Math.floor(x.count / x.n) - before;
          if (fired > 0) relicFx(x, "block", fired * x.value);
        } else if (x.rule.kind === "starsStr" && !x.used) {
          x.used = true;
          relicFx(x, "str", x.value);
        }
      }
      if ((pw.CHILD_OF_THE_STARS || 0) > 0) gainBlock(pw.CHILD_OF_THE_STARS * c.starCost);
      if ((pw.BLACK_HOLE || 0) > 0) st.forEach((_, i) => hit(i, pw.BLACK_HOLE, 1, false, true));
    }
    if (!c.potion && (c.starGain || 0) > 0 && (pw.BLACK_HOLE || 0) > 0) st.forEach((_, i) => hit(i, pw.BLACK_HOLE, 1, false, true));
    // Parry, полученный в этом ходу: Sovereign Blade даёт блок = Parry (превью — только Parry из начала хода).
    if (c.sovereignBlade && (pw.PARRY || 0) > (pwStart.PARRY || 0)) gainBlock(pw.PARRY - (pwStart.PARRY || 0), true);
    if (c.dexterity > 0) {
      dexNow += c.dexterity;
      if (c.isPower) dexPerm += c.dexterity;
    }
    // Piercing Wail: −Сила всем врагам на этот ход (дебафф: Artifact снимает).
    if (c.wail > 0) st.forEach((e) => {
      if (!e.alive) return;
      if (e.artifact > 0) e.artifact -= 1;
      else e.wail += c.wail;
    });
    // Strangle: на цель, после урона карты (PowerCmd.Apply после DamageCmd).
    // Mangle: −N Силы цели до конца хода (TemporaryStrengthPower, дебафф — Artifact снимает); Conqueror — метка.
    for (const g of c.powerGains || []) {
      if (g.scope !== "target" || g.after || t === null) continue;
      applyTargetPower(t, g);
    }
    // No Escape: Doom = база + 5 за каждые 10 Doom цели (CalculatedDoom).
    if (c.noEscape && t !== null) applyDoom(t, c.noEscape.base + c.noEscape.extra * Math.floor(st[t].doom / c.noEscape.threshold));
    // Созданные Shiv (Shiv.CreateInHand): играются сразу за картой; в руку попадают только те, что влезли до
    // лимита (лишние — в сброс). Hidden Daggers+ создаёт улучшенные (+2 урона, Shiv.OnUpgrade).
    const shivsMade = Math.min(c.shivs || 0, Math.max(0, handLimit - handNow()));
    const madeBase = (c.id === "CARD.HIDDEN_DAGGERS" && c.upgraded) || c.shivUpgraded ? 6 : 4;
    for (let k = 0; k < shivsMade; k += 1) {
      onGenerated(1);
      const target = shivHit(madeBase, c.shivWeak, true);
      if (target === null) break;
      if (shivPlay && shivPlay.target === target) shivPlay.count += 1;
      else {
        if (shivPlay) shivPlays.push(shivPlay);
        shivPlay = { target, count: 1 };
      }
    }
    if (shivPlay) shivPlays.push(shivPlay);
    if (c.draw > 0 && !c.potion) {
      const got = (pw.NO_DRAW || 0) > 0 ? 0 : Math.max(0, Math.min(c.draw - (replay ? num(c.enchDraw) : 0), handLimit - handNow()));
      drawnNow += got;
      onDrawn(got);
      // Speedster (AfterCardDrawn, не добор руки): урон всем за каждую добранную карту.
      if ((pw.SPEEDSTER || 0) > 0) for (let k = 0; k < got; k += 1) st.forEach((_, i) => hit(i, pw.SPEEDSTER, 1, false, true));
    }
    if (c.orb) playOrbs(c);
    if (c.exhaustHand && c.exhaustHand !== "all") {
      const gone = hand.filter((h) => h.index !== c.index && !playedSet.has(h.index) && h.type !== "Attack"
        && !burned.includes(h));
      burned.push(...gone);
      for (let k = 0; k < gone.length; k += 1) gainBlock(c.exhaustBlock, true);
      onExhaust(gone);
      // Статус/проклятие без Ethereal больше не придёт (Ethereal и так сгорит в конце хода).
      thinned += gone.filter((h) => (h.type === "Status" || h.type === "Curse") && !h.ethereal).length;
    }
    if (!c.hasNumbers && !c.isPower) unknown += 1;
    if (c.type === "Skill" && !replay) skills += 1;
    if (!c.potion && !replay) played += 1;
    // Galvanic (у врага): сыгранная Сила с Galvanized — N урона тебе (Unpowered, по блоку, сразу).
    if (galvanic === null) galvanic = st.reduce((sum, e) => sum + e.galvanic, 0);
    if (!c.potion && !replay && c.type === "Power" && galvanic > 0 && (!c.affliction || /GALVANIZED/i.test(c.affliction))) {
      const amount = num(c.afflictionAmount, galvanic);
      const absorbed = Math.min(amount, Math.max(0, num(player.block) + blockGained));
      blockGained -= absorbed;
      selfLoss += amount - absorbed;
      galvanicTaken += amount;
    }
    // Сжечь карту руки на выбор (True Grit+, Burning Pact, Brand): свободная карта вне плана — статус/проклятие
    // (без Ethereal — колода чище), неиграбельная, стартовая, иначе самая слабая. Свободной нет, а карты плана
    // ещё в руке — сгорит одна из них: план невозможен.
    if (c.exhaustChoice && !replay) {
      const free = freeInHand(c).filter((h) => !playedSet.has(h.index));
      const weakest = (list) => list.reduce((a, b) => (cardWorth(b) < cardWorth(a) ? b : a));
      const pick = free.find((h) => h.harmful && !h.ethereal) || free.find((h) => h.harmful) || free.find((h) => !h.playable)
        || free.find((h) => h.basic) || (free.length ? weakest(free) : null);
      if (pick) {
        burned.push(pick);
        if ((pick.type === "Status" || pick.type === "Curse") && !pick.ethereal) thinned += 1;
        onExhaust([pick]);
        choiceText = tr("combat.exhaust", { pick: pick.name });
      } else if (freeInHand(c).length) forcedBurn = true;
    }
    // Случайная карта руки (Thrash, Cinder, True Grit): какая — не знаем, но Feel No Pain/Dark Embrace сработают.
    if (c.randomExhaust && !replay) {
      const pool = freeInHand(c).filter((h) => !c.randomExhaust.attacksOnly || h.type === "Attack");
      if (pool.length) onExhaust([pool[0]]);
    }
    if (c.heal > 0) healed += c.heal;
    if (c.fillDebris && !replay) {
      const n = Math.max(0, handLimit - handNow());
      generatedNow += n;
      debris += n;
      onGenerated(n);
    }
    if (c.makesCards && !replay) {
      const n = Math.min(c.makesCards, Math.max(0, handLimit - handNow()));
      generatedNow += n;
      madeCards += n;
      // Созданная карта за энергию (White Noise — даром): без остатка энергии в этот ход не сыграется.
      if (c.id !== "CARD.WHITE_NOISE") madePaid += n;
      onGenerated(n);
    }
    // Guards: все свободные карты руки (вне плана) → Minion Sacrifice, каждая сразу даёт блок.
    if (c.guards && !replay) {
      const free = freeInHand(c).filter((h) => !playedSet.has(h.index));
      for (const h of free) {
        transformed.push(h);
        gainBlock(c.guards.block + dexNow, true);
        played += 1;
        onExhaust([{ ethereal: false }]);
      }
      if (free.length) choiceText = tr("combat.transform", { free: free.map((h) => h.name).join(", ") });
    }
    // Collision Course: Debris (статус) в руку — созданная карта; в колоду придёт мусор.
    if (c.makesDebris && !replay) {
      generatedNow += c.makesDebris;
      debris += c.makesDebris;
      onGenerated(c.makesDebris);
    }
    // Photon Cut/Glimmer: после добора одна карта руки наверх колоды — нужная, но не сыгранная планом (придёт
    // в следующий ход); нет такой — статус.
    for (let k = 0; k < (replay ? 0 : c.putBack || 0); k += 1) {
      const free = freeInHand(c).filter((h) => !playedSet.has(h.index));
      const keep = free.filter((h) => !h.harmful);
      const pick = keep.length ? keep.reduce((a, b) => (cardWorth(b) > cardWorth(a) ? b : a)) : free[0];
      if (!pick) break;
      transformed.push(pick);
      putBacks += pick.harmful ? 0 : 1;
      choiceText = tr("combat.onTop", { pick: pick.name });
    }
    // Begone: карта руки → Minion Strike (выбор: статус → неиграбельная → стартовая → самая слабая), сразу в ход.
    let tokenStep = null;
    if (c.begone && !replay) {
      const free = freeInHand(c).filter((h) => !playedSet.has(h.index));
      const weakest = (list) => list.reduce((a, b) => (cardWorth(b) < cardWorth(a) ? b : a));
      const pick = free.find((h) => h.harmful) || free.find((h) => !h.playable) || free.find((h) => h.basic) || (free.length ? weakest(free) : null);
      if (pick) {
        transformed.push(pick);
        choiceText = tr("combat.transform2", { pick: pick.name });
        tokenStep = tokenAttack(c.begone.damage > 6 ? "Minion Strike+" : "Minion Strike", c.begone.damage, c.begone.draw);
      } else if (freeInHand(c).length) forcedBurn = true;
    }
    if (c.selfHpLoss) {
      selfLoss += c.selfHpLoss;
      // Потеря HP в свой ход: Demon Tongue — первую за ход лечит; Centennial Puzzle — первая за бой: добор 3;
      // Red Skull — HP ≤ 50% → +3 Силы.
      for (const x of relRun) {
        if (x.rule.kind === "healFirstSelf" && !x.used) {
          x.used = true;
          healed += c.selfHpLoss;
          relicNote(x.r, c.selfHpLoss);
        } else if (x.rule.kind === "selfLossDraw" && !x.used) {
          x.used = true;
          relicFx(x, "draw", x.value);
        } else if (x.rule.kind === "lowHpStr" && !x.used
          && num(player.hp) - selfLoss <= num(player.maxHp) * varNumber({ base: x.r.vars.HpThreshold?.base ?? 50 }) / 100) {
          x.used = true;
          relicFx(x, "str", x.value);
        }
      }
      // Своя потеря HP в свой ход: Inferno — урон всем врагам; Rupture — Сила после карты.
      if ((pw.INFERNO || 0) > 0) {
        st.forEach((_, i) => hit(i, pw.INFERNO, 1, false, true));
        powerLog.inferno += pw.INFERNO;
      }
      if ((pw.RUPTURE || 0) > 0) ruptureGain += pw.RUPTURE;
    }
    if (c.retaliate) retaliate += c.retaliate;
    const step = { card: c.name, target: t !== null && !c.aoe ? enemies[t].name : null };
    // Несколько врагов: цель, которую видно на экране (позиция, HP), или «по всем».
    if (enemies.length > 1 && (c.perHit || c.vuln || c.weak) && (c.aoe || t !== null)) {
      step.targetLabel = c.aoe ? tr("combat.onAll") : enemies[t].targetLabel || enemies[t].name;
      step.targetTo = c.aoe ? tr("combat.toAll") : enemies[t].targetTo || enemies[t].name;
    }
    if (c.energyGain) step.energy = c.energyGain;
    if (c.draw) step.draw = c.draw;
    if (newCardsOf(c) > num(c.draw)) step.newCards = newCardsOf(c) - num(c.draw);
    if (choiceText) step.choice = choiceText;
    if (auto) {
      step.card = `${c.name} (Stampede)`;
      step.generated = true;
      powerLog.stampede.push(c.name);
    }
    if (slyPlayed.includes(c)) step.sly = true;
    if (before && !replay) onCardPlayed(before, c.type, Boolean(c.shivCard));
    // Bone Flute: атака Osty — +2 блока.
    if (c.ostyAttack && !replay) for (const x of relRun) if (x.rule.kind === "ostyBlock" && ostyHp > 0) relicFx(x, "block", x.value);
    if (replay) {
      // Burst: та же карта второй раз в одном розыгрыше — шаг один, «×2».
      const first = stepOf.get(c);
      if (first) {
        first.card = `${c.name} ×2`;
        first.burst = true;
      }
      powerLog.burst.push(c.name);
    } else {
      steps.push(step);
      potionSteps.push(c.potion);
      stepOf.set(c, step);
    }
    // Созданные Shiv — отдельными шагами сразу за картой: «Leading Strike → Shiv ×2».
    for (const sp of shivPlays) {
      const all = sp.target === "all";
      const shivStep = { card: sp.count > 1 ? `Shiv ×${sp.count}` : "Shiv", target: all ? null : enemies[sp.target].name, generated: true, count: sp.count };
      if (all && enemies.length > 1) {
        shivStep.targetLabel = tr("combat.onAll");
        shivStep.targetTo = tr("combat.toAll");
      } else if (enemies.length > 1) {
        shivStep.targetLabel = enemies[sp.target].targetLabel || enemies[sp.target].name;
        shivStep.targetTo = enemies[sp.target].targetTo || enemies[sp.target].name;
      }
      steps.push(shivStep);
      potionSteps.push(false);
    }
    shivPlays = [];
    if (tokenStep) {
      steps.push(tokenStep);
      potionSteps.push(false);
    }
    // Сброс из руки (выбор игрока): карта вне плана — сначала Sly (сыграется даром: AutoPlay SlyDiscard),
    // потом статус/проклятие с эффектом конца хода (не ударит), иначе любая лишняя.
    for (let k = 0; k < (c.discard || 0); k += 1) {
      const free = hand.filter((h) => h.index !== c.index && !playedSet.has(h.index) && !discarded.includes(h) && !burned.includes(h));
      const pick = free.find((h) => isSly(h) && h.playable) || free.find((h) => h.endTurn && h.harmful) || free.find((h) => h.harmful)
        || free.find((h) => !h.retain) || free[0];
      if (!pick) break;
      discarded.push(pick);
      for (const x of relRun) if (x.rule.kind === "onDiscard") relicFx(x, x.rule.fx, x.value);
      if (isSly(pick) && pick.playable) {
        slyPlayed.push(pick);
        applyCard(pick);
      }
    }
    // Armaments: улучшить карту руки. Одна — та карта плана после Armaments, что даёт больше прибавки (урон ×
    // удары + блок; перебор ограничен прибавкой, а не пересчётом плана); Armaments+ — все карты руки.
    if (c.upgradeHand && !replay) {
      const free = freeInHand(c).filter((h) => h.upVariant && !upgradedIdx.has(h.index));
      if (c.upgradeHand === "all") free.forEach((h) => upgradedIdx.add(h.index));
      else {
        const gain = (h) => (h.upVariant.perHit ? Math.max(...h.upVariant.perHit) * h.upVariant.hits : 0) - (h.perHit ? Math.max(...h.perHit) * h.hits : 0)
          + num(h.upVariant.block) - num(h.block);
        const inPlan = free.filter((h) => playedSet.has(h.index)).sort((a, b) => gain(b) - gain(a));
        const pick = inPlan[0] || free.sort((a, b) => gain(b) - gain(a))[0];
        if (pick) upgradedIdx.add(pick.index);
      }
    }
    // Havoc/Cascade: верхние карты колоды добора играются даром (Havoc — сжигается). Порядок колоды скрыт:
    // ожидание урона (случайная цель) и блока по составу колоды добора (пустая — сброс).
    if (c.autoTop > 0 && !replay && player.topAvg) {
      for (let k = 0; k < c.autoTop; k += 1) {
        if (player.topAvg.damage > 0) {
          if (st.filter((e) => e.alive).length > 1 && !randomMulti.includes(c.name)) randomMulti.push(c.name);
          orbRandom(player.topAvg.damage + strength * player.topAvg.attackShare);
        }
        if (player.topAvg.block > 0) gainBlock(player.topAvg.block + dexNow * player.topAvg.blockShare);
        played += 1;
      }
    }
    // Infernal Blade: случайная Атака пула персонажа (Common/Uncommon/Rare) в руку, даром в этот ход — играем
    // сразу по цели: ожидание урона по пулу.
    if (c.randomAttack && !replay && player.poolAttackAvg && t !== null) {
      const a = player.poolAttackAvg;
      hit(t, a.perHit, a.hits, true, false, 1, true);
      attacksDone += 1;
      played += 1;
      onCardPlayed(beforeOf(), "Attack");
    }
    // Stoke: сжечь всю руку; столько же случайных карт пула в руку (Stoke+ — улучшенные) — ценность руки.
    if (c.stoke && !replay) {
      const gone = freeInHand(c);
      if (gone.some((h) => playedSet.has(h.index))) forcedBurn = true;
      burned.push(...gone);
      onExhaust(gone);
      madeCards += gone.length;
    }
    // Primal Force: Атаки руки → Giant Rock (20 урона); Атака плана после него превратится — порядок невозможен.
    if (c.primalForce && !replay) {
      const gone = freeInHand(c).filter((h) => h.type === "Attack");
      if (gone.some((h) => playedSet.has(h.index))) forcedBurn = true;
      transformed.push(...gone);
      madeCards += gone.length;
    }
    // Void Form заканчивает ход (PlayerCmd.EndTurn): карта плана после неё не сыграется — порядок невозможен.
    if (c.endsTurn && !replay && cards.indexOf(c) >= 0 && cards.indexOf(c) < cards.length - 1) forcedBurn = true;
    if (c.killStars > 0 && t !== null && st[t] && !st[t].alive && aliveBefore[t]) killStars += c.killStars;
    if (c.copyToHand > 0 && !replay && (c.id !== "CARD.HEIRLOOM_HAMMER" || freeInHand(c).length)) madeCards += c.copyToHand;
    // Make It So: сыгранная в ходу лежит в сбросе — вернётся на 3-м Навыке.
    if (c.makeItSo && !replay) makeItSoOut.push(c);
    if (c.type === "Skill" && !c.potion && !replay) {
      skillsThisTurn += 1;
      const mis = makeItSoOut.length && skillsThisTurn % makeItSoOut[0].makeItSoEvery === 0;
      if (mis) {
        // Возвращается в руку (0 энергии) — играем сразу по цели.
        const back = makeItSoOut.splice(0, makeItSoOut.length);
        for (const m of back) {
          if (!st.some((e) => e.alive)) break;
          returned.push(m.name);
          applyCard(m, true);
          makeItSoOut.push(m);
        }
      }
    }
    // Demonic Shield: блок = твой текущий блок (+Ловкость: блок карты).
    if (c.demonicShield && !replay) gainBlock(num(player.block) + blockGained + dexNow, true);
    // Сброс всей руки: карты плана, которые ещё играть, сбросятся — такой порядок невозможен. Sly — даром.
    if (c.discardHand && !replay) {
      const gone = freeInHand(c);
      if (gone.some((h) => playedSet.has(h.index))) forcedBurn = true;
      const drawnHeld = drawnNow;
      discarded.push(...gone);
      for (let k = 0; k < gone.length + drawnHeld; k += 1) for (const x of relRun) if (x.rule.kind === "onDiscard") relicFx(x, x.rule.fx, x.value);
      for (const h of gone) if (isSly(h) && h.playable) {
        slyPlayed.push(h);
        applyCard(h);
      }
      if (c.discardHand === "draw") drawMore(gone.length);
      else if (c.discardHand === "shivs") {
        // Добранные раньше карты тоже в руке — тоже станут Shiv (их ценность добора пропадает).
        extraDraws = Math.max(0, extraDraws - drawnHeld);
        const n = Math.min(gone.length + drawnHeld, handLimit);
        for (let k = 0; k < n; k += 1) {
          onGenerated(1);
          if (shivHit(c.stormUp ? 6 : 4, 0, true) === null) break;
        }
      }
    }
    // Hand Trick: Sly до конца хода — Навыку руки вне плана (самый дорогой: сыграется даром при сбросе).
    if (c.grantSly && !replay) {
      const pick = freeInHand(c).filter((h) => h.type === "Skill" && !h.sly && !slyGranted.has(h.index) && h.playable && !playedSet.has(h.index))
        .sort((a, b) => num(b.cost) - num(a.cost))[0];
      if (pick) slyGranted.add(pick.index);
    }
    // Malaise: −X Силы цели (навсегда) и X Слабости; каждое — дебафф (Artifact снимает по одному).
    if (c.malaise > 0 && t !== null && st[t].alive) {
      if (st[t].artifact > 0) st[t].artifact -= 1;
      else st[t].wail += c.malaise;
      applyWeak(t, c.malaise);
    }
    // Knife Trap: все Shiv из сожжённых — по цели (автоигра: каждая — сыгранная карта).
    if (c.knifeTrap && !replay) {
      const n = c.knifeTrap.count + shivsExhausted;
      for (let k = 0; k < n; k += 1) if (shivHit(c.knifeTrap.up ? 6 : 4, 0, true) === null) break;
    }
    for (const g of c.powerGains || []) {
      if (g.key !== "PALE_BLUE_DOT" || replay) continue;
      if (pbdLeft === null) pbdLeft = Math.max(0, 5 - attacksDone);
      pbdDraw += g.amount;
    }
    if (pbdLeft !== null && !pbdFired && pbdDraw > 0 && attacksDone >= pbdLeft) {
      pbdFired = true;
      nextDrawExtra += pbdDraw;
    }
    // После розыгрыша (AfterCardPlayed): Rage — блок за Атаку; Rupture — Сила; сожжённая карта (Exhaust).
    if (c.type === "Attack" && !c.potion && (pw.RAGE || 0) > 0) {
      gainBlock(pw.RAGE);
      powerLog.rage += pw.RAGE;
    }
    if (ruptureGain > 0) {
      strength += ruptureGain;
      strengthPerm += ruptureGain;
    }
    // Corruption: Навыки сжигаются при розыгрыше (ModifyCardPlayResultLocation) — триггеры сожжения.
    const corrupted = (pw.CORRUPTION || 0) > 0 && c.type === "Skill" && !c.exhausts;
    if ((c.exhausts || corrupted) && !c.potion && !replay) onExhaust([c]);
    if (c.howl && !replay) howlsExhausted += 1;
    // Силы, которые ложатся после эффектов карты (Setup Strike — временная Сила, Unrelenting, Battle Trance).
    for (const g of c.powerGains || []) {
      if (!g.after) continue;
      // Sic 'Em / Debilitate — на цель после урона карты.
      if (g.scope === "target") {
        if (t !== null) applyTargetPower(t, g);
        continue;
      }
      if (g.scope === "enemies") {
        // Crush Under / Dying Star: −Сила всем врагам до конца их хода (дебафф — Artifact снимает).
        st.forEach((e) => {
          if (!e.alive) return;
          if (e.artifact > 0) e.artifact -= 1;
          else e.wail += g.amount;
        });
        continue;
      }
      pw[g.key] = (pw[g.key] || 0) + g.amount;
      if (g.key === "SETUP_STRIKE") strength += g.amount;
    }
    if (burstBefore > 0) {
      pw.BURST -= 1;
      applyCard(c, true);
    }
    if (twiceBefore > 0) {
      pw.ONE_TWO_PUNCH -= 1;
      powerLog.twice.push(c.name);
      applyCard(c, true);
    }
    if (axeBefore) applyCard(c, true);
    if (!replay && c.replays > 0) for (let k = 0; k < c.replays; k += 1) applyCard(c, true);
    // Sword Sage: Sovereign Blade играется ещё N раз (BaseReplayCount).
    if (c.sovereignBlade && !replay) for (let k = 0; k < (pw.SWORD_SAGE || 0); k += 1) applyCard(c, true);
    if (!c.potion) necroAfter(c, replay);
    if (!c.potion) defectAfter(c, replay);
    if (!c.potion) colorlessAfter(c, replay, t);
    if (c.potion) potionAfter(c, t);
    // Soldier's Stew: Strike (тег) играется на раз больше.
    if (!c.potion && !replay && strikeReplay > 0 && /STRIKE/.test(String(c.id || ""))) for (let k = 0; k < strikeReplay; k += 1) applyCard(c, true);
  };
  // Зелья после применения (potion-model.js): то, чего нет у карт.
  function potionAfter(c, t) {
    // Foul Potion: урон и тебе — по блоку, который есть сейчас.
    if (c.selfDamage > 0) {
      const absorbed = Math.min(c.selfDamage, Math.max(0, num(player.block) + blockGained));
      blockGained -= absorbed;
      selfLoss += c.selfDamage - absorbed;
    }
    // Fortifier: +2× текущего блока (получение блока — событие).
    if (c.blockTimes > 0) gainBlock(c.blockTimes * Math.max(0, num(player.block) + blockGained));
    if (c.focusGain) {
      focusDelta += c.focusGain;
      focusPerm += c.focusGain;
    }
    if (c.darkAll) for (let k = 0, n = orbSlots; k < n; k += 1) channelOrb("DARK");
    if (c.stew) strikeReplay += c.stew;
    if (c.ritual) ritualGain += c.ritual;
    if (c.regen) regenGain += c.regen;
    if (c.extraTurn) extraTurn += c.extraTurn;
    if (c.maxHpGain) maxHpGain += c.maxHpGain;
    if (t !== null && st[t].alive) {
      for (const [amount, key] of [[c.shrink, "shrink"], [c.demise, "demise"]]) {
        if (!(amount > 0)) continue;
        if (st[t].artifact > 0) st[t].artifact -= 1;
        else {
          st[t][key] += amount;
          onDebuff(t);
        }
      }
    }
    // Мусор руки вне плана: статусы/проклятия и неиграбельные (Ashwater — сжечь, Gambler's Brew — сбросить и добрать).
    const junk = () => freeInHand(c).filter((h) => !playedSet.has(h.index) && (h.harmful || !h.playable || h.type === "Status" || h.type === "Curse"));
    if (c.exhaustJunk) {
      const gone = junk();
      burned.push(...gone);
      thinned += gone.filter((h) => (h.type === "Status" || h.type === "Curse") && !h.ethereal).length;
      onExhaust(gone);
    }
    if (c.redrawJunk) {
      const gone = junk();
      discarded.push(...gone);
      drawMore(gone.length);
    }
    // Новая рука (Bottled Potential — в колоду, Glowwater — сжечь): несыгранные карты руки уходят.
    if (c.refresh === "shuffle" || c.refresh === "exhaust") {
      const gone = freeInHand(c).filter((h) => !playedSet.has(h.index));
      if (c.refresh === "exhaust") {
        burned.push(...gone);
        thinned += gone.filter((h) => (h.type === "Status" || h.type === "Curse") && !h.ethereal).length;
        onExhaust(gone);
      } else discarded.push(...gone);
    }
    if (c.potionDraw > 0) drawMore(c.potionDraw);
    // Pot of Ghouls: Soul в руку (0, добрать 2) — как добор двух карт за каждую.
    if (c.soulsToHand > 0) {
      const n = Math.min(c.soulsToHand, Math.max(0, handLimit - handNow()));
      generatedNow += n;
      madeCards += 2 * n;
      onGenerated(n);
    }
  }
  // Бесцветные после розыгрыша: карты в руку, Calamity, Omnislice, Coordinate, Dark Shackles, Prolong.
  function colorlessAfter(c, replay, t) {
    if (c.handMade && !replay) madeCards += Math.min(c.handMade, Math.max(0, handLimit - handNow()));
    if (c.type === "Attack" && (pw.CALAMITY || 0) > 0) madeCards += Math.min(pw.CALAMITY, Math.max(0, handLimit - handNow()));
    // Coordinate: Сила этого хода (TemporaryStrengthPower) — в будущее не идёт.
    if (c.tempStrength) strengthPerm -= c.tempStrength;
    if (c.darkShackles && t !== null && st[t].alive) {
      if (st[t].artifact > 0) st[t].artifact -= 1;
      else st[t].wail += c.darkShackles;
    }
    if (c.prolong) prolongBlock += num(player.block) + blockGained;
    if (c.toric && !replay) prolongBlock += c.block * c.toric;
    // Whistle: оглушение цели — её ход пропадает.
    if (c.stun && t !== null && st[t].alive) st[t].stunned = true;
    // Clash: на момент розыгрыша в руке только атаки (сама Clash не в счёт).
    if (c.clash && !replay && freeInHand(c).some((h) => h.type !== "Attack")) forcedBurn = true;
  }
  // Созданный тобой статус (AfterCardGeneratedForCombat): Smokestack — урон всем; Trash to Treasure — сфера.
  const onStatusMade = (n) => {
    for (let k = 0; k < n; k += 1) {
      statusesMade += 1;
      if ((pw.SMOKESTACK || 0) > 0) st.forEach((_, i) => hit(i, pw.SMOKESTACK, 1, false, true));
      for (let a = 0; a < (pw.TRASH_TO_TREASURE || 0); a += 1) channelOrb("RANDOM");
    }
  };
  // Defect после розыгрыша карты: Focus, статусы, сферы карт с особыми правилами, карты в руку, повторы.
  function defectAfter(c, replay) {
    if (c.focusGain) {
      focusDelta += c.focusGain;
      focusPerm += c.focusGain;
    }
    for (const g of c.powerGains || []) {
      if (g.key === "HOTFIX" || g.key === "FOCUSED_STRIKE") focusDelta += g.amount;
      if (g.key === "HYPERBEAM_FOCUS_DOWN") focusDelta -= g.amount;
    }
    // Synchronize: временный Focus = число разных сфер сейчас.
    if (c.synchronize) focusDelta += new Set(orbs.map((o) => o.type)).size;
    if (c.statusMade) onStatusMade(c.statusMade);
    if (c.removeSlots) {
      orbSlots = Math.max(0, orbSlots - c.removeSlots);
      while (orbs.length > orbSlots) orbs.pop();
    }
    if (c.spinnerGlass) channelOrb("GLASS");
    if (c.chill) for (let k = 0; k < st.filter((e) => e.alive).length; k += 1) channelOrb("FROST");
    for (let k = 0; k < (c.chaos || 0); k += 1) channelOrb("RANDOM");
    if (c.voltaic !== null && c.voltaic !== undefined) {
      const n = c.voltaic + lightningChanneled;
      for (let k = 0; k < n; k += 1) channelOrb("LIGHTNING");
    }
    if (c.darkness) {
      channelOrb("DARK");
      for (const o of orbs) if (o.type === "DARK") o.evoke += pv(o) * c.darkness;
    }
    if (c.teslaCoil) {
      const t = pickTarget();
      if (t !== null) for (const o of orbs) if (o.type === "LIGHTNING") for (let k = 0; k < c.teslaCoil; k += 1) hit(t, pv(o), 1, false, true);
    }
    if (c.shatter) for (const o of orbs.splice(0, orbs.length)) evokeOrb(o, 2);
    // Compact: статусы руки вне плана → Fuel (карта в руку — пересчёт).
    if (c.compact && !replay) {
      const statuses = freeInHand(c).filter((h) => h.type === "Status");
      transformed.push(...statuses);
      madeCards += statuses.length;
    }
    // All For One: карты за 0 из сброса в руку (сброс снимка + сыгранные за 0) — пересчёт.
    if (c.allForOne && !replay) {
      const zero = num(player.discardZero) + cards.filter((p) => doneIdx.has(p.index) && p !== c && !p.potion && p.cost === 0 && !p.exhausts && p.type !== "Power").length;
      madeCards += Math.min(zero, Math.max(0, handLimit - handNow()));
    }
    // Reboot: рука — в колоду добора (без сжигания), добрать N; карта плана, оставшаяся в руке, — порядок невозможен.
    if (c.reboot && !replay) {
      const gone = freeInHand(c);
      if (gone.some((h) => playedSet.has(h.index) && !doneIdx.has(h.index))) forcedBurn = true;
      transformed.push(...gone);
      drawMore(c.reboot);
    }
    // Storm (BeforeCardPlayed → AfterCardPlayed): сыгранная Сила — Lightning (N из снимка до карты).
    if (c.type === "Power" && (stormBefore.get(c) || 0) > 0) for (let k = 0; k < stormBefore.get(c); k += 1) channelOrb("LIGHTNING");
    if (c.type === "Power" && !replay && (pw.IMITATION_LEARNING || 0) > 0 && !(c.powerGains || []).some((g) => g.key === "IMITATION_LEARNING")) madeCards += 1;
    if (replay) return;
    // Signal Boost: следующая Сила — дважды; Echo Form: первые N карт хода — дважды; Feral: 0-атака — в руку.
    if (c.type === "Power" && (pw.SIGNAL_BOOST || 0) > 0 && !(c.powerGains || []).some((g) => g.key === "SIGNAL_BOOST")) {
      pw.SIGNAL_BOOST -= 1;
      applyCard(c, true);
    }
    if (echoLeft > 0) {
      echoLeft -= 1;
      applyCard(c, true);
    }
    while (feralLeft > 0 && c.type === "Attack" && c.cost === 0 && st.some((e) => e.alive)) {
      feralLeft -= 1;
      returned.push(c.name);
      applyCard(c, true);
    }
  }
  // Necrobinder после розыгрыша карты: смерть Osty (Bone Shards, Sacrifice; Necro Mastery — урон всем),
  // Soul (в колоду — будущие карты; Soulbound — ещё по N; сыгранная — Haunt/Devour Life), карты из сброса,
  // Melancholy (скидка за смерти хода — энергия остаётся), Transfigure (следующая карта плана — дважды),
  // Right Hand Hand (из сброса в руку после карты ценой ≥ 2 — сыграть снова даром).
  function necroAfter(c, replay) {
    if (c.killsOsty && ostyHp > 0) {
      if ((pw.NECRO_MASTERY || 0) > 0) st.forEach((e, i) => { if (e.alive) pierce(i, ostyHp * pw.NECRO_MASTERY); });
      ostyHp = 0;
      ostyDeaths += 1;
    }
    const souls = (c.soulsToDraw || 0) + (c.soulToHand || 0);
    if (souls > 0) soulsMade += c.soulsToDraw + souls * (pw.SOULBOUND || 0);
    if (c.soulToHand > 0) madeCards += c.soulToHand;
    if (c.isSoul) onSoulPlayed();
    if (c.fromDiscard > 0 && !replay) {
      const avail = num(player.discardCount) + doneIdx.size - 1;
      madeCards += Math.min(c.fromDiscard, Math.max(0, avail), Math.max(0, handLimit - handNow()));
    }
    if (isAttack0(c) && c.perHit && (pw.GIGANTIFICATION || 0) > 0) pw.GIGANTIFICATION -= 1;
    if ((gravityBefore.get(c) || 0) > 0 && !replay) st.forEach((_, i) => hit(i, gravityBefore.get(c), 1, false, true));
    if (!replay) {
      cardsThisPlan += 1;
      if (cardsThisPlan > slothLeft) forcedBurn = true;
    }
    if (c.cheaperPerDeath && !replay) {
      const deaths = st.filter((e, i) => !e.alive && enemyAlive0[i]).length + ostyDeaths;
      melancholyRefund += Math.min(c.cost, deaths * c.cheaperPerDeath);
    }
    if (replay) return;
    if ((pw.DUPLICATION || 0) > 0 && !(c.powerGains || []).some((g) => g.key === "DUPLICATION")) {
      pw.DUPLICATION -= 1;
      applyCard(c, true);
    }
    if (c.transfigure) transfigPending = true;
    else if (transfigPending) {
      transfigPending = false;
      applyCard(c, true);
    }
    if (c.rightHand) rhhOut.push(c);
    else if (rhhOut.length && c.cost >= rhhOut[0].rightHand) {
      for (const m of rhhOut.splice(0, rhhOut.length)) {
        if (!st.some((e) => e.alive)) break;
        returned.push(m.name);
        applyCard(m, true);
        rhhOut.push(m);
      }
    }
  }
  // Misery: копия дебаффов цели врагу j (новый дебафф — Artifact снимает).
  function copyDebuffs(src, j) {
    const e = st[j];
    const put = (has, fn) => {
      if (!has && e.artifact > 0) {
        e.artifact -= 1;
        return;
      }
      fn();
    };
    if (src.vulnAmt > 0) put(e.vulnAmt > 0, () => { e.vulnAmt += src.vulnAmt; if (!e.hadVuln) e.vuln = true; onDebuff(j); });
    if (src.weakAmt > 0) put(e.weakAmt > 0, () => { e.weakAmt += src.weakAmt; if (!e.hadWeak) e.weak = true; onDebuff(j); });
    if (src.poison > 0) put(e.poison > 0, () => { e.poison += src.poison; onDebuff(j); });
    if (src.doom > 0) applyDoom(j, src.doom);
    if (src.wail > 0) put(e.wail > 0, () => { e.wail += src.wail; });
    if (src.strangle > 0) put(e.strangle > 0, () => { e.strangle += src.strangle; });
    if (src.debil) put(e.debil, () => { e.debil = true; onDebuff(j); });
    if (src.oblivion > 0) put(e.oblivion > 0, () => { e.oblivion += src.oblivion; onDebuff(j); });
    if (src.hang > 0) put(e.hang > 0, () => { e.hang += src.hang; onDebuff(j); });
    if (src.sicEm > 0) put(e.sicEm > 0, () => { e.sicEm += src.sicEm; });
  }
  const stepOf = new Map();
  const aliveAtStart = st.filter((e) => e.alive).length;
  for (const c of cards) applyCard(c);
  // Gremlin Horn: убитый враг — +1 энергии и добор 1 (энергия плану уже не нужна — в оценку добором).
  const killedNow = aliveAtStart - st.filter((e) => e.alive).length;
  if (killedNow > 0 && st.some((e) => e.alive)) for (const x of relRun) if (x.rule.kind === "onKill") relicFx(x, "draw", killedNow);
  // Unceasing Top: рука опустела — добор 1; The Abacus: добор сверх колоды добора — перетасовка, блок.
  for (const x of relRun) {
    if (x.rule.kind === "emptyDraw" && handNow() <= 0 && !noMidDraw) relicFx(x, "draw", 1);
    if (x.rule.kind === "shuffleBlock" && Number.isFinite(player.drawPileCount) && drawnNow > player.drawPileCount) relicFx(x, "block", x.value);
  }
  // Howl from Beyond (AfterAutoPostPlayPhaseEntered): каждая в сожжённых играется — урон всем врагам.
  for (const howl of [...asArray(player.howlsInExhaust), ...Array.from({ length: howlsExhausted }, () => null)]) {
    const base = howl ? howl.base : player.howlBase;
    if (!(base > 0) || !st.some((e) => e.alive)) break;
    st.forEach((e, i) => { if (e.alive) hit(i, base, 1, true, false, 1, true); });
    attacksDone += 1;
    played += 1;
    powerLog.howl = (powerLog.howl || 0) + base;
  }
  // I Am Invincible (AfterAutoPostPlayPhaseEntered): сыграется, если лежит верхней в колоде добора — порядок
  // скрыт: блок × вероятность (1 / размер колоды) за каждую в колоде.
  if (player.invincibleTop > 0) gainBlock(player.invincibleTop);
  // Stampede (AfterAutoPostPlayPhaseEntered): случайная Атака из руки сыграется даром. Несколько разных —
  // считаем худшую (летал не обещаем) и помечаем «проверь».
  for (let k = 0; k < (pw.STAMPEDE || 0); k += 1) {
    const opts = hand.filter((h) => h.type === "Attack" && h.playable && h.perHit && !playedSet.has(h.index) && !doneIdx.has(h.index)
      && !burned.includes(h) && !discarded.includes(h) && !autoPlayed.includes(h));
    if (!opts.length || !st.some((e) => e.alive)) break;
    const total = (h) => Math.max(...h.perHit) * h.hits;
    const pick = opts.reduce((a, b) => (total(b) < total(a) ? b : a));
    if (new Set(opts.map(total)).size > 1 && !randomMulti.includes("Stampede")) randomMulti.push("Stampede");
    autoPlayed.push(pick);
    applyCard(pick, false, true);
  }
  // Plating: блок в конце хода (BeforeSideTurnEndEarly), до атак врагов.
  if ((pw.PLATING || 0) > 0) {
    gainBlock(pw.PLATING);
    powerLog.plating += pw.PLATING;
  }
  // Реликвии конца хода (BeforeSideTurnEnd, до атак врагов): Orichalcum — блок, если блока нет; Ripple Basin —
  // если за ход не было Атак; Cloak Clasp — по блоку за карту в руке; Screaming Flagon — пустая рука: урон всем;
  // Stone Calendar — 7-й ход (статус Active): урон всем; Parrying Shield (после конца хода) — блок ≥ 10: урон
  // случайному врагу; Joss Paper — добор за каждые 5 сожжённых (следующий ход).
  let relicNextDraw = 0;
  for (const x of relRun) {
    const kind = x.rule.kind;
    if (kind === "endNoBlock" && num(player.block) + blockGained <= 0) relicFx(x, "block", x.value);
    else if (kind === "endNoAttack" && attacksDone + num(ptt?.attacks) === 0) relicFx(x, "block", x.value);
    else if (kind === "endPerCard" && handNow() > 0) relicFx(x, "block", x.value * handNow());
    else if (kind === "endEmptyHand" && handNow() <= 0) relicFx(x, "dmgAll", x.value);
    else if (kind === "endTurnN" && x.r.status === "Active") relicFx(x, "dmgAll", x.value);
    else if (kind === "exhaustDraw" && x.count >= x.n) {
      relicNextDraw += Math.floor(x.count / x.n);
      relicNote(x.r, Math.floor(x.count / x.n));
    }
  }
  for (const x of relRun) if (x.rule.kind === "endBlockAtLeast" && num(player.block) + blockGained >= x.n) relicFx(x, "dmgRandom", x.value);
  nextDrawExtra += relicNextDraw;

  // Сферы в конце хода (BeforeTurnEnd, до атак врагов): Lightning/Glass бьют, Frost даёт блок, Dark копит.
  if (orbsTouched || orbs.length) {
    const cables = relRun.some((x) => x.rule.kind === "firstOrbTwice");
    for (const o of cables && orbs.length ? [orbs[0], ...orbs] : orbs) {
      if (o.type === "LIGHTNING") orbLog.endDamage += pv(o);
      else if (o.type === "FROST") orbLog.endBlock += pv(o);
      else if (o.type === "GLASS") orbLog.endDamage += pv(o);
      if (o.type === "LIGHTNING") orbRandom(pv(o));
      else if (o.type === "FROST") blockGained += pv(o);
      else if (o.type === "GLASS") st.forEach((_, i) => hit(i, pv(o), 1, false, true));
      else if (o.type === "DARK") o.evoke += pv(o);
      else if (o.type === "RANDOM") randomOrbFx("passive");
    }
  }
  // Hailstorm (BeforeSideTurnEnd): есть Frost — урон всем; Consuming Shadow (AfterSideTurnEnd): вызвать
  // последнюю сферу N раз — до атак врагов.
  if ((pw.HAILSTORM || 0) > 0 && orbs.some((o) => o.type === "FROST")) st.forEach((_, i) => hit(i, pw.HAILSTORM, 1, false, true));
  for (let k = 0; k < (pw.CONSUMING_SHADOW || 0) && orbs.length; k += 1) evokeOrb(orbs.pop(), 1);

  // Яд — в начале хода врага, до его атаки (PoisonPower.AfterSideTurnStart): урон = яд мимо блока, затем
  // −1; повторов 1 + Accelerant игрока.
  const accelerant = pw.ACCELERANT || 0;
  st.forEach((e) => {
    if (!e.alive || e.poison <= 0) return;
    const ticks = Math.min(e.poison, 1 + accelerant);
    for (let k = 0; k < ticks && e.alive; k += 1) {
      const dmg = Math.min(e.hp, e.poison);
      e.hp -= dmg;
      e.poisonDealt += dmg;
      if (e.hp <= 0) e.alive = false;
      else e.poison -= 1;
    }
  });

  // Лидер убит, остались только прислужники — они уходят из боя.
  const leaders = enemies.map((e, i) => i).filter((i) => !isMinion(enemies[i]));
  const fled = [];
  if (leaders.length && leaders.length < enemies.length && leaders.every((i) => !st[i].alive)) {
    st.forEach((e, i) => {
      if (e.alive) {
        e.alive = false;
        e.fled = true;
        fled.push(i);
      }
    });
  }

  // Карты, оставшиеся в руке: их эффекты в конце хода (Toxic/Burn — урон по блоку, Bad Luck/Beckon —
  // потеря HP мимо блока, Regret — по 1 за карту в руке, Doubt/Shame — дебафф на следующий ход).
  const playedIdx = new Set([...cards.map((c) => c.index), ...burned.map((c) => c.index), ...discarded.map((c) => c.index),
    ...autoPlayed.map((c) => c.index), ...transformed.map((c) => c.index)]);
  const leftover = hand.filter((c) => !playedIdx.has(c.index));
  const endTurn = [];
  let endBlockable = 0;
  let endUnblockable = 0;
  let debuffsTaken = 0;
  for (const c of leftover) {
    if (!c.endTurn) continue;
    const kind = c.endTurn.kind;
    const amount = kind === "handCount" ? leftover.length : c.endTurn.amount;
    if (kind === "blockable") endBlockable += amount;
    else if (kind === "unblockable" || kind === "handCount") endUnblockable += amount;
    else if (kind === "debuff") debuffsTaken += 1;
    endTurn.push({ card: c.name, kind, raw: amount, amount: kind === "unblockable" || kind === "handCount" ? amount : 0, note: c.endTurn.note || null });
  }
  // Disintegration (сила от врага): в конце твоего хода — N урона тебе (Unpowered, по блоку), до атак врагов.
  const disint = powerAmountOf(player.powers, "DISINTEGRATION");
  if (disint > 0) {
    endBlockable += disint;
    endTurn.push({ card: "Disintegration", kind: "blockable", raw: disint, amount: 0, note: null });
  }
  // Withering Presence: каждая 6-я карта хода — Wither в руку (в конце хода 3 урона, по блоку).
  let withers = 0;
  st.forEach((e) => {
    const left = e.wither;
    if (!(left > 0)) return;
    if (played >= left) withers += 1 + Math.floor((played - left) / 6);
  });
  if (withers > 0) {
    endBlockable += 3 * withers;
    endTurn.push({ card: withers > 1 ? `Wither ×${withers}` : "Wither", kind: "blockable", raw: 3 * withers, amount: 0, note: null });
  }
  // Ravenous: смерть другого врага в этом ходу — слизень оглушён (его ход пропал) и +N силы.
  let ravenousGain = 0;
  st.forEach((e, i) => {
    if (!e.alive || !(e.ravenous > 0)) return;
    if (st.some((o, j) => j !== i && !o.alive && num(enemies[j].hp) > 0)) {
      e.stunned = true;
      ravenousGain += e.ravenous;
    }
  });
  const halved = cards.some((c) => c.halvesVulnAttackers);

  let incomingLeft = pfx.constrict || 0;
  const sigil = relRun.some((x) => x.rule.kind === "doomHalf");
  const intangible = (pw.INTANGIBLE || 0) > 0;
  const taint = st.reduce((sum, e) => sum + (e.alive ? e.taint : 0), 0);
  const backMult = (f, enemy) => ((f === "Right" && hasPower(enemy, /BACK_ATTACK_LEFT/i))
    || (f === "Left" && hasPower(enemy, /BACK_ATTACK_RIGHT/i)) ? 1.5 : 1);
  const attackHits = [];
  const attackers = [];
  st.forEach((e, i) => {
    if (!e.alive || e.stunned) return;
    const intent = intentDamage(enemies[i]);
    let perHit = intent.perHit;
    if (facing0 && intent.hits > 0) perHit = Math.floor((perHit / backMult(facing0, enemies[i])) * backMult(facing, enemies[i]));
    if (intent.hits > 0) perHit = Math.max(0, perHit + e.enrage * skills + taint * skills + e.rageStr - e.wail);
    // Undying Sigil: враг, у которого Doom ≥ HP, бьёт тебя вполовину (ModifyDamageMultiplicative 0,5).
    if (sigil && intent.hits > 0 && e.doom >= e.hp && !(e.doomStart >= num(enemies[i].hp))) perHit = Math.floor(perHit * 0.5);
    // Shrink, наложенный в этом ходу (ShrinkPower.ModifyDamageMultiplicative: −30%).
    if (e.shrink > 0 && intent.hits > 0) perHit = Math.floor(perHit * 0.7);
    let dmg = intent.hits > 0 ? perHit * intent.hits : intent.total;
    // Debilitate: Слабость врага ×0,5 вместо ×0,75 (намерения уже знают Слабость и Debilitate из снимка).
    const weakNow = e.debil ? 2 * WEAK_MULT - 1 : WEAK_MULT;
    if (e.weak && !e.hadWeak && intent.hits > 0) {
      perHit = Math.floor(perHit * weakNow);
      dmg = perHit * intent.hits;
    } else if (e.hadWeak && e.debil && !e.debil0 && intent.hits > 0) {
      perHit = Math.floor((perHit / WEAK_MULT) * weakNow);
      dmg = perHit * intent.hits;
    }
    // Colossus: атаки врагов с Vulnerable по тебе ×0,5 (ColossusPower, только атаки).
    if (halved && (e.vuln || e.hadVuln) && intent.hits > 0) dmg = Math.floor(perHit * 0.5) * intent.hits;
    // Tank: урон атак по тебе ×1,5 (TankPower.ModifyDamageMultiplicative; соло — только минус). Сила с начала
    // хода — уже в намерениях врагов.
    if ((pw.TANK || 0) > 0 && intent.hits > 0 && !((pwStart.TANK || 0) > 0)) dmg = Math.floor(dmg / intent.hits * 1.5) * intent.hits;
    // Intangible: урон по тебе — не больше 1 за удар (ModifyDamageCap, до блока).
    if (intangible) dmg = intent.hits > 0 ? Math.min(1, dmg / intent.hits) * intent.hits : Math.min(1, dmg);
    incomingLeft += dmg;
    if (intent.hits > 0) for (let h = 0; h < intent.hits; h += 1) attackHits.push(dmg / intent.hits);
    if (intent.hits > 0) attackers.push({ i, hits: intent.hits, dmg });
    // Flame Barrier и т. п.: ответный урон за каждый удар врага (на его ходу — только в оценку урона).
    if (retaliate && intent.hits > 0) e.dealt += Math.min(e.hp, retaliate * intent.hits);
  });
  // Шипы бьют во время твоих атак — считаем их не закрытыми блоком (осторожно).
  // Урон конца хода (Toxic, Burn) приходит раньше атак врагов и первым съедает блок.
  const blockAll = num(player.block) + blockGained;
  const endTaken = Math.max(0, endBlockable - blockAll);
  let attackTaken = Math.max(0, incomingLeft - Math.max(0, blockAll - endBlockable));
  // Каждый удар по порядку (CreatureCmd.Damage): блок игрока → пока Osty жив, остаток удара атакой — в Osty
  // (DieForYouPower.ModifyUnblockedDamageTarget) → излишек сверх HP Osty возвращается игроку (OverkillDamage).
  // Следующие удары после гибели Osty — целиком по игроку. Проверено живым боем: 28 при блоке 12 и Osty 1 → −15.
  const imbalancedStun = [];
  let maxHpLost = 0;
  let suckGain = 0;
  let ostyTaken = 0;
  let ostyDied = false;
  const playerHits = [];
  {
    const other = Math.max(0, incomingLeft - attackers.reduce((sum, a) => sum + a.dmg, 0));
    let pool = Math.max(0, blockAll - endBlockable);
    let taken = Math.max(0, other - pool);
    pool = Math.max(0, pool - other);
    for (const a of attackers) {
      const e = st[a.i];
      let through = 0;
      for (let h = 0; h < a.hits; h += 1) {
        const dmg = a.dmg / a.hits;
        const blocked = Math.min(pool, dmg);
        pool -= blocked;
        const left = dmg - blocked;
        if (left <= 0) continue;
        through += left;
        const toOsty = Math.min(ostyHp, left);
        if (toOsty > 0) {
          ostyHp -= toOsty;
          ostyTaken += toOsty;
          if (ostyHp <= 0) ostyDied = true;
        }
        const toPlayer = left - toOsty;
        if (toPlayer <= 0) continue;
        playerHits.push(toPlayer);
        taken += toPlayer;
        // Paper Cuts: удар дошёл до игрока — −N макс. HP; Suck: +N силы за удар, если Osty его не касался.
        if (e.paperCuts > 0) maxHpLost += e.paperCuts;
        if (e.suck > 0 && toOsty <= 0) suckGain += e.suck;
      }
      // Imbalanced: атака вся в блок — оглушён на следующий ход.
      if (e.imbalanced && through <= 0 && a.dmg > 0) imbalancedStun.push(a.i);
    }
    attackTaken = ostyTaken > 0 ? Math.round(taken) : attackTaken;
  }
  // Летал — только то, что умерло на твоём ходу: урон от потерь Osty приходит уже во время атак врагов.
  const deadOnTurn = st.every((e) => !e.alive);
  // Necro Mastery: HP, которое Osty теряет на ходу врага, — урон всем врагам ×N мимо блока.
  if (ostyTaken > 0 && (pw.NECRO_MASTERY || 0) > 0) st.forEach((e, i) => { if (e.alive) pierce(i, ostyTaken * pw.NECRO_MASTERY); });
  // Шипы игрока (ThornsPower.BeforeDamageReceived): каждый удар атакой — N урона атакующему (Unpowered; блок
  // врага к его ходу уже снят). Урон этого хода врага не меняют — только HP врага.
  if ((pw.THORNS || 0) > 0) {
    for (const a of attackers) {
      if (!st[a.i].alive) continue;
      const hpBefore = st[a.i].hp;
      pierce(a.i, pw.THORNS * a.hits);
      powerLog.thorns += hpBefore - Math.max(0, st[a.i].hp);
    }
  }
  // Reflect: заблокированный урон атаки возвращается атакующему (Unpowered), пока сила есть (до начала твоего хода).
  if ((pw.REFLECT || 0) > 0) {
    let pool = Math.max(0, blockAll - endBlockable);
    for (const a of attackers) {
      if (pool <= 0) break;
      const blocked = Math.min(pool, a.dmg);
      pool -= blocked;
      if (blocked > 0 && st[a.i].alive) {
        pierce(a.i, blocked);
        powerLog.reflect = (powerLog.reflect || 0) + blocked;
      }
    }
  }
  let rest = endTaken;
  for (const e of endTurn) {
    if (e.kind !== "blockable") continue;
    e.amount = Math.min(e.raw, rest);
    rest -= e.amount;
  }
  // Tungsten Rod: каждая потеря HP −1; Beating Remnant: за ход (свой и врага отдельно) не больше 20.
  const rod = relRun.find((x) => x.rule.kind === "hpLossMinus");
  if (rod) {
    const cut = Math.min(attackTaken, playerHits.length * rod.value);
    attackTaken -= cut;
    const selfCut = Math.min(selfLoss, cards.filter((c) => c.selfHpLoss > 0).length * rod.value);
    selfLoss -= selfCut;
    if (cut + selfCut > 0) relicNote(rod.r, cut + selfCut);
  }
  const remnant = relRun.find((x) => x.rule.kind === "hpLossCap");
  if (remnant) {
    const cap = num(varNumber(remnant.r.vars.MaxHpLoss), remnant.value);
    if (attackTaken > cap) {
      relicNote(remnant.r, attackTaken - cap);
      attackTaken = cap;
    }
  }
  // Intangible: любая потеря HP — не больше 1 за раз (ModifyHpLostAfterOsty): статусы конца хода — по 1, своя
  // потеря HP картами — по 1, если сила была с начала хода.
  if (intangible) {
    const endCount = endTurn.filter((e) => e.amount > 0).length;
    endUnblockable = Math.min(endUnblockable, endTurn.filter((e) => e.kind !== "blockable" && e.amount > 0).length);
    thornsTaken = Math.min(thornsTaken, endCount + attackHits.length);
    if ((pwStart.INTANGIBLE || 0) > 0) selfLoss = Math.min(selfLoss, cards.filter((c) => c.selfHpLoss > 0).length);
  }
  // Buffer: следующая потеря HP — 0 (ModifyHpLostAfterOstyLate): первые N пропущенных ударов атак.
  if ((pw.BUFFER || 0) > 0 && attackTaken > 0) {
    let charges = pw.BUFFER;
    for (const h of playerHits) {
      if (charges <= 0) break;
      attackTaken = Math.max(0, attackTaken - h);
      charges -= 1;
    }
  }
  let hpLoss = attackTaken + endTaken + endUnblockable + thornsTaken + selfLoss;
  // The Gambit: пропущенный урон атакой — смерть (TheGambitPower.AfterDamageReceived).
  const gambitDeath = (pw.THE_GAMBIT || 0) > 0 && attackTaken > 0;
  if (gambitDeath) hpLoss = Math.max(hpLoss, num(player.hp));
  // Лечение (Not Yet) — в ход игрока, до атак: не выше макс. HP (место — с учётом своей потери HP до него).
  const healRoom = Math.max(0, num(player.maxHp, num(player.hp)) - num(player.hp) + selfLoss);
  const healedReal = Math.min(healed, healRoom);
  hpLoss -= healedReal + maxHpGain;
  // Атаки врагов после плана (до блока): убитые/оглушённые не бьют, поворот Surrounded учтён.
  const incomingAfter = incomingLeft;
  const blockLeft = Math.max(0, blockAll - endBlockable - incomingLeft);
  // Painful Stabs: пропущенный удар — Wound в сброс.
  const woundsAdded = attackTaken > 0 ? st.reduce((sum, e) => sum + (e.alive && !e.stunned ? e.stabs : 0), 0) : 0;
  // Sandpit: счётчик −1 в начале хода врага, на 0 игрока съедают (если The Insatiable жив).
  const sandIdx = st.findIndex((e) => e.alive && e.sandpit > 0);
  const sandLeft = sandIdx >= 0 ? st[sandIdx].sandpit + escapes : null;
  const sandDeath = sandLeft !== null && sandLeft <= 1;
  if (sandDeath) hpLoss = Math.max(hpLoss, num(player.hp));
  // Lizard Tail: смерть отменяется один раз за забег — лечение до 50% макс. HP (реликвия тратится).
  let reviveUsed = false;
  const tail = relRun.find((x) => x.rule.kind === "revive" && !x.used);
  if (tail && !sandDeath && hpLoss >= num(player.hp) && num(player.hp) > 0) {
    reviveUsed = true;
    hpLoss = num(player.hp) - Math.floor(num(player.maxHp) * num(varNumber(tail.r.vars.Heal), tail.value) / 100);
    relicNote(tail.r, 1);
  }
  // Fairy in a Bottle: то же спасение зельем (лечение 30% макс. HP), если реликвия не спасла.
  let fairyUsed = false;
  if (!reviveUsed && player.fairy && !sandDeath && hpLoss >= num(player.hp) && num(player.hp) > 0) {
    fairyUsed = true;
    hpLoss = num(player.hp) - Math.max(1, Math.floor(num(player.maxHp) * 0.3));
  }
  return {
    imbalancedStun,
    maxHpLost,
    suckGain,
    ravenousGain,
    galvanicTaken,
    withers,
    fairyUsed,
    ritualGain,
    regenGain,
    extraTurn,
    stunned: st.map((e, i) => (e.stunned && e.alive ? i : -1)).filter((i) => i >= 0),
    relicLog,
    relicEnergy,
    reviveUsed,
    killStars,
    returned,
    soulsMade,
    melancholyRefund,
    focusPerm,
    prolongBlock,
    raged: [...new Set(raged)].filter((j) => st[j].alive),
    woke: st.map((e, i) => (e.woke && e.alive ? i : -1)).filter((i) => i >= 0),
    hiveAdded,
    woundsAdded,
    sandLeft,
    sandDeath,
    facing,
    blockLeft,
    strengthPerm,
    thinned,
    burned,
    orbs,
    orbEnergy,
    orbLog: orbsTouched || orbs.length ? orbLog : null,
    forged,
    forgeUsed,
    // Клинки, которые останутся в руке (Retain) к следующему ходу, — урон с закалкой.
    bladesKept: [...hand.filter((c) => c.sovereignBlade && !burned.includes(c) && !discarded.includes(c) && !transformed.includes(c)), ...(bladesCame ? outBlades : [])]
      .filter((c) => c.perHit && !bladesHit.has(c.index)).map((c) => Math.max(...c.perHit) * c.hits + forged),
    ostyHp,
    ostyTaken,
    ostyDied,
    ostyDeaths,
    ostyMax,
    summoned,
    dexPerm,
    powerGained,
    powerLog,
    pwEnd: pw,
    blur: (pw.BLUR || 0) > 0,
    randomMulti,
    extraDraws,
    healed: healedReal,
    forcedBurn,
    headbutts: cards.filter((c) => c.headbutt).length + putBacks,
    transformsDraw: cards.reduce((sum, c) => sum + (c.transformsDraw || 0), 0),
    debris,
    transformed,
    vigorLeft: pw.VIGOR || 0,
    madeCards,
    madePaid,
    nextDrawExtra,
    retainHand: (pw.RETAIN_HAND || 0) > 0 ? leftover.filter((c) => c.playable && !c.ethereal && !c.harmful).length : 0,
    clones: cards.filter((c) => c.cloneToDiscard).length,
    autoPlayed,
    discarded,
    slyPlayed,
    doomed: st.map((e, i) => (e.alive && e.doom > 0 && e.doom >= e.hp ? i : -1)).filter((i) => i >= 0),
    steps,
    potionSteps,
    st,
    kills: st.map((e, i) => (!e.alive && !e.fled ? i : -1)).filter((i) => i >= 0),
    fled,
    allDead: deadOnTurn || (st.every((e) => !e.alive) && !(ostyTaken > 0 && (pw.NECRO_MASTERY || 0) > 0)),
    hpLoss,
    lossBy: { attacks: attackTaken, thorns: thornsTaken, self: selfLoss, endTurn },
    incomingAfter,
    debuffsTaken,
    leftover,
    thornsTaken,
    blockGained,
    incomingLeft,
    strength,
    powers,
    unknown,
    potions
  };
}

// Добор — неизвестность. По составу колоды добора (без порядка; пустая — перемешанный сброс) считаем:
//   польза одной карты = прирост оценки плана, если её доиграть на оставшуюся энергию
//                        (+ DRAW_CHAIN за ещё энергию/добор), но не больше DRAW_GAIN_CAP —
//                        добор не «спасает» смертельный план: выживание должно быть гарантировано;
//   вред = проклятия/статусы/неиграбельные (засоряют руку, часть бьёт в конце хода).
//   ev = средний прирост оценки по возможным доборам (все сочетания или выборка): из вытянутых карт
//        доигрываем на оставшуюся энергию лучшие (по пользе на энергию, каждую — только если план от неё
//        реально лучше), − добор × доля вредных × DRAW_HARM. Энергии на все вытянутые карты обычно нет:
//        сумма пользы каждой карты по отдельности завышала добор, и план копил энергию на него вместо
//        блока в руке (Offering+ при Flame Barrier в руке — живой случай). expLoss — средняя потеря HP
//        с доигранным добором: её и показывает HUD для плана «сначала добор».
// useful/harmful — шанс вытянуть хотя бы одну полезную/вредную (гипергеометрически).
const DRAW_GAIN_CAP = 12;
const DRAW_CHAIN = 1.5;
const DRAW_HARM = 1;
const DRAW_UNKNOWN = 1;

function drawPileOf(combat) {
  const draw = combat?.drawPileCards;
  if (!Array.isArray(draw)) return null;
  if (draw.length) return draw;
  const discard = combat?.discardPileCards;
  return Array.isArray(discard) && discard.length ? discard : null;
}

// Какие наборы карт может принести добор n: точно (все сочетания), если их немного, иначе — фиксированная
// выборка (детерминированный ГПСЧ). Колода кончилась — остаток из перемешанного сброса.
const DRAW_EXACT_MAX = 24;
const DRAW_SAMPLES = 16;
const DRAW_PLAY_SETS = 8;

function combinations(items, k, limit) {
  const out = [];
  const pick = [];
  const walk = (start) => {
    if (out.length > limit) return;
    if (pick.length === k) {
      out.push(pick.map((i) => items[i]));
      return;
    }
    for (let i = start; i <= items.length - (k - pick.length); i += 1) {
      pick.push(i);
      walk(i + 1);
      pick.pop();
    }
  };
  walk(0);
  return out;
}

function sampleSets(items, k, count) {
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const out = [];
  for (let s = 0; s < count; s += 1) {
    const pool = [...items];
    const set = [];
    for (let i = 0; i < k && pool.length; i += 1) set.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
    out.push(set);
  }
  return out;
}

function choose(items, k) {
  if (k <= 0) return [[]];
  const exact = combinations(items, k, DRAW_EXACT_MAX);
  return exact.length <= DRAW_EXACT_MAX ? exact : sampleSets(items, k, DRAW_SAMPLES);
}

function drawSets(drawPile, discard, n) {
  if (n <= 0) return [[]];
  if (n <= drawPile.length || !discard.length) return choose(drawPile, Math.min(n, drawPile.length));
  return choose(discard, Math.min(n - drawPile.length, discard.length)).map((extra) => [...drawPile, ...extra]);
}

function chanceAny(good, size, n) {
  if (size <= 0 || n <= 0) return 0;
  let none = 1;
  for (let i = 0; i < Math.min(n, size); i += 1) none *= Math.max(0, size - good - i) / (size - i);
  return 1 - none;
}

// Ключ добора: какие карты и в каком порядке. Одинаковые карты колоды дают одинаковые доборы — считаем один раз.
const rawKeys = new WeakMap();
function rawKey(card) {
  if (!rawKeys.has(card)) rawKeys.set(card, JSON.stringify(card));
  return rawKeys.get(card);
}
const setKey = (set) => set.map(rawKey).join(";");

// Одинаковые карты набора взаимозаменяемы: наборы, где вторая копия взята без первой, повторяют уже посчитанный.
// Возвращает для каждой карты бит её предыдущей копии (0 — копий раньше нет).
function twinBits(keys) {
  return keys.map((key, i) => {
    const prev = key === null ? -1 : keys.lastIndexOf(key, i - 1);
    return i > 0 && prev >= 0 ? 1 << prev : 0;
  });
}
function skipsTwin(mask, twins) {
  for (let i = 1; i < twins.length; i += 1) if (twins[i] && mask & (1 << i) && !(mask & twins[i])) return true;
  return false;
}

// Для каждого возможного добора: вытянутые карты по убыванию пользы на энергию; карта входит в план, если на
// неё хватает энергии и оценка от неё растёт (симуляция всего набора — блок сверх удара и лишний урон не в счёт).
function drawnPlay(r, subset, targetOrder, startTarget, energyLeft, dc, groups, gainOf, effective) {
  const byKey = new Map(groups.map((g) => [g.key, g.pc]));
  const all = drawSets(asArray(dc.combat.drawPileCards), asArray(dc.combat.discardPileCards), effective);
  // Оценка идёт для каждого набора карт руки — берём равномерную часть доборов (точный разбор — у lookahead).
  const step = Math.max(1, Math.ceil(all.length / DRAW_PLAY_SETS));
  const sets = all.filter((_, k) => k % step === 0);
  let gainSum = 0;
  let lossSum = 0;
  let dealtSum = 0;
  let n = 0;
  const seen = new Map();
  for (const set of sets) {
    const key = setKey(set);
    const known = seen.get(key);
    if (known) {
      gainSum += known.gain;
      lossSum += known.loss;
      dealtSum += known.dealt;
      n += 1;
      continue;
    }
    const drawn = set
      .map((raw, k) => {
        const pc = byKey.get(`${raw.id}|${raw.upgraded ? 1 : 0}`);
        return pc && gainOf.has(pc) ? { pc: { ...pc, index: 400 + k }, gain: gainOf.get(pc) } : null;
      })
      .filter((x) => x && x.gain > 0)
      .sort((a, b) => b.gain / Math.max(1, b.pc.cost) - a.gain / Math.max(1, a.pc.cost));
    let cur = subset;
    let curScore = r.score;
    let curLoss = r.hpLoss;
    let curDealt = r.st.reduce((sum, e) => sum + e.dealt, 0);
    let left = energyLeft;
    let chain = 0;
    for (const { pc } of drawn) {
      if (pc.cost > left) continue;
      const next = [...cur, pc].sort(dc.cardOrder);
      const sim = simulate(next, dc.enemies, dc.player, targetOrder, startTarget, dc.hand);
      const score = scorePlan(sim, dc.ctx);
      if (score <= curScore + 0.01) continue;
      cur = next;
      curScore = score;
      curLoss = sim.hpLoss;
      curDealt = sim.st.reduce((sum, e) => sum + e.dealt, 0);
      left += pc.energyGain - pc.cost;
      if (pc.energyGain > pc.cost || pc.draw > 0) chain += DRAW_CHAIN;
    }
    // Добор с вытянутой карты ценен, только если на новые карты останется энергия.
    if (left <= 0) chain = 0;
    const gain = Math.min(curScore - r.score + chain, DRAW_GAIN_CAP * Math.max(1, effective));
    seen.set(key, { gain, loss: curLoss, dealt: curDealt });
    gainSum += gain;
    lossSum += curLoss;
    dealtSum += curDealt;
    n += 1;
  }
  return n ? { gain: gainSum / n, expLoss: lossSum / n, expDealt: dealtSum / n }
    : { gain: 0, expLoss: r.hpLoss, expDealt: r.st.reduce((sum, e) => sum + e.dealt, 0) };
}

// Добор набора: после Battle Trance (NoDraw) карты больше не добираются.
function drawsOf(subset) {
  let sum = 0;
  for (const c of subset) {
    sum += c.draw || 0;
    if ((c.powerGains || []).some((g) => g.key === "NO_DRAW")) break;
  }
  return sum;
}

function drawInfo(r, subset, targetOrder, startTarget, energyLeft, dc) {
  const cards = drawsOf(subset);
  // Место в руке — в момент добора (CardPileCmd.Draw останавливается на CardPile.MaxCardsInHand = 10,
  // лишние карты остаются в колоде добора): сыгранные до карты добора включительно, а не весь план.
  const drawAt = subset.findIndex((c) => c.draw > 0);
  const played = subset.slice(0, drawAt + 1).filter((c) => !c.potion).length;
  const space = Math.max(0, dc.handLimit - (dc.handSize - played));
  const effective = Math.min(cards, space);
  // Шансы — для ближайшего добора (первая карта с добором): именно его покажет HUD.
  const first = Math.min(subset.find((c) => c.draw > 0)?.draw || 0, space);
  // Добор больше колоды добора: посреди хода сброс перемешается, и карты, сыгранные после, пропустят
  // следующий круг колоды (лягут в новый сброс).
  const pileCount = Number.isFinite(dc.combat.drawPile) ? dc.combat.drawPile
    : Array.isArray(dc.combat.drawPileCards) ? dc.combat.drawPileCards.length : null;
  const discardCount = Number.isFinite(dc.combat.discardPile) ? dc.combat.discardPile : asArray(dc.combat.discardPileCards).length;
  const reshuffle = pileCount !== null && effective > pileCount && discardCount > 0;
  const base = { cards, first, space, overflow: cards > space, provisional: true, energyLeft, reshuffle };
  const pile = drawPileOf(dc.combat);
  if (!pile) {
    // Колода неизвестна: добранное играть не на что, если энергии не осталось (рука уйдёт в сброс) —
    // такой добор перед концом хода ничего не даёт.
    const ev = energyLeft > 0 ? effective * DRAW_UNKNOWN : 0;
    return { ...base, pileSize: null, useful: null, harmful: null, harmfulCount: null, usefulKinds: [], ev };
  }
  // Группы карт колоды разбираем один раз на каждое значение оставшейся энергии.
  dc.groupCache = dc.groupCache || new Map();
  if (!dc.groupCache.has(energyLeft)) {
    const byKey = new Map();
    for (const raw of pile) {
      const key = `${raw.id}|${raw.upgraded ? 1 : 0}`;
      if (!byKey.has(key)) byKey.set(key, { raw, count: 0 });
      byKey.get(key).count += 1;
    }
    let idx = 0;
    dc.groupCache.set(energyLeft, [...byKey.entries()].map(([key, { raw, count }]) => {
      idx += 1;
      return { key, count, pc: parseHandCard({ ...raw, canPlay: null }, 200 + idx, energyLeft, dc.enemies) };
    }));
  }
  const groups = dc.groupCache.get(energyLeft);
  const gainOf = new Map();
  let usefulCount = 0;
  let harmfulCount = 0;
  const kinds = new Set();
  for (const { count, pc } of groups) {
    if (pc.harmful) {
      harmfulCount += count;
      continue;
    }
    if (!pc.playable || pc.cost > energyLeft) continue;
    const sim = simulate([...subset, pc].sort(dc.cardOrder), dc.enemies, dc.player, targetOrder, startTarget, dc.hand);
    let gain = Math.max(0, scorePlan(sim, dc.ctx) - r.score);
    if (pc.energyGain > pc.cost || pc.draw > 0) gain += DRAW_CHAIN;
    gain = Math.min(DRAW_GAIN_CAP, gain);
    gainOf.set(pc, gain);
    if (gain > 0.5) {
      usefulCount += count;
      if (pc.energyGain > pc.cost || pc.draw > 0) kinds.add(tr("combat.drawEnergy"));
      else if (pc.block > 0) kinds.add(tr("combat.block2"));
      else if (pc.perHit) kinds.add(tr("combat.attack"));
      else kinds.add(tr("combat.power"));
    }
  }
  const size = pile.length;
  const out = drawnPlay(r, subset, targetOrder, startTarget, energyLeft, dc, groups, gainOf, effective);
  const ev = out.gain - cards * (harmfulCount / size) * DRAW_HARM;
  return {
    ...base,
    pileSize: size,
    expLoss: out.expLoss,
    expDealt: out.expDealt,
    fromDiscard: !(dc.combat.drawPileCards || []).length,
    useful: chanceAny(usefulCount, size, first),
    harmful: chanceAny(harmfulCount, size, first),
    harmfulCount,
    usefulKinds: [...kinds],
    ev
  };
}

function hpPrice(ctx) {
  const ratio = num(ctx.player.hp) / Math.max(1, num(ctx.player.maxHp, 1));
  let price = 0.6 + 2.4 * (1 - Math.min(1, ratio)) ** 2;
  if (ctx.bigFight) price *= 1.25;
  if (ctx.longFight) price *= 1.15;
  return price * (ctx.hpCostFactor || 1);
}

// Цена HP на весь акт (hp-cost.js — та же, что у костра, маршрута и событий): сколько HP нужно на
// ближайшую элиту/босса, вернёт ли Древний недостающее. perHp < 1 — HP дешёвое (конец акта с запасом),
// > 1 — HP меньше нужного. Нехватку HP формула выше уже учитывает по доле HP — от perHp > 1 берём корень.
function hpCostFactor(state, player) {
  // Без маршрута (до этого боя в акте не было экрана карты/костра) костры впереди неизвестны: hp-cost
  // посчитал бы потери в коридоре до самого босса — цена HP вышла бы максимальной посреди акта.
  const ahead = state.routeAhead;
  if (!ahead || !Number.isFinite(ahead.bossIn) || ahead.restUnknown) return { factor: 1, cost: null };
  try {
    const cost = hpCost({ ...state, hp: player.hp, maxHp: player.maxHp }, ahead);
    if (!cost || !Number.isFinite(cost.perHp)) return { factor: 1, cost: null };
    return { factor: cost.perHp <= 1 ? cost.perHp : Math.sqrt(cost.perHp), cost };
  } catch {
    return { factor: 1, cost: null };
  }
}

// Снятый заряд Artifact: следующий дебафф ляжет. Стоит FUTURE × польза одного дебаффа (Уязвимость
// на ~2 хода: +50% урона за ход × CHIP_LONG) × доля «дебаффы в колоде есть» (2+ — полная) × длина боя
// (короткий бой — дебаффы уже не успеют). Дешёвый дебафф в Artifact лучше сильного: заряд снят в любом
// случае, а дорогую карту бой не окупит.
const ARTIFACT_DEBUFF_TURNS = 2;
function artifactStripValue(e, ctx) {
  const stripped = (e.artifactStart || 0) - (e.artifact || 0);
  if (!(stripped > 0) || !e.alive) return 0;
  const perDebuff = (VULN_MULT - 1) * Math.max(num(ctx.damagePerTurn), TYPICAL_TURN_DAMAGE) * ARTIFACT_DEBUFF_TURNS * CHIP_LONG;
  const deck = Math.min(1, Math.max(0.25, num(ctx.deckDebuffs) / 2));
  const length = Math.min(1, Math.max(0, ((ctx.turnsLeft || 4) - 1) / 3));
  return stripped * FUTURE * perDebuff * deck * length;
}

// Польза на следующие ходы (энергия, не потраченная сейчас, всё равно сгорит):
//   Уязвимость на выжившем враге: каждый ход, на который она дотянет сверх уже висящей, стоит
//     FUTURE^k × min(его HP после хода, TYPICAL_TURN_DAMAGE × 0,5) × CHIP — лишний урон по нему;
//   Слабость: FUTURE^k × 0,25 × его удар (намерение или FUTURE_HIT) × цена HP — сбережённое HP.
// Дебафф убывает на 1 в конце хода врага: счётчик a покрывает a − 1 следующих ходов.
const FUTURE = 0.5;
const TYPICAL_TURN_DAMAGE = 10;
const FUTURE_HIT = 8;

function futureTurns(amount) {
  let sum = 0;
  for (let k = 1; k < amount; k += 1) sum += FUTURE ** k;
  return sum;
}

function futureDebuffValue(e, i, ctx) {
  if (!e.alive) return { value: 0, vuln: 0, weak: 0 };
  const chip = ctx.longFight ? CHIP_LONG : CHIP;
  // Безвредный следующий ход врага (см. scorePlan): Уязвимость ценна, только если остаток не снять за наш ход.
  const nx = ctx.next ? ctx.next[i] : null;
  const quiet = Boolean(nx && nx.certain && nx.max === 0);
  const vulnTarget = quiet ? Math.max(0, e.hp - num(ctx.damagePerTurn) * SURE_TURN) : e.hp;
  const extraDamage = Math.min(vulnTarget, Math.max(ctx.turnDamage || 0, TYPICAL_TURN_DAMAGE) * (VULN_MULT - 1));
  const vuln = (futureTurns(e.vulnAmt) - futureTurns(e.vulnStart)) * extraDamage * chip;
  // Слабость: следующий ход врага известен (мод 0.3.5) — его удар и вес 1 (один вариант) / 0,75;
  // дальше — как раньше: FUTURE^k × max(текущий удар, FUTURE_HIT).
  const next = ctx.next ? ctx.next[i] : null;
  const fallback = Math.max(intentDamage(ctx.enemies[i]).total, FUTURE_HIT);
  let weakTurns = 0;
  for (let k = Math.max(1, e.weakStart); k < e.weakAmt; k += 1) {
    if (k === 1 && next) weakTurns += (next.certain ? 1 : 0.75) * next.expected;
    // Через ход — удар по скрипту врага (enemy-script.js), если прогноз есть.
    else if (ctx.fc && ctx.fc[i] && ctx.fc[i].turns[k]) weakTurns += FUTURE ** (k - 1) * ctx.fc[i].turns[k].expected;
    else weakTurns += FUTURE ** k * fallback;
  }
  const weak = weakTurns * (1 - WEAK_MULT) * ctx.hpPrice;
  // Зелья: Shrink (−30% урона врага ещё N−1 ходов), Demise (N урона в конце каждого его хода, до смерти).
  let shrink = 0;
  for (let k = 1; k < num(e.shrink); k += 1) shrink += FUTURE ** k * fallback * 0.3 * ctx.hpPrice;
  const demiseTurns = Math.max(1, num(ctx.turnsLeft, 4));
  const demise = num(e.demise) > 0 ? Math.min(e.hp, e.demise * demiseTurns) * chip * FUTURE : 0;
  return { value: vuln + weak + shrink + demise, vuln, weak };
}

// Взгляд вперёд. Длина боя: HP+блок врагов / наш урон за ход (урон колоды на энергию × энергия хода).
// Постоянный эффект (талант, сила, сожжённый статус) окупается по оставшимся ходам с дисконтом PERM.
const PERM = 0.8;
const POWER_TURN = 3;
const STRENGTH_HITS = 2;
const THIN_TURN = 0.6;
const TEMPO = 0.5;

// Сферы, оставшиеся после хода: пассив в следующие ходы (до 3, с FUTURE), Plasma — энергия в начале хода,
// Dark — накопленный вызов; энергия от вызова Plasma в этот ход — тоже на следующие розыгрыши (не в плане).
const ORB_ENERGY_VALUE = 3;
function orbFutureValue(r, ctx, chip, turns) {
  if (!r.orbs || (!r.orbs.length && !r.orbEnergy)) return 0;
  const horizon = Math.min(Math.max(0, turns - 1), 3) * FUTURE;
  const alive = Math.max(1, (r.st || []).filter((e) => e.alive).length);
  let value = (r.orbEnergy || 0) * ORB_ENERGY_VALUE * FUTURE;
  for (const o of r.orbs) {
    if (o.type === "LIGHTNING") value += o.passive * chip * horizon;
    else if (o.type === "FROST") value += o.passive * ctx.hpPrice * 0.6 * horizon;
    else if (o.type === "GLASS") value += o.passive * chip * alive * horizon * 0.75;
    else if (o.type === "PLASMA") value += ORB_ENERGY_VALUE * horizon;
    else if (o.type === "DARK") value += (o.evoke + o.passive * horizon) * chip * FUTURE;
  }
  return value;
}

// Ресурсы на будущее: энергия/добор/звёзды/блок следующего хода (силы *NextTurn), сальдо звёзд (не сгорают:
// PlayerCombatState.Stars не сбрасывается в бою), Forge, не использованный Sovereign Blade в этот ход.
const NEXT_ENERGY = 3;
const NEXT_DRAW = 1.5;
const BLADE_TYPICAL = 12;
const STAR_VALUE = 2;
function nextTurnValue(r, ctx, chip) {
  let value = 0;
  let starDelta = 0;
  for (const c of r.subset || []) {
    if (c.next) {
      value += c.next.energy * NEXT_ENERGY + c.next.draw * NEXT_DRAW + c.next.stars * STAR_VALUE;
      if (c.next.block > 0) value += Math.min(c.next.block, ctx.nextIncoming || 0) * ctx.hpPrice;
    }
    starDelta += (c.starGain || 0) - (c.starCost || 0);
  }
  value += (starDelta + num(r.killStars)) * STAR_VALUE;
  // Soul в колоде (0 энергии, добрать 2) — будущая карта.
  value += num(r.soulsMade) * NEXT_DRAW * 0.6;
  // Prolong: блок в следующий ход — против следующей атаки.
  if (num(r.prolongBlock) > 0) value += Math.min(r.prolongBlock, ctx.nextIncoming || 0) * ctx.hpPrice;
  // Постоянный Focus (Defragment, Biased Cognition): +1 к каждой сфере на будущие ходы.
  if (num(r.focusPerm) !== 0) value += r.focusPerm * Math.max(1, (r.orbs || []).length) * 2 * chip;
  if (r.forged > 0 && !r.forgeUsed) value += r.forged * chip;
  // Закалка остаётся на клинке и после удара — он ещё вернётся за бой.
  else if (r.forged > 0 && (ctx.turnsLeft || 4) > 2) value += r.forged * chip * 0.5;
  // Клинок остаётся в руке (Retain): следующий ход начнётся с удара сильнее обычных двух энергии.
  for (const d of r.bladesKept || []) value += Math.max(0, d - num(r.forged) - BLADE_TYPICAL) * chip;
  return value * FUTURE;
}

// Doom: враг с Doom ≥ HP умрёт в конце своего хода (атака этого хода ещё будет) — как убийство без
// сбережённого удара этого хода; Doom меньше HP — та же доля пути, что урон (пул HP меньше на Doom).
// Osty: оставшееся HP — щит на следующие удары (до двух ходов входящего), с FUTURE.
const OSTY_SPARE = 0.15;
const OSTY_DEATH = 1.5;
function necroValue(r, ctx, chip) {
  let value = 0;
  (r.st || []).forEach((e, i) => {
    if (!e.alive || !(e.doom > e.doomStart)) return;
    const enemy = ctx.enemies[i];
    if (e.doom >= e.hp) {
      const nx = ctx.next ? ctx.next[i] : null;
      value += KILL_BASE + KILL_FUTURE * (nx ? nx.expected : intentDamage(enemy).total);
    } else value += Math.min(e.doom - e.doomStart, e.hp) * chip;
  });
  if (r.ostyHp > 0 || r.summoned > 0) {
    const shield = Math.min(r.ostyHp, 2 * Math.max(ctx.nextIncoming || 0, TYPICAL_TURN_DAMAGE));
    value += shield * ctx.hpPrice * FUTURE;
    // HP сверх ближайших ударов тоже чего-то стоит: запас на дальние ходы и урон Unleash.
    value += (r.ostyHp - shield) * ctx.hpPrice * OSTY_SPARE;
  }
  // Гибель Osty: пропадает накопленный макс. HP, а атаки Osty молчат до нового призыва.
  // Призванный и погибший в этот же ход — не потеря.
  if (ctx.player.osty?.alive && (r.ostyDied || r.ostyDeaths > 0)) value -= (OSTY_DEATH + OSTY_SPARE * num(r.ostyMax)) * ctx.hpPrice;
  for (const c of r.subset || []) if (c.next && c.next.summon) value += c.next.summon * ctx.hpPrice * FUTURE * FUTURE;
  return value;
}

// Яд после тика: (p) + (p−1) + … на оставшиеся ходы (до 5) — урон в будущем, с FUTURE; урон яда в этот
// ход (до атаки) уже в dealt/убийствах. Ловкость навсегда — блок карт в следующие ходы (≈1,5 карты блока).
const DEX_BLOCK_CARDS = 1.5;
function silentValue(r, ctx, chip, perm) {
  let value = 0;
  const turns = Math.min(5, Math.max(0, (ctx.turnsLeft || 4) - 1));
  (r.st || []).forEach((e) => {
    if (!e.alive || e.poison <= 0) return;
    let p = e.poison;
    let sum = 0;
    for (let k = 0; k < turns && p > 0; k += 1) sum += p--;
    value += Math.min(sum, e.hp) * chip * FUTURE;
    // Тик этого хода — урон, но в dealt не входит (не от карт): учитываем здесь.
  });
  (r.st || []).forEach((e) => {
    value += e.poisonDealt * chip;
  });
  if (r.dexPerm > 0) value += r.dexPerm * DEX_BLOCK_CARDS * ctx.hpPrice * perm * FUTURE;
  return value;
}

// Силы, полученные в этом ходу, на оставшиеся ходы боя (power-model.perTurnUnits по профилю колоды): урон —
// по цене урона, яд — стак тикает несколько ходов (POISON_UNIT), блок — не больше обычного удара, карты — как
// добор следующего хода. Временные (до конца хода) — только в этом ходу.
const POISON_UNIT = 1.5;
function powerFutureValue(r, ctx, chip, perm, turns) {
  const gained = (r.powerGained || []).filter((g) => g.scope === "self" && !TURN_ONLY.has(g.key));
  if (!gained.length) return 0;
  const alive = (r.st || []).filter((e) => e.alive);
  const end = r.pwEnd || {};
  const state = {
    enemies: Math.max(1, alive.length),
    accuracy: end.ACCURACY || 0,
    infiniteBlades: end.INFINITE_BLADES || 0,
    poisoned: alive.some((e) => e.poison > 0),
    poison: Math.max(0, ...alive.map((e) => e.poison || 0)),
    enemyHits: Math.max(1, ...ctx.enemies.map((e) => intentDamage(e).hits || 0)),
    weakSource: true,
    vulnSource: (r.subset || []).some((c) => c.vuln > 0) || (ctx.profile?.vulnCards || 0) > 0 || alive.some((e) => e.vulnAmt > 0),
    selfDamagePerTurn: (end.INFERNO > 0 ? 1 : 0) + (end.CRIMSON_MANTLE > 0 ? 1 : 0),
    turns
  };
  const profile = ctx.profile || { plays: 4, attacksPerTurn: 2, skillsPerTurn: 2, shivsPerTurn: 0 };
  const blockCap = Math.max(ctx.nextIncoming || 0, TYPICAL_TURN_DAMAGE);
  let value = 0;
  for (const g of gained) {
    const u = perTurnUnits(g.key, g.amount, profile, state);
    // Noxious Fumes копит яд: к k-му ходу на врагах k·N — средний вклад за ход ≈ N·(ходы+1)/2. Так же копят
    // Силу Demon Form и Rupture (Сила остаётся до конца боя).
    const grows = g.key === "NOXIOUS_FUMES" || g.key === "DEMON_FORM" || g.key === "RUPTURE" || g.key === "ARSENAL";
    const grow = grows ? Math.max(1, (turns + 1) / 2) : 1;
    // Plating: −1 за ход — средний блок за оставшиеся ходы.
    const decay = g.key === "PLATING" ? Math.max(0, 1 - (Math.min(turns, g.amount) - 1) / (2 * g.amount)) : 1;
    value += (num(u.damage) * chip + num(u.poison) * grow * chip * POISON_UNIT
      + num(u.strength) * grow * STRENGTH_HITS * chip
      + Math.min(num(u.block) * decay, blockCap) * ctx.hpPrice + num(u.cards) * NEXT_DRAW
      + num(u.energy) * NEXT_ENERGY + num(u.stars) * STAR_VALUE - num(u.selfHp) * grow * ctx.hpPrice) * perm;
  }
  return value;
}

// Сожжённые картой карты (Second Wind) на оставшиеся ходы: слабая стартовая — колода чуть чище,
// нужная — потеря (талант — как несыгранный талант). Ethereal сгорит и так. Короткий бой: perm ≈ 0.
const BURN_BASIC = 0.25;
const BURN_LOSS = 1.2;
function burnValue(burned, perm) {
  let value = 0;
  for (const c of burned || []) {
    if (c.ethereal || c.type === "Status" || c.type === "Curse") continue;
    if (c.basic) value += THIN_TURN * BURN_BASIC * perm;
    else value -= (c.isPower ? POWER_TURN : BURN_LOSS) * perm;
  }
  return value;
}

function permWeight(turns) {
  let sum = 0;
  for (let k = 1; k < Math.min(turns, 9); k += 1) sum += PERM ** k;
  return sum;
}

// Следующий ход врага из followUp (варианты равновероятны: веса игры мод не читает).
function nextTurnOf(enemy) {
  const opts = Array.isArray(enemy.followUp) ? enemy.followUp : null;
  if (!opts || !opts.length) return null;
  const dmg = opts.map((m) => intentDamage({ intents: m.intents }));
  return {
    certain: opts.length === 1,
    options: opts.length,
    moves: opts.map((m) => m.move),
    expected: dmg.reduce((sum, d) => sum + d.total, 0) / opts.length,
    max: Math.max(...dmg.map((d) => d.total)),
    hits: Math.max(...dmg.map((d) => d.hits)),
    attackChance: dmg.filter((d) => d.total > 0).length / opts.length
  };
}

// Следующий ход по автомату врага (enemy-script.js): веса веток, запреты повтора, условия по полям.
// Мод отдал followUp — числа урона берём у мода (с текущими силами), вероятности — по автомату.
function nextFromScript(enemy, fc) {
  const t = fc && fc.turns[1];
  if (!t || !t.dist.length) return nextTurnOf(enemy);
  const opts = Array.isArray(enemy.followUp) && enemy.followUp.length ? enemy.followUp : null;
  if (opts) {
    const ps = opts.map((m) => t.dist.filter((d) => d.move === m.move).reduce((sum, d) => sum + d.p, 0));
    const total = ps.reduce((a, b) => a + b, 0);
    if (total <= 0) return nextTurnOf(enemy);
    const kept = opts.map((m, i) => ({ m, p: ps[i] / total, d: intentDamage({ intents: m.intents }) })).filter((x) => x.p > 0);
    return {
      certain: kept.length === 1,
      options: kept.length,
      moves: kept.map((x) => x.m.move),
      expected: kept.reduce((sum, x) => sum + x.p * x.d.total, 0),
      max: Math.max(...kept.map((x) => x.d.total)),
      hits: Math.max(...kept.map((x) => x.d.hits)),
      attackChance: kept.filter((x) => x.d.total > 0).reduce((sum, x) => sum + x.p, 0)
    };
  }
  return {
    certain: t.certain,
    options: t.dist.length,
    moves: t.dist.map((d) => d.move),
    expected: t.expected,
    max: t.max,
    hits: t.hits,
    attackChance: t.attackChance
  };
}

// Ожидаемый урон врага i в его ход k (0 — текущее намерение, 1 — следующий…): автомат, иначе
// следующий ход из followUp, иначе текущее намерение как постоянное.
// Саппорт и призыватель по скрипту: +N Силы союзникам — N × их удары за ход (на оставшиеся ходы
// горизонта), призыв — средний удар нового врага (FUTURE_HIT) за каждый оставшийся ход.
function scriptExtraDamage(ctx, i, k) {
  const fc = ctx.fc ? ctx.fc[i] : null;
  const t = fc && fc.turns[k];
  if (!t) return 0;
  const left = Math.max(1, SKIRMISH_TURNS - k + 1);
  let extra = 0;
  for (const d of t.dist) {
    if (!d.info) continue;
    if (d.info.allyStrength > 0) {
      const hits = ctx.enemies.reduce((sum, e, j) => sum + (j !== i && num(e.hp) > 0 ? Math.max(1, intentDamage(e).hits) : 0), 0);
      extra += d.p * d.info.allyStrength * hits * left;
    }
    if (d.info.summon) extra += d.p * FUTURE_HIT * left;
  }
  return extra;
}

function enemyTurnDamage(ctx, i, k) {
  const fc = ctx.fc ? ctx.fc[i] : null;
  if (fc && fc.turns[k]) return fc.turns[k].expected + scriptExtraDamage(ctx, i, k);
  if (k >= 1 && ctx.next && ctx.next[i]) return ctx.next[i].expected;
  return intentDamage(ctx.enemies[i]).total;
}

// Предотвращённый урон за ближайшие ходы врагов (1..SKIRMISH_TURNS): после плана враги с остатком HP;
// в каждый наш следующий ход урон-за-ход идёт сначала в того, кто опаснее на HP (ожидаемый урон до
// конца горизонта / HP), — умершие до своего хода не бьют. Стоимость = Σ w_k × урон живых в ход k.
// Сравнивается с той же оценкой до плана: план, оставляющий опасного врага на добивание, ценнее.
const SKIRMISH_TURNS = 2;
const SKIRMISH_W = [0, 0.5, 0.25];
function skirmishCost(hps, ctx) {
  const n = hps.length;
  const hp = hps.slice();
  const dmg = [];
  for (let i = 0; i < n; i += 1) {
    dmg.push([]);
    for (let k = 1; k <= SKIRMISH_TURNS; k += 1) dmg[i][k] = hp[i] > 0 ? enemyTurnDamage(ctx, i, k) : 0;
  }
  const perTurn = Math.max(1, num(ctx.damagePerTurn, 6));
  let cost = 0;
  for (let k = 1; k <= SKIRMISH_TURNS; k += 1) {
    let budget = perTurn;
    const order = [];
    for (let i = 0; i < n; i += 1) {
      if (hp[i] <= 0 || ctx.skirmishSkip[i]) continue;
      let rest = 0;
      for (let j = k; j <= SKIRMISH_TURNS; j += 1) rest += dmg[i][j];
      order.push({ i, pri: rest / Math.max(1, hp[i]) });
    }
    order.sort((a, b) => b.pri - a.pri || a.i - b.i);
    for (const { i } of order) {
      if (budget <= 0) break;
      if (hp[i] <= budget) {
        budget -= hp[i];
        hp[i] = 0;
      } else {
        hp[i] -= budget;
        budget = 0;
      }
    }
    for (let i = 0; i < n; i += 1) if (hp[i] > 0) cost += SKIRMISH_W[k] * dmg[i][k];
  }
  return cost;
}

function skirmishValue(r, ctx) {
  if (!ctx.skirmishOn) return 0;
  const hps = r.st.map((e, i) => (e.alive && !(r.fled || []).includes(i) ? num(e.hp) : 0));
  return (ctx.skirmish0 - skirmishCost(hps, ctx)) * ctx.hpPrice;
}

// Рост силы врага за ход (Ritual, Territorial) — гонка: каждый лишний ход боя дороже.
const GROWTH_POWERS = /^POWER\.(RITUAL|TERRITORIAL|HIGH_VOLTAGE)_POWER$/;
function rampGrowth(enemy) {
  return asArray(enemy.powers).filter((p) => GROWTH_POWERS.test(String(p.id || ""))).reduce((sum, p) => sum + powerAmount(p), 0);
}

const KEEP_BLOCK = /^POWER\.(BARRICADE|BLUR)_POWER$/;

function fightLength(combat, hand, enemies, energy) {
  const known = [...hand];
  for (const raw of [...asArray(combat.drawPileCards), ...asArray(combat.discardPileCards)]) {
    known.push(parseHandCard({ ...raw, canPlay: null }, 500 + known.length, energy, enemies));
  }
  let damage = 0;
  let spend = 0;
  let debuffs = 0;
  for (const c of known) {
    if (!c.playable || c.harmful) continue;
    if (c.vuln > 0 || c.weak > 0) debuffs += 1;
    spend += Math.max(1, c.cost);
    if (c.perHit) damage += Math.max(...c.perHit) * c.hits * (c.aoe ? enemies.length : 1);
  }
  const perTurn = Math.max(4, spend ? (damage / spend) * Math.max(1, num(combat.maxEnergy, energy || 3)) : 0);
  const pool = enemies.reduce((sum, e) => sum + num(e.hp) + num(e.block), 0);
  return { damagePerTurn: Math.round(perTurn * 10) / 10, turnsLeft: Math.max(1, Math.min(12, Math.ceil(pool / perTurn))), debuffs };
}

// Механики элит/боссов в оценке (числа — из кода игры, см. power-effects.js):
//   статусы в колоду (Personal Hive, Painful Stabs) — как обратное прореживание;
//   Crab Rage: выживший краб +6 силы (удары × оставшиеся ходы) и 99 блока (бой длиннее на 99/урон-за-ход);
//   оглушение (Plow) — ход врага пропал (уже в потере HP) + KILL_BASE;
//   Shriek (Terror Eel) — порог всё равно придётся пройти, выбор только «сейчас или позже»: сравниваем бой до
//     конца в обоих случаях (eelFutureLoss), а не штрафуем сам переход;
//   Asleep: разбудить раньше — потерять (n − 1) спокойных ходов по его среднему удару.
function averageAttack(enemy) {
  try {
    const record = findMonsterByName(enemy.name);
    const attacks = asArray(record?.intents).filter((it) => /Attack/i.test(String(it.type || "")))
      .map((it) => num(it.totalDamage, num(it.damage)));
    if (attacks.length) return attacks.reduce((a, b) => a + b, 0) / attacks.length;
  } catch {
    // базы нет — среднее по умолчанию
  }
  return FUTURE_HIT;
}

// Terror Eel по автомату (TerrorEel, ShriekPower): Crash 16 ↔ Thrash 3×3 и +6 Vigor; на пороге — ход оглушения, ход
// Ужаса (99 Уязвимости), дальше Crash. Сколько HP
// бой ещё отнимет до конца, если план оставит угря в этом состоянии.
function eelFutureLoss(e, enemy, ctx) {
  const threshold = powerTotal(enemy, /SHRIEK/i);
  const perTurn = Math.max(4, num(ctx.damagePerTurn));
  const thrashNow = intentDamage(enemy).hits > 1;
  let hp = e.hp;
  let crossed = e.stunned;
  let free = e.stunned ? 1 : 0;
  let vulnerable = false;
  let vigor = e.stunned ? powerTotal(enemy, /VIGOR/i) : thrashNow ? 6 : 0;
  let crash = thrashNow || e.stunned;
  let loss = 0;
  for (let k = 0; k < 12; k += 1) {
    hp -= perTurn;
    if (hp <= 0) break;
    if (!crossed && hp <= threshold) {
      crossed = true;
      free = 2;
    }
    if (free > 0) {
      free -= 1;
      if (free === 0) vulnerable = true;
      crash = true;
      continue;
    }
    // Последний ход — долей: чем меньше осталось HP, тем вероятнее добить раньше.
    loss += (crash ? 16 + vigor : 9 + 3 * vigor) * (vulnerable ? VULN_MULT : 1) * Math.min(1, hp / perTurn);
    vigor = crash ? 0 : 6;
    crash = !crash;
  }
  return loss;
}

function bossMechanicsValue(r, ctx, turns, perm) {
  let value = -(num(r.hiveAdded) + num(r.woundsAdded)) * THIN_TURN * perm;
  for (const j of r.raged || []) {
    const intent = intentDamage(ctx.enemies[j]);
    const hits = Math.max(1, intent.hits);
    const extra = 6 * hits * turns * 0.5 + (99 / Math.max(1, ctx.damagePerTurn)) * (intent.total + 6 * hits);
    value -= extra * ctx.hpPrice * 0.5;
  }
  for (const j of r.stunned || []) {
    if (!r.st[j].terror) value += KILL_BASE;
  }
  r.st.forEach((e, j) => {
    if (e.alive && e.terror) value -= eelFutureLoss(e, ctx.enemies[j], ctx) * ctx.hpPrice * FUTURE;
  });
  for (const j of r.woke || []) {
    const lost = Math.max(0, powerTotal(ctx.enemies[j], /ASLEEP/i) - 1);
    value -= lost * averageAttack(ctx.enemies[j]) * ctx.hpPrice * FUTURE;
  }
  return value;
}

// Цена зелий плана: при полных слотах первое почти бесплатно (иначе пропадёт следующее выпавшее),
// в элите/у босса — дешевле, чем в обычном бою.
const POTION_FULL = 0.5;
const POTION_BIG = 2.5;
function potionCost(n, mode) {
  if (!n) return 0;
  if (mode === "full") return POTION_FULL + (POTION_COST + 1) * (n - 1);
  if (mode === "big") return POTION_BIG * n;
  return POTION_COST * n;
}

function scorePlan(r, ctx) {
  const chip = ctx.longFight ? CHIP_LONG : CHIP;
  const turns = ctx.turnsLeft || 4;
  const perm = permWeight(turns);
  let value = 0;
  r.st.forEach((e, i) => {
    const enemy = ctx.enemies[i];
    const nx = ctx.next ? ctx.next[i] : null;
    // Следующий ход врага известен и безвреден (бафф, защита): урон сейчас и в следующий ход равноценны,
    // пока остаток укладывается в наш следующий ход — такой урон бой не сокращает и HP не бережёт.
    const quiet = Boolean(nx && nx.certain && nx.max === 0);
    if (e.alive) {
      const pool = num(enemy.hp) + num(enemy.block);
      const useful = quiet ? Math.min(e.dealt, Math.max(0, pool - ctx.damagePerTurn * SURE_TURN)) : e.dealt;
      value += useful * chip * (ctx.ramping[i] ? RAMP_BONUS : 1);
      value += futureDebuffValue(e, i, ctx).value + artifactStripValue(e, ctx);
      // Гонка с растущим врагом: урон сокращает бой на dealt/урон-за-ход ходов, каждый из них
      // стоил бы ещё +рост силы × удары × оставшиеся ходы (пополам — рост копится постепенно).
      const growth = ctx.growth ? ctx.growth[i] : 0;
      if (growth > 0 && e.dealt > 0) {
        const hits = Math.max(1, ctx.next?.[i]?.hits || intentDamage(enemy).hits);
        value += (e.dealt / ctx.damagePerTurn) * growth * hits * turns * ctx.hpPrice * TEMPO;
      }
    } else if (ctx.reattach && ctx.reattach[i] > 0 && r.st.some((o, j) => j !== i && o.alive && ctx.reattach[j] > 0)) {
      // Reattach (Decimillipede): пока жив другой сегмент, убитый встанет с N HP — по автомату DEAD → REATTACH,
      // то есть пропустит следующий ход; урон сверх N пропал, при HP < N убийство его даже лечит.
      const futureHit = nx ? nx.expected : intentDamage(enemy).total;
      value += (num(enemy.hp) - ctx.reattach[i]) * chip + KILL_FUTURE * futureHit;
    } else {
      // Убийство бережёт следующий ход врага: известный (мод отдал followUp) или по текущему намерению.
      // Безвредный следующий ход — бережёт только то, что было бы после него (как у живого — урон сверх хода).
      const futureHit = nx ? nx.expected : intentDamage(enemy).total;
      const spared = quiet ? 0 : (ctx.ramping[i] ? RAMP_KILL : 0);
      value += KILL_BASE * (quiet ? FUTURE : 1) + KILL_FUTURE * futureHit + spared
        + (quiet ? Math.max(0, num(enemy.hp) + num(enemy.block) - ctx.damagePerTurn * SURE_TURN) * chip : 0);
    }
  });
  // Сила: в этом ходу уже в уроне симуляции; постоянная (талант) — ещё STRENGTH_HITS ударов за ход.
  if (r.strength > 0) value += 1 + r.strength;
  value += r.strengthPerm * STRENGTH_HITS * chip * perm;
  value += POWER_TURN * perm * r.powers + THIN_TURN * perm * r.thinned + burnValue(r.burned, perm);
  value += orbFutureValue(r, ctx, chip, turns);
  value += nextTurnValue(r, ctx, chip);
  value += necroValue(r, ctx, chip);
  value += silentValue(r, ctx, chip, perm);
  // Блок, который переживёт ход (Barricade, Blur), закрывает удар следующего хода.
  value += powerFutureValue(r, ctx, chip, perm, turns);
  // Добор посреди хода от сил (Vicious, Dark Embrace) — как добор с неизвестной колоды; Headbutt — известная
  // карта наверху колоды; Anger — копия в сброс; сжечь карту плана, которую ещё играть, — невозможно.
  value += num(r.extraDraws) * (r.energyLeft > 0 ? DRAW_UNKNOWN : DRAW_UNKNOWN * FUTURE);
  value += (num(r.headbutts) * NEXT_DRAW * FUTURE + num(r.clones) * 0.4) * perm;
  // Regent: Vigor, не потраченный в этом ходу, — к первой атаке следующего; RetainHand — несыгранные карты
  // остаются в руке; Charge — Minion Dive Bomb в колоде; Debris — мусор в колоде.
  value += num(r.vigorLeft) * chip * FUTURE + Math.min(3, num(r.retainHand)) * NEXT_DRAW * FUTURE;
  value += num(r.madeCards) * DRAW_UNKNOWN + num(r.nextDrawExtra) * NEXT_DRAW;
  value += num(r.transformsDraw) * 13 * chip * FUTURE * perm - num(r.debris) * THIN_TURN * perm;
  if (r.forcedBurn) value -= DEATH;
  // Lizard Tail спасёт от смерти, но реликвия сгорит — дорого, хоть и не смерть.
  if (r.reviveUsed) value -= DEATH / 3;
  // Fairy in a Bottle спасёт — зелье сгорит.
  // Fairy сработает и в другой раз: умереть ради неё — отдать её лечение (30% макс. HP), а не получить его даром.
  if (r.fairyUsed) value -= Math.max(POTION_COST * 3, 0.3 * num(ctx.player.maxHp) * ctx.hpPrice);
  // Зелья с будущим: Ritual (+Сила каждый ход), Regen (лечение следующих ходов), Ambergris (лишний ход).
  if (r.ritualGain) value += r.ritualGain * STRENGTH_HITS * chip * perm * Math.max(0, turns - 1) / 2;
  if (r.regenGain) {
    let heal = 0;
    for (let k = 1; k < r.regenGain && k < turns; k += 1) heal += (r.regenGain - k) * FUTURE ** k;
    value += heal * ctx.hpPrice;
  }
  if (r.extraTurn) value += r.extraTurn * num(ctx.damagePerTurn) * chip;
  // Силы врагов: Imbalanced (оглушён на следующий ход — сбережёт его удар), Paper Cuts (макс. HP — навсегда),
  // Suck/Ravenous (рост силы — удары следующих ходов сильнее).
  for (const j of r.imbalancedStun || []) {
    const nx = ctx.next ? ctx.next[j] : null;
    value += (nx ? nx.expected : intentDamage(ctx.enemies[j]).total) * ctx.hpPrice * FUTURE;
  }
  value -= num(r.maxHpLost) * ctx.hpPrice * 3;
  value -= (num(r.suckGain) + num(r.ravenousGain)) * Math.max(0, turns - 1) * ctx.hpPrice * 0.5;
  if ((ctx.keepsBlock || r.blur) && r.blockLeft > 0) {
    value += Math.min(r.blockLeft, ctx.nextIncoming) * ctx.hpPrice * (ctx.nextCertain ? 1 : FUTURE);
  }
  value += 0.5 * r.unknown - potionCost(r.potions, ctx.potionMode);
  value += bossMechanicsValue(r, ctx, turns, perm);
  value += skirmishValue(r, ctx);
  value -= r.hpLoss * ctx.hpPrice;
  value -= 2 * num(r.debuffsTaken);
  if (r.hpLoss >= num(ctx.player.hp)) value -= DEATH;
  return value;
}

const LOOK_REASONS = new Set(["window_power", "weak_before_hit", "keep_block", "race_ramping", "focus_threat", "no_block_needed", "dont_kill"]);

// Что враг делает ходом без удара — для причины «Блок не нужен: X бафается».
function quietVerb(d) {
  return tr(`combat.quiet${!d || d.damage > 0 ? "None" : moveKind(d)}`);
}

function turnsText(n) {
  return tr("common.turns", { n });
}

function shorten(text, max = MAX_HEADLINE) {
  return each((s) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`), text);
}

// Карты из руки/зелья, без созданных по ходу (Shiv).
function playedSteps(r) {
  return r.steps.filter((step) => !step.generated).length;
}

function stepsText(steps, withTargets) {
  return steps.map((s) => {
    if (!withTargets) return s.card;
    if (s.targetLabel) return `${s.card} (${s.targetLabel})`;
    return s.target ? `${s.card} (${s.target})` : s.card;
  }).join(" → ");
}

function headline(prefix, steps, multiEnemy) {
  return each((full, plain, head) => {
    if (full.length <= MAX_HEADLINE) return full;
    if (plain.length <= MAX_HEADLINE) return plain;
    // Цепочка не влезает — заголовок без неё (шаги всё равно в plan.steps).
    return shorten(head.replace(/:\s*$/, ""));
  }, `${prefix}${stepsText(steps, multiEnemy)}`, `${prefix}${stepsText(steps, false)}`, prefix);
}

// Osty к началу твоего следующего хода.
function ostyPlan(r) {
  return { taken: Math.round(num(r.ostyTaken)), hpAfter: Math.round(num(r.ostyHp)), dies: num(r.ostyHp) <= 0 && Boolean(r.ostyDied || r.ostyDeaths > 0) };
}

function ostyText(r) {
  if (!r || !(r.ostyTaken > 0)) return "";
  return tr("combat.ostyTakesDamage", { ostyTaken: Math.round(r.ostyTaken), extra: r.ostyHp > 0 ? tr("combat.hpLeft", { ostyHp: Math.round(r.ostyHp) }) : tr("combat.andDies") });
}

function capitalizeFirst(text) {
  return capitalize(text);
}

function lossText(hpLoss, hp, fairy = false) {
  if (fairy) return tr("combat.lethalButFairyInA", { max: Math.max(0, hp - hpLoss) });
  if (hpLoss < 0) return tr("combat.youHealHpTo", { hpLoss: -hpLoss, hp: hp - hpLoss });
  return tr("combat.youLoseHpLeft", { hpLoss, max: Math.max(0, hp - hpLoss) });
}

function turnStateOf(combat) {
  if (typeof combat?.turnState === "string" && combat.turnState) return combat.turnState;
  if (combat?.side && combat.side !== "Player") return "enemy";
  if (combat?.phase === "Start" || combat?.phase === "AutoPrePlay") return "dealing";
  if (combat?.phase === "AutoPostPlay" || combat?.phase === "End") return "ending";
  return "player";
}

const WAIT_TEXTS = {
  enemy: ["combat.enemyTurn", "combat.waitingForYourTurnThe"],
  ending: ["combat.endingTurn", "combat.waitingForYourTurnThe"],
  dealing: ["combat.drawingCards", "combat.waitingForYourHandAnd"],
  busy: ["combat.cardResolving", "combat.waitingForTheEffectTo"]
};

// Структура для отрисовки (renderer не парсит строки). Поля плана всегда на месте:
//   status: waiting | plan | danger | doomed | lethal | end_turn | no_data
//   turnState, waiting, threatened, survives, lethal, hp, maxHp, hpLoss, hpAfter, incoming,
//   incomingBy[{name,id,total,hits}], playerBlock, needBlock, blockGained, energy, energyUsed,
//   steps[{card,target}], kills[], leaderKilled[], potionsUsed[], mainTarget, reason,
//   caution[{enemy,power,id,category}] (силы с неизвестным влиянием / неокончательной смертью).
//   status ещё может быть "caution": урона по расчёту хватает, но «Летал» не обещаем.
//   future[{enemy, kind: vulnerable|weak, extended, turns, value}] — польза на следующие ходы;
//   lookahead{turnsLeft, damagePerTurn, keepsBlock, next[{enemy,id,certain,options,moves,expected,max}]};
//   potionReason: survive | slots_full | turn_earlier | saves_hp; potionHeld{name, why} — зелье держим;
//   fightPlan{code, text, enemy, enemyId, power, active, show} — «план на бой» элиты/босса (fight-plans.js);
//   stunned[] — кого план оглушит (Plow/Shriek); facing — куда смотрит игрок после плана (Surrounded);
//   steps[].energy (+N энергии), steps[].draw (добор N), steps[].provisional (шаг после добора —
//   предварительный, план пересчитается по новой руке); energyGained; provisional;
//   draw{cards (всего за план), first (ближайший добор), space, overflow, pileSize, fromDiscard, useful, harmful, harmfulCount, usefulKinds, ev,
//   energyLeft, provisional} — шансы добора (useful/harmful: хотя бы одна полезная/вредная, 0..1;
//   null — состав колоды неизвестен, старый мод).
const PLAN_DEFAULTS = {
  status: "plan",
  waiting: null,
  threatened: false,
  survives: true,
  lethal: false,
  energyUsed: 0,
  steps: [],
  kills: [],
  leaderKilled: [],
  potionsUsed: [],
  mainTarget: null,
  reason: null,
  caution: [],
  future: [],
  lookahead: null,
  fightPlan: null,
  stunned: [],
  facing: null,
  potionReason: null,
  potionHeld: null,
  energyGained: 0,
  draw: null,
  provisional: false
};

function scriptFightPlan(enemies, state) {
  try {
    const p = scriptPlanFor(enemies, num(state.ascension));
    if (!p || !p.text) return null;
    const enemy = enemies.find((e) => e.id === p.enemy) || null;
    return { code: `script_${p.code}`, text: p.text, enemy: enemy ? enemy.name : null, enemyId: p.enemy || null, power: null, encounter: p.encounter };
  } catch {
    return null;
  }
}

function adviseModCombat(combat, state = {}) {
  const orbit = asArray(combat?.player?.powers).find((p) => powerKey(p.id) === "ORBIT");
  const relics = playerRelics(asArray(combat?.relics).length ? combat.relics : asArray(state.relicIds).map((id) => ({ id })));
  const walkRelics = relicWalkFx(relics, combat?.playedThisTurn || null);
  // Силы, меняющие цену по ходу: The Sealed Throne (звёзды перед картой), Void Form (первые N карт даром).
  const pws = asArray(combat?.player?.powers);
  const sealedAmt = pws.filter((p) => powerKey(p.id) === "THE_SEALED_THRONE").reduce((s, p) => s + num(p.amount), 0);
  const voidAmt = pws.filter((p) => powerKey(p.id) === "VOID_FORM").reduce((s, p) => s + num(p.amount), 0);
  const veilAmt = pws.filter((p) => powerKey(p.id) === "VEILPIERCER").reduce((s, p) => s + num(p.amount), 0);
  const subAmt = pws.filter((p) => powerKey(p.id) === "SUBROUTINE").reduce((s, p) => s + num(p.amount), 0);
  const walkPowers = sealedAmt > 0 || voidAmt > 0 || veilAmt > 0 || subAmt > 0 ? {
    subroutine: subAmt,
    veil: veilAmt,
    sealed: sealedAmt,
    voidFree: voidAmt > 0 ? Math.max(0, voidAmt - num(combat?.playedThisTurn?.cards)) : null
  } : null;
  WALK_FX = orbit || walkRelics || walkPowers ? {
    ...(orbit ? { orbit: { amount: Math.max(0, num(orbit.amount, 1)), left: Math.max(1, num(orbit.displayAmount, 4)) } } : {}),
    ...(walkRelics ? { relics: walkRelics } : {}),
    ...(walkPowers ? { powers: walkPowers } : {})
  } : null;
  const chemX = relics.find((r) => r.rule && r.rule.kind === "xBonus");
  PARSE_FX = { xBonus: chemX ? relicValue(chemX) : 0 };
  DB_CARDS = new Map();
  let advice;
  try {
    advice = buildCombatAdvice(combat, { ...state, relicsParsed: relics });
  } finally {
    DB_CARDS = null;
    WALK_FX = null;
    PARSE_FX = { xBonus: 0 };
  }
  const plan = { ...PLAN_DEFAULTS, ...advice.plan };
  // «План на бой» — одна строка в начале боя и когда механика меняет решение.
  if (plan.fightPlan?.show && plan.status !== "waiting") {
    // План из скрипта — только если влезает: порядок карт этого хода важнее общей линии на бой.
    const full = tr("combat.fightPlan", { text: plan.fightPlan.text, detail: advice.detail });
    advice.detail = each((all, own) => (plan.fightPlan.power || all.length <= MAX_DETAIL ? shorten(all, MAX_DETAIL) : own), full, advice.detail);
  }
  plan.turnState = turnStateOf(combat);
  plan.hpAfter = Math.max(0, num(plan.hp) - num(plan.hpLoss));
  return { ...advice, plan };
}

// Реликвии для energyWalk: Nunchaku (сколько Атак до +1 энергии), Ivory Tile, Brilliant Scarf (какая по счёту
// карта плана — даром). slack — верхняя граница энергии от реликвий для быстрого отсева наборов.
function relicWalkFx(relics, played) {
  const fx = {};
  const nun = relics.find((r) => r.rule && r.rule.kind === "counter" && r.rule.fx === "energy");
  if (nun && Number.isFinite(nun.counter)) {
    const n = relicN(nun);
    fx.nunchaku = { n, left: n - (nun.counter % n), amount: relicValue(nun) };
  }
  const ivory = relics.find((r) => r.rule && r.rule.kind === "costAtLeast" && !r.rule.before);
  if (ivory) fx.ivory = { n: relicN(ivory), amount: relicValue(ivory) };
  const scarf = relics.find((r) => r.rule && r.rule.kind === "freeNth");
  if (scarf) {
    const at = relicN(scarf) - 1 - num(played?.cards);
    if (at >= 0) fx.scarfAt = at;
  }
  if (!Object.keys(fx).length) return null;
  fx.slack = (subset) => (fx.nunchaku ? fx.nunchaku.amount * Math.ceil(subset.length / fx.nunchaku.n + 1) : 0)
    + (fx.ivory ? fx.ivory.amount * subset.filter((c) => c.cost >= fx.ivory.n).length : 0)
    + (fx.scarfAt !== undefined ? Math.max(0, ...subset.map((c) => c.cost)) : 0);
  return fx;
}

function powerAmountOf(powers, key) {
  return asArray(powers).filter((p) => powerKey(p.id) === key).reduce((sum, p) => sum + num(p.amount), 0);
}

// Карта руки после улучшения: база vars и цена из hand[].upgrade (мод 0.3.10); превью — с теми же
// модификаторами, что у текущей (value = (база + Сила/Ловкость) × множитель).
function upgradedCard(card, strength, dexterity) {
  const u = card.upgrade;
  const vars = {};
  for (const [name, cur] of Object.entries(card.vars || {})) vars[name] = cur;
  for (const [name, newBase] of Object.entries(u.vars || {})) {
    const cur = card.vars?.[name];
    const adj = /Damage/.test(name) ? strength : /Block/.test(name) ? dexterity : 0;
    if (cur && Number.isFinite(cur.base) && cur.base + adj > 0) {
      const scale = (v) => (Number.isFinite(v) ? Math.max(0, Math.round((v / (cur.base + adj)) * (newBase + adj))) : v);
      vars[name] = { base: newBase, ...(Number.isFinite(cur.value) ? { value: scale(cur.value) } : {}), ...(Array.isArray(cur.vs) ? { vs: cur.vs.map(scale) } : {}) };
    } else vars[name] = { base: newBase, value: newBase + adj };
  }
  // Цена: разница канонической цены улучшенной и неулучшенной (generated-card-effects base.cost) — к текущей.
  const canon = loadEffects()[card.id]?.base?.cost;
  const costDelta = !card.upgraded && Number.isFinite(u.cost) && Number.isFinite(canon) && Number.isFinite(card.cost) ? u.cost - canon : 0;
  return { ...card, vars, upgraded: true, keywords: u.keywords?.length ? u.keywords : card.keywords, cost: Math.max(0, card.cost + costDelta), upgrade: null };
}

// Средняя карта стопки (верх колоды добора скрыт): урон (удары × урон) и блок играбельных карт; доли
// Атак/карт с блоком — к Силе/Ловкости.
function pileAverage(pile) {
  const cards = asArray(pile);
  if (!cards.length) return null;
  let damage = 0;
  let block = 0;
  let attacks = 0;
  let blocks = 0;
  for (const c of cards) {
    if (c.type === "Status" || c.type === "Curse" || asArray(c.keywords).includes("Unplayable")) continue;
    const d = varNumber(c.vars?.Damage);
    const hits = num(varNumber(c.vars?.Repeat), 1);
    if (d > 0 && c.type === "Attack") {
      damage += d * hits;
      attacks += hits;
    }
    const b = varNumber(c.vars?.Block);
    if (b > 0) {
      block += b;
      blocks += 1;
    }
  }
  return { damage: damage / cards.length, block: block / cards.length, attackShare: attacks / cards.length, blockShare: blocks / cards.length };
}

// Случайная Атака пула персонажа (CardFactory.FilterForCombat: без Basic/Ancient/Event) — средний урон.
let POOL_ATTACKS = null;
function poolAttackAverage(character) {
  const pool = { IRONCLAD: "Ironclad", SILENT: "Silent", DEFECT: "Defect", REGENT: "Regent", NECROBINDER: "Necrobinder" }[String(character || "").toUpperCase()];
  if (!pool) return null;
  if (!POOL_ATTACKS) POOL_ATTACKS = {};
  if (!POOL_ATTACKS[pool]) {
    const list = Object.values(loadEffects()).filter((e) => (e.pools || []).includes(pool) && e.type === "Attack"
      && ["Common", "Uncommon", "Rare"].includes(e.rarity) && e.base?.Damage > 0);
    const n = Math.max(1, list.length);
    POOL_ATTACKS[pool] = list.length ? {
      perHit: list.reduce((s, e) => s + e.base.Damage, 0) / n,
      hits: Math.max(1, Math.round(list.reduce((s, e) => s + (e.base.Repeat || 1), 0) / n))
    } : null;
  }
  return POOL_ATTACKS[pool];
}

// Strike в колоде добора (Hellraiser: CardTag.Strike — карты «… Strike»): доля и средний урон.
function strikeAverage(pile) {
  const cards = asArray(pile);
  if (!cards.length) return null;
  const strikes = cards.filter((c) => /STRIKE/.test(String(c.id)) && c.type === "Attack");
  if (!strikes.length) return { share: 0, damage: 0 };
  return { share: strikes.length / cards.length, damage: strikes.reduce((s, c) => s + num(varNumber(c.vars?.Damage)), 0) / strikes.length };
}

// Как найти цель на экране без имени: позиция слева направо (экранная x мода 0.3.6, иначе index
// снимка, иначе порядок массива) — «левый», «центральный», «правый», при 4+ — «2-й слева»; имя —
// только если оно различает цели; HP в скобках — когда имена совпадают или позиции неизвестны.
const POSITION_WORDS = { 2: ["combat.left", "combat.right"], 3: ["combat.left", "combat.middle", "combat.right"] };
const POSITION_WORDS_TO = { 2: ["combat.left2", "combat.right2"], 3: ["combat.left2", "combat.middle2", "combat.right2"] };
// → [{label, to}] по врагам: label — «левый Crusher», to — для «по …»: «левому Crusher».
function targetLabels(enemies) {
  const n = enemies.length;
  if (n <= 1) return enemies.map(() => null);
  const hasX = enemies.every((e) => Number.isFinite(e.x));
  const hasIndex = enemies.every((e) => Number.isFinite(e.index));
  const known = hasX || hasIndex;
  const order = enemies.map((e, i) => i).sort((a, b) => (hasX ? enemies[a].x - enemies[b].x
    : hasIndex ? enemies[a].index - enemies[b].index : a - b));
  const rank = new Map(order.map((i, k) => [i, k]));
  const names = enemies.map((e) => String(e.name || e.id || "?"));
  const distinct = new Set(names).size === n;
  return enemies.map((e, i) => {
    const k = rank.get(i);
    const tail = distinct ? ` ${names[i]}` : ` (${num(e.hp)})`;
    if (!known) return { label: `${names[i]} (${num(e.hp)})`, to: `${names[i]} (${num(e.hp)})` };
    if (POSITION_WORDS[n]) return { label: `${tr(POSITION_WORDS[n][k])}${tail}`, to: `${tr(POSITION_WORDS_TO[n][k])}${tail}` };
    return { label: tr("combat.fromLeft", { k: k + 1, tail }), to: tr("combat.fromLeft2", { k: k + 1, tail }) };
  });
}

// Lethality: множитель первой Атаки хода и учтён ли он в превью урона карт (мод считает превью по
// текущей истории хода: атак ещё не было → множитель у каждой атаки руки). Проверка по числам: превью
// атаки ≥ (база + Сила) × множитель × Уязвимость цели × Слабость игрока (с допуском на округление).
const POTION_LETHAL_SAVE = 5;
// Рядовой бой: «большой урон» — потеря ≥ 30% текущего HP (и ≥ 10 HP); зелье бережёт ≥ половины, ≥ 10 HP.
const POTION_BIG_LOSS = 0.3;
const POTION_BIG_SAVE = 10;

// Порядки, где первой Атакой идёт другая атака набора (остальные — в прежнем порядке).
function attackFirstVariants(subset) {
  const attacks = subset.filter((c) => c.type === "Attack");
  if (attacks.length < 2) return null;
  const firstPos = subset.indexOf(attacks[0]);
  return attacks.slice(1).map((a) => {
    const rest = subset.filter((c) => c !== a);
    return [...rest.slice(0, firstPos), a, ...rest.slice(firstPos)];
  });
}

function lethalityOf(combat, player, enemies) {
  const amount = powerTotal(player, /^POWER\.LETHALITY/i);
  if (!(amount > 0)) return null;
  const mult = 1 + amount / 100;
  const str = powerTotal(player, /^POWER\.STRENGTH_POWER$/i);
  const weak = powerTotal(player, /^POWER\.WEAK_POWER$/i) > 0 ? 0.75 : 1;
  const checks = [];
  for (const card of asArray(combat?.hand)) {
    if (card.type !== "Attack") continue;
    const dv = card.vars?.Damage;
    const base = Number(dv?.base);
    if (!(base >= 3)) continue;
    asArray(dv.vs).forEach((vs, i) => {
      if (!Number.isFinite(vs) || !enemies[i]) return;
      const vuln = powerTotal(enemies[i], /^POWER\.VULNERABLE_POWER$/i) > 0 ? 1.5 : 1;
      const plain = (base + str) * vuln * weak;
      checks.push(vs >= Math.floor(plain * mult) - 1 && vs > plain);
    });
  }
  // Нет атак в руке — неважно (Shiv из навыка: считаем, что атак ещё не было).
  return { mult, amount, inPreview: checks.length ? checks.some(Boolean) : true };
}

function buildCombatAdvice(combat, state = {}) {
  const alive = asArray(combat?.enemies).filter((e) => num(e.hp) > 0);
  const labels = targetLabels(alive);
  const enemies = alive.map((e, i) => (labels[i] ? { ...e, targetLabel: labels[i].label, targetTo: labels[i].to } : e));
  const player = {
    hp: num(combat?.player?.hp, num(state.hp)),
    maxHp: num(combat?.player?.maxHp, num(state.maxHp, 1)),
    block: num(combat?.player?.block),
    powers: asArray(combat?.player?.powers),
    // Сферы Defect (мод ≥ 0.3.7) — для simulate.
    orbs: Array.isArray(combat?.orbs) ? combat.orbs : null,
    orbSlots: Number.isFinite(combat?.orbSlots) ? combat.orbSlots : null,
    osty: combat?.osty || null,
    handLimit: num(combat?.handLimit, 10),
    // Реликвии (relic-model.js) и сыгранное за ход (мод ≥ 0.3.9) — для триггеров в simulate.
    relics: asArray(state.relicsParsed),
    playedThisTurn: combat?.playedThisTurn || null,
    potionCount: asArray(combat?.potions).length,
    // Fairy in a Bottle (автоматическое): смерть отменяется — лечение 30% макс. HP (зелье тратится).
    fairy: asArray(combat?.potions).some((p) => classifyPotion(p.id).auto),
    drawPileCount: Number.isFinite(combat?.drawPile) ? combat.drawPile : null
  };
  player.lethality = lethalityOf(combat, player, enemies);
  const energy = num(combat?.energy);
  const incoming = enemies.reduce((sum, e) => sum + intentDamage(e).total, 0);
  const needBlock = Math.max(0, incoming - player.block);
  // Живой Osty принимает непогашенный урон атак — угроза меньше (оценка снизу: HP Osty).
  const ostyBuffer = combat?.osty?.alive ? num(combat.osty.hp) : 0;
  const threatened = needBlock - ostyBuffer >= player.hp && player.hp > 0;
  const multiEnemy = enemies.length > 1;
  const breakdown = enemies
    .map((e) => ({ name: e.name, total: intentDamage(e).total }))
    .filter((x) => x.total > 0)
    .map((x) => `${x.name} ${x.total}`)
    .join(", ");
  const incomingLine = incoming > 0
    ? tr("combat.incomingDamageBlockNeedBlock", { incoming, extra: multiEnemy && breakdown ? ` (${breakdown})` : "", block: player.block, needBlock })
    : tr("combat.enemiesDontAttackThisTurn");
  const basePlan = {
    incoming, needBlock, energy, threatened, steps: [], kills: [], lethal: false,
    hpLoss: Math.max(0, needBlock - ostyBuffer), blockGained: 0, survives: needBlock - ostyBuffer < player.hp,
    hp: player.hp,
    maxHp: player.maxHp,
    playerBlock: player.block,
    incomingBy: enemies
      .map((e) => ({ name: e.name, id: e.id, total: intentDamage(e).total, hits: intentDamage(e).hits }))
      .filter((x) => x.total > 0)
  };

  const turnState = turnStateOf(combat);
  if (turnState !== "player") {
    const [rec, detail] = (WAIT_TEXTS[turnState] || WAIT_TEXTS.busy).map((key) => tr(key));
    return { recommendation: rec, detail, pick: null, plan: { ...basePlan, waiting: turnState, status: "waiting" } };
  }
  if (!enemies.length) {
    return { recommendation: tr("combat.combatNoEnemiesVisible"), detail: tr("combat.waitingForCombatData"), pick: null, plan: { ...basePlan, status: "no_data" } };
  }

  const stars = Number.isFinite(combat.stars) ? combat.stars : Infinity;
  OWNER_FX = {
    strength: powerAmountOf(player.powers, "STRENGTH"), vigor: powerAmountOf(player.powers, "VIGOR"),
    weak: powerAmountOf(player.powers, "WEAK") > 0
  };
  const hand = asArray(combat.hand).map((card, i) => parseHandCard(card, i, energy, enemies, stars));
  // Void Form: мод показывает 0 у всех карт, пока не сыграно N; настоящая цена — каноническая (по коду игры).
  const veilNow = powerAmountOf(player.powers, "VEILPIERCER") > 0;
  if (powerAmountOf(player.powers, "VOID_FORM") > 0 || veilNow) for (const c of hand) {
    if (!(powerAmountOf(player.powers, "VOID_FORM") > 0) && !c.ethereal) continue;
    // Мод ≥ 0.3.15: localCost — цена с улучшением и своими скидками, без сил; старый мод — печатная.
    const canon = Number.isFinite(c.localCost) ? c.localCost : loadEffects()[c.id]?.base?.cost;
    if (Number.isFinite(canon) && canon >= 0) c.realCost = canon;
  }
  // Sword Sage уже прибавлен к счётчику клинка (SwordSagePower.TryAddReplays), а розыгрыши от него считает simulate.
  player.outBlades = bladesOutside(hand, combat, player, enemies, energy, stars);
  const sage = powerAmountOf(player.powers, "SWORD_SAGE");
  if (sage > 0) for (const c of [...hand, ...asArray(player.outBlades)]) if (c.sovereignBlade) c.replays = Math.max(0, c.replays - sage);
  // Улучшенные варианты карт руки (Armaments): числа улучшения из мода 0.3.10 с теми же модификаторами.
  const strengthNow = powerAmountOf(player.powers, "STRENGTH");
  const dexNowStart = powerAmountOf(player.powers, "DEXTERITY");
  asArray(combat.hand).forEach((card, i) => {
    if (!card.upgrade) return;
    hand[i].upVariant = parseHandCard(upgradedCard(card, strengthNow, dexNowStart), i, energy, enemies, stars);
  });
  // Ожидания для случайных/скрытых карт: верхняя карта колоды добора (Havoc, Cascade), случайная Атака пула
  // (Infernal Blade), Strike из колоды (Hellraiser); Howl from Beyond в сожжённых.
  player.topAvg = pileAverage(asArray(combat.drawPileCards).length ? combat.drawPileCards : combat.discardPileCards);
  player.poolAttackAvg = poolAttackAverage(state.character || combat?.character);
  player.strikeAvg = strikeAverage(combat.drawPileCards);
  player.howlsInExhaust = asArray(combat.exhaustPileCards).filter((c) => c.id === "CARD.HOWL_FROM_BEYOND")
    .map((c) => ({ base: num(c.vars?.Damage?.base, 18) }));
  // Right Hand Hand в сбросе (вернётся в руку после карты ценой ≥ 2); сколько карт в сбросе (Graveblast, Dredge).
  player.rhhOut = asArray(combat.discardPileCards).filter((c) => c.id === "CARD.RIGHT_HAND_HAND")
    .map((c, k) => parseHandCard(c, 220 + k, energy, enemies, stars));
  player.discardZero = asArray(combat.discardPileCards).filter((c) => c.cost === 0 && !c.costsX).length;
  player.discardCount = Number.isFinite(combat.discardPile) ? combat.discardPile : asArray(combat.discardPileCards).length;
  // Make It So в колоде добора/сбросе (вернётся в руку на 3-м Навыке хода).
  player.makeItSoOut = [...asArray(combat.drawPileCards), ...asArray(combat.discardPileCards)]
    .filter((c) => c.id === "CARD.MAKE_IT_SO").map((c, k) => parseHandCard(c, 200 + k, energy, enemies, stars));
  const drawCards = asArray(combat.drawPileCards);
  player.invincibleTop = drawCards.length ? Math.floor(drawCards.filter((c) => c.id === "CARD.I_AM_INVINCIBLE")
    .reduce((sum, c) => sum + num(varNumber(c.vars?.Block), 10), 0) / drawCards.length) : 0;
  player.howlBase = num(asArray(combat.hand).find((c) => c.id === "CARD.HOWL_FROM_BEYOND")?.vars?.Damage?.base, 18);
  // Fiddle: добор вне добора руки запрещён (ShouldDraw) — карты и зелья «добери N» не добирают.
  if (player.relics.some((r) => r.rule && r.rule.kind === "noMidDraw")) for (const c of hand) c.draw = 0;
  // Second Wind сожжёт Drum of Battle → энергия в этот ход: тогда он идёт первым (энергия на атаки),
  // а не-атаки руки в этом плане уже не сыграть (exhaustEarly).
  for (const c of hand) {
    if (!c.exhaustHand) continue;
    const gain = hand.filter((h) => h !== c && h.type !== "Attack").reduce((sum, h) => sum + h.exhaustEnergy, 0);
    if (gain > 0) {
      c.energyGain = gain;
      c.exhaustEarly = true;
    }
  }
  // Зелья «тратить, не копить»: при смертельной угрозе (как раньше), при полных слотах (следующее
  // выпавшее пропадёт) и в элите/у босса (там зелье дешевле: бой дороже по HP). Одно сильное зелье
  // держим, если по карте впереди босс (≤ 4 этажей) или — в обычном бою — элита (≤ 3).
  const room = String(state.room || "");
  const heldPotions = asArray(combat.potions);
  const slots = num(state.potionSlots, 0);
  const slotsFull = slots > 0 && heldPotions.length >= slots;
  const bigRoom = /Elite|Boss/i.test(room);
  const potionMode = threatened ? "danger" : slotsFull ? "full" : bigRoom ? "big" : null;
  // Рядовой бой без угрозы: зелья копим, но убийство в этот ход с зельем проверяем всегда (lethalOnly —
  // такой план годится, только если он убивает).
  const potionCtx = { maxHp: player.maxHp, orbSlots: player.orbSlots, discardCount: num(combat.discardPile, asArray(combat.discardPileCards).length) };
  let potions = heldPotions.map((p, i) => parsePotion(p, i, enemies, potionCtx)).filter(Boolean)
    .map((p) => (potionMode ? p : { ...p, lethalOnly: true }));
  const route = state.routeAhead || null;
  const bossNear = route && Number.isFinite(route.bossIn) && route.bossIn <= 4 && !/Boss/i.test(room);
  const eliteNear = route && Number.isFinite(route.eliteIn) && route.eliteIn <= 3 && !bigRoom;
  let potionHeld = null;
  if (!threatened && (bossNear || eliteNear) && potions.length) {
    const power = (p) => Math.max(...(p.perHit || [0])) * (p.aoe ? 1.5 : 1) + p.block + 5 * (p.vuln + p.weak) + 3 * p.strength
      + 10 * (p.powerGains || []).length + 6 * p.energyGain + num(p.heal) + num(p.doom) / 2 + 4 * num(p.potionDraw) + num(p.poison) * 1.5;
    const strongest = potions.reduce((a, b) => (power(b) > power(a) ? b : a));
    potions = potions.filter((p) => p !== strongest);
    potionHeld = {
      name: strongest.name,
      why: bossNear ? tr("combat.bossAheadIn", { bossIn: route.bossIn }) : tr("combat.eliteAheadIn", { eliteIn: route.eliteIn })
    };
  }
  // Карта дороже текущей энергии — кандидат, если энергию могут дать другие карты руки.
  const maxEnergy = energy + [...hand.filter((c) => c.playable), ...potions].reduce((sum, c) => sum + (c.energyGain || 0), 0);
  // Цена может упасть по ходу (Stomp, Pinpoint, Midnight; Навыки после Corruption) — верхняя граница скидки:
  // по карте за каждую другую карту руки; точно проверит energyWalk.
  const corruptionInHand = hand.some((h) => (h.powerGains || []).some((g) => g.key === "CORRUPTION"));
  const veilInHand = hand.some((h) => (h.powerGains || []).some((g) => g.key === "VEILPIERCER"));
  const enlightenInHand = hand.some((h) => h.enlighten);
  const touchHeld = potions.some((p) => p.touch);
  // Сколько смертей может случиться до Melancholy (верхняя граница скидки).
  const melancholyKills = enemies.filter((e) => num(e.hp) > 0).length;
  const discountMax = (c) => (c.cheaperPerAttack || c.cheaperPerSkill || c.cheaperPerExhaust ? hand.length * 2
    : c.cheaperPerEthereal ? hand.length * c.cheaperPerEthereal
    : c.cheaperPerStatus ? hand.length * 2
    : c.cheaperPerDeath ? Math.min(c.cost, melancholyKills * c.cheaperPerDeath)
    : enlightenInHand && !c.enlighten && !c.costsX ? Math.max(0, c.cost - 1)
    : c.zeroAfterOsty || (corruptionInHand && c.type === "Skill") || (veilInHand && c.ethereal) || (touchHeld && !c.costsX) ? c.cost : 0);
  // Сам клинок не из руки — кандидат, только если на него хватает энергии (достаточно сильнейшего).
  const reach = player.outBlades.filter((c) => c.playable && c.cost <= maxEnergy)
    .sort((a, b) => Math.max(...b.perHit) - Math.max(...a.perHit)).slice(0, 1);
  const candidates = [...hand.filter((c) => c.playable && c.cost - discountMax(c) <= maxEnergy), ...reach, ...potions].slice(0, 12);
  const dangerLine = threatened ? tr("combat.lethalHitIncomingHp", { incoming, hp: player.hp }) : null;

  if (!candidates.length) {
    // Пустой ход тоже через simulate: реликвии и силы конца хода (Orichalcum, Tungsten Rod, Lizard Tail…).
    const idle = player.relics.length || player.osty?.alive ? simulate([], enemies, player, enemies.map((_, i) => i), null, hand) : null;
    const loss = idle ? idle.hpLoss : needBlock;
    const dead = loss >= player.hp && player.hp > 0;
    const head = dead
      ? tr("combat.nothingToPlay", { dangerLine })
      : energy <= 0 ? tr("combat.noEnergyEndTurn") : tr("combat.nothingToPlayEndTurn");
    return {
      recommendation: shorten(head),
      detail: shorten(tr("combat.endTurn", { incomingLine, lossText: lossText(loss, player.hp), ostyText: ostyText(idle) }), MAX_DETAIL),
      pick: null,
      plan: { ...basePlan, status: "end_turn", hpLoss: loss, survives: loss < player.hp, ...(idle?.reviveUsed ? { reviveUsed: true } : {}),
        osty: idle && combat.osty ? ostyPlan(idle) : null }
    };
  }

  if (!hand.some((c) => c.hasNumbers) && !potions.length) {
    return {
      recommendation: threatened ? dangerLine : incoming > 0 ? tr("combat.incomingDamageNeedBlock", { incoming, needBlock }) : tr("combat.enemiesDontAttackFreeTo"),
      detail: shorten(tr("combat.theModSentNoCard", { incomingLine }), MAX_DETAIL),
      pick: null,
      plan: { ...basePlan, status: "no_data" }
    };
  }

  const ramping = enemies.map(isRamping);
  // Длинный бой: у врагов заметно больше HP, чем рука может снять за 4 хода.
  const attackCards = hand.filter((c) => c.playable && c.perHit);
  const attackCost = attackCards.reduce((s, c) => s + Math.max(1, c.cost), 0);
  const handDamage = attackCards.reduce((s, c) => s + Math.max(...c.perHit) * c.hits, 0)
    * Math.min(1, energy / Math.max(1, attackCost));
  const enemyPool = enemies.reduce((s, e) => s + num(e.hp) + num(e.block), 0);
  const ctx = {
    enemies,
    player,
    ramping,
    turnDamage: handDamage,
    longFight: enemyPool > 4 * Math.max(1, handDamage),
    bigFight: bigRoom,
    potionMode
  };
  const hpAct = hpCostFactor(state, player);
  ctx.hpCostFactor = hpAct.factor;
  ctx.hpPrice = hpPrice(ctx);
  // Взгляд вперёд: длина боя, следующий ход врагов, рост силы, сохраняемый блок.
  const fight = fightLength(combat, hand, enemies, energy);
  ctx.turnsLeft = fight.turnsLeft;
  ctx.damagePerTurn = fight.damagePerTurn;
  ctx.deckDebuffs = fight.debuffs;
  // Скрипты врагов: прогноз на 3 хода (текущий + 2) по автомату из кода игры.
  ctx.fc = enemies.map((e) => {
    try {
      return scriptForecast(e, combat, { turns: 3, ascension: state.ascension });
    } catch {
      return null;
    }
  });
  ctx.next = enemies.map((e, i) => (ctx.fc[i] ? nextFromScript(e, ctx.fc[i]) : nextTurnOf(e)));
  // Рост силы по скрипту (свои баффы через ход) — как Ritual: гонка.
  ctx.growth = enemies.map((e, i) => {
    const base = rampGrowth(e);
    const fc = ctx.fc[i];
    if (!fc || fc.turns.length < 3) return base;
    const s0 = fc.turns[0].dist[0]?.strength || 0;
    const s2 = fc.turns[2].dist.reduce((sum, d) => sum + d.p * d.strength, 0);
    return Math.max(base, Math.round(((s2 - s0) / 2) * 10) / 10);
  });
  // Предотвращённый урон за ближайшие ходы — только если хоть у одного врага есть прогноз по автомату.
  ctx.reattach = enemies.map((e) => powerTotal(e, /REATTACH/i));
  ctx.skirmishOn = ctx.fc.some(Boolean) && enemies.length > 1;
  ctx.skirmishSkip = enemies.map((e) => e.hittable === false || asArray(e.powers).some((p) => classifyPower(p.id).category === "nokill"));
  ctx.skirmish0 = ctx.skirmishOn ? skirmishCost(enemies.map((e) => num(e.hp)), ctx) : 0;
  ctx.keepsBlock = player.powers.some((p) => KEEP_BLOCK.test(String(p.id || "")));
  ctx.profile = deckProfile(combat, SHIV_CARDS, (c) => (cardEffect(c.id).tokens.includes("CardPileCmd.Draw") ? num(varNumber(c.vars?.Cards), 0) : 0));
  const knownNext = ctx.next.filter(Boolean);
  ctx.nextIncoming = knownNext.length
    ? ctx.next.reduce((sum, nx, i) => sum + (nx ? nx.expected : intentDamage(enemies[i]).total), 0)
    : enemies.reduce((sum, e) => sum + Math.max(intentDamage(e).total, FUTURE_HIT), 0);
  ctx.nextCertain = knownNext.length === enemies.length && knownNext.every((nx) => nx.certain);
  // План на бой (элиты/боссы): главная механика; показываем в начале боя и когда она меняет решение.
  // Нет особой механики по силам — план из скриптов встречи (encounter-scripts.js): побег, призыв,
  // саппорт, рост силы, статусы, пиковый удар, окна без удара; показывается в начале боя.
  const fightPlanBase = fightPlanFor(enemies, player) || scriptFightPlan(enemies, state);
  const lookView = {
    turnsLeft: fight.turnsLeft,
    damagePerTurn: fight.damagePerTurn,
    keepsBlock: ctx.keepsBlock,
    next: enemies.map((e, i) => (ctx.next[i]
      ? { enemy: e.name, id: e.id, certain: ctx.next[i].certain, options: ctx.next[i].options, moves: ctx.next[i].moves, expected: Math.round(ctx.next[i].expected), max: ctx.next[i].max }
      : null)).filter(Boolean),
    // Скрипт врага (enemy-script.js): следующие ходы — самый вероятный ход, его шанс, текст («3×12»).
    script: enemies.map((e, i) => {
      const fc = ctx.fc[i];
      if (!fc) return null;
      return {
        enemy: e.name,
        id: e.id,
        exact: fc.exact,
        turns: fc.turns.slice(1).map((t) => {
          const top = t.dist[0] || null;
          return { k: t.k, move: top ? top.move : null, p: top ? Math.round(top.p * 100) / 100 : 0, text: moveText(top), expected: Math.round(t.expected), max: t.max };
        })
      };
    }).filter(Boolean)
  };

  // Порядок целей: опасные (бьют сейчас и по скрипту в следующие ходы, наращивают силу), при равенстве —
  // у кого меньше HP.
  const threatOf = (i) => intentDamage(enemies[i]).total + (ctx.fc[i] ? FUTURE * enemyTurnDamage(ctx, i, 1) + FUTURE * FUTURE * enemyTurnDamage(ctx, i, 2) : 0);
  const targets = enemies
    .map((e, i) => i)
    .filter((i) => enemies[i].hittable !== false)
    .sort((a, b) => {
      const da = threatOf(a) + (ramping[a] ? 8 : 0);
      const db = threatOf(b) + (ramping[b] ? 8 : 0);
      if (db !== da) return db - da;
      return num(enemies[a].hp) + num(enemies[a].block) - (num(enemies[b].hp) + num(enemies[b].block));
    });
  const targetList = targets.length ? targets : enemies.map((e, i) => i);

  const leaderIdx = enemies.map((e, i) => i).filter((i) => !isMinion(enemies[i]));
  let best = null;
  let bestNoPotion = null;
  let bestNoSelf = null;
  let bestLethal = null;
  let bestPotionLethal = null;
  // Рядовой бой: лучший план с зельем без убийства всех (частичная польза: убить одного, снять блок, выжить).
  let bestPotionSave = null;
  let bestChance = null;
  const chanceKey = (r) => [
    r.kills.length + r.fled.length,
    leaderIdx.reduce((s, i) => s + r.st[i].dealt, 0),
    r.st.reduce((s, e) => s + e.dealt, 0),
    -r.hpLoss
  ];
  const better = (a, b) => {
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  };

  // Ограничения на число карт (Ringing — 1 карта, Smoggy — 1 Skill), с игрока или с врагов.
  const limitFx = [player, ...enemies].map(modeledEffects);
  const oneCard = limitFx.some((fx) => fx.oneCard);
  const oneSkill = limitFx.some((fx) => fx.oneSkill);
  // Normality в руке: не больше CalculatedCards (3 − уже сыграно) карт за ход.
  const caps = hand.filter((c) => c.playCap !== null).map((c) => c.playCap);
  // Velvet Choker: не больше 6 карт за ход (ShouldPlay) — с учётом уже сыгранных.
  const choker = player.relics.find((r) => r.rule && r.rule.kind === "playCap");
  if (choker) caps.push(Math.max(0, relicN(choker) - num(player.playedThisTurn?.cards)));
  const playCap = caps.length ? Math.max(0, Math.min(...caps)) : null;
  // Chains of Binding (на тебе): из карт Bound — одна за ход.
  const boundLeft = limitFx[0].chains ? Math.max(0, 1 - num(player.playedThisTurn?.bound)) : null;
  // Силы врагов, из-за которых «Летал» нельзя обещать.
  const caution = [];
  for (const enemy of enemies) {
    for (const power of asArray(enemy.powers)) {
      const { category } = classifyPower(power.id);
      if (category === "unknown" || category === "nokill") {
        caution.push({ enemy: enemy.name, power: power.name || power.id, id: power.id, category });
      }
    }
  }
  // Пояснения по смоделированным силам врагов («не больше 9 HP за удар», шипы…).
  const powerNotes = [];
  // Боевая реликвия без модели — «не учтена реликвия X — проверь урон», летал не обещаем.
  for (const r of player.relics) {
    if (r.category !== "approx") continue;
    caution.push({ enemy: tr("combat.you"), self: true, power: r.name, id: r.id, category: "unknown", relic: true });
    powerNotes.push({ text: tr("combat.relicNotModeledCheckThe", { r: r.name }), kind: "relic_unknown" });
  }
  // Сила игрока, меняющая числа хода, которую симуляция не считает, — «проверь», а не тихий пропуск.
  for (const power of asArray(player.powers)) {
    const key = powerKey(power.id);
    if (APPLY[key] || PLAYER_SIM_POWERS.has(key) || classifyPower(power.id).category !== "unknown" || !turnHooks(power.id).length) continue;
    const name = power.name || titleFromGameId(power.id);
    if (caution.some((c) => c.id === power.id)) continue;
    caution.push({ enemy: tr("combat.you"), self: true, power: name, id: power.id, category: "unknown" });
    powerNotes.push({ text: tr("combat.yourPowerNotModeledCheck", { name }), kind: "self_unknown" });
  }
  for (const enemy of enemies) {
    for (const power of asArray(enemy.powers)) {
      const note = classifyPower(power.id).category === "modeled" ? powerNote(power) : null;
      if (note && classifyPower(power.id).kind !== "minion") powerNotes.push({ text: tr("combat.text", { enemy: enemy.name, note }), kind: classifyPower(power.id).kind });
    }
  }
  // Смоделированные силы врагов на тебе (Chains of Binding): пометка; без данных о проклятиях карт — «проверь».
  for (const power of asArray(player.powers)) {
    const pc = classifyPower(power.id);
    if (pc.category !== "modeled" || pc.kind !== "chains") continue;
    const seen = hand.some((h) => h.affliction);
    powerNotes.push({ text: seen ? tr("combat.onYou", { powerNote: powerNote(power) }) : tr("combat.chainsOfBindingBoundCards"), kind: "chains" });
    if (!seen) caution.push({ enemy: tr("combat.you"), self: true, power: power.name || "Chains of Binding", id: power.id, category: "unknown", why: tr("combat.boundCardsNotVisibleNeeds") });
  }
  // Заметка о силе, которую уже называет «план на бой», не повторяется.
  const shownPlanKind = fightPlanBase ? classifyPower(fightPlanBase.power).kind : null;
  const visibleNotes = powerNotes.filter((n) => !(shownPlanKind && n.kind === shownPlanKind));
  const notesText = visibleNotes.length ? ` ${visibleNotes.map((n) => n.text).join(" ")}` : "";
  // Все живые сегменты умирают разом — бой кончается, про «встанет снова» говорить незачем.
  const lethalNotes = powerNotes.filter((n) => n.kind !== "reattach");
  const lethalNotesText = lethalNotes.length ? ` ${lethalNotes.map((n) => n.text).join(" ")}` : "";

  const cardOrder = makePlayOrder(threatened, enemies.some((e) => hasPower(e, /^POWER\.SLOW_POWER$/) || asArray(e.powers).some((p) => /^POWER\.SLOW_POWER$/.test(String(p.id || "")))));
  const drawCtx = {
    combat, enemies, player, ctx, cardOrder, hand,
    handSize: asArray(combat.hand).length,
    handLimit: num(combat.handLimit, 10)
  };

  const drawByMask = new Map();
  // Все разыгранные варианты: оценка добора (дорогая) — потом, только где она может изменить выбор.
  const results = [];
  const n = candidates.length;
  // mask = 0 — «ничего не играть» (бывает лучшим, например при смертельных шипах).
  const handKeys = new Map(hand.map((c, i) => [c, rawKey(asArray(combat.hand)[i])]));
  const twins = twinBits(candidates.map((c) => handKeys.get(c) || null));
  for (let mask = 0; mask < 1 << n; mask += 1) {
    if (skipsTwin(mask, twins)) continue;
    const subset = [];
    let cost = 0;
    for (let i = 0; i < n; i += 1) {
      if (mask & (1 << i)) {
        subset.push(candidates[i]);
        // X-карта платит тем, что останется (xOrders).
        if (!candidates[i].costsX) cost += candidates[i].cost;
      }
    }
    if (reach.length && subset.includes(reach[0])
      && !subset.some((c) => (reach[0].needsBlade === "summon" ? c.summonsBlade : c.forge > 0))) continue;
    // Pounce (FreeSkillPower): следующий Навык — за 0 (точно проверит energyWalk).
    const freeSkills = subset.some((c) => (c.powerGains || []).some((g) => g.key === "FREE_SKILL"))
      ? Math.max(0, ...subset.filter((c) => c.type === "Skill").map((c) => c.cost)) : 0;
    const freeAttacks = subset.some((c) => (c.powerGains || []).some((g) => g.key === "FREE_ATTACK"))
      ? Math.max(0, ...subset.filter((c) => c.type === "Attack").map((c) => c.cost)) : 0;
    const stompOff = (subset.some((c) => c.cheaperPerAttack) ? subset.filter((c) => c.type === "Attack").length : 0)
      + (subset.some((c) => c.cheaperPerSkill) ? subset.filter((c) => c.type === "Skill" && !c.potion).length : 0);
    // Orbit: +N энергии за каждые 4 потраченные (верхняя граница; точно проверит energyWalk).
    const orbitOff = WALK_FX?.orbit ? WALK_FX.orbit.amount * (1 + Math.floor(Math.max(0, cost - WALK_FX.orbit.left) / 4)) : 0;
    // Реликвии на энергию (верхняя граница; точно проверит energyWalk).
    const relicOff = WALK_FX?.relics ? WALK_FX.relics.slack(subset) : 0;
    // Corruption (Навыки за 0 после неё) и Midnight (−1 за сожжённую) — верхняя граница; точно — energyWalk.
    const corrOff = subset.some((c) => (c.powerGains || []).some((g) => g.key === "CORRUPTION"))
      ? subset.filter((c) => c.type === "Skill" && !c.potion).reduce((sum, c) => sum + c.cost, 0) : 0;
    const midOff = subset.some((c) => c.cheaperPerExhaust) ? subset.reduce((sum, c) => sum + (c.exhausts ? 1 : 0) + (c.shivs || 0) + (c.exhaustChoice ? 1 : 0), 0) + corrOff : 0;
    // Necrobinder: Flatten (0 после атаки Osty), Banshee's Cry (−2 за Ethereal), Veilpiercer (Ethereal даром).
    const necroOff = subset.reduce((sum, c) => sum
      + (c.cheaperPerStatus ? Math.min(c.cost, subset.reduce((n, o) => n + (o.statusMade || 0), 0)) : 0)
      + (c.type === "Power" && subset.some((o) => (o.powerGains || []).some((g) => g.key === "FREE_POWER" || g.key === "CURIOUS")) ? c.cost : 0)
      + (subset.some((o) => o.enlighten) && !c.enlighten ? Math.max(0, c.cost - 1) : 0)
      + (c.type === "Power" && !c.potion ? Math.min(c.cost, num(WALK_FX?.powers?.subroutine)
        + subset.reduce((n, o) => n + (o.powerGains || []).filter((g) => g.key === "SUBROUTINE").reduce((m, g) => m + g.amount, 0), 0)) : 0)
      + (c.cheaperPerDeath ? Math.min(c.cost, melancholyKills * c.cheaperPerDeath) : 0)
      + (c.zeroAfterOsty && subset.some((o) => o !== c && o.ostyAttack) ? c.cost : 0)
      + (c.cheaperPerEthereal ? c.cheaperPerEthereal * subset.filter((o) => o !== c && o.ethereal).length : 0)
      + (c.ethereal && subset.some((o) => (o.powerGains || []).some((g) => g.key === "VEILPIERCER")) ? c.cost : 0), 0)
      // Touch of Insanity: самая дорогая карта набора — за 0.
      + (subset.some((o) => o.touch) ? Math.max(0, ...subset.filter((o) => !o.potion && !o.costsX).map((o) => o.cost)) : 0);
    if (cost - freeSkills - freeAttacks - stompOff - orbitOff - relicOff - corrOff - midOff - necroOff > energy + subset.reduce((sum, c) => sum + c.energyGain, 0)) continue;
    if (oneCard && subset.filter((c) => !c.potion).length > 1) continue;
    if (oneSkill && subset.filter((c) => c.type === "Skill").length > 1) continue;
    // Chains of Binding: карт Bound за ход — одна (с учётом уже сыгранных, мод ≥ 0.3.13).
    if (boundLeft !== null && subset.filter((c) => /BOUND/i.test(String(c.affliction || ""))).length > boundLeft) continue;
    if (playCap !== null && subset.filter((c) => !c.potion).length > playCap) continue;
    if (subset.some((c) => c.exhaustEarly) && subset.some((c) => !c.exhaustHand && !c.potion && c.type !== "Attack")) continue;
    subset.sort(cardOrder);
    let xLast = null;
    if (subset.some((c) => c.costsX && !c.potion)) {
      const orders = xOrders(subset, energy, stars);
      if (!orders) continue;
      subset.splice(0, subset.length, ...orders[0]);
      xLast = orders[1] || null;
    }
    let walk = energyWalk(subset, energy, stars);
    // Melancholy дешевеет за каждую смерть до неё: играем последней, цена — по нужному числу убийств; случились ли
    // они, проверит расчёт (deathDiscount ниже).
    let deathDiscount = 0;
    if (!walk && melancholyKills > 0 && subset.some((c) => c.cheaperPerDeath)) {
      const m = subset.find((c) => c.cheaperPerDeath);
      const rest = subset.filter((c) => c !== m);
      for (let k = 1; k <= melancholyKills && !walk; k += 1) {
        deathDiscount = Math.min(m.cost, k * m.cheaperPerDeath);
        walk = energyWalk([...rest, { ...m, cost: m.cost - deathDiscount }], energy, stars);
      }
      if (walk) subset.splice(0, subset.length, ...rest, m);
    }
    if (!walk) continue;
    const lethalOnlySet = subset.some((c) => c.lethalOnly);
    const hunt = subset.find((c) => c.id === "CARD.THE_HUNT");
    const lethalVariants = player.lethality && player.lethality.inPreview ? attackFirstVariants(subset) : null;
    // Силы, которые срабатывают на следующие карты (Inferno, Rupture, Feel No Pain…), — вперёд энергетических
    // карт, если энергии хватает (Inferno → Bloodletting: потеря HP бьёт всех).
    const boosters = subset.filter((c) => !c.perHit && (c.powerGains || []).some((g) => BOOSTS_LATER.has(g.key)));
    let boostFirst = null;
    if (boosters.length && subset.indexOf(boosters[boosters.length - 1]) >= boosters.length) {
      const alt = [...boosters, ...subset.filter((c) => !boosters.includes(c))];
      if (energyWalk(alt, energy, stars)) boostFirst = alt;
    }
    const extraVariants = [...transfigureVariants(subset), ...beatVariants(subset), ...(xLast ? [xLast] : []), ...potionAimVariants(subset, enemies)]
      .filter((v) => energyWalk(v, energy, stars));
    for (const t of targetList) {
      const order = [t, ...targetList.filter((i) => i !== t)];
      let r = simulate(subset, enemies, player, order, t, hand);
      if (deathDiscount > 0 && num(r.melancholyRefund) < deathDiscount) continue;
      if (extraVariants.length) {
        r.score = scorePlan(r, ctx);
        for (const v of extraVariants) {
          const rv = simulate(v, enemies, player, order, t, hand);
          rv.score = scorePlan(rv, ctx);
          // Летал выше счёта (как у вариантов Lethality).
          if (rv.allDead !== r.allDead ? rv.allDead : rv.score > r.score) {
            rv.orderedSubset = v;
            r = rv;
          }
        }
      }
      if (boostFirst) {
        const rb = simulate(boostFirst, enemies, player, order, t, hand);
        if (scorePlan(rb, ctx) > scorePlan(r, ctx)) {
          rb.orderedSubset = boostFirst;
          r = rb;
        }
      }
      // Lethality (+N% первой Атаке хода): кому быть первой атакой — по числам, а не по правилу (Thunderclap
      // с Уязвимостью первым или самая сильная атака первой).
      if (lethalVariants) {
        r.score = scorePlan(r, ctx);
        for (const v of lethalVariants) {
          const rv = simulate(v, enemies, player, order, t, hand);
          rv.score = scorePlan(rv, ctx);
          if (rv.score > r.score || (rv.allDead && !r.allDead)) {
            rv.orderedSubset = v;
            r = rv;
          }
        }
      }
      // The Hunt: убийство ею даёт доп. награду картой (TheHunt.OnPlay → AddExtraReward) — добиваем ею:
      // остальное плана сначала, The Hunt последней, если без неё враг ещё жив.
      if (r.allDead && hunt) {
        const rest = subset.filter((c) => c !== hunt);
        const restR = simulate(rest, enemies, player, order, t, hand);
        if (!restR.allDead) {
          const last = simulate([...rest, hunt], enemies, player, order, t, hand);
          if (last.allDead) {
            r = last;
            r.huntKill = true;
          }
        }
      }
      // Рядовой бой: зелье — только с причиной (убьёт всех; или сбережёт много HP — проверка после перебора).
      if (lethalOnlySet && !r.allDead && !(r.hpLoss < player.hp)) continue;
      r.subset = r.orderedSubset || subset;
      r.targetOrder = order;
      r.startTarget = t;
      r.score = scorePlan(r, ctx);
      r.energyGained = walk.gained;
      r.energyLeft = walk.left + num(r.melancholyRefund) - deathDiscount;
      if (r.madePaid > r.energyLeft) r.score -= (r.madePaid - Math.max(0, r.energyLeft)) * DRAW_UNKNOWN * 0.75;
      r.starsLeft = walk.starsLeft;
      // Потрачено по ходу плана (Pounce: Навык за 0) — не сумма цен.
      r.cost = energy + walk.gained - walk.left;
      r.draw = null;
      if (subset.some((c) => c.draw > 0)) {
        r.drawMask = mask;
        r.drawCards = drawsOf(subset);
      }
      r.lethalOnlySet = lethalOnlySet;
      results.push(r);
    }
  }

  // Оценка добора почти не зависит от стартовой цели — одна на набор карт (первая цель набора).
  const ensureDraw = (r) => {
    if (!r || r.drawMask === undefined || r.draw) return r;
    if (!drawByMask.has(r.drawMask)) {
      drawByMask.set(r.drawMask, drawInfo(r, r.subset, r.targetOrder, r.startTarget, r.energyLeft, drawCtx));
    }
    r.draw = drawByMask.get(r.drawMask);
    r.score += r.draw.ev;
    return r;
  };
  // Ветви и границы: добор даёт не больше DRAW_GAIN_CAP за карту (drawnPlay), так что вариант с добором
  // считаем, только если его оценка с этим потолком может обогнать лучший вариант своего класса (всего,
  // без зелий, без самоурона). Остальные проиграют при любом доборе — выбор тот же, что при полном счёте.
  {
    const top = { all: -Infinity, noPotion: -Infinity, noSelf: -Infinity };
    const noSelfOf = (r) => !r.subset.some((c) => c.selfHpLoss > 0);
    const raise = (r) => {
      if (r.lethalOnlySet) return;
      top.all = Math.max(top.all, r.score);
      if (!r.potions) top.noPotion = Math.max(top.noPotion, r.score);
      if (noSelfOf(r)) top.noSelf = Math.max(top.noSelf, r.score);
    };
    results.filter((r) => r.drawMask === undefined).forEach(raise);
    const bound = (r) => r.score + DRAW_GAIN_CAP * Math.max(1, r.drawCards);
    const drawn = results.filter((r) => r.drawMask !== undefined).sort((a, b) => bound(b) - bound(a));
    for (const r of drawn) {
      const b = bound(r);
      // Зелье в рядовом бою без убийства: добор — только если такой план выберут (см. potionBigSave).
      if (r.lethalOnlySet && !r.allDead) continue;
      if (r.lethalOnlySet || b >= top.all || (!r.potions && b >= top.noPotion) || (noSelfOf(r) && b >= top.noSelf)) {
        ensureDraw(r);
        raise(r);
      }
    }
  }

  for (const r of results) {
    const subset = r.subset;
    {
      if (r.lethalOnlySet) {
        if (!r.allDead) {
          if (!bestPotionSave || r.score > bestPotionSave.score) bestPotionSave = r;
          continue;
        }
        if (r.hpLoss < player.hp && (!bestPotionLethal || r.potions < bestPotionLethal.potions
          || (r.potions === bestPotionLethal.potions && Boolean(r.huntKill) !== Boolean(bestPotionLethal.huntKill) && r.huntKill)
          || (r.potions === bestPotionLethal.potions && Boolean(r.huntKill) === Boolean(bestPotionLethal.huntKill)
            && r.cost < bestPotionLethal.cost))) bestPotionLethal = r;
        continue;
      }
      if (!best || r.score > best.score || (r.score === best.score
        && (r.cost < best.cost || (r.cost === best.cost && playedSteps(r) < playedSteps(best))))) best = r;
      if (!r.potions && (!bestNoPotion || r.score > bestNoPotion.score)) bestNoPotion = r;
      if (!subset.some((c) => c.selfHpLoss > 0) && (!bestNoSelf || r.score > bestNoSelf.score)) bestNoSelf = r;
      // Невозможный порядок (forcedBurn: Clash при не-атаке в руке, лимит Sloth…) — не летал.
      if (r.allDead && !r.forcedBurn && r.hpLoss < player.hp && (!bestLethal || r.potions < bestLethal.potions
        || (r.potions === bestLethal.potions && Boolean(r.huntKill) !== Boolean(bestLethal.huntKill) && r.huntKill)
        || (r.potions === bestLethal.potions && Boolean(r.huntKill) === Boolean(bestLethal.huntKill) && (r.cost < bestLethal.cost
          || (r.cost === bestLethal.cost && playedSteps(r) < playedSteps(bestLethal)))))) {
        bestLethal = r;
      }
      if (!bestChance || better(chanceKey(r), chanceKey(bestChance))) bestChance = r;
    }
  }

  // Выбранным вариантам — оценка добора для текста (на выбор по оценке она уже не влияет).
  [best, bestNoPotion, bestNoSelf, bestLethal, bestChance, bestPotionLethal].forEach(ensureDraw);

  // Убийство с зельем в рядовом бою: только если без него убить нельзя и оно бережёт HP (≥ POTION_LETHAL_SAVE)
  // — иначе зелье копим.
  if (!bestLethal && bestPotionLethal && (!best || best.hpLoss >= POTION_LETHAL_SAVE)) bestLethal = bestPotionLethal;
  // Рядовой бой, большой урон без зелья: зелье тратим, если без него теряем ≥ POTION_BIG_LOSS доли HP
  // (или ход смертелен) и зелье бережёт ≥ половины этой потери (не меньше POTION_BIG_SAVE HP), а оценка
  // плана с зельем (цена зелья в ней) выше. Причина — в тексте совета.
  let potionBigSave = null;
  if (!bestLethal && bestPotionSave && bestNoPotion) {
    const loss = bestNoPotion.hpLoss;
    const saved = loss - bestPotionSave.hpLoss;
    const big = loss >= player.hp || loss >= Math.max(POTION_BIG_SAVE, POTION_BIG_LOSS * player.hp);
    if (big && saved >= Math.max(POTION_BIG_SAVE, loss / 2) && ensureDraw(bestPotionSave).score > bestNoPotion.score) {
      potionBigSave = { saved, loss, dies: loss >= player.hp };
      bestPotionSave.potionBigSave = potionBigSave;
      best = bestPotionSave;
    }
  }

  // Добор с просмотром вперёд: играем только энергию/добор, потом — лучший набор новой руки. Для
  // каждого возможного добора (все сочетания или выборка) — лучший план по той же оценке; итог —
  // средняя оценка, шанс выжить и средняя потеря HP. Самоурон, который убивает, не предлагаем.
  const LOOK_POOL = 8;
  // Бюджет симуляций взгляда вперёд на один совет (детерминированный: не по часам) — ~30 мс на тяжёлой руке.
  // quickLook — прикидка для экрана выбора карт (combat-select.js: отбор одиночных карт); обычный ход — полный.
  const LOOK_SIM_BUDGET = state.quickLook ? 100 : 900;
  const LOOK_MIN_SETS = state.quickLook ? 1 : 4;
  let lookSims = 0;
  const bestAfter = (r, pool, handAfter, poolTwins) => {
    let top = null;
    // Наборы дороже энергии (с учётом энергии от карт набора) отсекаем до сортировки и симуляции.
    const budget = r.energyLeft + pool.reduce((sum, c) => sum + (c.energyGain || 0), 0);
    const costOf = new Array(1 << pool.length).fill(0);
    for (let mask = 1; mask < 1 << pool.length; mask += 1) {
      const low = mask & -mask;
      costOf[mask] = costOf[mask ^ low] + pool[31 - Math.clz32(low)].cost;
    }
    for (let mask = 0; mask < 1 << pool.length; mask += 1) {
      if (costOf[mask] > budget) continue;
      const sub = pool.filter((_, i) => mask & (1 << i)).sort(cardOrder);
      if (!energyWalk(sub, r.energyLeft, Number.isFinite(r.starsLeft) ? r.starsLeft : stars)) continue;
      // Бюджет считает и пропущенные повторы: выборка доборов от их пропуска не меняется.
      lookSims += 1;
      if (skipsTwin(mask, poolTwins)) continue;
      const sim = simulate([...r.subset, ...sub], enemies, player, r.targetOrder, r.startTarget, handAfter);
      sim.score = scorePlan(sim, ctx);
      if (!top || sim.score > top.score) top = sim;
    }
    return top;
  };
  const lookahead = (r) => {
    if (!drawPileOf(combat)) return { survival: null, samples: 0, expScore: null, expLoss: null };
    const allSets = drawSets(asArray(combat.drawPileCards), asArray(combat.discardPileCards), Math.min(r.draw.cards, r.draw.space));
    const rest = candidates.filter((c) => !r.subset.some((x) => x === c || x.index === c.index))
      .map((c) => (c.costsX && !c.potion && c.xAt(r.energyLeft)) || c);
    // Бюджет исчерпан другими открытиями — равномерная часть доборов (не меньше LOOK_MIN_SETS).
    const perSet = 1 << Math.min(LOOK_POOL, rest.length + Math.min(r.draw.cards, r.draw.space));
    const left = Math.max(0, LOOK_SIM_BUDGET - lookSims);
    const keep = Math.max(LOOK_MIN_SETS, Math.min(allSets.length, Math.floor(left / perSet)));
    const step = Math.max(1, Math.ceil(allSets.length / keep));
    const sets = allSets.filter((_, k) => k % step === 0);
    let ok = 0;
    let scoreSum = 0;
    let lossSum = 0;
    const seen = new Map();
    for (const set of sets) {
      const key = setKey(set);
      if (!seen.has(key)) {
        const drawn = set.map((raw, k) => parseHandCard({ ...raw, canPlay: null }, 300 + k, r.energyLeft, enemies));
        const pool = [...rest, ...drawn.filter((c) => c.playable)].slice(0, LOOK_POOL);
        const keys = pool.map((c) => (c.index >= 300 && c.index < 400 && drawn.includes(c) ? `drawn ${rawKey(set[c.index - 300])}` : handKeys.get(c) || null));
        const before = lookSims;
        const best = bestAfter(r, pool, [...hand, ...drawn], twinBits(keys));
        seen.set(key, { best, sims: lookSims - before });
      } else lookSims += seen.get(key).sims;
      const top = seen.get(key).best;
      if (top.hpLoss < player.hp) ok += 1;
      scoreSum += top.score;
      lossSum += top.hpLoss;
    }
    const n = sets.length || 1;
    return { survival: sets.length ? ok / n : null, samples: sets.length, expScore: scoreSum / n, expLoss: lossSum / n };
  };
  const drawOpenings = () => {
    const pre = candidates.filter((c) => !c.potion && (c.draw > 0 || (c.energyGain > 0 && c.energyGain >= c.cost))).slice(0, 4);
    if (!pre.some((c) => c.draw > 0)) return [];
    const t = targetList[0];
    const order = [t, ...targetList.filter((i) => i !== t)];
    const out = [];
    for (let mask = 1; mask < 1 << pre.length; mask += 1) {
      const sub = pre.filter((_, i) => mask & (1 << i)).sort(cardOrder);
      if (!sub.some((c) => c.draw > 0)) continue;
      const walk = energyWalk(sub, energy, stars);
      if (!walk) continue;
      const r = simulate(sub, enemies, player, order, t, hand);
      if (r.lossBy.self >= player.hp) continue;
      Object.assign(r, {
        subset: sub, targetOrder: order, startTarget: t, energyGained: walk.gained, energyLeft: walk.left,
        cost: sub.reduce((sum, c) => sum + c.cost, 0)
      });
      // Оценка до добора: drawInfo считает прирост от вытянутых карт относительно r.score (без неё — NaN).
      r.score = scorePlan(r, ctx);
      r.draw = drawInfo(r, sub, order, t, walk.left, drawCtx);
      out.push({ r, ...lookahead(r) });
    }
    return out;
  };
  // Лучшее открытие через добор: при смертельном ходе — по шансу выжить, иначе — по средней оценке.
  const bestDrawOpening = (doomedKnown) => {
    let found = null;
    for (const o of drawOpenings()) {
      const key = doomedKnown
        ? [o.survival === null ? -1 : o.survival, o.expScore ?? -Infinity, -o.r.lossBy.self]
        : [o.expScore ?? -Infinity, -o.r.lossBy.self];
      if (!found || better(key, found.key)) found = { ...o, key };
    }
    return found;
  };
  const bestDrawChance = () => {
    const found = bestDrawOpening(true);
    return found && found.survival !== 0 ? found : null;
  };

  // Карты с новой информацией (добор, случайные карты, выбор) — как можно раньше, дешёвые первыми: остальное
  // решаем по новой руке. Только если итог плана не хуже: те же HP, Osty, урон и убийства, хватает энергии, в руку
  // влезет не меньше новых карт, а в колоде нет Void (вытянешь — минус энергия на остаток плана).
  const infoFirst = (r) => {
    const cards = r.subset || [];
    if (r.allDead || !cards.some((c) => newCardsOf(c) > 0) || cards[0].grandFinale) return r;
    const pile = drawPileOf(combat);
    const voidRisk = Boolean(pile && pile.some((c) => String(c.id) === "CARD.VOID"));
    const roomFor = (list) => {
      let size = hand.length;
      let got = 0;
      for (const c of list) {
        if (c.potion) continue;
        size -= 1;
        const add = Math.max(0, Math.min(newCardsOf(c), player.handLimit - size));
        size += add;
        got += add;
      }
      return got;
    };
    let order = cards.slice();
    let top = r;
    const known = r.score - num(r.draw?.ev);
    const info = cards.filter((c) => newCardsOf(c) > 0).sort((a, b) => a.cost - b.cost || newCardsOf(b) - newCardsOf(a));
    let from = 0;
    for (const c of info) {
      const at = order.indexOf(c);
      for (let k = from; k < at; k += 1) {
        const rest = order.filter((x) => x !== c);
        const v = [...rest.slice(0, k), c, ...rest.slice(k)];
        if (voidRisk && c.draw > 0 && v.slice(k + 1).some((x) => x.cost > 0)) continue;
        const walk = energyWalk(v, energy, stars);
        if (!walk || walk.left < r.energyLeft || roomFor(v) < roomFor(order)) continue;
        const sim = simulate(v, enemies, player, r.targetOrder, r.startTarget, hand);
        if (sim.forcedBurn || sim.hpLoss > top.hpLoss || sim.ostyHp < top.ostyHp || sim.kills.length < top.kills.length) continue;
        Object.assign(sim, {
          subset: v, targetOrder: r.targetOrder, startTarget: r.startTarget, energyGained: walk.gained, energyLeft: walk.left,
          starsLeft: walk.starsLeft
        });
        if (scorePlan(sim, ctx) < known - 0.01) continue;
        order = v;
        top = { ...r, ...sim, score: r.score };
        break;
      }
      from = order.indexOf(c) + 1;
    }
    return top;
  };

  const planSteps = (r) => {
    const firstDraw = r.steps.findIndex((step) => step.draw > 0 || step.newCards > 0);
    return r.steps.map((step, i) => ({ ...step, provisional: firstDraw >= 0 && i > firstDraw }));
  };
  const planOf = (r, extra = {}) => ({
    ...basePlan,
    lookahead: lookView,
    hpCost: hpAct.cost ? { perHp: hpAct.cost.perHp, factor: Math.round(hpAct.factor * 100) / 100, reason: hpAct.cost.reason } : null,
    steps: planSteps(r),
    energyGained: r.energyGained || 0,
    draw: r.draw || null,
    provisional: planSteps(r).some((step) => step.provisional),
    kills: [...r.kills, ...r.fled].map((i) => enemies[i].name),
    hpLoss: r.hpLoss,
    // Osty к началу твоего следующего хода: сколько HP потеряет и погибнет ли.
    osty: combat.osty || r.summoned > 0
      ? ostyPlan(r) : null,
    // Оценка плана (scorePlan + добор): сравнение вариантов на экране выбора карт в бою (combat-select.js).
    score: Number.isFinite(r.score) ? Math.round(r.score * 1000) / 1000 : null,
    blockGained: r.blockGained,
    energyUsed: r.cost,
    survives: r.hpLoss < player.hp,
    potionsUsed: r.steps.filter((step, i) => r.potionSteps?.[i]).map((step) => step.card),
    lossBy: r.lossBy || null,
    potionReason: potionWhy(r)?.code || null,
    potionHeld,
    stunned: (r.stunned || []).map((i) => enemies[i].name),
    facing: r.facing || null,
    incomingAfter: Number.isFinite(r.incomingAfter) ? r.incomingAfter : null,
    fightPlan: fightPlanOf(r),
    statusCards: statusCardsOf(r),
    approxCards: riskyOf(r),
    future: futureOf(r),
    ...extra
  });
  // Меняет ли механика решение в этом ходу (тогда строка плана видна не только в первом ходу).
  const handHasAttack = hand.some((c) => c.playable && c.perHit);
  const fightPlanOf = (r) => {
    if (!fightPlanBase) return null;
    const code = fightPlanBase.code;
    const powerOf = (re) => enemies.map((e) => powerTotal(e, re));
    let active = false;
    if (code === "sandpit") active = r.sandLeft !== null && r.sandLeft - (r.subset || []).reduce((sum, c) => sum + c.sandEscape, 0) <= 2;
    else if (code === "crab_rage") active = enemies.some((e) => hasPower(e, /CRAB_RAGE/i) && num(e.hp) + num(e.block) <= handDamage);
    else if (code === "surrounded") active = Boolean(r.facing && r.steps.some((step) => step.target));
    else if (code === "stun_threshold" || code === "stun_terror") {
      const at = powerOf(/(PLOW|SHRIEK)_POWER/i);
      active = (r.stunned || []).length > 0 || enemies.some((e, i) => at[i] > 0 && num(e.hp) - at[i] <= handDamage);
    } else if (code === "turn_cap") active = r.st.some((e) => e.turnCap === 0);
    else if (code === "asleep") active = handHasAttack && !(r.woke || []).length;
    else if (code === "hive") active = hand.some((c) => c.playable && c.perHit && c.hits > 1);
    else if (code === "race") active = r.hpLoss > 0;
    else if (code === "taint" || code === "enrage") active = hand.some((c) => c.playable && c.type === "Skill");
    else if (code === "chains") active = hand.filter((c) => c.playable && /BOUND/i.test(String(c.affliction || ""))).length > 1;
    const show = num(combat.turn, 1) <= 1 || active;
    return { ...fightPlanBase, active, show };
  };
  // Польза на следующий ход по врагам: на сколько ходов дотянет дебафф сверх уже висящего.
  const futureOf = (r) => (r.st || []).flatMap((e, i) => {
    if (!e.alive) return [];
    const fv = futureDebuffValue(e, i, ctx);
    const out = [];
    if (e.vulnAmt > e.vulnStart && fv.vuln > 0) {
      out.push({ enemy: enemies[i].name, kind: "vulnerable", extended: e.hadVuln, turns: Math.max(0, e.vulnAmt - 1) - Math.max(0, e.vulnStart - 1), value: Math.round(fv.vuln * 10) / 10 });
    }
    const stripValue = artifactStripValue(e, ctx);
    if (stripValue > 0) {
      out.push({ enemy: enemies[i].name, kind: "artifact", from: e.artifactStart, to: e.artifact, value: Math.round(stripValue * 10) / 10 });
    }
    if (e.weakAmt > e.weakStart && fv.weak > 0) {
      out.push({ enemy: enemies[i].name, kind: "weak", extended: e.hadWeak, turns: Math.max(0, e.weakAmt - 1) - Math.max(0, e.weakStart - 1), value: Math.round(fv.weak * 10) / 10 });
    }
    return out;
  });
  const futureNotes = (r) => {
    const f = futureOf(r);
    if (!f.length) return "";
    const parts = [];
    for (const item of f) {
      if (item.kind === "artifact") {
        const users = (r.subset || []).filter((c) => c.vuln > 0 || c.weak > 0).map((c) => c.name).slice(0, item.from - item.to);
        parts.push(tr("combat.stripsArtifact", { join: [...new Set(users)].join(", ") || tr("combat.plan"), from: item.from, to: item.to }));
        continue;
      }
      const label = item.kind === "vulnerable" ? tr("combat.vulnerable") : tr("combat.weak");
      const flag = item.kind === "vulnerable" ? "vuln" : "weak";
      const users = (r.subset || []).filter((c) => c[flag] > 0).map((c) => c.name);
      const who = [...new Set(users)].map((n) => (users.filter((u) => u === n).length > 1 ? `${n} ×${users.filter((u) => u === n).length}` : n)).join(", ");
      const span = item.turns > 1 ? tr("combat.forMoreTurns", { turns: item.turns }) : tr("combat.forNextTurn");
      parts.push(`${who || tr("combat.plan")} — ${item.extended ? tr("combat.extends") : tr("combat.applies")} ${label} ${span}`);
    }
    // Энергия «всё равно сгорит»: план не наносит урона и блок не нужен (атаки нет или блока хватает).
    const idle = r.st.every((e) => e.dealt === 0) && (incoming === 0 || num(player.block) >= incoming);
    return ` ${parts.join("; ")}${idle ? tr("combat.theEnergyWouldBeWasted") : ""}.`;
  };
  // Сферы плана: что вызовется и что сделают пассивы в конце хода (до атак врагов).
  const orbNote = (r) => {
    const log = r.orbLog;
    if (!log || !(r.subset || []).some((c) => c.orb)) return "";
    const end = [log.endBlock ? tr("combat.block3", { endBlock: log.endBlock }) : "", log.endDamage ? tr("combat.damage2", { endDamage: log.endDamage }) : ""].filter(Boolean).join(", ");
    const parts = [log.evoked.length ? tr("combat.evoke", { evoked: log.evoked.join(", ") }) : "", end ? tr("combat.endOfTurn", { end }) : ""].filter(Boolean);
    return parts.length ? tr("combat.orbs", { parts: parts.join("; ") }) : "";
  };
  // Necrobinder: Doom, который добьёт врага в конце его хода, и сколько урона примет Osty.
  const necroNote = (r) => {
    const out = [];
    for (const i of r.doomed || []) {
      if (!(r.st[i].doom > r.st[i].doomStart)) continue;
      out.push(tr("combat.doomHpDiesAtThe", { doom: r.st[i].doom, hp: Math.round(r.st[i].hp), enemies: enemies[i].name }));
    }
    const taken = each((s) => s.trim().replace(/\.$/, ""), ostyText(r));
    if (taken) out.push(taken);
    else if (r.summoned > 0 && r.ostyHp > 0) out.push(`Osty: ${Math.round(r.ostyHp)} HP`);
    return out.length ? ` ${out.join("; ")}.` : "";
  };
  // Silent: яд в начале хода врага (до атаки), Piercing Wail, сброшенная Sly-карта.
  const silentNote = (r) => {
    const out = [];
    (r.st || []).forEach((e, i) => {
      if (!(e.poisonDealt > 0) || !(e.poison + e.poisonDealt > e.poisonStart)) return;
      out.push(tr("combat.poisonAtTheStartOf", { poisonDealt: Math.round(e.poisonDealt), enemies: enemies[i].name, extra: e.alive ? "" : tr("combat.diesBeforeAttacking") }));
    });
    const wail = Math.max(0, ...(r.st || []).map((e) => e.wail || 0));
    if (wail > 0) out.push(tr("combat.enemiesLoseStrengthThisTurn", { wail }));
    for (const c of r.slyPlayed || []) out.push(tr("combat.getsDiscardedAndPlaysFor", { c: c.name }));
    return out.length ? ` ${capitalize(out.join("; "))}.` : "";
  };
  // Что сожжёт Second Wind и что это даст: энергия от Drum of Battle, колода чище на оставшиеся ходы.
  const burnNote = (r) => {
    const gone = r.burned || [];
    const sw = (r.subset || []).find((c) => c.exhaustHand || c.exhaustChoice);
    if (!sw || !gone.length) return "";
    const names = gone.map((c) => c.name).join(", ");
    const energy = gone.reduce((sum, c) => sum + c.exhaustEnergy, 0);
    // «Колода чище» — только если не сгорает нужная карта (не стартовая, не статус/проклятие).
    const lost = gone.filter((c) => !c.ethereal && !c.basic && c.type !== "Status" && c.type !== "Curse");
    const thin = ctx.turnsLeft > 2 && !lost.length
      && gone.some((c) => !c.ethereal && (c.type === "Status" || c.type === "Curse" || c.basic));
    return tr("combat.exhausts", { sw: sw.name, names, extra: energy > 0 ? tr("combat.energy2", { energy }) : "", extra2: thin ? tr("combat.aLeanerDeckFor", { turnsText: turnsText(ctx.turnsLeft) }) : "" });
  };
  // Статусы/проклятия с эффектом конца хода: сыграть (убрать штраф) или оставить — и почему.
  const statusCardsOf = (r) => hand.filter((c) => c.endTurn).map((c) => {
    const played = (r.subset || []).some((x) => x.index === c.index);
    const raw = c.endTurn.kind === "handCount"
      ? (r.leftover || []).length
      : c.endTurn.amount;
    let reason;
    if (played) reason = c.endTurn.kind === "debuff" ? tr("combat.otherwise", { note: c.endTurn.note }) : tr("combat.otherwiseHp", { raw });
    else if (!c.playable) reason = tr("combat.unplayable");
    else if (num(r.energyLeft, energy) < c.cost) {
      const spentOn = (r.subset || []).filter((x) => x.cost > 0 && !x.endTurn).map((x) => x.name);
      reason = spentOn.length ? tr("combat.energyIsBetterSpentOn", { spentOn: spentOn.slice(0, 2).join(" + ") }) : tr("combat.notEnoughEnergy");
    } else reason = tr("combat.thePenaltyCostsLessThan");
    return { card: c.name, action: played ? "play" : "keep", kind: c.endTurn.kind, penalty: raw, reason };
  });
  // Приближённые карты, меняющие исход, и случайные цели при нескольких врагах (посчитано в среднем).
  const riskyOf = (r) => [...new Set([...(r.subset || []).filter((c) => c.turnRisk).map((c) => c.name), ...(r.randomMulti || [])])];
  // Текст «проверь»: приближённые карты и случайные цели — по-разному.
  const riskyText = (r) => {
    const random = [...new Set(r.randomMulti || [])];
    const approx = riskyOf(r).filter((n) => !random.includes(n));
    const out = [];
    if (approx.length) out.push(tr("combat.effectIsApproximatedDoubleCheck", { approx: approx.join(", ") }));
    if (random.length) out.push(tr("combat.randomTargetsAveragedDoubleCheck", { random: random.join(", ") }));
    return out.join(" ");
  };
  // Пояснения к руке: статусы, самоурон, порядок из-за случайного сжигания, приближённые карты.
  const handNotes = (r) => {
    const out = [];
    const byCard = new Map();
    for (const st of statusCardsOf(r)) {
      const key = `${st.card}|${st.action}|${st.reason}`;
      const prev = byCard.get(key);
      byCard.set(key, prev ? { ...prev, n: prev.n + 1, penalty: prev.penalty + st.penalty } : { ...st, n: 1 });
    }
    for (const st of byCard.values()) {
      const name = st.n > 1 ? `${st.card} ×${st.n}` : st.card;
      if (st.action === "play") out.push(st.kind === "debuff" ? tr("combat.play", { name, reason: st.reason }) : tr("combat.playOtherwiseHp", { name, penalty: st.penalty }));
      else if (st.kind === "debuff") out.push(tr("combat.inHandAtEndOf", { name, note: each((s) => s.toLowerCase(), hand.find((c) => c.name === st.card)?.endTurn?.note || tr("combat.debuff")) }));
      else if (st.kind !== "gold") out.push(tr("combat.keepHpAtEndOf", { name, reason: st.reason, penalty: st.penalty }));
    }
    const selfCards = (r.subset || []).filter((c) => c.selfHpLoss > 0);
    if (selfCards.length) out.push(tr("combat.selfDamageHp", { selfCards: selfCards.map((c) => `${c.name} −${c.selfHpLoss}`).join(", ") }));
    const rx = (r.subset || []).find((c) => c.randomExhaust);
    if (rx) {
      const victims = (r.subset || []).filter((c) => c !== rx && !c.potion
        && (!rx.randomExhaust.attacksOnly || c.type === "Attack"));
      const pool = hand.filter((c) => c.index !== rx.index && (!rx.randomExhaust.attacksOnly || c.type === "Attack")).length;
      if (victims.length) out.push(tr("combat.firstOtherwiseMayExhaustIt", { victims: victims.map((c) => c.name).join(", "), rx: rx.name, pool }));
    }
    const risky = riskyText(r);
    if (risky) out.push(risky);
    return out.length ? ` ${out.join(" ")}` : "";
  };
  // Почему зелье: конкретно (смертельно / слоты полны / убьёт на ход раньше / сбережёт N HP).
  const potionWhy = (r) => {
    if (!r.potions) return null;
    const names = r.steps.filter((step, i) => r.potionSteps?.[i]).map((step) => step.card).join(", ");
    if (threatened) return { code: "survive", text: tr("combat.spendThePotionTheTurn") };
    if (potionMode === "full") return { code: "slots_full", text: tr("combat.slotsAreFullTheNext", { names }) };
    if (r.potionBigSave) {
      const b = r.potionBigSave;
      return { code: "big_hit", text: tr("combat.withoutThePotionWithIt", { names, extra: b.dies ? tr("combat.theTurnIsLethal") : `−${Math.round(b.loss)} HP`, saved: Math.round(b.saved) }) };
    }
    const base = bestNoPotion;
    if (r.allDead && (!base || !base.allDead)) {
      const saved = r.st.reduce((sum, e, i) => sum + (e.alive ? 0 : Math.round(ctx.next[i] ? ctx.next[i].expected : intentDamage(enemies[i]).total)), 0);
      return { code: "turn_earlier", text: tr("combat.killsATurnEarlierSaves", { names, saved }) };
    }
    const saved = base ? base.hpLoss - r.hpLoss : 0;
    return { code: "saves_hp", text: tr("combat.inSavesHp", { names, extra: /Boss/i.test(room) ? tr("combat.theBossFight") : tr("combat.theEliteFight"), max: Math.max(0, saved) }) };
  };
  const potionNote = (r) => potionWhy(r)?.text || "";
  const heldNote = potionHeld ? tr("combat.hold", { potionHeld: potionHeld.name, why: potionHeld.why }) : "";

  // 1а) Урона по расчёту хватает, но у врага сила с неизвестным влиянием или «неокончательная» смерть.
  if (bestLethal && caution.length) {
    const r = bestLethal;
    const c = caution[0];
    const why = c.why || (c.category === "nokill" ? tr("combat.theFightMayGoOn") : tr("combat.itsEffectOnDamageIsnt"));
    const dealt = r.st.reduce((sum, e) => sum + e.dealt, 0);
    return {
      recommendation: headline(tr("combat.enoughDamageButCheck"), r.steps, multiEnemy),
      detail: shorten(tr("combat.estimatedDamageVs", { enemy: c.enemy, power: c.power, why, dealt, enemyPool, lossText: lossText(r.hpLoss, player.hp, r.fairyUsed) }), MAX_DETAIL),
      pick: null,
      plan: planOf(r, { status: "caution", caution })
    };
  }

  // 1б) Летал через карту, чей эффект учтён приближённо, — не обещаем.
  if (bestLethal && riskyOf(bestLethal).length) {
    const r = bestLethal;
    return {
      recommendation: headline(tr("combat.enoughDamageButCheck"), r.steps, multiEnemy),
      detail: shorten(`${riskyText(r)} ${capitalizeFirst(lossText(r.hpLoss, player.hp, r.fairyUsed))}.`, MAX_DETAIL),
      pick: null,
      plan: planOf(r, { status: "caution", caution })
    };
  }

  // 1) Летал — все враги мертвы или сбегут.
  if (bestLethal) {
    const r = bestLethal;
    const killedLeaders = leaderIdx.filter((i) => !r.st[i].alive).map((i) => enemies[i].name);
    const viaLeader = r.fled.length > 0;
    const prefix = viaLeader
      ? tr("combat.lethal", { killedLeaders: killedLeaders.join(", ") })
      : multiEnemy ? tr("combat.lethalOnAll") : tr("combat.lethal2");
    const dealt = r.st.reduce((s, e) => s + e.dealt, 0);
    const pool = viaLeader
      ? leaderIdx.reduce((s, i) => s + num(enemies[i].hp) + num(enemies[i].block), 0)
      : enemyPool;
    const fledNote = viaLeader ? tr("combat.minionsFleeWithoutTheLeader") : "";
    // Цепочка не влезла в заголовок — назвать хотя бы зелье (шаги HUD покажет списком).
    let lethalHead = headline(prefix, r.steps, multiEnemy && !viaLeader);
    const potionNames = r.steps.filter((step, i) => r.potionSteps?.[i]).map((step) => step.card);
    if (!lethalHead.includes(": ") && potionNames.length) lethalHead = shorten(tr("combat.with", { replace: each((s) => s.replace(/:\s*$/, ""), prefix), potionNames: potionNames.join(", ") }));
    const huntNote = r.huntKill ? tr("combat.theHuntGetsTheKill") : "";
    return {
      recommendation: lethalHead,
      detail: shorten(tr("combat.damageVsHpBlock", { dealt, pool, fledNote, lossText: lossText(r.hpLoss, player.hp, r.fairyUsed), huntNote, silentNote: silentNote(r), handNotes: handNotes(r), potionNote: potionNote(r), lethalNotesText }), MAX_DETAIL),
      pick: null,
      plan: planOf(r, { lethal: true, survives: true, status: "lethal", leaderKilled: viaLeader ? killedLeaders : [] })
    };
  }

  // 2) Ни один набор известных карт не спасает.
  if (best.hpLoss >= player.hp) {
    // 2а) Но в руке есть добор: сыграй энергию/добор (самоурон не смертелен) и посмотри, что придёт.
    const chance = bestDrawChance();
    if (chance) {
      const r = chance.r;
      const drawSteps = r.steps;
      const gained = r.energyGained ? tr("combat.energy3", { energyGained: r.energyGained }) : "";
      const cards = r.draw.cards;
      const pct = chance.survival === null ? tr("combat.oddsUnknownTheModSent")
        : tr("combat.toSurviveAfterTheDraw", { survival: Math.round(chance.survival * 100), pileSize: r.draw.pileSize });
      const self = r.lossBy.self ? tr("combat.selfDamageHpLeft", { self: r.lossBy.self, hp: player.hp - r.lossBy.self }) : "";
      return {
        recommendation: shorten(tr("combat.lethalWithoutADrawPlay", { stepsText: stepsText(drawSteps, false), cards, gained })),
        detail: shorten(tr("combat.incomingHpNoSurvivalWith", { incoming, hp: player.hp, pct, self }), MAX_DETAIL),
        pick: null,
        plan: planOf(r, {
          status: "draw_chance", threatened: true, survives: chance.survival === 1,
          hpLoss: r.lossBy.self, draw: { ...r.draw, survival: chance.survival, expLoss: chance.expLoss, expScore: chance.expScore, samples: chance.samples },
          provisional: true
        })
      };
    }
    const r = bestChance;
    const leaderName = leaderIdx.length < enemies.length && leaderIdx.length
      ? enemies[leaderIdx[0]].name
      : null;
    const focus = r.steps.find((s) => s.target)?.target || leaderName;
    const fi = enemies.findIndex((e) => e.name === focus);
    const progress = fi >= 0 ? tr("combat.ofDamageInto", { focus, dealt: r.st[fi].dealt, hp: num(enemies[fi].hp) + num(enemies[fi].block) }) : "";
    const lossLine = threatened ? dangerLine : tr("combat.lethalHitLoseHp", { hpLoss: r.hpLoss, hp: player.hp });
    return {
      recommendation: shorten(tr("combat.noSurvivalFound", { lossLine })),
      detail: shorten(tr("combat.noWayToSurviveFound", { extra: hand.some((c) => c.draw > 0) ? tr("combat.bestDraw") : "", stepsText: stepsText(r.steps, false), progress, handNotes: handNotes(r) }), MAX_DETAIL),
      pick: null,
      plan: planOf(r, { survives: false, status: "doomed", mainTarget: focus || null })
    };
  }

  // 3а) Известный план дорого стоит по HP, а в руке добор и колода известна — сравнить с «сначала добор».
  if (best.hpLoss >= Math.max(4, player.hp * 0.25) && drawPileOf(combat) && hand.some((c) => c.draw > 0 && c.playable)) {
    const o = bestDrawOpening(false);
    if (o && o.expScore !== null && o.expScore > best.score + 1) {
      const r = o.r;
      const gained = r.energyGained ? tr("combat.energy3", { energyGained: r.energyGained }) : "";
      return {
        recommendation: shorten(tr("combat.firstDraw", { stepsText: stepsText(r.steps, false), cards: r.draw.cards, gained })),
        detail: shorten(tr("combat.withoutTheDrawWithIt", { lossText: lossText(best.hpLoss, player.hp), pileSize: r.draw.pileSize, survival: Math.round(o.survival * 100), expLoss: Math.round(o.expLoss), extra: r.lossBy.self ? tr("combat.selfDamageHp2", { self: r.lossBy.self }) : "" }), MAX_DETAIL),
        pick: null,
        plan: planOf(r, {
          status: threatened ? "danger" : "plan", hpLoss: Math.round(o.expLoss), survives: o.survival === 1,
          draw: { ...r.draw, survival: o.survival, expLoss: o.expLoss, expScore: o.expScore, samples: o.samples }, provisional: true
        })
      };
    }
  }

  // 3) Обычный ход (или смертельный, но со спасением).
  const r = infoFirst(best);
  if (!r.steps.length) {
    // Почему каждая играбельная карта хуже, чем ничего — конкретно, а не «любая карта хуже».
    const why = candidates.filter((c) => !c.potion).map((c) => {
      if (c.selfHpLoss > 0) return tr("combat.selfDamageHpAtHp", { c: c.name, selfHpLoss: c.selfHpLoss, hp: player.hp });
      if (c.randomExhaust) return tr("combat.exhaustsARandomCardIn", { c: c.name });
      if (c.retain) return tr("combat.betterKeptInHandRetain", { c: c.name });
      if (c.energyGain > 0 && !c.perHit && !c.block) return tr("combat.nothingToSpendTheEnergy", { c: c.name });
      if (c.block > 0 && r.ostyTaken > 0 && powerAmountOf(player.powers, "NECRO_MASTERY") > 0) return tr("combat.theHitOnOstyDamages", { c: c.name });
      if (c.block > 0 && incoming === 0 && !c.perHit) return tr("combat.noAttackComingTheBlock", { c: c.name });
      if (/^CARD\.SECOND_WIND$/.test(String(c.id || ""))) {
        const burned = hand.filter((h) => h !== c && h.type !== "Attack" && h.playable).map((h) => h.name);
        if (burned.length && num(player.block) >= incoming) return tr("combat.exhaustsForBlockYouDont", { c: c.name, burned: burned.join(", ") });
      }
      if (c.block > 0 && !c.perHit && num(player.block) >= incoming) return tr("combat.enoughBlockAlreadyVs", { c: c.name, block: num(player.block), incoming });
      const shield = enemies.find((e) => num(e.block) > 0 && !hasPower(e, /BARRICADE|BLUR/i));
      if (c.perHit && shield && Math.max(...c.perHit) * c.hits <= num(shield.block)) {
        return tr("combat.theHitGoesIntoBlock", { c: c.name, block: num(shield.block) });
      }
      if (c.isPower && ctx.turnsLeft <= 1) return tr("combat.theFightEndsBeforeThe", { c: c.name });
      const sleeper = enemies.find((e) => hasPower(e, /ASLEEP/i));
      if (c.perHit && sleeper) return tr("combat.wakesTooEarly", { c: c.name, sleeper: sleeper.name });
      if (c.perHit) {
        // Удар хуже, чем ничего, — только из-за механики врага: называем её.
        const eel = enemies.find((e) => powerTotal(e, /SHRIEK/i) > 0);
        if (eel) return tr("combat.shriekLater", { c: c.name, n: powerTotal(eel, /SHRIEK/i) });
        for (const e of enemies) {
          for (const p of asArray(e.powers)) {
            const note = classifyPower(p.id).category === "modeled" && classifyPower(p.id).kind !== "minion" ? powerNote(p) : null;
            if (note) return tr("combat.attackPunished", { c: c.name, power: p.name || titleFromGameId(p.id), note });
          }
        }
      }
      return tr("combat.noUseThisTurn", { c: c.name });
    });
    const uniq = [...new Set(why)];
    return {
      recommendation: threatened ? shorten(tr("combat.betterPlayNothing", { dangerLine })) : tr("combat.betterPlayNothingEndTurn"),
      detail: shorten(tr("combat.result", { incomingLine, extra: uniq.length ? tr("combat.dontPlay", { uniq: uniq.join("; ") }) : "", lossText: lossText(r.hpLoss, player.hp, r.fairyUsed), notesText }), MAX_DETAIL),
      pick: null,
      plan: planOf(r, { status: threatened ? "danger" : "end_turn", caution })
    };
  }
  const killNames = [...r.kills, ...r.fled].map((i) => enemies[i].name);
  const parts = [];
  // Цель плана по скрипту: враг j получил больше всех урона (или убит), а другой m бьёт сильнее сейчас,
  // но j сильнее ударит в след. ход / через ход — назвать этот ход.
  function focusThreat(rr) {
    if (enemies.length < 2) return null;
    let j = -1;
    rr.st.forEach((e, i) => {
      if (e.dealt > 0 && (j < 0 || e.dealt > rr.st[j].dealt)) j = i;
    });
    if (j < 0 || !ctx.fc[j]) return null;
    const others = enemies.map((e, i) => i).filter((i) => i !== j && rr.st[i].alive && num(enemies[i].hp) > 0);
    const m = others.find((i) => intentDamage(enemies[i]).total > intentDamage(enemies[j]).total);
    if (m === undefined) return null;
    for (let k = 1; k <= 2; k += 1) {
      const tj = ctx.fc[j].turns[k];
      if (!tj || !tj.dist.length) continue;
      if (tj.max > 0 && tj.expected > enemyTurnDamage(ctx, m, k)) {
        return { name: enemies[j].name, k, text: moveText(tj.dist.slice().sort((a, b) => b.damage - a.damage)[0]) };
      }
    }
    return null;
  }
  if (r.blockGained > 0 && incoming > 0) parts.push(tr("combat.block4", { blockGained: r.blockGained }));
  // Главная цель — тот, кто переживёт ход и получит урон (убитые уже названы в заголовке).
  const mi = r.st.findIndex((e, i) => e.alive && e.dealt > 0 && r.steps.some((s) => s.target === enemies[i].name));
  const mainTarget = mi >= 0 ? enemies[mi].name : null;
  if (mi >= 0) parts.push(tr("combat.damageTo", { mainTarget, dealt: r.st[mi].dealt }));
  parts.push(lossText(r.hpLoss, player.hp, r.fairyUsed));
  let reason = "";
  let reasonCode = null;
  // Взгляд вперёд: почему план тратит энергию на будущее.
  const powerCards = (r.subset || []).filter((c) => c.isPower && !c.perHit);
  const weakIdx = r.st.findIndex((e, i) => e.alive && e.weakAmt > e.weakStart && ctx.next[i] && ctx.next[i].max > 0);
  const keptBlock = ctx.keepsBlock && r.blockLeft > 0 ? Math.min(r.blockLeft, Math.round(ctx.nextIncoming)) : 0;
  const growIdx = r.st.findIndex((e, i) => e.alive && e.dealt > 0 && ctx.growth[i] > 0);
  // «Гонка» — только если план и правда гонка: урона не меньше, чем блока (иначе подсказка спорит с планом).
  const raceLed = r.st.reduce((sum, e) => sum + e.dealt, 0) >= (r.blockGained || 0);
  // Скрипт: главная цель плана — не та, что бьёт сильнее сейчас, а та, что сильнее ударит в след. ходы.
  const focus = !threatened ? focusThreat(r) : null;
  // Reattach: план не добивает слабый сегмент, хотя урона хватило бы, — объяснить почему.
  const dealtTotal = r.st.reduce((sum, e) => sum + e.dealt, 0);
  const dk = !threatened && ctx.reattach ? r.st.findIndex((e, i) => e.alive && ctx.reattach[i] > 0 && e.dealt === 0
    && num(e.hp) + num(e.block) <= dealtTotal && r.st.some((o, j) => j !== i && o.alive && ctx.reattach[j] > 0)) : -1;
  const dontKill = dk >= 0 ? { name: enemies[dk].name, amount: ctx.reattach[dk] } : null;
  const quietIdx = !threatened && incoming === 0 && !(r.blockGained > 0)
    ? enemies.findIndex((e, i) => ctx.fc[i] && r.st[i].alive) : -1;
  if (!threatened && incoming === 0 && powerCards.length) {
    reason = tr("combat.enemyIsntAttackingAWindow", { powerCards: powerCards.map((c) => c.name).join(", "), turnsText: turnsText(ctx.turnsLeft) });
    reasonCode = "window_power";
  } else if (quietIdx >= 0) {
    const fc = ctx.fc[quietIdx];
    const nxt = fc.turns[1] && fc.turns[1].dist[0];
    const nextText = nxt ? tr("combat.nextTurn", { extra: nxt.damage > 0 ? tr("combat.hits", { moveText: moveText(nxt) }) : moveText(nxt), extra2: fc.turns[1].certain ? "" : "?" }) : "";
    reason = tr("combat.noBlockNeeded", { enemies: enemies[quietIdx].name, quietVerb: quietVerb(fc.turns[0].dist[0]), nextText });
    reasonCode = "no_block_needed";
  } else if (dontKill) {
    reason = tr("combat.dontKillItRevivesHp", { dontKill: dontKill.name, amount: dontKill.amount });
    reasonCode = "dont_kill";
  } else if (focus) {
    reason = tr("combat.firstHitsFor", { focus: focus.name, extra: focus.k === 1 ? tr("combat.nextTurn2") : tr("combat.inTwoTurns"), text: focus.text });
    reasonCode = "focus_threat";
  } else if (!threatened && weakIdx >= 0) {
    const nx = ctx.next[weakIdx];
    const who = (r.subset || []).filter((c) => c.weak > 0).map((c) => c.name)[0] || tr("combat.weak");
    reason = tr("combat.weakBeforeTheHitEnemys", { who, extra: nx.certain ? "" : tr("combat.possibly"), max: nx.max });
    reasonCode = "weak_before_hit";
  } else if (keptBlock > 0) {
    reason = tr("combat.blockCarriesOverToNext", { find: player.powers.find((p) => KEEP_BLOCK.test(String(p.id || "")))?.name || "Barricade", nextIncoming: Math.round(ctx.nextIncoming) });
    reasonCode = "keep_block";
  } else if (growIdx >= 0 && r.hpLoss > 0 && raceLed) {
    reason = tr("combat.raceGainsStrengthPerTurn", { enemies: enemies[growIdx].name, growth: ctx.growth[growIdx] });
    reasonCode = "race_ramping";
  } else if (r.hpLoss > 0 && mi >= 0 && ramping[mi] && raceLed) {
    reason = tr("combat.keepsGainingStrengthRacingIs", { mainTarget });
    reasonCode = "race_ramping";
  } else if (threatened) {
    reason = tr("combat.otherwiseTheTurnIsLethal");
    reasonCode = "survive";
  }

  // Энергия по ходу плана: «Luminesce даёт +2 энергии на Twin Strike → Defend».
  const energySteps = r.steps.filter((step) => step.energy > 0);
  const energyNames = energySteps.map((step) => step.card).join(" + ");
  const energyText = r.energyGained > 0
    ? tr("combat.givesEnergy", { energyNames, energyGained: r.energyGained, extra: r.steps.length > energySteps.length
      ? tr("combat.for", { stepsText: stepsText(r.steps.filter((step) => !(step.energy > 0)), false) }) : "" })
    : "";

  // Surrounded (краб-босс): карта с целью поворачивает к цели; удар со спины ×1,5. Одна строка — к кому
  // повернёшься в итоге плана и что это даёт входящему урону (расчёт — simulate, по порядку карт).
  let faceText = "";
  const surround = player.powers.find((p) => /SURROUNDED/i.test(String(p.id || "")));
  const facing0 = surround && typeof surround.facing === "string" ? surround.facing : null;
  if (facing0 && r.facing && r.facing !== facing0 && multiEnemy) {
    const backOf = (f, e) => (f === "Right" && hasPower(e, /BACK_ATTACK_LEFT/i)) || (f === "Left" && hasPower(e, /BACK_ATTACK_RIGHT/i));
    const toOf = (e) => e.targetTo || e.name;
    const front = enemies.filter((e, i) => r.st[i].alive && !backOf(r.facing, e));
    const back = enemies.filter((e, i) => r.st[i].alive && backOf(r.facing, e));
    const after = Number.isFinite(r.incomingAfter) ? r.incomingAfter : null;
    faceText = tr("combat.youllFace", { front: front.map(toOf).join(", ") || tr("combat.theTarget"), extra: back.length ? tr("combat.backTo", { back: back.map(toOf).join(", ") }) : "" })
      + `${after !== null && after !== incoming ? tr("combat.incoming", { incoming, after }) : ""}. `;
  }

  // Добор: первым (если ничто не требует энергии раньше) или на остаток после блока.
  const drawIdx = r.steps.findIndex((step) => step.draw > 0);
  const newIdx = r.steps.findIndex((step) => step.newCards > 0);
  const d = r.draw;
  let drawText = "";
  let drawHead = null;
  let selfPays = null;
  if (d && drawIdx >= 0) {
    const drawCard = r.steps[drawIdx].card;
    const pct = d.useful !== null && Math.round(d.useful * 100) > 0
      ? ` (${Math.round(d.useful * 100)}%${d.usefulKinds.length ? ` — ${d.usefulKinds.slice(0, 2).join(tr("combat.or"))}` : ""})`
      : "";
    const risk = d.harmfulCount
      ? tr("combat.riskOfInTheDraw", { harmfulCount: d.harmfulCount, pileSize: d.pileSize })
      : "";
    const overflow = d.overflow ? tr("combat.handHasRoomFor", { space: d.space }) : "";
    const shuffleNote = d.reshuffle ? tr("combat.theDrawReshufflesYourDiscard") : "";
    const before = r.steps.slice(0, drawIdx + 1).every((step) => step.energy > 0 || step.draw > 0 || step.newCards > 0);
    const rest = r.steps.slice(drawIdx + 1);
    // Самоурон ради добора/энергии: выгода — урон с добором против лучшего плана без самоурона.
    // Сколько карт реально придёт: рука упирается в лимит (лишнее остаётся в колоде добора).
    const drawn = Number.isFinite(d.first) ? d.first : r.steps[drawIdx].draw;
    const selfLoss = (r.subset || []).filter((c) => c.selfHpLoss > 0).reduce((sum, c) => sum + c.selfHpLoss, 0);
    const alt = bestNoSelf;
    const altDealt = alt ? (alt.draw && Number.isFinite(alt.draw.expDealt) ? alt.draw.expDealt
      : alt.st.reduce((sum, e) => sum + e.dealt, 0)) : null;
    const withDealt = Number.isFinite(d.expDealt) ? d.expDealt : null;
    const paysBy = selfLoss > 0 && withDealt !== null && altDealt !== null && withDealt > altDealt
      ? { with: Math.round(withDealt), without: Math.round(altDealt), self: selfLoss } : null;
    if (before && !threatened) {
      const first = stepsText(r.steps.slice(0, drawIdx + 1), false);
      drawHead = paysBy
        ? tr("combat.firstDamageInsteadOfFor", { first, with: paysBy.with, without: paysBy.without, self: paysBy.self })
        : tr("combat.firstDraw2", { first, drawn, pct });
      selfPays = paysBy;
      drawText = tr("combat.illRecalculateAfterTheDraw", { shuffleNote, risk, overflow, extra: rest.length
        ? tr("combat.tentativePlanBeforeTheDraw", { stepsText: stepsText(rest, multiEnemy) })
        : tr("combat.thenPlayTheNewHand") });
    } else {
      drawText = tr("combat.illRecalculateAfterTheDraw2", { drawCard, extra: rest.length ? tr("combat.draw") : tr("combat.spendTheRestToDraw"), drawn, pct, shuffleNote, risk, overflow });
    }
  }

  // Новая карта без добора (Quasar, Discovery…): остаток плана — тоже до пересчёта.
  if (!drawText && newIdx >= 0 && newIdx < r.steps.length - 1) drawText = tr("combat.afterPlayTheNewHand", { card: r.steps[newIdx].card });

  let prefix;
  if (threatened) prefix = tr("combat.dangerIncomingHp", { incoming, hp: player.hp });
  else if (killNames.length) prefix = tr("combat.finish", { killNames: killNames.join(", ") });
  else if ((r.stunned || []).length) prefix = tr("combat.stun", { stunned: r.stunned.map((i) => enemies[i].name).join(", ") });
  else if ((r.subset || []).some((c) => c.sandEscape)) prefix = tr("combat.sandpitGetOut");
  let mainHead = null;
  if (!prefix) {
    // Заголовок называет главную выгоду плана: урон и блок — только когда они что-то дают (блок сверх
    // входящего не называем), иначе — вклад на будущее с наибольшей долей в оценке (снятие Artifact,
    // дебафф, сожжённые карты).
    const effects = [];
    if (r.energyGained > 0) effects.push(tr("combat.energy4", { energyNames, energyGained: r.energyGained }));
    const dealt = r.st.reduce((sum, e) => sum + e.dealt, 0);
    if (dealt > 0) effects.push(tr("combat.damage3", { dealt }));
    const usefulBlock = Math.min(r.blockGained, Math.max(0, incoming - num(player.block)));
    if (usefulBlock > 0) effects.push(tr("combat.block5", { blockGained: r.blockGained }));
    const nowValue = dealt * (ctx.longFight ? CHIP_LONG : CHIP) + usefulBlock * ctx.hpPrice;
    const future = futureOf(r).sort((a, b) => b.value - a.value)[0];
    const burnedNames = (r.burned || []).filter((c) => !c.ethereal && (c.type === "Status" || c.type === "Curse" || c.basic))
      .map((c) => c.name);
    const debuffers = (flag) => [...new Set((r.subset || []).filter((c) => c[flag] > 0).map((c) => c.name))].join(", ");
    if (future && future.value > nowValue && !r.energyGained) {
      if (future.kind === "artifact") mainHead = tr("combat.stripsArtifact2", { debuffers: debuffers("vuln") || debuffers("weak") || tr("combat.plan"), from: future.from, to: future.to });
      else {
        const flag = future.kind === "vulnerable" ? "vuln" : "weak";
        const span = future.turns > 1 ? tr("combat.for2", { turnsText: turnsText(future.turns) }) : tr("combat.forNextTurn2");
        mainHead = `${debuffers(flag) || tr("combat.plan")}: ${future.extended ? tr("combat.extends") : tr("combat.applies")} ${future.kind === "vulnerable" ? tr("combat.vulnerable") : tr("combat.weak")}${span}`;
      }
    } else if (!effects.length && burnedNames.length && ctx.turnsLeft > 2) {
      mainHead = tr("combat.exhausts2", { find: r.subset.find((c) => c.exhaustHand || c.exhaustChoice || c.randomExhaust)?.name || tr("combat.plan"), burnedNames: burnedNames.join(", ") });
    }
    if (!effects.length && reasonCode === "window_power") prefix = tr("combat.windowForAPower");
    else if (!effects.length && future) prefix = tr("combat.forNextTurn3");
    else prefix = effects.length ? `${capitalizeFirst(effects.join(", "))}: ` : tr("combat.play2");
  }
  const benefitHead = !drawHead && Boolean(mainHead) && playedSteps(r) <= 2;
  const recommendation = drawHead ? shorten(drawHead)
    : benefitHead ? shorten(mainHead) : headline(prefix, r.steps, multiEnemy);
  // План «сначала добор»: итог — средняя потеря HP с доигранным добором (как его и оценивали), а не потеря
  // одних известных карт, будто энергия после добора сгорит.
  const drawLoss = drawHead && d && Number.isFinite(d.expLoss) ? Math.round(d.expLoss) : null;
  const lossNow = drawLoss !== null && drawLoss !== r.hpLoss
    ? tr("combat.withTheDrawOnAverage", { lossText: lossText(drawLoss, player.hp) })
    : lossText(r.hpLoss, player.hp, r.fairyUsed);
  const paysText = selfPays
    ? tr("combat.hpPaysOffDamageVs", { self: selfPays.self, with: selfPays.with, without: selfPays.without, extra: ctx.turnsLeft > 3 ? tr("combat.leftInTheFight", { turnsText: turnsText(ctx.turnsLeft) }) : "" })
    : "";
  const detail = drawHead
    ? tr("combat.result2", { faceText, paysText, trim: each((s) => s.trim(), drawText), lossNow, handNotes: handNotes(r), energyText, incomingLine })
    : LOOK_REASONS.has(reasonCode)
      // Причина взгляда вперёд — сразу за входящим уроном, чтобы не обрезалась.
      ? tr("combat.plan2", { faceText, incomingLine, reason, extra: reasonCode === "weak_before_hit" ? "" : futureNotes(r), burnNote: burnNote(r), orbNote: orbNote(r), necroNote: necroNote(r), silentNote: silentNote(r), parts: parts.join(", "), energyText, drawText, handNotes: handNotes(r), potionNote: potionNote(r), notesText, heldNote })
      : tr("combat.plan3", { faceText, incomingLine, futureNotes: futureNotes(r), burnNote: burnNote(r), orbNote: orbNote(r), necroNote: necroNote(r), silentNote: silentNote(r), parts: parts.join(", "), energyText, drawText, reason, handNotes: handNotes(r), potionNote: potionNote(r), notesText, heldNote });
  // Скрипт врагов: тяжёлый удар в след. ход (≥15 или ≥25% HP) — «Дальше: X 3×12», если влезает.
  const heavy = reasonCode === "focus_threat" || reasonCode === "no_block_needed" ? [] : enemies.map((e, i) => {
    const t = ctx.fc[i] && ctx.fc[i].turns[1];
    // Оглушённый планом в след. ход не ударит по прежнему скрипту (Terror Eel — Ужас).
    if (!t || !r.st[i].alive || r.st[i].stunned || !t.dist.length) return null;
    if (t.max < Math.min(15, Math.max(6, 0.25 * num(player.hp)))) return null;
    const top = t.dist.slice().sort((a, b) => b.damage - a.damage)[0];
    return `${e.name} ${moveText(top)}${t.certain ? "" : "?"}`;
  }).filter(Boolean);
  const scriptNote = heavy.length ? tr("combat.next", { heavy: heavy.join(", ") }) : "";
  const detailOut = each((text, note) => (note && text.length + note.length <= MAX_DETAIL ? `${text}${note}` : text), detail, scriptNote);
  return {
    recommendation,
    detail: shorten(detailOut, MAX_DETAIL),
    pick: null,
    plan: planOf(r, {
      status: threatened ? "danger" : "plan", mainTarget, reason: reasonCode, caution,
      // Заголовок — выгода плана («Taunt+: снимет заряд Artifact (3 → 2)»), а не «итог: цепочка».
      ...(benefitHead ? { benefitHead: true } : {}),
      ...(drawLoss !== null ? { hpLoss: drawLoss, survives: drawLoss < player.hp } : {})
    })
  };
}

module.exports = { adviseModCombat, parseHandCard, intentDamage, simulationCount };
