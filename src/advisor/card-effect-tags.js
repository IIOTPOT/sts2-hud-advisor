// Derive card effect-TYPE tags from the already-extracted `{Token:...}` templated
// descriptions in data/generated-card-db.json. This is the dll-free partial of
// NEXT-STEPS P1: full numeric extraction is blocked on the local sts2.dll, but the
// committed template strings already encode effect TYPES. We extract only the TYPE.
//
// EXACT-token allowlist — substring/`contains` matching is FORBIDDEN. Substring
// matching over-tags composites (BlockForStars, StarNextTurnPower, singleStarIcon
// would phantom-fire stars/block). Only the precise PascalCase token spellings the
// DB uses map; every other token is OMITTED (precision over recall).
//
// CRITICAL GUARDRAILS:
//   - NEVER return a generic "power" tag for ANY input. The bare "Power" token and
//     every *Power token not explicitly listed (Intangible, Plating, VoidForm, Doom...)
//     produce NO tag. card.type already encodes Power; a generic "power" tag would
//     distort power-card detection AND collide with the legitimate "power" tag that
//     priors place on 5 cards (Dark Embrace/Inflame/Juggling/Pyre/Void Form),
//     consumed by reward-scorer.js.
//   - "scaling" ONLY for genuinely growing stats (Strength/Dexterity/Focus). NEVER
//     for one-shot {Damage}/{Block}.
//   - Control/conditional/formatting/ambiguous tokens are simply NOT listed.

// token name (exact, case-sensitive PascalCase as the DB emits) -> tag[]
const TOKEN_TAGS = {
  Damage: ["damage"],
  CalculatedDamage: ["damage"],
  ExtraDamage: ["damage"],
  OstyDamage: ["damage"],

  Block: ["block"],
  ExtraBlock: ["block"],
  CalculatedBlock: ["block"],

  Cards: ["draw"],
  CalculatedCards: ["draw"],

  Energy: ["energy"],
  CalculatedEnergy: ["energy"],

  VulnerablePower: ["vulnerable"],
  WeakPower: ["weak"],
  StrengthPower: ["strength", "scaling"],
  DexterityPower: ["dexterity", "scaling"],
  FocusPower: ["scaling"],
  CalculatedFocus: ["scaling"],
  PoisonPower: ["poison"],

  Summon: ["summon"],
  Stars: ["stars"],
  StarsPerTurn: ["stars"],
  Forge: ["forge"],
  CalculatedForge: ["forge"],
  Shivs: ["shiv"],
  CalculatedShivs: ["shiv"],
  HpLoss: ["hp-cost"],
  Heal: ["heal"]
};

// token name is the leading word before `:` or `}`.
const TOKEN_RE = /\{([A-Za-z]+)[:}]/g;

function deriveEffectTags(description) {
  const text = String(description || "");
  if (!text) return [];

  const tags = [];
  for (const match of text.matchAll(TOKEN_RE)) {
    const mapped = TOKEN_TAGS[match[1]];
    if (mapped) tags.push(...mapped);
  }

  return [...new Set(tags)].filter(Boolean);
}

module.exports = { deriveEffectTags };
