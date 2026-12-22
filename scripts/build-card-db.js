const fs = require("node:fs");
const path = require("node:path");
const { cardTextFacts } = require("../src/advisor/text-signals");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const EXTRACTED_PATH = path.join(PROJECT_ROOT, "data", "extracted-game-strings.json");
const ASSEMBLY_CARDS_PATH = path.join(PROJECT_ROOT, "data", "assembly-card-types.json");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "data", "generated-card-db.json");

const CLASS_PATTERNS = [
  ["Ironclad", /(?:^|_)IRONCLAD(?:_|$)|\b(ANGER|ARMAMENTS|BASH|BATTLE_TRANCE|BLOOD_WALL|BREAKTHROUGH|CINDER|CONFLAGRATION|DARK_EMBRACE|DISMANTLE|HAVOC|INFLAME|IRON_WAVE|JUGGLING|NOT_YET|RAGE|SETUP_STRIKE|SHRUG_IT_OFF|STOMP|THUNDERCLAP|TREMBLE|TRUE_GRIT|UPPERCUT)\b/],
  ["Silent", /(?:^|_)SILENT(?:_|$)|\bA_THOUSAND_CUTS\b/],
  ["Defect", /(?:^|_)DEFECT(?:_|$)/],
  ["Regent", /(?:^|_)REGENT(?:_|$)|\bFALLING_STAR\b|\bVENERATE\b|\bPHOTON_CUT\b|\bBRIGHTEST_FLAME\b/],
  ["Necrobinder", /(?:^|_)NECROBINDER(?:_|$)/],
  ["Colorless", /(?:^|_)COLORLESS(?:_|$)/]
];

const EXCLUDED_KEY_PATTERNS = [
  /_POWER$/,
  /_OPTION$/,
  /^EVENT\./,
  /^RELIC\./,
  /^POTION\./,
  /^MONSTER\./,
  /^ENCOUNTER\./,
  /^(DISCARD_PILE|DRAW_PILE|END_TURN)$/
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return readJson(filePath);
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function normalizeKey(key) {
  return String(key || "").replace(/^CARD\./, "");
}

function toCardId(key) {
  return key.startsWith("CARD.") ? key : `CARD.${key}`;
}

function inferClass(key) {
  for (const [className, pattern] of CLASS_PATTERNS) {
    if (pattern.test(key)) return className;
  }
  return "Unknown";
}

function inferMechanicTags(description) {
  const text = String(description || "").toLowerCase();
  const rules = [
    ["damage", /\bdamage\b|\{damage/i],
    ["block", /\bblock\b|\{block/i],
    ["draw", /\bdraw\b/],
    ["exhaust", /\bexhaust\b/],
    ["vulnerable", /\bvulnerable\b/],
    ["weak", /\bweak\b/],
    ["strength", /\bstrength\b|\{strength/i],
    ["stars", /\bstars?\b/],
    ["energy", /\benergy\b|\{energy/i],
    ["forge", /\bforge\b/],
    ["discard", /\bdiscard\b/],
    ["retain", /\bretain\b/],
    ["ethereal", /\bethereal\b/],
    ["innate", /\binnate\b/],
    ["aoe", /\ball enemies\b/],
    ["heal", /\bheal\b/],
    ["hp-cost", /\blose\b.*\bhp\b|\blose\b.*\bmax hp\b/]
  ];
  return rules.filter(([, pattern]) => pattern.test(text)).map(([tag]) => tag);
}

function assemblyCardsByKey(assemblyCards) {
  const cards = assemblyCards?.cards || [];
  if (!cards.length) return null;
  return new Map(cards.map((card) => [normalizeKey(card.key || card.id), card]));
}

function looksLikeCardEntry(key, entry, assemblyByKey = null) {
  if (!entry?.title) return false;
  if (assemblyByKey) return assemblyByKey.has(normalizeKey(key));
  if (!entry?.description) return false;
  if (EXCLUDED_KEY_PATTERNS.some((pattern) => pattern.test(key))) return false;

  const id = toCardId(key);
  const description = String(entry.description || "");
  if (/^this enemy intends to\b/i.test(description)) return false;
  const tags = inferMechanicTags(description);
  if (tags.length > 0) return true;

  return /^(CARD\.)?(STRIKE|DEFEND|BASH|FALLING_STAR|VENERATE|PHOTON_CUT|UPPERCUT|RAGE|NOT_YET)\b/.test(id);
}

function buildCardDb(extracted, assemblyCards = null) {
  const entries = extracted.sections?.cards || extracted.entries || {};
  const assemblyByKey = assemblyCardsByKey(assemblyCards);
  const cards = Object.entries(entries)
    .filter(([key, entry]) => looksLikeCardEntry(key, entry, assemblyByKey))
    .map(([key, entry]) => {
      const assemblyCard = assemblyByKey?.get(normalizeKey(key)) || null;
      return {
        id: assemblyCard?.id || toCardId(key),
        key,
        name: entry.title,
        class: inferClass(key),
        mechanicTags: inferMechanicTags(entry.description),
        // Facts instead of the text: the text belongs to the game and must not get into git.
        ...cardTextFacts(entry.description),
        assemblyType: assemblyCard?.typeName || null,
        source: {
          gameVersion: extracted.source?.release?.version || null,
          extractedAt: extracted.extractedAt || null,
          assemblyExtractedAt: assemblyCards?.extractedAt || null
        }
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    generatedAt: new Date().toISOString(),
    source: {
      ...(extracted.source || {}),
      assembly: assemblyCards ? {
        dllPath: assemblyCards.source?.dllPath || null,
        release: assemblyCards.source?.release || null,
        extractedAt: assemblyCards.extractedAt || null,
        typeCount: assemblyCards.typeCount || assemblyCards.cards?.length || 0
      } : null
    },
    cards
  };
}

if (require.main === module) {
  const extracted = readJson(EXTRACTED_PATH);
  const generated = buildCardDb(extracted, readJsonIfExists(ASSEMBLY_CARDS_PATH));
  writeJson(OUTPUT_PATH, generated);
  console.log(`Wrote ${generated.cards.length} cards to ${path.relative(PROJECT_ROOT, OUTPUT_PATH)}`);
}

module.exports = {
  buildCardDb,
  inferMechanicTags,
  looksLikeCardEntry,
  normalizeKey,
  toCardId
};
