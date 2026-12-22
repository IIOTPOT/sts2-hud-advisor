// Зелья в боевой модели (mod-combat.js), по коду игры (MegaCrit.Sts2.Core.Models.Potions, декомпиляция
// sts2.dll — только чтение). Каждое зелье игры — в одной категории:
//   "exact" — числа хода считаются точно (урон, блок, силы, дебаффы, энергия, добор N карт: что придёт —
//             пересчёт совета после зелья, как у карт добора);
//   "avg"   — случайный результат по ожиданию (случайные карты в руку, верх колоды, случайная цена);
//   "none"  — на ход не влияет (вне боя/служебное): в план хода не входит.
// fx(vars, ctx) → поля «карты»-зелья, которые понимает simulate (perHit, block, powerGains, …). vars — числа
// зелья из мода (combat.potions[].vars, база DynamicVar), с запасными значениями из кода игры.
// ctx: { enemies, orbSlots, hand, discardCount }.

const { tr } = require("../i18n");

function v(vars, key, fallback) {
  const raw = vars?.[key];
  const n = raw && typeof raw === "object" ? Number(raw.base ?? raw.value) : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const self = (key, amount) => ({ key, amount, scope: "self", fromPotion: true });

const POTIONS = {
  // --- урон (ValueProp.Unpowered: без Силы и Уязвимости) ---
  FIRE_POTION: { category: "exact", fx: (x) => ({ damage: v(x, "Damage", 20) }) },
  POTION_SHAPED_ROCK: { category: "exact", fx: (x) => ({ damage: v(x, "Damage", 15) }) },
  EXPLOSIVE_AMPOULE: { category: "exact", fx: (x) => ({ damage: v(x, "Damage", 10), aoe: true }) },
  // Foul Potion: 12 урона всем существам, кроме питомцев (и тебе — по блоку).
  FOUL_POTION: { category: "exact", fx: (x) => ({ damage: v(x, "Damage", 12), aoe: true, selfDamage: v(x, "Damage", 12) }) },
  // --- блок (Unpowered: без Ловкости) ---
  BLOCK_POTION: { category: "exact", fx: (x) => ({ block: v(x, "Block", 12) }) },
  // Ship in a Bottle: блок сейчас и столько же в начале следующего хода (BlockNextTurnPower).
  SHIP_IN_A_BOTTLE: { category: "exact", fx: (x) => ({ block: v(x, "Block", 10), next: { block: v(x, "Block", 10) } }) },
  // Fortifier: +2× текущего блока — после всего блока плана.
  FORTIFIER: { category: "exact", fx: () => ({ blockTimes: 2 }) },
  // --- силы игрока ---
  STRENGTH_POTION: { category: "exact", fx: (x) => ({ strength: v(x, "StrengthPower", 2) }) },
  // Flex: TemporaryStrengthPower — Сила до конца хода.
  FLEX_POTION: { category: "exact", fx: (x) => ({ strength: v(x, "StrengthPower", 5) }) },
  DEXTERITY_POTION: { category: "exact", fx: (x) => ({ dexterity: v(x, "DexterityPower", 2) }) },
  // Speed: TemporaryDexterityPower — Ловкость до конца хода.
  SPEED_POTION: { category: "exact", fx: (x) => ({ dexterity: v(x, "DexterityPower", 5) }) },
  FYSH_OIL: { category: "exact", fx: (x) => ({ strength: v(x, "StrengthPower", 1), dexterity: v(x, "DexterityPower", 1) }) },
  FOCUS_POTION: { category: "exact", fx: (x) => ({ focusGain: v(x, "FocusPower", 2) }) },
  GIGANTIFICATION_POTION: { category: "exact", fx: (x) => ({ powerGains: [self("GIGANTIFICATION", v(x, "GigantificationPower", 1))] }) },
  DUPLICATOR: { category: "exact", fx: () => ({ powerGains: [self("DUPLICATION", 1)] }) },
  LIQUID_BRONZE: { category: "exact", fx: (x) => ({ powerGains: [self("THORNS", v(x, "ThornsPower", 3))] }) },
  // Heart of Iron: Plating — блок в конце хода (до атак врагов), −1 за ход.
  HEART_OF_IRON: { category: "exact", fx: (x) => ({ powerGains: [self("PLATING", v(x, "PlatingPower", 7))] }) },
  GHOST_IN_A_JAR: { category: "exact", fx: (x) => ({ powerGains: [self("INTANGIBLE", v(x, "IntangiblePower", 1))] }) },
  LUCKY_TONIC: { category: "exact", fx: (x) => ({ powerGains: [self("BUFFER", v(x, "BufferPower", 1))] }) },
  // Regen: лечение N в конце хода (до атак врагов), потом N−1, … — остальное в будущее.
  REGEN_POTION: { category: "exact", fx: (x) => ({ heal: v(x, "RegenPower", 5), regen: v(x, "RegenPower", 5) }) },
  // Mazaleth's Gift: Ritual — +N Силы в конце каждого твоего хода (этот ход не меняет).
  MAZALETHS_GIFT: { category: "exact", fx: (x) => ({ ritual: v(x, "RitualPower", 1) }) },
  STABLE_SERUM: { category: "exact", fx: (x) => ({ powerGains: [self("RETAIN_HAND", v(x, "Repeat", 2))] }) },
  // Soldier's Stew: все Strike (тег) играются на 1 раз больше — до конца боя.
  SOLDIERS_STEW: { category: "exact", fx: () => ({ stew: 1 }) },
  // --- энергия, добор ---
  ENERGY_POTION: { category: "exact", fx: (x) => ({ energyGain: v(x, "Energy", 2) }) },
  CURE_ALL: { category: "exact", fx: (x) => ({ energyGain: v(x, "Energy", 1), potionDraw: v(x, "Cards", 2) }) },
  SWIFT_POTION: { category: "exact", fx: (x) => ({ potionDraw: v(x, "Cards", 3) }) },
  // Clarity: добрать 1 и +1 к добору руки следующие 3 хода.
  CLARITY: { category: "exact", fx: (x) => ({ potionDraw: v(x, "Cards", 1), next: { draw: v(x, "ClarityPower", 3) } }) },
  // Radiant Tincture: +1 энергии сейчас и +1 в начале следующих 3 ходов (Radiance).
  RADIANT_TINCTURE: { category: "exact", fx: (x) => ({ energyGain: v(x, "Energy", 1), next: { energy: v(x, "RadiancePower", 3) } }) },
  STAR_POTION: { category: "exact", fx: (x) => ({ starGain: v(x, "Stars", 3) }) },
  KINGS_COURAGE: { category: "exact", fx: (x) => ({ forge: v(x, "Forge", 15) }) },
  BONE_BREW: { category: "exact", fx: (x) => ({ summon: v(x, "Summon", 15) }) },
  // Essence of Darkness: Dark в каждую ячейку сфер (вытесняя и вызывая старые).
  ESSENCE_OF_DARKNESS: { category: "exact", fx: () => ({ darkAll: true }) },
  POTION_OF_CAPACITY: { category: "exact", fx: (x) => ({ orb: { channel: [], evoke: 0, slots: v(x, "Repeat", 2) } }) },
  // Cunning: 3 Shiv+ в руку (6 урона) — играются сразу.
  CUNNING_POTION: { category: "exact", fx: (x) => ({ shivs: v(x, "Cards", 3), shivUpgraded: true }) },
  // Pot of Ghouls: 2 Soul в руку (0, добрать 2, сжечь).
  POT_OF_GHOULS: { category: "exact", fx: (x) => ({ soulsToHand: v(x, "Cards", 2) }) },
  BLESSING_OF_THE_FORGE: { category: "exact", fx: () => ({ upgradeHand: "all" }) },
  // Ashwater: сжечь любые карты руки — мусор вне плана (статусы/проклятия, неиграбельные).
  ASHWATER: { category: "exact", fx: () => ({ exhaustJunk: true }) },
  // Gambler's Brew: сбросить любые и добрать столько же — мусор вне плана.
  GAMBLERS_BREW: { category: "exact", fx: () => ({ redrawJunk: true }) },
  // Touch of Insanity: карта руки на выбор — за 0 (самая дорогая карта плана).
  TOUCH_OF_INSANITY: { category: "exact", fx: () => ({ touch: true }) },
  // Droplet of Precognition: карта колоды добора на выбор в руку; Liquid Memories — из сброса (даром).
  DROPLET_OF_PRECOGNITION: { category: "exact", fx: () => ({ makesCards: 1, choice: true }) },
  LIQUID_MEMORIES: { category: "exact", fx: (_, ctx) => ({ makesCards: (ctx.discardCount || 0) > 0 ? 1 : 0, choice: true }) },
  // --- дебаффы врагам ---
  WEAK_POTION: { category: "exact", fx: (x) => ({ weak: v(x, "WeakPower", 3) }) },
  VULNERABLE_POTION: { category: "exact", fx: (x) => ({ vuln: v(x, "VulnerablePower", 3) }) },
  // Potion of Binding: всем Слабость и Уязвимость (в коде игры числа переставлены, обе — 1).
  POTION_OF_BINDING: { category: "exact", fx: (x) => ({ weak: v(x, "VulnerablePower", 1), vuln: v(x, "WeakPower", 1), aoe: true }) },
  POISON_POTION: { category: "exact", fx: (x) => ({ poison: v(x, "PoisonPower", 6) }) },
  POTION_OF_DOOM: { category: "exact", fx: (x) => ({ doom: v(x, "DoomPower", 33) }) },
  // Powdered Demise: в конце каждого хода врага — N неблокируемого урона (после его атаки).
  POWDERED_DEMISE: { category: "exact", fx: (x) => ({ demise: v(x, "Demise", 9) }) },
  // Beetle Juice: Shrink на N ходов — урон цели −30%.
  BEETLE_JUICE: { category: "exact", fx: (x) => ({ shrink: v(x, "Repeat", 4) }) },
  // Shackling: −N Силы всем врагам до конца хода (как Piercing Wail).
  SHACKLING_POTION: { category: "exact", fx: (x) => ({ wail: v(x, "StrengthPower", 7) }) },
  // --- лечение и спасение ---
  BLOOD_POTION: { category: "exact", fx: (x, ctx) => ({ heal: Math.floor((ctx.maxHp || 0) * v(x, "HealPercent", 20) / 100) }) },
  FRUIT_JUICE: { category: "exact", fx: (x) => ({ maxHpGain: v(x, "MaxHp", 5) }) },
  // Fairy in a Bottle — автоматическое: при смерти лечит 30% макс. HP (в план не входит, спасает план).
  FAIRY_IN_A_BOTTLE: { category: "exact", auto: true },
  // Ambergris: лечение 50% и лишний ход — ценность лишнего хода по ожиданию (урон за ход колоды).
  AMBERGRIS: { category: "avg", fx: (x, ctx) => ({ heal: Math.floor((ctx.maxHp || 0) * v(x, "HealPercent", 50) / 100), extraTurn: 1 }) },
  // --- случайное (по ожиданию) ---
  // Карта на выбор из 3 случайных (даром в этот ход): ценность — как добор неизвестной карты.
  ATTACK_POTION: { category: "avg", fx: () => ({ makesCards: 1 }) },
  SKILL_POTION: { category: "avg", fx: () => ({ makesCards: 1 }) },
  POWER_POTION: { category: "avg", fx: () => ({ makesCards: 1 }) },
  COLORLESS_POTION: { category: "avg", fx: () => ({ makesCards: 1 }) },
  COSMIC_CONCOCTION: { category: "avg", fx: (x) => ({ makesCards: v(x, "Cards", 3) }) },
  OROBIC_ACID: { category: "avg", fx: () => ({ makesCards: 3 }) },
  // Distilled Chaos: верхние N карт колоды добора играются даром — ожидание по составу колоды.
  DISTILLED_CHAOS: { category: "avg", fx: (x) => ({ autoTop: v(x, "Repeat", 3) }) },
  // Snecko Oil: добрать 7, цены руки случайны (0–3) — ожидание; рука новая — после плана.
  SNECKO_OIL: { category: "avg", fx: (x) => ({ potionDraw: v(x, "Cards", 7), refresh: "keep" }) },
  // Bottled Potential: рука в колоду, перемешать, добрать 5; Glowwater — сжечь руку, добрать 10.
  BOTTLED_POTENTIAL: { category: "avg", fx: (x) => ({ potionDraw: v(x, "Cards", 5), refresh: "shuffle" }) },
  GLOWWATER_POTION: { category: "avg", fx: (x) => ({ potionDraw: v(x, "Cards", 10), refresh: "exhaust" }) },
  // --- вне хода ---
  ENTROPIC_BREW: { category: "none", get why() { return tr("potions.fillsYourSlotsWithRandom"); } },
  DEPRECATED_POTION: { category: "none", get why() { return tr("potions.notInTheGame"); } }
};

function potionKey(id) {
  return String(id || "").replace(/^POTION\./, "");
}

function classifyPotion(id) {
  const m = POTIONS[potionKey(id)];
  if (!m) return { category: "unknown" };
  return { category: m.category, auto: Boolean(m.auto), why: m.why || null };
}

function potionFx(potion, ctx = {}) {
  const m = POTIONS[potionKey(potion?.id)];
  if (!m || !m.fx) return null;
  return m.fx(potion.vars || {}, ctx);
}

module.exports = { POTIONS, classifyPotion, potionFx, potionKey };
