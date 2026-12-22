// Что карта делает в бою — для симуляции хода (mod-combat.js).
//
// data/generated-card-effects.json собирает scripts/extract-card-effects.py из декомпиляции sts2.dll:
// для каждой карты, доступной игроку (все персонажи, бесцветные, проклятия, статусы, токены, события),
// список команд/хуков класса и категория:
//   game    — только числа, которые мод уже отдаёт (урон, блок, Vulnerable/Weak/Strength);
//   modeled — симуляция моделирует (энергия, добор, самоурон, конец хода в руке, случайное сжигание);
//   approx  — учтено приближённо (другие силы, созданные карты, выбор/сброс, улучшения, сферы…);
//   unknown — команда, которую таблица не знает.
// Ниже — то, что симуляция берёт из конкретных карт (проверено по декомпиляции v0.111.1).

const fs = require("node:fs");
const path = require("node:path");
const { tr } = require("./i18n");

const DATA_PATH = path.resolve(__dirname, "..", "..", "data", "generated-card-effects.json");

// Эффект в конце хода, если карта осталась в руке (OnTurnEndInHand / BeforeSideTurnEnd).
//   blockable — урон по тебе из var Damage (ValueProp без Unblockable: сначала съедает блок);
//   unblockable — потеря HP из var HpLoss (Unblockable); handCount — по 1 за каждую карту в руке;
//   debuff — дебафф на тебя на следующий ход (оценка, не HP); gold — только золото.
const END_TURN = {
  "CARD.TOXIC": { kind: "blockable", var: "Damage", fallback: 5 },
  "CARD.BURN": { kind: "blockable", var: "Damage", fallback: 2 },
  "CARD.DECAY": { kind: "blockable", var: "Damage", fallback: 2 },
  "CARD.INFECTION": { kind: "blockable", var: "Damage", fallback: 3 },
  "CARD.WITHER": { kind: "blockable", var: "Damage", fallback: 3 },
  "CARD.BAD_LUCK": { kind: "unblockable", var: "HpLoss", fallback: 13 },
  "CARD.BECKON": { kind: "unblockable", var: "HpLoss", fallback: 6 },
  "CARD.REGRET": { kind: "handCount" },
  "CARD.DOUBT": { kind: "debuff", get note() { return tr("combat.weakOnYou"); } },
  "CARD.SHAME": { kind: "debuff", get note() { return tr("combat.frailOnYou"); } },
  "CARD.DEBT": { kind: "gold" }
};

// После урона сжигает случайную карту руки (Thrash — только Атаку; Cinder — любую).
const RANDOM_EXHAUST = {
  "CARD.THRASH": { attacksOnly: true },
  "CARD.CINDER": { attacksOnly: false }
};

// Ограничение на число карт за ход, пока карта в руке (Normality: CalculatedCards = 3 − сыграно).
const PLAY_CAP = {
  "CARD.NORMALITY": { var: "CalculatedCards", fallback: 3 }
};

// Colossus: блок + ColossusPower — атаки врагов с Vulnerable по тебе ×0,5.
const VULN_ATTACKERS_HALVED = new Set(["CARD.COLOSSUS"]);

// approx-команды, которые меняют исход именно этого хода (выбор/сброс/автоигра/случайная цель/
// стоимость/хуки в руке/созданные карты). Силы на будущее (PowerOther) — приближение без пометки.
const TURN_RISK = new Set([
  "CardSelectCmd.FromHand", "CardSelectCmd.FromCombatPile", "CardSelectCmd.FromHandForDiscard",
  "CardSelectCmd.FromChooseACardScreen", "CardCmd.Discard", "CardCmd.DiscardAndDraw", "CardCmd.AutoPlay",
  "CardPileCmd.AutoPlayFromDrawPile", "RandomTarget", "CostChange", "CardPileCmd.AddGeneratedCardToCombat",
  "CardPileCmd.AddGeneratedCardsToCombat", "CardPileCmd.Add", "CreatureCmd.Kill", "CreatureCmd.Stun",
  "PlayerCmd.LoseEnergy", "PlayerCmd.EndTurn", "Hook:HasEnergyCostX", "Hook:IsPlayable", "Hook:AfterCardDrawn", "Hook:AfterCardPlayed",
  "Hook:AfterCardPlayedLate", "Hook:BeforeCardPlayed", "Hook:AfterAttack", "OnDrawEffect", "AfterCardPlayedHook"
]);

let cache = null;

function loadEffects() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(DATA_PATH, "utf8")).cards || {};
  } catch {
    cache = {};
  }
  return cache;
}

// Категория карты считается здесь, по токенам из кода игры (extract-card-effects.py только перечисляет
// команды): «точно» — лишь то, что симуляция mod-combat.js действительно делает. Новая модель механики =
// токен/карта сюда + реализация + тест; пересчёт покрытия — npm run combat:coverage.
//   game    — только урон/блок, числа которых отдаёт мод;
//   modeled — плюс эффекты, которые симуляция считает сама;
//   approx  — что-то из эффектов учтено приближённо.
const GAME_TOKENS = new Set(["DamageCmd.Attack", "CreatureCmd.GainBlock"]);
const SIM_TOKENS = new Set([
  "PlayerCmd.GainEnergy", "CardPileCmd.Draw", "CardPileCmd.DrawWithoutBlockingOnOtherPlayers",
  "CreatureCmd.Damage", // самоурон (Offering, Bloodletting); карты, где это урон по врагам, — в CARD_CATEGORY
  "HasTurnEndInHandEffect", "Hook:OnTurnEndInHand", "Hook:BeforeSideTurnEnd", "Hook:ShouldPlay",
  "RandomExhaustAttack", "Power:Colossus", "Power:FlameBarrier", "Power:Strength", "Power:Vulnerable", "Power:Weak",
  // Звёзды Regent (ресурс хода, не сгорают) и Forge (урон Sovereign Blade); ресурсы на следующий ход.
  "PlayerCmd.GainStars", "ForgeCmd.Forge",
  "Power:EnergyNextTurn", "Power:StarNextTurn", "Power:DrawCardsNextTurn", "Power:BlockNextTurn",
  // Necrobinder: Osty (призыв = +макс. HP или оживление; принимает непогашенный блоком урон атак), Doom
  // (враг с Doom ≥ HP умирает в конце своего хода), призыв на следующий ход.
  "OstyCmd.Summon", "Power:Doom", "Power:SummonNextTurn",
  // Silent: яд (тикает в начале хода врага, до атаки), Ловкость (+блок карт), Piercing Wail (−Сила врагов
  // на ход); сброс из руки (выбор — карта вне плана: Sly сыграется даром, статус не ударит в конце хода).
  "Power:Poison", "Power:Dexterity", "Power:PiercingWail", "CardCmd.Discard", "CardSelectCmd.FromHandForDiscard",
  // Силы игрока с моделью триггеров (advice/power-model.js).
  ...Object.keys(require("./advice/power-model").APPLY).map((k) => `Power:${k.toLowerCase().replace(/(^|_)([a-z])/g, (_, __, ch) => ch.toUpperCase())}`),
  "Power:Vulnerable", "Power:BlockNextTurn",
  // Лечение (Not Yet) — до атак врагов, не выше макс. HP.
  "CreatureCmd.Heal"
]);
// Сколько Shiv создаёт карта (var), код игры: Shiv.CreateInHand. Fan of Knives (Shiv по всем), Storm of
// Steel (по размеру руки), Hidden Daggers (сброс + улучшение), Blade of Ink/Symphony — приближённо.
const SHIV_CARDS = {
  "CARD.BLADE_DANCE": "Cards", "CARD.CLOAK_AND_DAGGER": "Cards", "CARD.UP_MY_SLEEVE": "Cards", "CARD.LEADING_STRIKE": "Shivs",
  "CARD.HIDDEN_DAGGERS": "Shivs", "CARD.FAN_OF_KNIVES": "Shivs", "CARD.BLADE_OF_INK": "Cards", "CARD.BLADE_SYMPHONY": "Cards"
};
// Поштучно, где токенов мало для вывода (проверено по декомпиляции).
const CARD_CATEGORY = {
  // Сжигание: Second Wind — все не-атаки руки (simulate знает какие); Thrash/Cinder — случайная карта руки.
  "CARD.SECOND_WIND": "modeled", "CARD.THRASH": "modeled", "CARD.CINDER": "modeled",
  // CreatureCmd.Damage здесь не самоурон: повтор при убийстве, урон по соседям, блок союзнику, сжечь руку.
  "CARD.OMNISLICE": "approx",
  // Звёзды только при убийстве; блок на следующий ход — по текущему блоку/расчёту; добор другим игрокам.
  "CARD.PROLONG": "approx",
  // Shiv в руке — обычная атака 0 энергии (создание — статический помощник того же класса).
  "CARD.SHIV": "game",
  // Silent, по коду игры: Expose (снять блок и Artifact, Уязвимость), Hidden Daggers (сброс 2 + 2 Shiv),
  // Blade of Ink (2 Shiv со Слабостью — чары Inky).
  "CARD.EXPOSE": "modeled", "CARD.HIDDEN_DAGGERS": "modeled", "CARD.BLADE_OF_INK": "modeled",
  "CARD.DODGE_AND_ROLL": "modeled",
  // Silent, по коду игры: Calculated Gamble (сбросить руку, добрать столько же — добор в среднем), Storm of
  // Steel (сбросить руку → столько же Shiv), Shadow Step (сбросить руку, двойной урон на след. ход), Hand Trick
  // (Sly на Навык руки до конца хода), Pinpoint (−1 цена за каждый Навык хода), Malaise (X: −Сила и Слабость),
  // Skewer (X ударов), Grand Finale (играется только при пустой колоде добора — первой в плане), Knife Trap
  // (сыграть все Shiv из сожжённых: CalculatedShivs мода + сожжённые в плане), Nightmare (выбор карты — копии
  // на следующий ход), Blade Symphony (2 Shiv), Sneaky (соло — без эффекта).
  "CARD.CALCULATED_GAMBLE": "avg", "CARD.STORM_OF_STEEL": "modeled", "CARD.SHADOW_STEP": "modeled",
  "CARD.HAND_TRICK": "modeled", "CARD.PINPOINT": "modeled", "CARD.MALAISE": "modeled", "CARD.SKEWER": "modeled",
  "CARD.GRAND_FINALE": "modeled", "CARD.KNIFE_TRAP": "modeled", "CARD.NIGHTMARE": "modeled",
  // Ironclad, по коду игры: Armaments (улучшение — числа из мода 0.3.10, выбор — карта плана с наибольшей
  // прибавкой), Howl from Beyond (в конце хода играется из сожжённых), Feed (+макс. HP при убийстве), Demonic
  // Shield (блок = текущий блок), Primal Force (Атаки руки → Giant Rock, в руку), Midnight (−1 цена за сожжённую),
  // Outrage (копия в сброс — будущее); в среднем: Havoc/Cascade (верх колоды скрыт — ожидание по составу),
  // Infernal Blade (случайная Атака пула), Stoke (случайные карты в руку).
  "CARD.ARMAMENTS": "modeled", "CARD.HOWL_FROM_BEYOND": "modeled", "CARD.FEED": "modeled", "CARD.DEMONIC_SHIELD": "modeled",
  "CARD.PRIMAL_FORCE": "modeled", "CARD.MIDNIGHT": "modeled", "CARD.OUTRAGE": "modeled",
  "CARD.HAVOC": "avg", "CARD.CASCADE": "avg", "CARD.INFERNAL_BLADE": "avg", "CARD.STOKE": "avg",
  // Regent, по коду игры: Void Form (конец хода — последней), Decisions Decisions (Unplayable — из руки не
  // играется), Bombardment (автоигра из сожжённых — в начале хода, до снимка), Make It So (возврат на 3-м
  // Навыке), Knockout Blow (звёзды за убийство), Plot (добор на след. ход; соло — себе), Heirloom Hammer и Tutor
  // (карта в руку — пересчёт после), I Am Invincible (с верха колоды в конце хода — порядок скрыт: в среднем).
  "CARD.VOID_FORM": "modeled", "CARD.DECISIONS_DECISIONS": "modeled", "CARD.BOMBARDMENT": "modeled",
  "CARD.MAKE_IT_SO": "modeled", "CARD.KNOCKOUT_BLOW": "modeled", "CARD.PLOT": "modeled", "CARD.HEIRLOOM_HAMMER": "modeled",
  "CARD.TUTOR": "modeled", "CARD.I_AM_INVINCIBLE": "avg",
  // Necrobinder, по коду игры: атаки Osty (урон Osty — мод 0.3.11; без Osty — без эффекта; Flatten — 0 после
  // атаки Osty; High Five без Osty не играется; Bone Shards и Sacrifice убивают Osty), Soul в колоду (Grave
  // Warden, Capture Spirit — мимо блока, Reave, Dirge — X, Glimpse Beyond, Severance — и в руку), карты из
  // сброса (Graveblast, Dredge — пересчёт после), No Escape (Doom по Doom цели), Misery (дебаффы цели — всем),
  // Transfigure (следующая карта — дважды, +1 к цене), Melancholy (−1 за смерть), Right Hand Hand (снова из
  // сброса), Banshee's Cry (−2 за Ethereal), Eradicate (X ударов); Snap/Sculpting Strike (ключевое слово
  // карте руки), Drain Power, Cleanse, Seance, Undeath — эффект на будущие ходы; Eidolon — Unplayable.
  "CARD.GRAVE_WARDEN": "modeled", "CARD.GRAVEBLAST": "modeled", "CARD.SNAP": "modeled", "CARD.FLATTEN": "modeled",
  "CARD.DIRGE": "modeled", "CARD.CAPTURE_SPIRIT": "modeled", "CARD.NO_ESCAPE": "modeled", "CARD.DRAIN_POWER": "modeled",
  "CARD.CLEANSE": "modeled", "CARD.HIGH_FIVE": "modeled", "CARD.DREDGE": "modeled", "CARD.SCULPTING_STRIKE": "modeled",
  "CARD.BONE_SHARDS": "modeled", "CARD.REAVE": "modeled", "CARD.SEVERANCE": "modeled", "CARD.TRANSFIGURE": "modeled",
  "CARD.MELANCHOLY": "modeled", "CARD.RIGHT_HAND_HAND": "modeled", "CARD.SEANCE": "modeled", "CARD.MISERY": "modeled",
  "CARD.ERADICATE": "modeled", "CARD.UNDEATH": "modeled", "CARD.BANSHEES_CRY": "modeled", "CARD.GLIMPSE_BEYOND": "modeled",
  "CARD.SACRIFICE": "modeled", "CARD.EIDOLON": "modeled",
  // Defect, по коду игры: Focus сейчас меняет значения всех сфер (Defragment, Biased Cognition, временный —
  // Hotfix, Focused Strike, Synchronize, Hyperbeam −3); статус в сброс (Turbo, Boost Away, Overclock, Gunk Up,
  // Fight Through — Smokestack, Trash to Treasure, Rocket Punch −1); Chill (Frost на каждого врага), Darkness
  // (Dark + пассив тёмных), Tesla Coil (пассив Lightning по цели), Shatter (вызвать все сферы дважды), Voltaic
  // (Lightning за каждую за бой), Compact (статусы руки → Fuel), Hologram/All For One/White Noise (карты в руку —
  // пересчёт), Scavenge (сжечь карту — выбор), Bulk Up (−ячейка), Spinner+ (Glass), Dismantle (2 удара по
  // Уязвимой цели); случайные сферы (Chaos), Flak Cannon (случайные цели), Reboot (добор) — в среднем.
  "CARD.HOLOGRAM": "modeled", "CARD.TURBO": "modeled", "CARD.BOOST_AWAY": "modeled", "CARD.OVERCLOCK": "modeled",
  "CARD.WHITE_NOISE": "modeled", "CARD.COMPACT": "modeled", "CARD.CHILL": "modeled", "CARD.GUNK_UP": "modeled",
  "CARD.BULK_UP": "modeled", "CARD.UPROAR": "modeled", "CARD.FIGHT_THROUGH": "modeled", "CARD.ROCKET_PUNCH": "modeled",
  "CARD.MOMENTUM_STRIKE": "modeled", "CARD.DEFRAGMENT": "modeled", "CARD.DARKNESS": "modeled", "CARD.SCAVENGE": "modeled",
  "CARD.TESLA_COIL": "modeled", "CARD.ALL_FOR_ONE": "modeled", "CARD.SPINNER": "modeled", "CARD.SHATTER": "modeled",
  "CARD.VOLTAIC": "modeled", "CARD.ADAPTIVE_STRIKE": "modeled", "CARD.BIASED_COGNITION": "modeled", "CARD.IMITATION_LEARNING": "modeled",
  "CARD.SYNCHRONIZE": "modeled", "CARD.HYPERBEAM": "modeled", "CARD.DISMANTLE": "modeled",
  "CARD.CHAOS": "avg", "CARD.FLAK_CANNON": "avg", "CARD.REBOOT": "avg",
  // Бесцветные, по коду игры: карты в руку (Anointed, Discovery, Jackpot, Jack of All Trades, Splash, Secret
  // Technique/Weapon, Seeker Strike, Calamity, Alchemize — зелье) — совет пересчитывается с ними; Omnislice
  // (урон цели — остальным), Dark Shackles, Coordinate, Fasten, Panic Button (No Block), Prolong, The Gambit,
  // Purity (сжечь до 3 — выбор); Unplayable с автоигрой (Beat Down, Catastrophe) в план не входят;
  // кооперативные силы соло без эффекта; Volley (случайные цели) — в среднем.
  "CARD.ALCHEMIZE": "modeled", "CARD.ANOINTED": "modeled", "CARD.AUTOMATION": "modeled", "CARD.BEACON_OF_HOPE": "modeled",
  "CARD.BEAT_DOWN": "modeled", "CARD.BOLAS": "modeled", "CARD.CALAMITY": "modeled", "CARD.CATASTROPHE": "modeled",
  "CARD.COORDINATE": "modeled", "CARD.DARK_SHACKLES": "modeled", "CARD.DISCOVERY": "modeled", "CARD.ENTROPY": "modeled",
  "CARD.FASTEN": "modeled", "CARD.HAND_OF_GREED": "modeled", "CARD.INTERCEPT": "modeled", "CARD.JACKPOT": "modeled",
  "CARD.JACK_OF_ALL_TRADES": "modeled", "CARD.KNOCKDOWN": "modeled", "CARD.MAYHEM": "modeled", "CARD.NOSTALGIA": "modeled",
  "CARD.OMNISLICE": "modeled", "CARD.PANIC_BUTTON": "modeled", "CARD.PREP_TIME": "modeled", "CARD.PROLONG": "modeled",
  "CARD.PURITY": "modeled", "CARD.ROLLING_BOULDER": "modeled", "CARD.SECRET_TECHNIQUE": "modeled", "CARD.SECRET_WEAPON": "modeled",
  "CARD.SEEKER_STRIKE": "modeled", "CARD.SPLASH": "modeled", "CARD.STRATAGEM": "modeled", "CARD.TAG_TEAM": "modeled",
  "CARD.THE_BALL": "modeled", "CARD.THE_BOMB": "modeled", "CARD.THE_GAMBIT": "modeled", "CARD.THINKING_AHEAD": "modeled",
  "CARD.THRUMMING_HATCHET": "modeled", "CARD.VOLLEY": "avg",
  // Статусы, проклятия, токены, квесты, по коду игры: Unplayable без эффекта в ходу (Void — потеря энергии при
  // доборе, Debt — золото, Guilty, Dowsing, Spoils Map), Shame — Frail на следующий ход, Frantic Escape (Sandpit
  // +1), Disintegration — урон тебе в конце хода (сила), Mind Rot/Waste Away — будущие ходы; Sovereign Blade.
  "CARD.FRANTIC_ESCAPE": "modeled", "CARD.VOID": "modeled", "CARD.DEBT": "modeled", "CARD.GUILTY": "modeled",
  "CARD.SHAME": "modeled", "CARD.DISINTEGRATION": "modeled", "CARD.MIND_ROT": "modeled", "CARD.WASTE_AWAY": "modeled",
  "CARD.SOVEREIGN_BLADE": "modeled", "CARD.DOWSING": "modeled", "CARD.SPOILS_MAP": "modeled",
  // События, по коду игры: Mad Science (тип и бонус Tinker Time — мод ≥ 0.3.12), Enlightenment (цена руки → 1),
  // Whistle (оглушение), Clash (только при руке из атак), Apotheosis (улучшить руку — превью мода), Toric
  // Toughness, Feeding Frenzy (Сила хода), Neow's Fury (2 из сброса), карты в руку — пересчёт.
  "CARD.ABUNDANCE": "modeled", "CARD.APOTHEOSIS": "modeled", "CARD.BRIGHTEST_FLAME": "modeled", "CARD.CLASH": "modeled",
  "CARD.DISTRACTION": "modeled", "CARD.DUAL_WIELD": "modeled", "CARD.ENLIGHTENMENT": "modeled", "CARD.FEEDING_FRENZY": "modeled",
  "CARD.HELLO_WORLD": "modeled", "CARD.MAD_SCIENCE": "modeled", "CARD.METAMORPHOSIS": "modeled", "CARD.NEOWS_FURY": "modeled",
  "CARD.REBOUND": "modeled", "CARD.TORIC_TOUGHNESS": "modeled", "CARD.WHISTLE": "modeled", "CARD.WISH": "modeled",
  // Soul (токен): добрать 2, сжечь; AddGeneratedCardsToCombat — статический Soul.Create того же класса.
  "CARD.SOUL": "modeled",
  // Echoing Slash: удар по всем повторяется за каждое убийство (цикл в OnPlay). Expertise: добор (Retain —
  // только на будущее). Flanking в соло: множитель не для того, кто наложил (FlankingPower) — эффекта нет.
  // The Hunt: добивание — доп. награда (finisher в плане).
  "CARD.ECHOING_SLASH": "modeled", "CARD.EXPERTISE": "modeled", "CARD.FLANKING": "modeled", "CARD.THE_HUNT": "modeled",
  // Ironclad, по коду игры: сжечь карту на выбор (True Grit+, Burning Pact, Brand — simulate называет, какую;
  // True Grit без улучшения — случайная, как Thrash), Fiend Fire (вся рука, удар за карту), Headbutt (карта
  // наверх колоды — будущее), Anger (копия в сброс), Whirlwind (X = вся энергия), Stomp (−1 за Атаку хода),
  // Drum of Battle (энергия при сжигании — Second Wind и выбор).
  "CARD.TRUE_GRIT": "modeled", "CARD.BURNING_PACT": "modeled", "CARD.BRAND": "modeled", "CARD.FIEND_FIRE": "modeled",
  "CARD.HEADBUTT": "modeled", "CARD.ANGER": "modeled", "CARD.WHIRLWIND": "modeled", "CARD.STOMP": "modeled",
  "CARD.DRUM_OF_BATTLE": "modeled",
  // Случайная цель/карта — считаем худший случай или ожидание: «точно в среднем».
  "CARD.STAMPEDE": "avg", "CARD.JUGGERNAUT": "avg",
  // Regent, по коду игры: карта наверх колоды (Cosmic Indifference — из сброса на выбор, Shining Strike — сама
  // себя), Begone (карта руки → Minion Strike, сразу в ход), Charge (2 карты колоды → Minion Dive Bomb, будущее),
  // Collision Course (Debris в руку), Photon Cut/Glimmer (после добора карта руки наверх, выбор).
  "CARD.COSMIC_INDIFFERENCE": "modeled", "CARD.SHINING_STRIKE": "modeled", "CARD.BEGONE": "modeled",
  "CARD.CHARGE": "modeled", "CARD.COLLISION_COURSE": "modeled", "CARD.PHOTON_CUT": "modeled", "CARD.GLIMMER": "modeled",
  // Particle Wall (снова в руку), Heavenly Drill (X, ×2 от 4), Crash Landing (Debris до лимита руки), Guards
  // (свободные карты → Minion Sacrifice), Summon Forth (Blade в руку + Forge), Kingly Kick/Punch (эффект при
  // доборе — на будущее; в руке числа из мода).
  "CARD.PARTICLE_WALL": "modeled", "CARD.HEAVENLY_DRILL": "modeled", "CARD.CRASH_LANDING": "modeled", "CARD.GUARDS": "modeled",
  "CARD.SUMMON_FORTH": "modeled", "CARD.KINGLY_KICK": "modeled", "CARD.KINGLY_PUNCH": "modeled",
  // Случайная бесцветная карта в руку — ценность в среднем.
  "CARD.MANIFEST_AUTHORITY": "avg", "CARD.LARGESSE": "avg", "CARD.QUASAR": "avg", "CARD.BUNDLE_OF_JOY": "avg"
};

// Сферы Defect (код игры: OrbCmd.Channel<T> / EvokeNext в OnPlay). channel — сферы по порядку, repeat —
// сколько раз (число, имя var или "X" — по энергии); evoke — сколько раз вызвать переднюю сферу (она
// уходит после последнего); slots — +ячейки. Случайные (Chaos), с пассивом по требованию (Darkness, Tesla
// Coil), вызов всех (Shatter) и счётные (Voltaic) — приближённо.
const ORB_CARDS = {
  "CARD.ZAP": { channel: ["LIGHTNING"] },
  "CARD.BALL_LIGHTNING": { channel: ["LIGHTNING"] },
  "CARD.COLD_SNAP": { channel: ["FROST"] },
  "CARD.COOLHEADED": { channel: ["FROST"] },
  "CARD.GLACIER": { channel: ["FROST", "FROST"] },
  "CARD.FUSION": { channel: ["PLASMA"] },
  "CARD.RAINBOW": { channel: ["LIGHTNING", "FROST", "DARK"] },
  "CARD.NULL": { channel: ["DARK"] },
  "CARD.SHADOW_SHIELD": { channel: ["DARK"] },
  "CARD.GLASSWORK": { channel: ["GLASS"] },
  "CARD.ICE_LANCE": { channel: ["FROST"], repeat: "Repeat" },
  "CARD.HIBERNATE": { channel: ["FROST"], repeat: "Repeat" },
  "CARD.METEOR_STRIKE": { channel: ["PLASMA"], repeat: 3 },
  "CARD.REFRACT": { channel: ["GLASS"], repeat: "Repeat" },
  "CARD.TEMPEST": { channel: ["LIGHTNING"], repeat: "X" },
  "CARD.DUALCAST": { evoke: 2 },
  "CARD.MULTI_CAST": { evoke: "X" },
  "CARD.QUADCAST": { evoke: "Repeat" },
  "CARD.CAPACITOR": { slots: "Repeat" },
  "CARD.IGNITION": { channel: ["PLASMA"] },
  "CARD.CONSUMING_SHADOW": { channel: ["DARK"], repeat: "Repeat" },
  "CARD.MODDED": { slots: "Repeat" }
};
// Токены, которые покрывает модель сфер у карт из ORB_CARDS; X-стоимость — для карт, где X моделируется.
const ORB_TOKENS = new Set(["OrbCmd.Channel", "OrbCmd.EvokeNext", "OrbCmd.AddSlots", "Hook:HasEnergyCostX"]);

function categoryOf(id, tokens) {
  if (CARD_CATEGORY[id]) return CARD_CATEGORY[id];
  if (ORB_CARDS[id]) tokens = tokens.filter((t) => !ORB_TOKENS.has(t));
  if (SHIV_CARDS[id]) tokens = tokens.filter((t) => t !== "CreateShiv");
  if (tokens.every((t) => GAME_TOKENS.has(t))) return "game";
  if (tokens.every((t) => GAME_TOKENS.has(t) || SIM_TOKENS.has(t))) return "modeled";
  // Случайные цели: симуляция считает ожидание (удары/яд поровну по живым) — «точно в среднем», не «точно».
  if (tokens.includes("RandomTarget") && tokens.every((t) => t === "RandomTarget" || GAME_TOKENS.has(t) || SIM_TOKENS.has(t))) return "avg";
  return "approx";
}

// {category, tokens, turnRisk} для id карты (CARD.X); неизвестная карта → category "unknown".
function cardEffect(id) {
  const key = String(id || "");
  const entry = loadEffects()[key];
  if (!entry) return { category: "unknown", tokens: [], turnRisk: true, known: false };
  const tokens = entry.tokens || [];
  const category = categoryOf(key, tokens);
  const turnRisk = category === "approx" && tokens.some((t) => TURN_RISK.has(t));
  return { category, tokens, turnRisk, known: true };
}

function cardEffectCoverage() {
  const cards = loadEffects();
  const summary = {};
  for (const [id, c] of Object.entries(cards)) {
    for (const pool of c.pools || []) {
      summary[pool] = summary[pool] || { game: 0, modeled: 0, approx: 0, unknown: 0, turnRisk: 0 };
      summary[pool][cardEffect(id).category] += 1;
      if (cardEffect(id).turnRisk) summary[pool].turnRisk += 1;
    }
  }
  return summary;
}

module.exports = { END_TURN, RANDOM_EXHAUST, PLAY_CAP, VULN_ATTACKERS_HALVED, ORB_CARDS, SHIV_CARDS, GAME_TOKENS, SIM_TOKENS, cardEffect, cardEffectCoverage, loadEffects };
