const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const GENERATED_PATH = path.join(PROJECT_ROOT, "data", "generated-card-db.json");
// The texts are git-ignored: npm run extract:strings makes this file.
const STRINGS_PATH = path.join(PROJECT_ROOT, "data", "extracted-game-strings.json");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "data", "auto-card-priors.json");

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function textForCard(card) {
  return `${card.name || ""}\n${card.description || card.summary || ""}\n${card.key || ""}`.toLowerCase();
}

function has(text, pattern) {
  return pattern.test(text);
}

const TAG_RULES = [
  ["damage", /\bdamage\b|\{[^}]*damage/i],
  ["block", /\bblock\b|\{[^}]*block/i],
  ["draw", /\bdraw\b|\{[^}]*cards/i],
  ["discard", /\bdiscard\b/],
  ["exhaust", /\bexhaust\b/],
  ["vulnerable", /\bvulnerable\b|\{[^}]*vulnerable/i],
  ["weak", /\bweak\b|\{[^}]*weak/i],
  ["strength", /\bstrength\b|\{[^}]*strength/i],
  ["dexterity", /\bdexterity\b|\{[^}]*dexterity/i],
  ["thorns", /\bthorns\b|\{[^}]*thorns/i],
  ["energy", /\benergy\b|energyicons|\{[^}]*energy/i],
  ["stars", /\bstars?\b/],
  ["forge", /\bforge\b/],
  ["debris", /\bdebris\b/],
  ["retain", /\bretain\b/],
  ["ethereal", /\bethereal\b/],
  ["innate", /\binnate\b/],
  ["aoe", /\ball enemies\b|\ball enemy\b/],
  ["heal", /\bheal\b|\brecover\b/],
  ["hp-cost", /\blose\b.*\bhp\b|\blose\b.*\bhealth\b/],
  ["max-hp-cost", /\blose\b.*\bmax hp\b/],
  ["poison", /\bpoison\b/],
  ["shiv", /\bshiv\b/],
  ["orb", /\borb\b|\blightning\b|\bfrost\b|\bdark\b/],
  ["scry", /\bscry\b/],
  ["divine", /\bdivine\b/],
  ["summon", /\bsummon\b|\bminion\b/],
  ["generate", /\badd\b.*\b(hand|discard|draw|pile)\b|\bcreate\b/],
  ["random", /\brandom\b/],
  ["scaling", /\bat the start of each turn\b|\bwhenever\b|\beach turn\b|\bpermanently\b/],
  ["deck-control", /\bput\b.*\b(on top|draw pile)\b|\bsearch\b|\bchoose\b.*\bcard\b/],
  ["status", /\bwound\b|\bburn\b|\bslimed\b|\bdazed\b|\bdebris\b/],
  ["curse", /\bcurse\b|\bdebt\b|\bdoubt\b/]
];

function inferTags(card) {
  const text = textForCard(card);
  const tags = new Set(card.mechanicTags || []);
  for (const [tag, pattern] of TAG_RULES) {
    if (has(text, pattern)) tags.add(tag);
  }
  if (tags.has("damage") && /all enemies/i.test(card.description || "")) tags.add("aoe");
  if (/^CARD\.(STRIKE|DEFEND)(?:_|$)/.test(card.id || "")) tags.add("basic");
  return [...tags].sort();
}

function inferType(card, tags) {
  const text = textForCard(card);
  if (tags.includes("scaling") && (/\bwhenever\b|\bat the start of each turn\b/.test(text))) return "Power";
  if (tags.includes("damage") && !tags.includes("block") && !tags.includes("draw")) return "Attack";
  if (tags.includes("block") || tags.includes("draw") || tags.includes("discard") || tags.includes("exhaust")) return "Skill";
  return "Unknown";
}

function inferRoles(tags) {
  const roles = [];
  if (tags.includes("damage")) roles.push("damage");
  if (tags.includes("block")) roles.push("block");
  if (tags.includes("draw")) roles.push("draw");
  if (tags.includes("energy")) roles.push("energy");
  if (tags.includes("vulnerable") || tags.includes("weak")) roles.push("debuff");
  if (tags.includes("strength") || tags.includes("dexterity") || tags.includes("scaling")) roles.push("scaling");
  if (tags.includes("heal")) roles.push("heal");
  return [...new Set(roles)];
}

function inferArchetypes(tags) {
  const archetypes = [];
  for (const tag of ["stars", "debris", "forge", "exhaust", "discard", "poison", "shiv", "orb", "divine", "summon", "vulnerable", "strength"]) {
    if (tags.includes(tag)) archetypes.push(tag);
  }
  return archetypes;
}

function tierFromScore(score) {
  if (score >= 9) return "S";
  if (score >= 7.2) return "A";
  if (score >= 5.8) return "B";
  if (score >= 4.2) return "C";
  return "D";
}

function roundScore(score) {
  return Math.round(Math.min(9.5, Math.max(1, score)) * 10) / 10;
}

function autoScore(tags, type) {
  let score = 5;
  if (tags.includes("damage")) score += 0.8;
  if (tags.includes("aoe")) score += 0.5;
  if (tags.includes("block")) score += 0.5;
  if (tags.includes("draw")) score += 0.8;
  if (tags.includes("energy")) score += 0.9;
  if (tags.includes("vulnerable") || tags.includes("weak")) score += 0.4;
  if (tags.includes("strength") || tags.includes("dexterity")) score += 0.6;
  if (tags.includes("scaling")) score += 0.7;
  if (tags.includes("deck-control")) score += 0.5;
  if (tags.includes("exhaust") || tags.includes("discard") || tags.includes("retain")) score += 0.2;
  if (tags.includes("forge") || tags.includes("stars") || tags.includes("divine")) score += 0.3;
  if (tags.includes("generate")) score -= 0.1;
  if (tags.includes("random")) score -= 0.4;
  if (tags.includes("debris")) score -= 0.2;
  if (tags.includes("hp-cost")) score -= 0.7;
  if (tags.includes("max-hp-cost")) score -= 1.2;
  if (tags.includes("curse")) score -= 2.3;
  if (tags.includes("basic")) score -= 3.8;
  if (type === "Power" && (tags.includes("energy") || tags.includes("scaling"))) score += 0.2;
  return roundScore(score);
}

function confidenceFor(tags, type) {
  let confidence = 0.35;
  if (tags.length >= 2) confidence += 0.08;
  if (type !== "Unknown") confidence += 0.06;
  if (tags.includes("curse") || tags.includes("basic")) confidence += 0.04;
  return Math.round(Math.min(0.58, confidence) * 100) / 100;
}

function buildAutoCardPriors(generated) {
  const cards = (generated.cards || []).map((card) => {
    const tags = inferTags(card);
    const type = inferType(card, tags);
    const baseScore = autoScore(tags, type);
    return {
      id: card.id,
      name: card.name,
      class: card.class || "Unknown",
      type,
      baseScore,
      tier: tierFromScore(baseScore),
      tags,
      roles: inferRoles(tags),
      archetypes: inferArchetypes(tags),
      priorSource: "auto",
      sourceRefs: ["auto-card-priors-v1"],
      confidence: confidenceFor(tags, type)
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    source: {
      generatedCardDb: path.relative(PROJECT_ROOT, GENERATED_PATH),
      gameVersion: generated.source?.release?.version || null,
      generatedCards: generated.cards?.length || 0
    },
    cards
  };
}

if (require.main === module) {
  const generated = readJson(GENERATED_PATH);
  if (!fs.existsSync(STRINGS_PATH)) throw new Error("No data/extracted-game-strings.json. Run npm run extract:strings first.");
  const texts = readJson(STRINGS_PATH).sections?.cards || {};
  const priors = buildAutoCardPriors({
    ...generated,
    cards: generated.cards.map((card) => ({ ...card, description: texts[String(card.id).replace(/^CARD\./, "")]?.description || "" }))
  });
  writeJson(OUTPUT_PATH, priors);
  console.log(`Wrote ${priors.cards.length} auto priors to ${path.relative(PROJECT_ROOT, OUTPUT_PATH)}`);
}

module.exports = {
  buildAutoCardPriors,
  inferTags,
  inferType,
  tierFromScore
};
