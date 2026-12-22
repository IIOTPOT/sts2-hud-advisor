"use strict";

// Ручной список пакетов (архетипов) по гайдам сильных игроков и тексту карт
// v0.111.1 (Sly/Ethereal сверены по sts2.dll). Части пакета:
//   enabler — включатель: даёт пакету «топливо» (сжигает, создаёт Shiv, кладёт
//             яд, призывает Osty, копит звёзды…);
//   payoff  — выгода: срабатывает от топлива («Whenever…», «за каждый…»);
//             без включателей почти ничего не делает;
//   scaling — масштаб: сила (Power) или реликвия, которая растит пакет за бой.
// resource — проверка текста карты: упоминает ли она «топливо» пакета. Выгода,
// которая его не упоминает (Twin Strike в пакете Силы), сама по себе работает —
// «половиной связки» её не называем.
// Проверку на данных делает scripts/analyze-synergy.js, итог — data/synergy.json;
// здесь только состав и имена. Ключи — id карт/реликвий без префикса,
// реликвии с префиксом R:.

const { tr } = require("./i18n");

const PACKAGES = {
  IRONCLAD: [
    {
      id: "exhaust",
      resource: "exhaust",
      get name() { return tr("synergy.exhaust"); },
      enabler: ["TRUE_GRIT", "BURNING_PACT", "SECOND_WIND", "FIEND_FIRE", "STOKE", "BRAND", "CINDER", "HAVOC", "THRASH", "DRUM_OF_BATTLE"],
      payoff: ["FEEL_NO_PAIN", "DARK_EMBRACE", "EVIL_EYE", "ASHEN_STRIKE", "PACTS_END", "HOWL_FROM_BEYOND"],
      scaling: ["CORRUPTION", "R:TOASTY_MITTENS", "R:CHARONS_ASHES"]
    },
    {
      id: "strength",
      resource: "strength",
      get name() { return tr("synergy.strength"); },
      enabler: ["INFLAME", "SETUP_STRIKE", "FIGHT_ME", "DOMINATE", "PROWESS"],
      payoff: ["TWIN_STRIKE", "SWORD_BOOMERANG", "WHIRLWIND", "EXPECT_A_FIGHT", "CONFLAGRATION", "PECK", "STOMP"],
      scaling: ["DEMON_FORM", "R:VAJRA", "R:GIRYA", "R:SHURIKEN"]
    },
    {
      id: "selfdamage",
      resource: "hpLoss",
      get name() { return tr("synergy.selfDamageHpLoss"); },
      enabler: ["BLOODLETTING", "BLOOD_WALL", "BREAKTHROUGH", "HEMOKINESIS", "OFFERING", "CRIMSON_MANTLE", "BRAND"],
      payoff: ["SPITE", "TEAR_ASUNDER"],
      scaling: ["RUPTURE", "INFERNO"]
    },
    {
      id: "block",
      resource: "block",
      // Блок дают и стартовые Defend — «половины связки» у Body Slam не бывает.
      noHalf: true,
      get name() { return tr("synergy.blockAndBodySlam"); },
      enabler: ["SHRUG_IT_OFF", "IMPERVIOUS", "FLAME_BARRIER", "COLOSSUS", "IRON_WAVE", "TRUE_GRIT"],
      payoff: ["BODY_SLAM", "JUGGERNAUT"],
      scaling: ["BARRICADE", "UNMOVABLE", "STONE_ARMOR"]
    },
    {
      id: "vulnerable",
      resource: "vulnerable",
      get name() { return tr("synergy.vulnerable"); },
      enabler: ["TREMBLE", "TAUNT", "THUNDERCLAP", "UPPERCUT", "BREAK", "MOLTEN_FIST", "DOMINATE", "SHOCKWAVE"],
      payoff: ["BULLY", "DISMANTLE", "CRUELTY", "VICIOUS"],
      scaling: []
    }
  ],
  SILENT: [
    {
      id: "shiv",
      resource: "shiv",
      get name() { return tr("synergy.shivs"); },
      enabler: ["BLADE_DANCE", "CLOAK_AND_DAGGER", "LEADING_STRIKE", "UP_MY_SLEEVE", "HIDDEN_DAGGERS", "STORM_OF_STEEL", "BLADE_OF_INK"],
      payoff: ["ACCURACY", "PHANTOM_BLADES", "KNIFE_TRAP", "FINISHER", "FAN_OF_KNIVES"],
      scaling: ["INFINITE_BLADES", "R:NINJA_SCROLL", "R:KUNAI", "R:SHURIKEN"]
    },
    {
      id: "poison",
      resource: "poison",
      get name() { return tr("synergy.poison"); },
      enabler: ["DEADLY_POISON", "POISONED_STAB", "BOUNCING_FLASK", "SNAKEBITE", "HAZE", "CORROSIVE_WAVE"],
      payoff: ["ACCELERANT", "BUBBLE_BUBBLE", "OUTBREAK", "MIRAGE"],
      scaling: ["NOXIOUS_FUMES", "ENVENOM", "R:TWISTED_FUNNEL", "R:SNECKO_SKULL"]
    },
    {
      id: "discard",
      resource: "discardOrSly",
      get name() { return tr("synergy.discardAndSly"); },
      enabler: ["ACROBATICS", "DAGGER_THROW", "PREPARED", "SURVIVOR", "CALCULATED_GAMBLE", "HIDDEN_DAGGERS", "STORM_OF_STEEL", "HAND_TRICK"],
      payoff: ["REFLEX", "TACTICIAN", "FLICK_FLACK", "UNTOUCHABLE", "RICOCHET", "ABRASIVE"],
      scaling: ["TOOLS_OF_THE_TRADE", "MASTER_PLANNER", "R:GAMBLING_CHIP", "R:TINGSHA", "R:TOUGH_BANDAGES"]
    }
  ],
  DEFECT: [
    {
      id: "orbs",
      resource: "orb",
      get name() { return tr("synergy.orbsAndFocus"); },
      enabler: ["ZAP", "BALL_LIGHTNING", "COLD_SNAP", "COOLHEADED", "GLACIER", "CHILL", "DARKNESS", "FUSION", "RAINBOW", "CHAOS", "TEMPEST", "ICE_LANCE", "METEOR_STRIKE", "CONSUMING_SHADOW", "SHADOW_SHIELD", "NULL", "GLASSWORK", "REFRACT", "VOLTAIC"],
      payoff: ["BARRAGE", "COMPILE_DRIVER", "DUALCAST", "MULTI_CAST", "QUADCAST", "SHATTER", "TESLA_COIL", "THUNDER", "HAILSTORM", "COOLANT", "SYNCHRONIZE", "LOOP"],
      scaling: ["DEFRAGMENT", "CAPACITOR", "MODDED", "SPINNER", "STORM", "R:DATA_DISK", "R:INFUSED_CORE", "R:RUNIC_CAPACITOR"]
    },
    {
      id: "claw",
      resource: "zeroCost",
      get name() { return tr("synergy.clawAnd0Cost"); },
      enabler: ["CLAW", "ADAPTIVE_STRIKE", "MOMENTUM_STRIKE", "JACKPOT", "BEAM_CELL"],
      payoff: ["ALL_FOR_ONE", "SCRAPE"],
      scaling: ["FERAL"]
    },
    {
      id: "status",
      resource: "status",
      get name() { return tr("synergy.statusCards"); },
      enabler: ["BOOST_AWAY", "FIGHT_THROUGH", "OVERCLOCK", "TURBO", "GUNK_UP"],
      payoff: ["FLAK_CANNON", "COMPACT", "ITERATION"],
      scaling: ["SMOKESTACK", "TRASH_TO_TREASURE"]
    },
    {
      id: "powers",
      resource: "power",
      get name() { return tr("synergy.powers"); },
      enabler: ["CREATIVE_AI", "WHITE_NOISE", "SIGNAL_BOOST", "SYNTHESIS", "ABUNDANCE"],
      payoff: ["SUBROUTINE", "STORM"],
      scaling: ["ECHO_FORM"]
    }
  ],
  REGENT: [
    {
      id: "stars",
      resource: "star",
      get name() { return tr("synergy.stars"); },
      enabler: ["GATHER_LIGHT", "GLOW", "VENERATE", "SOLAR_STRIKE", "SHINING_STRIKE", "HIDDEN_CACHE", "ROYAL_GAMBLE", "BIG_BANG", "KNOCKOUT_BLOW", "CONVERGENCE"],
      payoff: ["BLACK_HOLE", "CHILD_OF_THE_STARS", "RADIATE", "FALLING_STAR", "SEVEN_STARS", "GAMMA_BLAST", "METEOR_SHOWER", "DYING_STAR", "CELESTIAL_MIGHT", "CLOAK_OF_STARS", "ASTRAL_PULSE"],
      scaling: ["GENESIS", "THE_SEALED_THRONE"]
    },
    {
      id: "forge",
      resource: "forge",
      get name() { return tr("synergy.forge"); },
      enabler: ["BULWARK", "WROUGHT_IN_WAR", "BEAT_INTO_SHAPE", "SPOILS_OF_BATTLE", "THE_SMITH", "REFINE_BLADE", "SUMMON_FORTH", "BIG_BANG"],
      payoff: ["SWORD_SAGE", "PARRY", "CONQUEROR", "SEEKING_EDGE"],
      scaling: ["FURNACE"]
    },
    {
      id: "create",
      resource: "create",
      get name() { return tr("synergy.cardCreation"); },
      enabler: ["MANIFEST_AUTHORITY", "BUNDLE_OF_JOY", "QUASAR", "SPECTRUM_SHIFT", "COLLISION_COURSE", "CRASH_LANDING", "HEIRLOOM_HAMMER"],
      payoff: ["SUPERMASSIVE"],
      scaling: ["ARSENAL", "PILLAR_OF_CREATION"]
    }
  ],
  NECROBINDER: [
    {
      id: "osty",
      resource: "osty",
      name: "Osty",
      enabler: ["AFTERLIFE", "BODYGUARD", "REANIMATE", "PULL_AGGRO", "INVOKE", "SPUR", "CLEANSE", "DIRGE", "SIC_EM"],
      payoff: ["POKE", "FETCH", "FLATTEN", "HIGH_FIVE", "RATTLE", "PROTECTOR", "SQUEEZE", "UNLEASH", "BONE_SHARDS", "SNAP", "RIGHT_HAND_HAND", "SACRIFICE"],
      scaling: ["CALCIFY", "NECRO_MASTERY"]
    },
    {
      id: "doom",
      resource: "doom",
      name: "Doom",
      enabler: ["BLIGHT_STRIKE", "DEATHBRINGER", "NEGATIVE_PULSE", "NO_ESCAPE", "SCOURGE", "OBLIVION"],
      payoff: ["TIMES_UP", "DEATHS_DOOR", "SHROUD", "END_OF_DAYS"],
      scaling: ["COUNTDOWN", "REAPER_FORM"]
    },
    {
      id: "souls",
      resource: "soul",
      get name() { return tr("synergy.souls"); },
      enabler: ["CAPTURE_SPIRIT", "GRAVE_WARDEN", "REAVE", "SEVERANCE", "SEANCE", "DIRGE"],
      payoff: ["HAUNT", "SOUL_STORM"],
      scaling: ["DEVOUR_LIFE"]
    },
    {
      id: "ethereal",
      resource: "ethereal",
      name: "Ethereal",
      enabler: ["SCULPTING_STRIKE", "DEFY", "ENFEEBLING_TOUCH", "FEAR", "DEFILE", "PARSE", "CALL_OF_THE_VOID", "DEMESNE"],
      payoff: ["PAGESTORM", "SPIRIT_OF_ASH", "PULL_FROM_BELOW", "BANSHEES_CRY", "EIDOLON", "VEILPIERCER"],
      scaling: []
    }
  ]
};

const ROLES = ["enabler", "payoff", "scaling"];

const ROLE_LABELS = { get enabler() { return tr("synergy.enabler"); }, get payoff() { return tr("synergy.payoff"); }, get scaling() { return tr("synergy.scaling"); } };

// featureKey — «C:KEY» для карты, «R:KEY» для реликвии.
function featureKey(entry) {
  return entry.startsWith("R:") ? entry : `C:${entry}`;
}

// packageMembers — [{ feature, role }] пакета (одна роль на часть: первая по
// порядку ролей — так карта из двух списков считается включателем).
function packageMembers(pkg) {
  const seen = new Set();
  const out = [];
  for (const role of ROLES) {
    for (const entry of pkg[role] || []) {
      const feature = featureKey(entry);
      if (seen.has(feature)) continue;
      seen.add(feature);
      out.push({ feature, role });
    }
  }
  return out;
}

module.exports = { PACKAGES, ROLES, ROLE_LABELS, featureKey, packageMembers };
