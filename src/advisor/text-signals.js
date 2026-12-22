// Facts that the advice needs from the text of a card or potion: "mentions Poison", "draws 2 cards".
// The text belongs to the game and is not in the repository. The build scripts compute these facts
// once and store them in data/generated-*-db.json, so the advice is the same with and without
// the local texts (data/local/, see local-data.js). An object without stored facts (tests, Spire
// Codex exports) is judged by its description.

const { deriveEffectTags } = require("./card-effect-tags");

const RE_OTHER_PLAYER = /(Another player|another player|Give another)/;
const RE_DRAW = /(^|[\s.,])[Dd]raw (\d+|\{Cards|that many|X|cards)/;
const ENERGY_CONDITION = /\b(when|whenever|if|every|next turn|another player|at the start|costs?|less|lose)\b/i;

// Sentences about another player say nothing about your own deck.
function ownText(text) {
  return RE_OTHER_PLAYER.test(text) ? text.replace(/[^.]*another player[^.]*\.?/gi, "") : text;
}

const own = (re) => (text) => re.test(ownText(text));

const CARD_SIGNALS = {
  // Mechanics: synergy packages and relics.
  exhaust: /Exhaust/,
  strength: /Strength/,
  hpLoss: /lose (\{[^}]*\} )?HP|lost HP|lose HP/i,
  block: /Block/,
  vulnerable: /Vulnerable/,
  shiv: /Shiv/,
  poison: /Poison/,
  discardOrSly: /[Dd]iscard|Sly/,
  orb: /Orb|Channel|Evoke|Lightning|Frost|Dark|Plasma|Glass/,
  zeroCost: /0\{energyPrefix|costs? 0|Claw/,
  status: /Status/,
  power: /Power/,
  star: /[Ss]tar/,
  forge: /Forge|Sovereign Blade/,
  create: /creat/i,
  osty: /Osty|Summon/,
  doom: /Doom/,
  soul: /Soul/,
  ethereal: /Ethereal/,
  discard: (text) => /\b[Dd]iscard\b/.test(text) && !/no longer discard/.test(text),
  weak: /WeakPower|\bWeak\b/,
  weakWord: /\bWeak\b/,
  retain: /Retain|no longer discard/,
  gainStrength: /(Gain|gain)s? \{?Strength|\{StrengthPower[^}]*\} Strength(?! this turn)/,
  drawsCards: /(^|[\s.,])[Dd]raw (\d+|\{Cards)/,
  // The combat model.
  damageTwice: /damage[^.\n]*\btwice\b/i,
  nextTurn: /next turn/i,
  energyOnPlay: (text) => text.replace(/\n/g, " ").split(/\.\s*/)
    .some((sentence) => /\bgains?\s*\{Energy/i.test(sentence) && !ENERGY_CONDITION.test(sentence)),
  drawWord: /\bDraw\b/,
  losesHp: /Lose \{HpLoss/,
  // Card rewards.
  hpCost: /lose .*hp/i,
  copy: /\bcopy\b/i,
  // Work of the card in the deck (deck-profile.js). Shivs (attacks for 0) and Poison are damage too;
  // Weak, Intangible and Summon (Osty takes the hits) are block.
  roleDamage: own(/\b(Deal|deal)s? [^.]*?damage|loses \{Damage|Shiv|\{PoisonPower[^}]*\} Poison/),
  roleAll: own(/ALL enemies|to ALL|random enem/),
  roleBlock: own(/\b(Gain|gain)s? [^.]*?Block|\bBlock\b.*\bnext turn|Intangible|Plating|\{WeakPower|\bWeak\b|\bSummon \{|Prevent the next|Block is not removed/),
  roleScaling: own(/\b(Gain|gain|gains) \{?(Strength|Dexterity|Focus)|\{(Strength|Dexterity|Focus)Power[^}]*\} (Strength|Dexterity|Focus)(?! this turn)/),
  roleDraw: own(RE_DRAW)
};

const CARD_NUMBERS = {
  // "3 times" in plain words.
  times: (text) => Number(text.match(/\b(\d+)\s+times\b/i)?.[1]) || 0,
  // How many cards it draws; 1 if the number is a variable.
  draw: (text) => {
    const mine = ownText(text);
    return Number(mine.match(/[Dd]raw (\d+)/)?.[1]) || (RE_DRAW.test(mine) ? 1 : 0);
  }
};

const POTION_SIGNALS = {
  revive: /when you would die|instead of dying/i,
  heal: /\bheal\b/i,
  maxhp: /max hp/i,
  block: /\bblock\b|intangible|plated armor|thorns/i,
  damage: /deal \S+ damage|damage to all|poison/i,
  debuff: /\bweak\b|\bvulnerable\b|lose \S+ strength/i,
  buff: /strength|dexterity|focus|orb slot/i,
  tempo: /energy|draw|add .* card|into your hand|cards? .* hand|play/i,
  weakensAttack: /\bweak\b|lose \S+ strength/i
};

function matches(rule, text) {
  return typeof rule === "function" ? rule(text) : rule.test(text);
}

function signalsFrom(table, text) {
  return Object.keys(table).filter((name) => matches(table[name], text));
}

// Stored form of a card text. No text: no fields.
function cardTextFacts(description) {
  const text = String(description || "");
  if (!text.trim()) return {};
  const numbers = Object.fromEntries(Object.entries(CARD_NUMBERS).map(([name, read]) => [name, read(text)]).filter(([, n]) => n));
  const facts = { effectTags: deriveEffectTags(text), textSignals: signalsFrom(CARD_SIGNALS, text) };
  return Object.keys(numbers).length ? { ...facts, textNumbers: numbers } : facts;
}

function potionTextFacts(description) {
  const text = String(description || "");
  return text.trim() ? { textSignals: signalsFrom(POTION_SIGNALS, text) } : {};
}

function hasSignalIn(table, entry, name) {
  if (!table[name]) throw new Error(`text-signals: unknown signal ${name}`);
  if (Array.isArray(entry?.textSignals)) return entry.textSignals.includes(name);
  return matches(table[name], String(entry?.description || ""));
}

const hasSignal = (card, name) => hasSignalIn(CARD_SIGNALS, card, name);
const potionHasSignal = (potion, name) => hasSignalIn(POTION_SIGNALS, potion, name);

function textNumber(card, name) {
  if (Array.isArray(card?.textSignals)) return card.textNumbers?.[name] || 0;
  return CARD_NUMBERS[name](String(card?.description || ""));
}

function effectTags(card) {
  return Array.isArray(card?.effectTags) ? card.effectTags : deriveEffectTags(card?.description);
}

// Whether the game has a text for this card, even if the text itself is not on this Mac.
function hasGameText(card) {
  return Array.isArray(card?.textSignals) || Boolean(String(card?.description || "").trim());
}

module.exports = {
  CARD_SIGNALS,
  cardTextFacts,
  effectTags,
  hasGameText,
  hasSignal,
  potionHasSignal,
  potionTextFacts,
  textNumber
};
