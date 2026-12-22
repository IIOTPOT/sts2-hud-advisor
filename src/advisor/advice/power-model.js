// Силы игрока и их триггеры — по коду игры (sts2.dll, Models/Powers). Одна модель на силу: сила, уже лежащая
// в бою, и сила, которую карта даёт в этом ходу, считаются одними и теми же правилами (mod-combat.simulate),
// а ценность силы на оставшиеся ходы — через профиль колоды (сколько карт/атак/навыков/Shiv за ход).

// Ключ силы: «POWER.NOXIOUS_FUMES_POWER» и токен экстрактора «Power:NoxiousFumes» → «NOXIOUS_FUMES».
function powerKey(idOrToken) {
  const raw = String(idOrToken || "");
  if (raw.startsWith("Power:")) return raw.slice(6).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
  return raw.replace(/^POWER\./, "").replace(/_POWER$/, "");
}

// Откуда карта берёт величину силы (PowerCmd.Apply<XPower>(…, var)): имена var по порядку, иначе константа из
// кода карты. scope: self — себе, target — цели карты, enemies — всем врагам.
const APPLY = {
  ACCURACY: { vars: ["AccuracyPower"], scope: "self" },
  NOXIOUS_FUMES: { vars: ["PoisonPerTurn"], scope: "self" },
  BLUR: { vars: ["Blur"], scope: "self" },
  INFINITE_BLADES: { vars: [], value: 1, scope: "self" },
  PHANTOM_BLADES: { vars: ["PhantomBladesPower"], scope: "self" },
  AFTERIMAGE: { vars: ["AfterimagePower"], scope: "self" },
  MONOLOGUE: { vars: ["Power"], value: 1, scope: "self" },
  PANACHE: { vars: ["PanacheDamage"], value: 10, scope: "self" },
  ACCELERANT: { vars: ["Accelerant"], scope: "self" },
  // Anticipate: временная Ловкость на ход (AnticipatePower : TemporaryDexterityPower), величина — var Dexterity.
  ANTICIPATE: { vars: ["DexterityPower", "Dexterity"], scope: "self" },
  WELL_LAID_PLANS: { vars: [], value: 1, scope: "self" },
  THORNS: { vars: ["ThornsPower"], scope: "self" },
  TOOLS_OF_THE_TRADE: { vars: [], value: 1, scope: "self" },
  FAN_OF_KNIVES: { vars: [], value: 1, scope: "self" },
  TRACKING: { vars: [], value: 50, scope: "self" },
  STRANGLE: { vars: ["StranglePower"], scope: "target" },
  BURST: { vars: ["Skills"], scope: "self" },
  SERPENT_FORM: { vars: ["SerpentFormPower"], scope: "self" },
  FREE_SKILL: { vars: [], value: 1, scope: "self" },
  ENVENOM: { vars: ["EnvenomPower"], scope: "self" },
  SPEEDSTER: { vars: ["SpeedsterPower"], scope: "self" },
  // Ironclad. after — сила ложится после эффектов карты (Setup Strike: после удара; Battle Trance: после добора).
  FEEL_NO_PAIN: { vars: ["Power"], scope: "self" },
  CRUELTY: { vars: ["CrueltyPower"], scope: "self" },
  PLATING: { vars: ["PlatingPower"], scope: "self" },
  VICIOUS: { vars: ["Cards"], scope: "self" },
  RUPTURE: { vars: ["StrengthPower"], scope: "self" },
  RAGE: { vars: ["Power"], scope: "self" },
  SETUP_STRIKE: { vars: ["StrengthPower"], scope: "self", after: true },
  INFERNO: { vars: ["InfernoPower"], scope: "self" },
  UNMOVABLE: { vars: [], value: 1, scope: "self" },
  FREE_ATTACK: { vars: [], value: 1, scope: "self", after: true },
  CRIMSON_MANTLE: { vars: ["CrimsonMantlePower"], scope: "self" },
  PYRE: { vars: ["Energy"], scope: "self" },
  BARRICADE: { vars: [], value: 1, scope: "self" },
  DEMON_FORM: { vars: ["StrengthPower"], scope: "self" },
  DARK_EMBRACE: { vars: [], value: 1, scope: "self" },
  MANGLE: { vars: ["StrengthLoss"], scope: "target" },
  AGGRESSION: { vars: [], value: 1, scope: "self" },
  ONE_TWO_PUNCH: { vars: ["Attacks"], scope: "self" },
  JUGGERNAUT: { vars: ["JuggernautPower"], scope: "self" },
  STAMPEDE: { vars: ["Power"], scope: "self" },
  NO_DRAW: { vars: [], value: 1, scope: "self", after: true },
  // Regent. Vigor — к первой Атаке (всем её ударам), потом сгорает; не использованная — к следующему ходу.
  VIGOR: { vars: ["VigorPower"], scope: "self" },
  REFLECT: { vars: [], value: 1, scope: "self" },
  CHILD_OF_THE_STARS: { vars: ["BlockForStars"], scope: "self" },
  RETAIN_HAND: { vars: [], value: 1, scope: "self" },
  SPECTRUM_SHIFT: { vars: ["Cards"], scope: "self" },
  CRUSH_UNDER: { vars: ["StrengthLoss"], scope: "enemies", after: true },
  DYING_STAR: { vars: ["StrengthLoss"], scope: "enemies", after: true },
  PILLAR_OF_CREATION: { vars: ["Block"], scope: "self" },
  FURNACE: { vars: ["Forge"], scope: "self" },
  BLACK_HOLE: { vars: ["BlackHolePower"], scope: "self" },
  PARRY: { vars: ["ParryPower"], scope: "self" },
  CONQUEROR: { vars: [], value: 1, scope: "target" },
  TYRANNY: { vars: [], value: 1, scope: "self" },
  ARSENAL: { vars: ["ArsenalPower"], scope: "self" },
  GENESIS: { vars: ["StarsPerTurn"], scope: "self" },
  MONARCHS_GAZE: { vars: ["StrengthLoss"], scope: "self" },
  ORBIT: { vars: ["Energy"], scope: "self" },
  PALE_BLUE_DOT: { vars: ["Cards"], scope: "self" },
  // Silent (по коду сил). Shadowmeld: блок ×2^N до конца хода; Concoct: атаки с непогашенным уроном — яд цели
  // (до конца хода врага); Corrosive Wave: каждая добранная в ход карта — яд всем; Fade: временная Ловкость;
  // Master Planner: сыгранные Навыки получают Sly (будущее); Sneaky: блок за Атаки союзников (соло — нет);
  // Intangible: урон и потеря HP по тебе — не больше 1 за раз; Wraith Form: −N Ловкости в начале хода;
  // Shadow Step: двойной урон атак на следующий ход; Nightmare: 3 копии карты в руку на следующий ход.
  SHADOWMELD: { vars: ["Power"], value: 1, scope: "self" },
  CONCOCT: { vars: ["ConcoctPower"], scope: "self" },
  CORROSIVE_WAVE: { vars: ["CorrosiveWave"], scope: "self" },
  FADE: { vars: ["DexterityPower", "Dexterity"], scope: "self" },
  MASTER_PLANNER: { vars: [], value: 1, scope: "self" },
  SNEAKY: { vars: ["SneakyPower"], scope: "self" },
  INTANGIBLE: { vars: ["IntangiblePower"], scope: "self" },
  WRAITH_FORM: { vars: ["WraithFormPower"], scope: "self" },
  SHADOW_STEP: { vars: [], value: 1, scope: "self", after: true },
  NIGHTMARE: { vars: [], value: 3, scope: "self" },
  // Ironclad: Juggling (3-я Атака хода → копия в руку), Hellraiser (добранный Strike играется сам), Tank (урон
  // атак по тебе ×1,5 — соло только минус), Corruption (Навыки за 0 и сжигаются).
  JUGGLING: { vars: [], value: 1, scope: "self" },
  HELLRAISER: { vars: [], value: 1, scope: "self" },
  TANK: { vars: [], value: 1, scope: "self" },
  CORRUPTION: { vars: ["Power"], value: 1, scope: "self" },
  // Regent: Void Form (первые N карт хода — даром; карта заканчивает ход), Sword Sage (+N повторов Sovereign
  // Blade), Seeking Edge (Blade бьёт всех), The Sealed Throne (звёзды перед каждой картой), Foregone Conclusion
  // (карты из колоды на выбор — следующий ход), Royalties (золото после боя), Hammer Time (Forge союзникам — соло нет).
  VOID_FORM: { vars: ["VoidFormPower"], scope: "self" },
  SWORD_SAGE: { vars: ["SwordSagePower"], scope: "self" },
  SEEKING_EDGE: { vars: [], value: 1, scope: "self" },
  THE_SEALED_THRONE: { vars: [], value: 1, scope: "self" },
  FOREGONE_CONCLUSION: { vars: ["Cards"], scope: "self" },
  ROYALTIES: { vars: ["Gold"], scope: "self" },
  HAMMER_TIME: { vars: [], value: 1, scope: "self" },
  // Necrobinder, по коду игры. На врага: Enfeebling Touch (−Сила до конца хода), Debilitate (Уязвимость ×2,
  // Слабость ×0,5), Sic 'Em (удар Osty по нему — призыв), Oblivion (каждая следующая карта хода — Doom), Hang
  // (урон Hang ×N). Себе: Friendship (+энергия с хода), Lethality (первая Атака хода ×1,5), Borrowed Time
  // (+1 к цене карт до конца хода), Sleight of Flesh (твой дебафф врагу — урон), Countdown (Doom случайному в
  // начале хода), Demesne (+энергия и добор), Danse Macabre (блок за карту ценой ≥ 2), Shroud (блок за Doom),
  // Neurosurge (Doom себе в начале хода), Haunt (Soul — урон случайному), Calcify (+урон атак Osty),
  // Pagestorm (добор за добранную Ethereal), Call of the Void (Ethereal-карта пула в руку), Veilpiercer
  // (следующая Ethereal — даром), Reaper Form (урон атаки → Doom), Spirit of Ash (блок за Ethereal), Sentry
  // Mode (Sweeping Gaze в руку), Necro Mastery (HP, потерянное Osty, — урон всем), Devour Life (Soul — призыв),
  // Soulbound (Soul в колоду за каждую созданную), Underworld (урон союзников — Doom; соло — нет), Cacophony
  // (каждые 33 добранные — 66 урона случайному), Forbidden Grimoire (после боя — удаление карты).
  ENFEEBLING_TOUCH: { vars: ["StrengthLoss"], scope: "target" },
  DEBILITATE: { vars: ["DebilitatePower"], scope: "target", after: true },
  SIC_EM: { vars: ["SicEmPower"], scope: "target", after: true },
  OBLIVION: { vars: ["DoomPower", "Doom"], scope: "target" },
  HANG: { vars: [], value: 2, scope: "target" },
  FRIENDSHIP: { vars: ["Energy"], scope: "self" },
  LETHALITY: { vars: ["LethalityPower"], scope: "self" },
  BORROWED_TIME: { vars: ["ExtraCost"], scope: "self" },
  SLEIGHT_OF_FLESH: { vars: ["SleightOfFleshPower"], scope: "self" },
  COUNTDOWN: { vars: ["CountdownPower"], scope: "self" },
  DEMESNE: { vars: ["Cards"], scope: "self" },
  DANSE_MACABRE: { vars: ["DanseMacabrePower"], scope: "self" },
  SHROUD: { vars: ["Block"], scope: "self" },
  NEUROSURGE: { vars: ["NeurosurgePower"], scope: "self" },
  HAUNT: { vars: ["HpLoss"], scope: "self" },
  CALCIFY: { vars: ["CalcifyPower"], scope: "self" },
  PAGESTORM: { vars: ["Cards"], scope: "self" },
  CALL_OF_THE_VOID: { vars: ["Cards"], scope: "self" },
  VEILPIERCER: { vars: [], value: 1, scope: "self", after: true },
  REAPER_FORM: { vars: [], value: 1, scope: "self" },
  SPIRIT_OF_ASH: { vars: ["BlockOnExhaust"], scope: "self" },
  SENTRY_MODE: { vars: ["SentryModePower"], scope: "self" },
  NECRO_MASTERY: { vars: [], value: 1, scope: "self" },
  DEVOUR_LIFE: { vars: ["DevourLifePower"], scope: "self" },
  SOULBOUND: { vars: [], value: 1, scope: "self" },
  UNDERWORLD: { vars: [], value: 1, scope: "self" },
  CACOPHONY: { vars: ["Damage"], scope: "self" },
  FORBIDDEN_GRIMOIRE: { vars: [], value: 1, scope: "self" },
  // Defect, по коду игры: временный Focus (Hotfix, Focused Strike, Synchronize — до конца хода; Hyperbeam —
  // −Focus), Subroutine (+энергия за сыгранную Силу), Storm (Lightning за Силу), Thunder (вызов Lightning —
  // урон), Echo Form (первые N карт хода — дважды), Feral (0-атака возвращается в руку), Hailstorm (урон всем
  // в конце хода при Frost), Smokestack (созданный статус — урон всем), Trash to Treasure (статус — случайная
  // сфера), Signal Boost (следующая Сила — дважды), Buffer (следующая потеря HP — 0), Free Power (Synthesis:
  // следующая Сила даром), Consuming Shadow (вызов последней сферы в конце хода), One For All (+урон атакам за
  // 0), Imitation Learning (копия сыгранной Силы в руку); на будущее — Lightning Rod, Loop, Iteration, Machine
  // Learning, Creative AI, Spinner, Coolant, Biased Cognition; Hibernate (Frost — блок союзникам; соло нет).
  HOTFIX: { vars: ["FocusPower"], scope: "self" },
  FOCUSED_STRIKE: { vars: ["FocusPower"], scope: "self", after: true },
  SYNCHRONIZE: { vars: ["CalculatedFocus"], value: 1, scope: "self" },
  HYPERBEAM_FOCUS_DOWN: { vars: ["FocusPower"], scope: "self", after: true },
  SUBROUTINE: { vars: [], value: 1, scope: "self" },
  STORM: { vars: ["StormPower"], scope: "self" },
  THUNDER: { vars: ["ThunderPower"], scope: "self" },
  ECHO_FORM: { vars: ["EchoForm"], scope: "self" },
  FERAL: { vars: ["FeralPower"], scope: "self" },
  HAILSTORM: { vars: ["HailstormPower"], scope: "self" },
  SMOKESTACK: { vars: ["SmokestackPower"], scope: "self" },
  TRASH_TO_TREASURE: { vars: [], value: 1, scope: "self" },
  SIGNAL_BOOST: { vars: ["SignalBoostPower"], scope: "self" },
  BUFFER: { vars: ["BufferPower"], scope: "self" },
  FREE_POWER: { vars: [], value: 1, scope: "self" },
  CONSUMING_SHADOW: { vars: ["ConsumingShadowPower"], scope: "self" },
  ONE_FOR_ALL: { vars: ["OneForAllPower"], scope: "self" },
  IMITATION_LEARNING: { vars: ["ImitationLearningPower"], scope: "self" },
  LIGHTNING_ROD: { vars: ["LightningRodPower"], scope: "self" },
  LOOP: { vars: ["Loop"], scope: "self" },
  ITERATION: { vars: ["IterationPower"], scope: "self" },
  MACHINE_LEARNING: { vars: ["Cards"], scope: "self" },
  CREATIVE_AI: { vars: ["CreativeAi"], scope: "self" },
  SPINNER: { vars: ["SpinnerPower"], scope: "self" },
  COOLANT: { vars: ["CoolantPower"], scope: "self" },
  BIASED_COGNITION: { vars: ["BiasedCognitionPower"], scope: "self" },
  HIBERNATE: { vars: [], value: 1, scope: "self" },
  // Бесцветные, по коду игры: Calamity (атака — случайная атака в руку), Coordinate (временная Сила),
  // Dark Shackles (−Сила цели до конца хода), Fasten (+блок картам Defend), No Block (Panic Button: блок карт — 0),
  // The Gambit (пропущенный удар атакой — смерть); на будущее — Automation, Entropy, Mayhem, Nostalgia, Prep
  // Time, Rolling Boulder, Stratagem, The Bomb; только в кооперативе (соло — без эффекта) — Beacon of Hope,
  // Covered, Knockdown, Tag Team.
  CALAMITY: { vars: [], value: 1, scope: "self" },
  COORDINATE: { vars: ["StrengthPower"], scope: "self" },
  DARK_SHACKLES: { vars: ["StrengthLoss"], scope: "target" },
  FASTEN: { vars: ["ExtraBlock"], scope: "self" },
  NO_BLOCK: { vars: ["Turns"], scope: "self", after: true },
  THE_GAMBIT: { vars: [], value: 1, scope: "self", after: true },
  AUTOMATION: { vars: ["Energy"], scope: "self" },
  ENTROPY: { vars: ["Cards"], scope: "self" },
  MAYHEM: { vars: [], value: 1, scope: "self" },
  NOSTALGIA: { vars: [], value: 1, scope: "self" },
  PREP_TIME: { vars: ["PrepTimePower"], scope: "self" },
  ROLLING_BOULDER: { vars: ["RollingBoulderPower"], scope: "self" },
  STRATAGEM: { vars: [], value: 1, scope: "self" },
  THE_BOMB: { vars: ["BombDamage"], scope: "self" },
  BEACON_OF_HOPE: { vars: [], value: 1, scope: "self" },
  COVERED: { vars: [], value: 1, scope: "self" },
  KNOCKDOWN: { vars: ["KnockdownPower"], scope: "target", after: true },
  TAG_TEAM: { vars: [], value: 1, scope: "target", after: true },
  // Силы зелий/событий: Duplication (следующая карта — дважды), Gigantification (следующая атака ×3), Gravity
  // (урон всем после каждой карты), Sloth (не больше N карт за ход), Flanking (кооператив — соло без эффекта).
  DUPLICATION: { vars: [], value: 1, scope: "self" },
  GIGANTIFICATION: { vars: [], value: 1, scope: "self" },
  GRAVITY: { vars: [], value: 1, scope: "self" },
  SLOTH: { vars: ["SlothPower"], scope: "self" },
  FLANKING: { vars: [], value: 2, scope: "target", after: true },
  // События: Curious (Силы дешевле на N), Improvement (улучшения после боя), Rebound (следующая карта — наверх
  // колоды), Toric Toughness (блок в начале следующих ходов), Hello World (обычная карта в руку каждый ход),
  // Feeding Frenzy (Сила этого хода).
  CURIOUS: { vars: ["CuriousReduction"], scope: "self" },
  IMPROVEMENT: { vars: [], value: 1, scope: "self" },
  REBOUND: { vars: [], value: 1, scope: "self", after: true },
  TORIC_TOUGHNESS: { vars: ["Turns"], scope: "self", after: true },
  HELLO_WORLD: { vars: [], value: 1, scope: "self" },
  FEEDING_FRENZY: { vars: ["StrengthPower"], scope: "self" }
};

// Временные (до конца хода) — будущей ценности не дают.
const TURN_ONLY = new Set(["ANTICIPATE", "BURST", "FREE_SKILL", "STRANGLE", "RAGE", "SETUP_STRIKE", "FREE_ATTACK",
  "MANGLE", "ONE_TWO_PUNCH", "NO_DRAW", "VIGOR", "REFLECT", "RETAIN_HAND", "CRUSH_UNDER", "DYING_STAR", "CONQUEROR",
  "MONOLOGUE", "SHADOWMELD", "CONCOCT", "CORROSIVE_WAVE", "FADE", "ENFEEBLING_TOUCH", "SIC_EM", "OBLIVION", "BORROWED_TIME",
  "VEILPIERCER", "UNDERWORLD", "DEBILITATE", "HANG", "HOTFIX", "FOCUSED_STRIKE", "SYNCHRONIZE", "HYPERBEAM_FOCUS_DOWN",
  "FREE_POWER", "HIBERNATE", "COORDINATE", "DARK_SHACKLES", "COVERED", "KNOCKDOWN", "TAG_TEAM",
  "DUPLICATION", "GIGANTIFICATION", "GRAVITY", "SLOTH", "FLANKING", "FEEDING_FRENZY", "REBOUND", "TORIC_TOUGHNESS"]);

function varValue(v) {
  if (!v || typeof v !== "object") return Number.isFinite(v) ? v : null;
  for (const k of ["preview", "value", "base"]) if (Number.isFinite(v[k])) return v[k];
  return null;
}

// Силы, которые даёт карта (только моделируемые): [{ key, amount, scope }].
function cardPowerGains(card, tokens) {
  const vars = card.vars || {};
  const out = [];
  for (const t of tokens) {
    if (!t.startsWith("Power:")) continue;
    const key = powerKey(t);
    const rule = APPLY[key];
    if (!rule) continue;
    let amount = null;
    for (const name of rule.vars) {
      const v = varValue(vars[name]);
      if (Number.isFinite(v)) {
        amount = v;
        break;
      }
    }
    if (!Number.isFinite(amount)) amount = Number.isFinite(rule.value) ? rule.value : null;
    if (!Number.isFinite(amount) || amount <= 0) continue;
    out.push({ key, amount, scope: rule.scope, ...(rule.after ? { after: true } : {}) });
  }
  return out;
}

function isModeledPowerToken(token) {
  return token.startsWith("Power:") && Boolean(APPLY[powerKey(token)]);
}

// Профиль колоды для будущих ходов: доли атак/навыков, Shiv за ход (карты-генераторы), карт за ход.
function deckProfile(combat, shivCards = {}, drawOf = () => 0) {
  const pile = [
    ...(Array.isArray(combat?.hand) ? combat.hand : []),
    ...(Array.isArray(combat?.drawPileCards) ? combat.drawPileCards : []),
    ...(Array.isArray(combat?.discardPileCards) ? combat.discardPileCards : [])
  ];
  const playable = pile.filter((c) => c && c.type !== "Status" && c.type !== "Curse" && !(c.keywords || []).includes("Unplayable"));
  const n = Math.max(1, playable.length);
  const attacks = playable.filter((c) => c.type === "Attack").length;
  const skills = playable.filter((c) => c.type === "Skill").length;
  let shivMade = 0;
  let drawn = 0;
  for (const c of playable) drawn += drawOf(c) || 0;
  for (const c of playable) {
    const name = shivCards[c.id];
    if (!name) continue;
    const v = varValue((c.vars || {})[name]);
    shivMade += Number.isFinite(v) ? v : 1;
  }
  const blocks = playable.filter((c) => (c.vars || {}).Block).length;
  const vulnCards = playable.filter((c) => (c.vars || {}).VulnerablePower).length;
  const exhausts = playable.filter((c) => (c.keywords || []).includes("Exhaust")).length;
  const maxEnergy = Number.isFinite(combat?.maxEnergy) ? combat.maxEnergy : 3;
  // Сыгранных карт за ход ≈ энергия + 1 (нулевые карты), не больше 5 в руке.
  const plays = Math.min(5, maxEnergy + 1);
  return {
    plays,
    attackShare: attacks / n,
    skillShare: skills / n,
    attacksPerTurn: plays * attacks / n,
    skillsPerTurn: plays * skills / n,
    shivsPerTurn: plays * shivMade / n,
    drawsPerTurn: plays * drawn / n,
    blocksPerTurn: plays * blocks / n,
    vulnCards,
    exhaustsPerTurn: plays * exhausts / n,
    known: pile.length > 0
  };
}

// Ценность одного будущего хода силы (в единицах: урон, блок, яд, карты), до весов советника.
// Яд от Noxious Fumes копится: k-й ход после розыгрыша даёт k·N стаков; средний тик за ход ≈ N·(1+турны)/2 —
// здесь только стаки за ход, накопление учитывает вызывающий через turns.
function perTurnUnits(key, amount, profile, state) {
  const shivs = profile.shivsPerTurn + (state.infiniteBlades || 0);
  switch (key) {
    case "ACCURACY": return { damage: amount * shivs };
    case "PHANTOM_BLADES": return { damage: shivs > 0.3 ? amount : 0 };
    case "INFINITE_BLADES": return { damage: amount * (4 + (state.accuracy || 0)), cards: amount };
    case "FAN_OF_KNIVES": return { damage: shivs * 4 * Math.max(0, (state.enemies || 1) - 1) };
    case "AFTERIMAGE": return { block: amount * profile.plays };
    case "SERPENT_FORM": return { damage: amount * profile.plays };
    // Panache: каждые 5 сыгранных карт хода — N урона всем (счётчик сбрасывается в конце хода).
    case "PANACHE": return { damage: amount * Math.floor((profile.plays + shivs) / 5) * (state.enemies || 1) };
    case "SPEEDSTER": return { damage: amount * (profile.drawsPerTurn || 0) * (state.enemies || 1) };
    case "ENVENOM": return { poison: amount * (profile.attacksPerTurn + shivs) * 0.7 };
    case "NOXIOUS_FUMES": return { poison: amount * (state.enemies || 1) };
    case "ACCELERANT": return { damage: state.poisoned ? amount * Math.max(0, (state.poison || 0) - 1) : 0 };
    case "THORNS": return { damage: amount * Math.max(1, state.enemyHits || 1) };
    case "BLUR": return {};
    case "TOOLS_OF_THE_TRADE": return { cards: amount * 0.6 };
    case "WELL_LAID_PLANS": return { cards: amount * 0.5 };
    case "TRACKING": return { damage: state.weakSource ? 0.5 * profile.attacksPerTurn * 6 : 0 };
    // Ironclad (по коду сил). Feel No Pain / Dark Embrace — за каждую сожжённую карту.
    case "FEEL_NO_PAIN": return { block: amount * (profile.exhaustsPerTurn || 0) };
    case "DARK_EMBRACE": return { cards: amount * (profile.exhaustsPerTurn || 0) };
    // Cruelty: +N% урона атак по Уязвимым — пока на враге есть Уязвимость.
    case "CRUELTY": return { damage: state.vulnSource ? (amount / 100) * profile.attacksPerTurn * 7 : 0 };
    // Plating: блок в конце хода, −1 каждый ход (среднее за оставшиеся ходы — у вызывающего).
    case "PLATING": return { block: amount };
    case "VICIOUS": return { cards: state.vulnSource ? amount * 0.5 : 0 };
    // Rupture: Сила за потерю HP от своих карт (Inferno/Crimson Mantle — каждый ход).
    case "RUPTURE": return { strength: amount * (state.selfDamagePerTurn || 0) };
    // Inferno: 1 урона себе в начале хода (+1 за каждый розыгрыш) → N урона всем врагам.
    case "INFERNO": return { damage: amount * (state.enemies || 1), selfHp: 1 };
    case "UNMOVABLE": return { block: profile.blocksPerTurn > 0.5 ? 6 : 0 };
    case "CRIMSON_MANTLE": return { block: amount, selfHp: 1 };
    case "PYRE": return { energy: amount };
    case "BARRICADE": return { block: profile.blocksPerTurn * 2 };
    // Demon Form: +N Силы в начале каждого хода (копится, как Noxious Fumes).
    case "DEMON_FORM": return { strength: amount };
    case "AGGRESSION": return { cards: amount };
    case "JUGGERNAUT": return { damage: amount * (profile.blocksPerTurn || 0) };
    case "STAMPEDE": return { damage: amount * (profile.attackShare > 0.2 ? 7 : 0) };
    // Regent (по коду сил): звёзды за ход ≈ 1,5 траты; создаваемых карт ≈ 0,5 за ход; Sovereign Blade ≈ 0,6 за ход.
    case "CHILD_OF_THE_STARS": return { block: amount * 1.5 };
    case "SPECTRUM_SHIFT": return { cards: amount };
    case "PILLAR_OF_CREATION": return { block: amount * 0.5 };
    case "FURNACE": return { damage: amount * 0.6 };
    case "BLACK_HOLE": return { damage: amount * (state.enemies || 1) * 1.5 };
    case "PARRY": return { block: amount * 0.6 };
    case "TYRANNY": return { cards: amount * 0.7 };
    case "ARSENAL": return { strength: amount * 0.5 };
    case "GENESIS": return { stars: amount };
    case "MONARCHS_GAZE": return { block: amount * profile.attacksPerTurn * Math.max(1, state.enemyHits || 1) };
    case "PALE_BLUE_DOT": return { cards: profile.attacksPerTurn >= 3 ? amount * 0.5 : 0 };
    case "ORBIT": return { energy: amount * (profile.plays - 1) / 4 };
    // Silent. Разовые на следующий ход — делим на число ходов (оценка за ход).
    case "MASTER_PLANNER": return { cards: amount * 0.3 * (profile.skillsPerTurn || 0) };
    case "INTANGIBLE": return { block: amount > 1 ? 12 / Math.max(1, state.turns || 1) : 0 };
    case "WRAITH_FORM": return { block: -amount * (profile.blocksPerTurn || 0) };
    case "SHADOW_STEP": return { damage: (profile.attacksPerTurn || 0) * 7 / Math.max(1, state.turns || 1) };
    case "NIGHTMARE": return { cards: amount / Math.max(1, state.turns || 1) };
    case "JUGGLING": return { cards: (profile.attacksPerTurn || 0) >= 2.5 ? amount * 0.8 : 0 };
    case "HELLRAISER": return { damage: 6 * Math.min(2, (profile.attackShare || 0) * 5 * 0.4) };
    case "TANK": return { block: -0.5 * Math.max(state.enemyHits || 1, 1) * 6 };
    case "CORRUPTION": return { energy: (profile.skillsPerTurn || 0) * 0.9 };
    case "VOID_FORM": return { energy: amount * 1.2 };
    case "SWORD_SAGE": return { damage: amount * 0.6 * 10 };
    case "SEEKING_EDGE": return { damage: Math.max(0, (state.enemies || 1) - 1) * 0.6 * 10 };
    case "THE_SEALED_THRONE": return { stars: amount * profile.plays };
    case "FOREGONE_CONCLUSION": return { cards: amount / Math.max(1, state.turns || 1) };
    case "FRIENDSHIP": return { energy: amount };
    case "LETHALITY": return { damage: (amount / 100) * ((profile.attacksPerTurn || 0) > 0.5 ? 9 : 0) };
    case "SLEIGHT_OF_FLESH": return { damage: amount * 0.5 };
    case "COUNTDOWN": return { damage: amount * 0.8 };
    case "DEMESNE": return { energy: amount, cards: amount };
    case "DANSE_MACABRE": return { block: amount * 0.6 };
    case "SHROUD": return { block: amount * 0.6 };
    case "NEUROSURGE": return { selfHp: amount * 0.8 };
    case "HAUNT": return { damage: amount * 0.6 };
    case "CALCIFY": return { damage: amount * (profile.ostyAttacksPerTurn || 0.5) };
    case "PAGESTORM": return { cards: amount * 0.4 };
    case "CALL_OF_THE_VOID": return { cards: amount * 0.8 };
    case "REAPER_FORM": return { damage: amount * (profile.attacksPerTurn || 0) * 7 * 0.6 };
    case "SPIRIT_OF_ASH": return { block: amount * 0.6 };
    case "SENTRY_MODE": return { damage: amount * 6 };
    case "NECRO_MASTERY": return { damage: amount * 4 * (state.enemies || 1) };
    case "DEVOUR_LIFE": return { block: amount * 0.6 };
    case "SOULBOUND": return { cards: amount * 0.3 };
    case "CACOPHONY": return { damage: amount * (profile.drawsPerTurn || 5) / 33 };
    case "SUBROUTINE": return { energy: amount * 0.3 };
    case "STORM": return { damage: amount * 0.3 * 3 * 3 };
    case "THUNDER": return { damage: amount * 0.6 };
    case "ECHO_FORM": return { energy: amount * 1.2 };
    case "FERAL": return { energy: amount * 0.4 };
    case "HAILSTORM": return { damage: amount * (state.enemies || 1) * 0.6 };
    case "SMOKESTACK": return { damage: amount * (state.enemies || 1) * 0.3 };
    case "TRASH_TO_TREASURE": return { damage: amount * 1.5 };
    case "SIGNAL_BOOST": return { energy: amount * 0.8 / Math.max(1, state.turns || 1) };
    case "BUFFER": return { block: amount * 8 / Math.max(1, state.turns || 1) };
    case "CONSUMING_SHADOW": return { damage: amount * 6 };
    case "ONE_FOR_ALL": return { damage: amount * 0.6 };
    case "LIGHTNING_ROD": return { damage: Math.min(amount, state.turns || amount) * 5 / Math.max(1, state.turns || 1) };
    case "LOOP": return { damage: amount * 3 };
    case "ITERATION": return { cards: amount * 0.4 };
    case "MACHINE_LEARNING": return { cards: amount };
    case "CREATIVE_AI": return { cards: amount };
    case "SPINNER": return { damage: amount * 4 * (state.enemies || 1) };
    case "COOLANT": return { block: amount * 1.5 };
    case "BIASED_COGNITION": return { damage: -amount * 1.5 };
    case "CALAMITY": return { cards: amount * 1.5 };
    case "FASTEN": return { block: amount * 1.2 };
    case "AUTOMATION": return { energy: amount * 0.5 };
    case "ENTROPY": return { cards: amount * 0.3 };
    case "MAYHEM": return { cards: amount };
    case "NOSTALGIA": return { cards: amount * 0.5 };
    case "PREP_TIME": return { damage: amount };
    case "ROLLING_BOULDER": return { damage: (amount + 5 * Math.max(0, (state.turns || 1) - 1) / 2) * (state.enemies || 1) };
    case "STRATAGEM": return { cards: amount * 0.3 };
    case "THE_BOMB": return { damage: amount * (state.enemies || 1) / Math.max(3, state.turns || 3) };
    case "NO_BLOCK": return { block: -amount * 6 / Math.max(1, state.turns || 1) };
    case "CURIOUS": return { energy: amount * 0.3 };
    case "HELLO_WORLD": return { cards: amount };
    default: return {};
  }
}

module.exports = { APPLY, TURN_ONLY, powerKey, cardPowerGains, isModeledPowerToken, deckProfile, perTurnUnits, varValue };
