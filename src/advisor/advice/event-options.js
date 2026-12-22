// Оценка вариантов событий и Древних (Нью и др.): 5 + п.п. к шансу победы против среднего
// выбора на той же странице. Основа — забеги (event-options.js: эффект варианта для
// персонажа и условий забега), сверху — поправки на текущее состояние: цена HP, что именно
// убирать/трансформировать, сигнал реликвии по колоде. Нет данных — нет числа.

const { decimal, tr } = require("../i18n");
const { findPage, guidePicks, load, optionKey } = require("../event-options");
const { getAllCards } = require("../card-db");
const { buildRunProfile, scoreRewardCard, tierFromScore } = require("../reward-scorer");
const { titleFromGameId } = require("../game-save");
const { removalPrice, removalTarget } = require("./shop");
const { relicSignal } = require("./relic-signals");
const { upgradeCandidates } = require("./rest");

const SCORE_CENTER = 5;
const SCORE_MIN = 0.5;
const SCORE_MAX = 9.9;
// Меньше этого разница не видна игроку.
const FLAT_PP = 0.3;
// Обычная цена HP уже внутри эффекта варианта: игроки приходят на событие с медианой 68% HP.
// Доплата — за HP, которые уводят ниже этого уровня и ниже нужного на вынужденный бой.
// 0,35 п.п. за HP — разница побед в забегах при HP < 70% (0,31–0,38 при равных персонаже,
// возвышении, этаже и колоде); это скорее верхняя граница: сильные игроки берегут HP лучше.
const USUAL_HP_SHARE = 0.68;
const HP_OVER_PP = 0.35;
const HP_OVER_MAX = 8;
// Обычная цель удаления/трансформации — Strike (ценность 2,2 в advice/shop.js). Другая
// цель сдвигает вариант на половину разницы ценностей; убирать нечего — минус как за пустой.
const USUAL_TARGET_VALUE = 2.2;
const TARGET_WEIGHT = 0.5;
const GOOD_CARD_SCORE = 5.8;

// Исход варианта, кратко: [ключ строки, параметры]. Числа и карты — из кода игры v0.111.1.
const c = (name) => ["curse", { curse: name }];
const OUTCOMES = {
  "ABYSSAL_BATHS.IMMERSE": [["hp", { n: 3 }], ["maxHp", { n: 2 }]],
  "ABYSSAL_BATHS.LINGER": [["maxHp", { n: 2 }], ["hp", {}]],
  "ABYSSAL_BATHS.ABSTAIN": [["heal", { n: 10 }]],
  "ABYSSAL_BATHS.EXIT_BATHS": [["leave"]],
  "AMALGAMATOR.COMBINE_STRIKES": [["basicInto", { name: "Ultimate Strike" }]],
  "AMALGAMATOR.COMBINE_DEFENDS": [["basicInto", { name: "Ultimate Defend" }]],
  "AROMA_OF_CHAOS.LET_GO": [["transform"]],
  "AROMA_OF_CHAOS.MAINTAIN_CONTROL": [["upgrade"]],
  "BATTLEWORN_DUMMY.SETTING_1": [["fight"], ["potion"]],
  "BATTLEWORN_DUMMY.SETTING_2": [["fight"], ["upgradeRandom", { n: 2 }]],
  "BATTLEWORN_DUMMY.SETTING_3": [["fight"], ["relic"]],
  "BRAIN_LEECH.RIP": [["hp", { n: 5 }], ["colorless"]],
  "BRAIN_LEECH.SHARE_KNOWLEDGE": [["cardChoice"]],
  "BUGSLAYER.EXTERMINATION": [["card", { name: "Exterminate" }]],
  "BUGSLAYER.SQUASH": [["card", { name: "Squash" }]],
  "BYRDONIS_NEST.EAT": [["maxHp", { n: 7 }]],
  "BYRDONIS_NEST.TAKE": [["card", { name: "Byrdonis Egg" }]],
  "COLORFUL_PHILOSOPHERS.IRONCLAD": [["otherClass"]],
  "COLORFUL_PHILOSOPHERS.SILENT": [["otherClass"]],
  "COLORFUL_PHILOSOPHERS.DEFECT": [["otherClass"]],
  "COLORFUL_PHILOSOPHERS.REGENT": [["otherClass"]],
  "COLORFUL_PHILOSOPHERS.NECROBINDER": [["otherClass"]],
  "COLOSSAL_FLOWER.EXTRACT_CURRENT_PRIZE_1": [["goldSome"]],
  "COLOSSAL_FLOWER.EXTRACT_CURRENT_PRIZE_2": [["goldSome"]],
  "COLOSSAL_FLOWER.EXTRACT_INSTEAD": [["goldSome"]],
  "COLOSSAL_FLOWER.REACH_DEEPER_1": [["hp", {}], ["onward"]],
  "COLOSSAL_FLOWER.REACH_DEEPER_2": [["hp", {}], ["onward"]],
  "COLOSSAL_FLOWER.POLLINOUS_CORE": [["hp", {}], ["relicNamed", { name: "Pollinous Core" }]],
  "CRYSTAL_SPHERE.UNCOVER_FUTURE": [["goldCost", { n: 50 }]],
  "CRYSTAL_SPHERE.PAYMENT_PLAN": [c("DEBT")],
  "DENSE_VEGETATION.TRUDGE_ON": [["hp", { n: 8 }], ["goldSome"]],
  "DENSE_VEGETATION.REST": [["heal", {}], ["fight"]],
  "DENSE_VEGETATION.FIGHT": [["fight"]],
  "DOLL_ROOM.RANDOM": [["relic"]],
  "DOLL_ROOM.TAKE_SOME_TIME": [["hp", { n: 5 }], ["relic"]],
  "DOLL_ROOM.EXAMINE": [["hp", { n: 15 }], ["relic"]],
  "DOLL_ROOM.DAUGHTER_OF_THE_WIND": [["relicNamed", { name: "Daughter of the Wind" }]],
  "DOLL_ROOM.MR_STRUGGLES": [["relicNamed", { name: "Mr. Struggles" }]],
  "DOLL_ROOM.BING_BONG": [["relicNamed", { name: "Bing Bong" }]],
  "DOORS_OF_LIGHT_AND_DARK.LIGHT": [["upgradeRandom", { n: 2 }]],
  "DOORS_OF_LIGHT_AND_DARK.DARK": [["remove"]],
  "DROWNING_BEACON.BOTTLE": [["potion"]],
  "DROWNING_BEACON.CLIMB": [["maxHpLoss", { n: 13 }], ["relicNamed", { name: "Fresnel Lens" }]],
  "ENDLESS_CONVEYOR.JELLY_LIVER": [["goldCost", { n: 40 }], ["transform"]],
  "ENDLESS_CONVEYOR.SPICY_SNAPPY": [["goldCost", { n: 40 }], ["upgradeRandom", { n: 1 }]],
  "ENDLESS_CONVEYOR.CAVIAR": [["goldCost", { n: 40 }], ["maxHp", { n: 4 }]],
  "ENDLESS_CONVEYOR.CLAM_ROLL": [["goldCost", { n: 40 }], ["heal", { n: 10 }]],
  "ENDLESS_CONVEYOR.SUSPICIOUS_CONDIMENT": [["goldCost", { n: 40 }], ["potion"]],
  "ENDLESS_CONVEYOR.FRIED_EEL": [["goldCost", { n: 40 }], ["card", { name: "" }]],
  "ENDLESS_CONVEYOR.SEAPUNK_SALAD": [["card", { name: "Feeding Frenzy" }]],
  "ENDLESS_CONVEYOR.GOLDEN_FYSH": [["gold", { n: 75 }]],
  "ENDLESS_CONVEYOR.OBSERVE_CHEF": [["upgradeRandom", { n: 1 }]],
  "ENDLESS_CONVEYOR.LEAVE": [["leave"]],
  "FIELD_OF_MAN_SIZED_HOLES.RESIST": [["remove2"], c("NORMALITY")],
  "FIELD_OF_MAN_SIZED_HOLES.ENTER_YOUR_HOLE": [["enchant", { name: "Perfect Fit" }]],
  "GRAVE_OF_THE_FORGOTTEN.CONFRONT": [["enchant", { name: "Soul's Power" }], c("DECAY")],
  "GRAVE_OF_THE_FORGOTTEN.ACCEPT": [["relicNamed", { name: "Forgotten Soul" }]],
  "HUNGRY_FOR_MUSHROOMS.BIG_MUSHROOM": [["relicNamed", { name: "Big Mushroom" }]],
  "HUNGRY_FOR_MUSHROOMS.FRAGRANT_MUSHROOM": [["relicNamed", { name: "Fragrant Mushroom" }]],
  "INFESTED_AUTOMATON.STUDY": [["randomPower"]],
  "INFESTED_AUTOMATON.TOUCH_CORE": [["zeroCost"]],
  "JUNGLE_MAZE_ADVENTURE.SOLO_QUEST": [["hp", { n: 18 }], ["gold", { n: 150 }]],
  "JUNGLE_MAZE_ADVENTURE.JOIN_FORCES": [["gold", { n: 50 }]],
  "LOST_WISP.CLAIM": [["relicNamed", { name: "Lost Wisp" }], c("DECAY")],
  "LOST_WISP.SEARCH": [["gold", { n: 60 }]],
  "LUMINOUS_CHOIR.REACH_INTO_THE_FLESH": [["remove2"], ["curse", { curse: "SPORE_MIND" }]],
  "LUMINOUS_CHOIR.OFFER_TRIBUTE": [["goldCost", { n: 149 }], ["relic"]],
  "MORPHIC_GROVE.GROUP": [["goldAll"], ["transform2"]],
  "MORPHIC_GROVE.LONER": [["maxHp", { n: 5 }]],
  "POTION_COURIER.GRAB_POTIONS": [["potions", { n: 3 }]],
  "POTION_COURIER.RANSACK": [["potion"]],
  "PUNCH_OFF.NAB": [["relic"], c("INJURY")],
  "PUNCH_OFF.I_CAN_TAKE_THEM": [["fight"]],
  "PUNCH_OFF.FIGHT": [["fight"]],
  "RANWID_THE_ELDER.POTION": [["losePotion"], ["relic"]],
  "RANWID_THE_ELDER.GOLD": [["goldCost", { n: 100 }], ["relic"]],
  "RANWID_THE_ELDER.RELIC": [["loseRelic"], ["relic"]],
  "REFLECTIONS.TOUCH_A_MIRROR": [["upgradeRandom", { n: 4 }], ["downgrade", { n: 2 }]],
  "REFLECTIONS.SHATTER": [["duplicateDeck"], ["curse", { curse: "BAD_LUCK" }]],
  "RELIC_TRADER.TOP": [["loseRelic"], ["relic"]],
  "RELIC_TRADER.MIDDLE": [["loseRelic"], ["relic"]],
  "RELIC_TRADER.BOTTOM": [["loseRelic"], ["relic"]],
  "ROOM_FULL_OF_CHEESE.GORGE": [["cardChoice"]],
  "ROOM_FULL_OF_CHEESE.SEARCH": [["hp", { n: 14 }], ["relicNamed", { name: "Chosen Cheese" }]],
  "ROUND_TEA_PARTY.ENJOY_TEA": [["healFull"], ["relicNamed", { name: "Royal Poison" }]],
  "ROUND_TEA_PARTY.PICK_FIGHT": [["hp", { n: 11 }], ["relic"]],
  "SAPPHIRE_SEED.EAT": [["heal", { n: 9 }], ["upgrade"]],
  "SAPPHIRE_SEED.PLANT": [["enchant", { name: "Sown" }]],
  "SELF_HELP_BOOK.READ_THE_BACK": [["enchant", { name: "Sharp" }]],
  "SELF_HELP_BOOK.READ_PASSAGE": [["enchant", { name: "Nimble" }]],
  "SELF_HELP_BOOK.READ_ENTIRE_BOOK": [["enchant", { name: "Swift" }]],
  "SLIPPERY_BRIDGE.OVERCOME": [["removeShown"]],
  "SPIRALING_WHIRLPOOL.OBSERVE": [["enchant", { name: "Spiral" }]],
  "SPIRALING_WHIRLPOOL.DRINK": [["heal", {}]],
  "SPIRIT_GRAFTER.LET_IT_IN": [["heal", { n: 25 }], ["card", { name: "Metamorphosis" }]],
  "SPIRIT_GRAFTER.REJECTION": [["hp", { n: 10 }], ["upgrade"]],
  "STONE_OF_ALL_TIME.LIFT": [["losePotion"], ["maxHp", { n: 10 }]],
  "STONE_OF_ALL_TIME.PUSH": [["hp", { n: 6 }], ["enchant", { name: "Vigorous" }]],
  "SUNKEN_STATUE.GRAB_SWORD": [["relicNamed", { name: "Sword of Stone" }]],
  "SUNKEN_STATUE.DIVE_INTO_WATER": [["hp", { n: 7 }], ["gold", { n: 111 }]],
  "SUNKEN_TREASURY.FIRST_CHEST": [["gold", { n: 60 }]],
  "SUNKEN_TREASURY.SECOND_CHEST": [["gold", { n: 333 }], c("GREED")],
  "SYMBIOTE.APPROACH": [["enchant", { name: "Corrupted" }]],
  "SYMBIOTE.KILL_WITH_FIRE": [["transform"]],
  "TABLET_OF_TRUTH.SMASH": [["heal", { n: 20 }]],
  "TABLET_OF_TRUTH.DECIPHER_1": [["maxHpLoss", { n: 3 }], ["upgradeRandom", { n: 1 }]],
  "TABLET_OF_TRUTH.DECIPHER": [["maxHpLoss", {}], ["upgradeAny"]],
  "TABLET_OF_TRUTH.GIVE_UP": [["leave"]],
  "TEA_MASTER.BONE_TEA": [["goldCost", { n: 50 }], ["relicNamed", { name: "Bone Tea" }]],
  "TEA_MASTER.EMBER_TEA": [["goldCost", { n: 150 }], ["relicNamed", { name: "Ember Tea" }]],
  "TEA_MASTER.TEA_OF_DISCOURTESY": [["relicNamed", { name: "Tea of Discourtesy" }]],
  "THE_FUTURE_OF_POTIONS.POTION": [["losePotion"], ["cardChoice"]],
  "THE_LANTERN_KEY.RETURN_THE_KEY": [["gold", { n: 100 }]],
  "THE_LANTERN_KEY.KEEP_THE_KEY": [["fight"], ["card", { name: "Lantern Key" }]],
  "THE_LANTERN_KEY.FIGHT": [["fight"]],
  "THE_LEGENDS_WERE_TRUE.NAB_THE_MAP": [["card", { name: "Spoils Map" }]],
  "THE_LEGENDS_WERE_TRUE.SLOWLY_FIND_AN_EXIT": [["hp", { n: 8 }], ["potion"]],
  "THIS_OR_THAT.PLAIN": [["hp", { n: 6 }], ["goldSome"]],
  "THIS_OR_THAT.ORNATE": [["relic"], c("CLUMSY")],
  "TRASH_HEAP.DIVE_IN": [["hp", { n: 8 }], ["relic"]],
  "TRASH_HEAP.GRAB": [["gold", { n: 100 }], ["card", { name: "" }]],
  "TRIAL.ACCEPT": [["verdict"]],
  "TRIAL.REJECT": [["leave"]],
  "TRIAL.DOUBLE_DOWN": [["dies"]],
  "UNREST_SITE.KILL": [["maxHpLoss", { n: 8 }], ["relic"]],
  "UNREST_SITE.REST": [["healFull"], ["curse", { curse: "POOR_SLEEP" }]],
  "WAR_HISTORIAN_REPY.UNLOCK_CAGE": [["relicNamed", { name: "History Course" }]],
  "WAR_HISTORIAN_REPY.UNLOCK_CHEST": [["potion"], ["relic"]],
  "WATERLOGGED_SCRIPTORIUM.BLOODY_INK": [["maxHp", { n: 6 }]],
  "WATERLOGGED_SCRIPTORIUM.TENTACLE_QUILL": [["goldCost", { n: 55 }], ["enchant", { name: "Steady" }]],
  "WATERLOGGED_SCRIPTORIUM.PRICKLY_SPONGE": [["goldCost", { n: 99 }], ["enchant", { name: "Steady ×2" }]],
  "WELCOME_TO_WONGOS.BARGAIN_BIN": [["goldCost", { n: 100 }], ["relic"]],
  "WELCOME_TO_WONGOS.FEATURED_ITEM": [["goldCost", { n: 200 }], ["relic"]],
  "WELCOME_TO_WONGOS.MYSTERY_BOX": [["goldCost", { n: 300 }], ["relicsLater"]],
  "WELCOME_TO_WONGOS.LEAVE": [["downgrade", { n: 1 }]],
  "WELLSPRING.BATHE": [["remove"], c("GUILTY")],
  "WELLSPRING.BOTTLE": [["potion"]],
  "WHISPERING_HOLLOW.GOLD": [["goldCost", { n: 35 }], ["potions", { n: 2 }]],
  "WHISPERING_HOLLOW.HUG": [["hp", { n: 9 }], ["transform"]],
  "WOOD_CARVINGS.BIRD": [["basicInto", { name: "Peck" }]],
  "WOOD_CARVINGS.TORUS": [["basicInto", { name: "Toric Toughness" }]],
  "WOOD_CARVINGS.SNAKE": [["enchant", { name: "Slither" }]],
  "ZEN_WEAVER.BREATHING_TECHNIQUES": [["goldCost", { n: 50 }], ["card", { name: "Enlightenment ×2" }]],
  "ZEN_WEAVER.EMOTIONAL_AWARENESS": [["goldCost", { n: 125 }], ["remove"]],
  "ZEN_WEAVER.ARACHNID_ACUPUNCTURE": [["goldCost", { n: 250 }], ["remove2"]]
};
// Исход зависит от решения присяжных: одинаковые ключи на трёх страницах.
const TRIAL_OUTCOMES = {
  "MERCHANT.GUILTY": [["relics", { n: 2 }], c("REGRET")],
  "MERCHANT.INNOCENT": [["upgrade2"], c("SHAME")],
  "NOBLE.GUILTY": [["heal", {}]],
  "NOBLE.INNOCENT": [["gold", { n: 300 }], c("REGRET")],
  "NONDESCRIPT.GUILTY": [["cardChoice"], c("DOUBT")],
  "NONDESCRIPT.INNOCENT": [["transform2"], c("DOUBT")]
};

const round1 = (v) => Math.round(v * 10) / 10;
const abs = (v) => decimal(round1(Math.abs(v)).toFixed(1));

function signed(v) {
  const r = round1(v);
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${abs(r)}`;
}

function characterKey(state) {
  return String(state.characterId || state.character || "").replace(/^CHARACTER\./, "").toUpperCase();
}

function isCurse(card) {
  return /curse/i.test(`${card?.type || ""} ${card?.rarity || ""}`);
}

const CONDITIONS = {
  hpLow: (s) => s.maxHp > 0 && s.hp / s.maxHp < 0.5,
  goldRich: (s) => Number(s.gold) >= 150,
  act1: (s) => Number(s.act) === 1,
  act3: (s) => Number(s.act) === 3,
  cursed: (s) => (s.deckCards || []).some(isCurse),
  bigDeck: (s) => (s.deckCards || s.deck || []).length >= 20
};

// Эффект строки данных для этого забега: персонаж, затем самое сильное из условий.
function effectFor(row, state) {
  const { data } = load();
  const own = row.c?.[data.characters.indexOf(characterKey(state))];
  let shift = 0;
  for (const [name, [inside, outside]] of Object.entries(row.when || {})) {
    const d = (CONDITIONS[name]?.(state) ? inside : outside) - row.pp;
    if (Math.abs(d) > Math.abs(shift)) shift = d;
  }
  return (Number.isFinite(own) ? own : row.pp) + shift;
}

function curseEstimate(key) {
  const { price, mean } = load().data.curses;
  return Number.isFinite(price?.[key]) ? price[key] : mean;
}

// Что даст пак Scroll Boxes: 2 обычные + 1 необычная карта класса, пак — лучший из двух.
function packOutlook(state) {
  const keys = load().data.pools?.[characterKey(state)];
  if (!keys) return null;
  const byKey = new Map(getAllCards().map((card) => [card.key, card]));
  const scored = (list) => list.filter((key) => byKey.has(key)).map((key) => {
    const { score } = scoreRewardCard(byKey.get(key), state);
    return { name: byKey.get(key).name, good: score >= GOOD_CARD_SCORE, score };
  });
  const pool = { Common: scored(keys.Common), Uncommon: scored(keys.Uncommon) };
  if (!pool.Common.length || !pool.Uncommon.length) return null;
  const share = (list) => list.filter((card) => card.good).length / list.length;
  const a = share(pool.Common);
  const b = share(pool.Uncommon);
  // Распределение числа полезных карт в паке и максимум из двух независимых паков.
  const p = [(1 - a) ** 2 * (1 - b), 2 * a * (1 - a) * (1 - b) + (1 - a) ** 2 * b, a * a * (1 - b) + 2 * a * (1 - a) * b, a * a * b];
  let good = 0;
  let cdf = 1;
  for (let k = 0; k < 3; k += 1) { cdf -= p[k]; good += 1 - (1 - cdf) ** 2; }
  const best = [...pool.Common, ...pool.Uncommon].sort((x, y) => y.score - x.score).slice(0, 3).map((card) => card.name);
  return { good, best };
}

// 2 случайные реликвии Нью против 1 проклятия, в п.п. Цена проклятия измерена (в Neow's
// Bones оно случайное); ценность одной реликвии следует из неё: итог = 2 × реликвия −
// проклятие против одной обычной реликвии.
function bonesBreakdown(state) {
  const { data } = load();
  const rows = data.pages["NEOW|"].options;
  const total = effectFor(rows.NEOWS_BONES, state);
  const others = Object.entries(rows).filter(([key, row]) => key !== "NEOWS_BONES" && Number.isFinite(row.pp));
  const poolMean = others.reduce((sum, [, row]) => sum + effectFor(row, state), 0) / others.length;
  const curse = data.curses.mean;
  const usual = Math.max(0, total + curse - 2 * poolMean);
  return { total, curse, one: usual + poolMean, two: 2 * (usual + poolMean) };
}

function cap(name) {
  return name.toLowerCase().split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join("");
}

function context(state) {
  const deckCards = Array.isArray(state.deckCards) ? state.deckCards : [];
  const profile = buildRunProfile(state);
  const target = deckCards.length ? removalTarget(deckCards, profile) : null;
  const upgrade = deckCards.length ? upgradeCandidates(deckCards, null, state.characterId || state.character)[0] : null;
  return { state, target, targetKnown: deckCards.length > 0, upgradeName: upgrade?.card?.name || upgrade?.name || null };
}

function targetName(ctx) {
  return ctx.target?.card?.name || "Strike";
}

// Суть варианта: текст, дополнительные фразы и сдвиг оценки по цели удаления.
function essence(event, page, key, option, ctx) {
  if (event === "NEOW") return neowEssence(key, ctx);
  if (option.relic?.id) return { what: null, more: [], shift: 0 };
  let tags = event === "TRIAL" ? TRIAL_OUTCOMES[`${page}.${key}`] || OUTCOMES[`TRIAL.${key}`] : OUTCOMES[`${event}.${key}`];
  if (!tags && event === "SLIPPERY_BRIDGE" && /^HOLD_ON/.test(key)) tags = [["hp", {}], ["rerollRemoval"]];
  if (!tags) return { what: null, more: [], shift: 0 };
  let shift = 0;
  const parts = [];
  for (const [name, params = {}] of tags) {
    if (/^(remove|transform)2?$/.test(name)) {
      if (ctx.targetKnown) shift = ((ctx.target?.value ?? 0) - USUAL_TARGET_VALUE) * TARGET_WEIGHT;
      parts.push(tr(`eventOptions.${name}`, { card: targetName(ctx) }));
    } else if (name === "curse") {
      const price = curseEstimate(params.curse);
      const title = titleFromGameId(`CARD.${params.curse}`);
      parts.push(price > 0 ? tr("eventOptions.curse", { name: title, price: abs(price) }) : tr("eventOptions.curseLeaves", { name: title }));
    } else if (name === "upgrade") {
      parts.push(ctx.upgradeName ? tr("eventOptions.upgrade", { card: ctx.upgradeName }) : tr("eventOptions.upgradeAny"));
    } else if (name === "hp") {
      const n = option.hpLoss || params.n;
      if (n) parts.push(tr("eventOptions.hp", { n }));
    } else if (name === "heal" && !params.n) {
      parts.push(tr("eventOptions.healSome"));
    } else if (name !== "maxHpLoss" || params.n) {
      if (name === "card" && !params.name) parts.push(tr("eventOptions.cardChoice"));
      else parts.push(tr(`eventOptions.${name}`, params));
    }
  }
  return { what: parts.length ? parts.join(", ") : null, more: [], shift };
}

function neowEssence(key, ctx) {
  const params = {};
  const more = [];
  let shift = 0;
  if (key === "NEW_LEAF" || key === "PRECISE_SCISSORS" || key === "PRECARIOUS_SHEARS") {
    params.card = targetName(ctx);
    if (ctx.targetKnown) shift = ((ctx.target?.value ?? 0) - USUAL_TARGET_VALUE) * TARGET_WEIGHT;
    if (key === "NEW_LEAF" && params.card === "Strike") more.push(tr("eventOptions.transformMore"));
  } else if (key === "POMANDER") {
    if (!ctx.upgradeName) return { what: tr("eventOptions.upgradeAny"), more, shift };
    params.card = ctx.upgradeName;
  } else if (key === "HEFTY_TABLET") {
    params.price = abs(curseEstimate("INJURY"));
  } else if (key === "SCROLL_BOXES") {
    const outlook = packOutlook(ctx.state);
    if (!outlook) return { what: null, more, shift };
    params.good = abs(outlook.good);
    more.push(tr("eventOptions.neowScrollBoxesMore", { cards: outlook.best.join(", ") }));
  } else if (key === "NEOWS_BONES") {
    const b = bonesBreakdown(ctx.state);
    Object.assign(params, { two: abs(b.two), curse: abs(b.curse) });
    const { removedShare, removedFloor } = load().data.curses;
    more.push(tr("eventOptions.neowNeowsBonesMore", {
      one: abs(b.one),
      price: removalPrice(ctx.state.ascension, 0),
      share: Math.round(removedShare * 100),
      floor: removedFloor
    }));
  }
  try {
    return { what: tr(`eventOptions.neow${cap(key)}`, params), more, shift };
  } catch {
    return { what: null, more, shift: 0 }; // новая реликвия Нью без описания
  }
}

function reasonText(what, pp) {
  if (Math.abs(pp) < FLAT_PP) return what ? tr("eventOptions.reasonFlat", { what }) : tr("eventOptions.reasonFlatPlain");
  return what ? tr("eventOptions.reason", { what, pp: signed(pp) }) : tr("eventOptions.reasonPlain", { pp: signed(pp) });
}

// rankEventOptions(offer, state, { cost, label, hpLoss }) — оценить варианты экрана.
// → { ranked, best, lead, known, page } либо null, если события нет в данных.
function rankEventOptions(offer, state, { cost = null, label, hpLoss }) {
  const options = (offer.options || []).filter((o) => !o.proceed);
  const found = findPage(offer.id, options.filter((o) => !o.locked));
  if (!found) return null;
  const [event, pageName] = found.id.split("|");
  const picks = guidePicks(found.id);
  const ctx = context(state);
  const open = options.filter((o) => !o.locked);
  const entries = options.map((option) => {
    const key = optionKey(option);
    const relic = Boolean(option.relic?.id);
    const entry = { kind: "event_option", index: option.index, name: relic ? option.relic.name : label(option), tier: "?", score: null, reasons: [] };
    if (option.locked) return { ...entry, locked: true, reasons: [tr("eventOptions.locked")] };
    if (option.wouldKill === true) return { ...entry, tier: "D", kills: true, reasons: [tr("eventOptions.kills")] };
    const row = found.page.options[key];
    const about = essence(event, pageName, key, { ...option, hpLoss: hpLoss(option) }, ctx);
    if (!row || !Number.isFinite(row.pp)) {
      const guide = row && picks.length ? picks.some((p) => p.option === key) : null;
      entry.guide = guide;
      entry.noData = open.length < 2 ? "single" : row?.none || "few";
      entry.reasons = [row?.none === "positional" ? tr("eventOptions.positional") : open.length < 2 ? tr("eventOptions.onlyOption")
        : guide === true ? tr("eventOptions.guideOnly")
          : guide === false ? tr("eventOptions.guideAgainst") : tr("eventOptions.noData")];
      return entry;
    }
    let pp = effectFor(row, state) + about.shift;
    const loss = hpLoss(option);
    const over = cost ? Math.min(loss, loss - cost.spare, state.maxHp * USUAL_HP_SHARE - (state.hp - loss)) : 0;
    const signal = relic ? relicSignal(option.relic, state) : null;
    if (signal) pp += signal.delta;
    entry.reasons = [reasonText(about.what, pp), ...about.more];
    if (signal) entry.reasons.push(signal.reason);
    if (loss > 0 && over > 0) {
      pp -= Math.min(HP_OVER_MAX, over * HP_OVER_PP);
      entry.hpDear = true;
      entry.reasons = [tr("eventOptions.hpDear", { loss, reason: cost.reason }), ...entry.reasons];
    }
    entry.score = round1(Math.min(SCORE_MAX, Math.max(SCORE_MIN, SCORE_CENTER + pp)));
    entry.tier = tierFromScore(entry.score);
    entry.pp = round1(pp);
    entry.ci = row.ci;
    entry.runs = row.n;
    entry.key = key;
    return entry;
  });

  const rank = (e) => (e.locked ? -3 : e.kills ? -2 : e.score === null ? (e.guide === true ? 0 : -1) : e.score);
  const ranked = entries.sort((a, b) => rank(b) - rank(a));
  const best = ranked[0] && rank(ranked[0]) >= 0 ? ranked[0] : null;
  if (!best) return { ranked, best: null, lead: tr("eventOptions.noneAtAll"), known: 0, page: found.id };
  const lead = [];
  if (best.score !== null) {
    lead.push(tr("eventOptions.lead", { name: best.name, pp: signed(best.pp), n: best.runs }));
    const next = ranked[1];
    if (next?.score != null && best.pp - next.pp < Math.min(best.ci, next.ci)) {
      lead.push(tr("eventOptions.close", { name: next.name, gap: abs(best.pp - next.pp) }));
    }
    if (picks.length) {
      const other = picks.find((p) => p.option !== best.key && p.kind === "guide");
      lead.push(other ? tr("eventOptions.guideDiffers", { source: other.source }) : tr("eventOptions.guideAgrees"));
    }
  }
  return { ranked, best, lead: lead.join(" "), known: ranked.filter((e) => e.score !== null).length, page: found.id };
}

module.exports = { OUTCOMES, TRIAL_OUTCOMES, bonesBreakdown, effectFor, packOutlook, rankEventOptions };
