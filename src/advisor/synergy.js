"use strict";

// Связки и пакеты карт/реликвий: чистый модуль без I/O, кроме чтения
// data/synergy.json (собирает scripts/analyze-synergy.js по выгрузке Spire
// Codex). Состав пакетов и роли частей — ручной список synergy-packages.js;
// из данных берём только то, что подтвердилось на двух половинах забегов при
// контроле FDR: собранность пакета, смешение пакетов («антисвязка»).
//
// Что даёт модуль (для оценщика награды, магазина, реликвий и тренера):
//   packageStatus(state)          — пакеты персонажа: какие части есть, чего
//                                   не хватает (включатель / выгода / масштаб);
//   evaluateSynergy(input, state) — что кандидат делает с пакетами колоды:
//                                   продолжает/открывает пакет, «половина
//                                   связки» без включателей, антисвязка;
//                                   winDelta — логит победы только по
//                                   подтверждённым эффектам;
//   formatSynergyReason(result)   — одна короткая строка для HUD;
//   formatSynergyDetail(result)   — состав пакета и чего не хватает.

const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");
const { titleFromGameId } = require("./game-save");
const { PACKAGES, ROLE_LABELS, packageMembers } = require("./synergy-packages");
const { findCardByName } = require("./card-db");
const { hasGameText, hasSignal } = require("./text-signals");
const { dataText, tr } = require("./i18n");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_PATH = path.join(PROJECT_ROOT, "data", "synergy.json");
const RECHECK_MS = 1000;
// Сколько имён частей показывать в строке HUD.
const NAMES_IN_REASON = 2;

let cached;
let cachedPath = null;
let cachedMtime = -1;
let checkedAt = 0;

function dataPath() {
  return process.env.STS2_SYNERGY_PATH || DEFAULT_PATH;
}

function invalidateSynergyCache() {
  cached = undefined;
  cachedPath = null;
  cachedMtime = -1;
  checkedAt = 0;
}

function normalizeName(name) {
  return String(name || "").replace(/\++$/, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function normalizeCharacter(value) {
  const text = String(value || "")
    .replace(/^CHARACTER\./i, "")
    .replace(/^the\s+/i, "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");
  return text || null;
}

function displayName(feature) {
  return titleFromGameId(`${feature.startsWith("R:") ? "RELIC" : "CARD"}.${feature.slice(2)}`);
}

// Индекс «имя → признак» по всем частям всех пакетов (карты и реликвии отдельно).
function buildIndex() {
  const cards = new Map();
  const relics = new Map();
  for (const list of Object.values(PACKAGES)) {
    for (const pkg of list) {
      for (const { feature } of packageMembers(pkg)) {
        const map = feature.startsWith("R:") ? relics : cards;
        map.set(normalizeName(feature.slice(2).replace(/_/g, " ")), feature);
        const title = normalizeName(displayName(feature));
        if (title && !map.has(title)) map.set(title, feature);
      }
    }
  }
  return { cards, relics };
}

let nameIndex = null;
let featureSet = null;

function knownFeatures() {
  if (!featureSet) {
    const { cards, relics } = index();
    featureSet = new Set([...cards.values(), ...relics.values()]);
  }
  return featureSet;
}

function index() {
  if (!nameIndex) nameIndex = buildIndex();
  return nameIndex;
}

function loadData() {
  const current = dataPath();
  const now = Date.now();
  if (cached !== undefined && current === cachedPath && now - checkedAt < RECHECK_MS) return cached;
  checkedAt = now;
  let mtime = 0;
  try { mtime = fs.statSync(current).mtimeMs; } catch { mtime = 0; }
  if (cached === undefined || mtime !== cachedMtime || current !== cachedPath) {
    cachedPath = current;
    cachedMtime = mtime;
    const raw = mtime ? readJsonSafe(current, { fallback: null, label: "synergy", once: true }) : null;
    cached = raw && raw.characters ? raw : null;
  }
  return cached;
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function logit(p) {
  const c = Math.min(0.999, Math.max(0.001, p));
  return Math.log(c / (1 - c));
}

// Логит победы → п.п. винрейта при базовом винрейте персонажа.
function winPoints(delta, base = 0.55) {
  return Math.round((sigmoid(logit(base) + delta) - base) * 100);
}

function deckFeatures(state = {}) {
  const { cards, relics } = index();
  const set = new Set();
  for (const name of Array.isArray(state.deck) ? state.deck : []) {
    const feature = cards.get(normalizeName(typeof name === "string" ? name : name?.name));
    if (feature) set.add(feature);
  }
  for (const name of Array.isArray(state.relics) ? state.relics : []) {
    const feature = relics.get(normalizeName(typeof name === "string" ? name : name?.name));
    if (feature) set.add(feature);
  }
  return set;
}

function candidateFeature(input, kind = "card") {
  const { cards, relics } = index();
  const map = kind === "relic" ? relics : cards;
  const prefix = kind === "relic" ? "R:" : "C:";
  if (input && typeof input === "object") {
    const id = String(input.id || "").replace(/^(CARD|RELIC)\./, "").trim().toUpperCase();
    if (id && /^[A-Z0-9_]+$/.test(id)) {
      const feature = `${prefix}${id}`;
      if (knownFeatures().has(feature)) return feature;
    }
    return map.get(normalizeName(input.name)) || null;
  }
  return map.get(normalizeName(input)) || null;
}

const cardCache = new Map();

function dependsOnResource(pkg, feature) {
  if (pkg.noHalf) return false;
  if (!pkg.resource) return true;
  if (!cardCache.has(feature)) cardCache.set(feature, findCardByName(displayName(feature)) || null);
  const card = cardCache.get(feature);
  return hasGameText(card) ? hasSignal(card, pkg.resource) : true;
}

function assembledLevel(e, ps) {
  return (Math.min(e, 3) / 3) * (Math.min(ps, 2) / 2);
}

// Пакеты персонажа с данными: состав по ролям без стартовых карт.
function characterPackages(character, data) {
  const stats = data?.characters?.[character] || null;
  const starters = new Set(stats?.starters || []);
  return (PACKAGES[character] || []).map((pkg) => {
    const fromData = stats?.packages?.find((p) => p.id === pkg.id) || null;
    return {
      id: pkg.id,
      name: dataText(pkg.name),
      members: packageMembers(pkg).filter((m) => !starters.has(m.feature)),
      resource: pkg.resource || null,
      noHalf: Boolean(pkg.noHalf),
      verified: Boolean(fromData?.verified),
      isDefault: Boolean(fromData?.default),
      effect: fromData && fromData.verified ? fromData.assembled[0] : null
    };
  });
}

function piecesOf(pkg, set) {
  const pieces = { enabler: [], payoff: [], scaling: [] };
  for (const { feature, role } of pkg.members) if (set.has(feature)) pieces[role].push(feature);
  return pieces;
}

function statusOf(pkg, pieces) {
  const e = pieces.enabler.length;
  const ps = pieces.payoff.length + pieces.scaling.length;
  const missing = [];
  if (!e) missing.push("enabler");
  if (!pieces.payoff.length) missing.push("payoff");
  if (!pieces.scaling.length && pkg.members.some((m) => m.role === "scaling")) missing.push("scaling");
  return { e, ps, count: e + ps, assembled: assembledLevel(e, ps), started: e + ps >= 2, missing };
}

// packageStatus — пакеты колоды: части по ролям (имена), чего не хватает.
function packageStatus(state = {}) {
  const character = normalizeCharacter(state.character || state.characterId);
  if (!character || !PACKAGES[character]) return [];
  const data = loadData();
  const set = deckFeatures(state);
  return characterPackages(character, data).map((pkg) => {
    const pieces = piecesOf(pkg, set);
    const st = statusOf(pkg, pieces);
    return {
      id: pkg.id,
      name: dataText(pkg.name),
      verified: pkg.verified,
      isDefault: pkg.isDefault,
      ...st,
      have: Object.fromEntries(Object.entries(pieces).map(([role, list]) => [role, list.map(displayName)])),
      suggestions: Object.fromEntries(st.missing.map((role) => [
        role,
        pkg.members.filter((m) => m.role === role).slice(0, 3).map((m) => displayName(m.feature))
      ]))
    };
  });
}

// evaluateSynergy — что кандидат (карта или реликвия) делает с пакетами колоды.
function evaluateSynergy(input, state = {}, options = {}) {
  const kind = options.kind || "card";
  const character = normalizeCharacter(state.character || state.characterId);
  if (!character || !PACKAGES[character]) return null;
  const feature = candidateFeature(input, kind);
  if (!feature) return null;
  const data = loadData();
  const stats = data?.characters?.[character] || null;
  const baseWin = Number(stats?.winRate) || 0.55;
  const set = deckFeatures(state);
  set.delete(feature); // копия уже в колоде не «открывает» пакет второй раз
  const packages = characterPackages(character, data);
  const own = [];
  for (const pkg of packages) {
    const member = pkg.members.find((m) => m.feature === feature);
    if (!member || pkg.isDefault) continue;
    const before = piecesOf(pkg, set);
    const stBefore = statusOf(pkg, before);
    const after = piecesOf(pkg, new Set([...set, feature]));
    const stAfter = statusOf(pkg, after);
    const winDelta = pkg.verified && pkg.effect !== null ? pkg.effect * (stAfter.assembled - stBefore.assembled) : 0;
    own.push({
      id: pkg.id,
      name: dataText(pkg.name),
      role: member.role,
      verified: pkg.verified,
      have: [...before.enabler, ...before.payoff, ...before.scaling].map(displayName),
      haveByRole: Object.fromEntries(Object.entries(before).map(([r, l]) => [r, l.map(displayName)])),
      countBefore: stBefore.count,
      missingAfter: stAfter.missing,
      suggestions: Object.fromEntries(stAfter.missing.map((role) => [
        role,
        pkg.members.filter((m) => m.role === role && m.feature !== feature).slice(0, 3).map((m) => displayName(m.feature))
      ])),
      // «Половина связки»: карта-выгода/масштаб, чей текст завязан на топливо
      // пакета, а включателей пакета в колоде нет (реликвии — в relic-signals).
      half: member.role !== "enabler" && stBefore.e === 0 && kind === "card" && dependsOnResource(pkg, feature),
      enablerExamples: pkg.members.filter((m) => m.role === "enabler").slice(0, 3).map((m) => displayName(m.feature)),
      winDelta,
      winPoints: winDelta ? winPoints(winDelta, baseWin) : 0
    });
  }
  // Антисвязка: подтверждённое смешение пакетов, кандидат начинает второй пакет.
  const anti = [];
  for (const row of stats?.cross || []) {
    const [a, b, coef, , , , verified] = row;
    if (!verified || !(coef < 0)) continue;
    for (const [mine, other] of [[a, b], [b, a]]) {
      const ownPkg = packages.find((p) => p.id === mine);
      const otherPkg = packages.find((p) => p.id === other);
      if (!ownPkg || !otherPkg) continue;
      if (!ownPkg.members.some((m) => m.feature === feature)) continue;
      if (otherPkg.members.some((m) => m.feature === feature)) continue;
      const otherPieces = piecesOf(otherPkg, set);
      const otherSt = statusOf(otherPkg, otherPieces);
      const ownBefore = statusOf(ownPkg, piecesOf(ownPkg, set));
      const ownAfter = statusOf(ownPkg, piecesOf(ownPkg, new Set([...set, feature])));
      // Колода уже в другом пакете, а кандидат тянет в свой (ещё не начатый).
      // Логит смешения — только когда кандидат действительно начинает второй
      // пакет (вторая часть); первая часть — пока только предупреждение.
      if (!otherSt.started || ownBefore.started) continue;
      const activates = ownAfter.started;
      anti.push({
        id: otherPkg.id,
        name: dataText(otherPkg.name),
        ownName: dataText(ownPkg.name),
        have: [...otherPieces.enabler, ...otherPieces.payoff, ...otherPieces.scaling].map(displayName),
        activates,
        winDelta: activates ? coef : 0,
        winPoints: winPoints(coef, baseWin)
      });
    }
  }
  const winDelta = own.reduce((s, p) => s + p.winDelta, 0) + anti.reduce((s, p) => s + p.winDelta, 0);
  // Сигнал «собранности» для проверки выбора (без подтверждения на винрейте):
  // сколько частей своего пакета уже в колоде (до 3) минус число начатых
  // чужих пакетов (кандидат в них не входит).
  const ownPieces = Math.min(3, Math.max(0, ...own.map((p) => p.countBefore)));
  const foreign = [];
  if (own.length) {
    for (const pkg of packages) {
      if (pkg.isDefault || pkg.members.some((m) => m.feature === feature)) continue;
      if (statusOf(pkg, piecesOf(pkg, set)).started) foreign.push(dataText(pkg.name));
    }
  }
  return {
    feature, kind, character, packages: own, anti, winDelta, baseWin, foreign,
    pickSignal: ownPieces - Math.min(2, foreign.length)
  };
}

function signed(value) {
  return `${value < 0 ? "−" : "+"}${Math.abs(value)}`;
}

function listNames(names) {
  const shown = names.slice(0, NAMES_IN_REASON).join(", ");
  return names.length > NAMES_IN_REASON ? tr("synergy.andMore", { shown, namesCount: names.length - NAMES_IN_REASON }) : shown;
}

// Причина «связка с X» / «в пакет»: называет только партнёров из колоды (без винрейта).
function isPartnerReason(result) {
  if (!result || result.anti?.[0]) return false;
  const pkgs = result.packages || [];
  if (pkgs.some((p) => p.winDelta > 0 && p.countBefore > 0)) return false;
  return pkgs.some((p) => p.countBefore > 0 && !p.half);
}

// formatSynergyReason — одна строка для HUD или null. Порядок: антисвязка
// (подтверждено), подтверждённая сборка, «половина связки», продолжение пакета.
function formatSynergyReason(result) {
  if (!result) return null;
  const anti = result.anti?.[0];
  if (anti) {
    return tr("synergy.antiSynergyWithWinRate", { listNames: listNames(anti.have), ownName: anti.ownName, anti: anti.name, signed: signed(anti.winPoints) });
  }
  const pkgs = (result.packages || []).slice().sort((a, b) => b.winDelta - a.winDelta || b.countBefore - a.countBefore);
  const verified = pkgs.find((p) => p.winDelta > 0 && p.countBefore > 0);
  if (verified) {
    return tr("synergy.packageYouHaveCompletedIts", { verified: verified.name, listNames: listNames(verified.have), signed: signed(verified.winPoints) });
  }
  const half = pkgs.find((p) => p.half && p.countBefore === 0) || pkgs.find((p) => p.half);
  if (half && !pkgs.some((p) => p.countBefore > 0 && !p.half)) {
    return tr("synergy.halfAComboBarelyWorks", { half: half.name, listNames: listNames(half.enablerExamples) });
  }
  const extend = pkgs.find((p) => p.countBefore > 0 && !p.half);
  if (extend) {
    const partners = extend.role === "enabler" ? extend.haveByRole.payoff.length : extend.haveByRole.enabler.length;
    const lead = extend.role === "enabler" && extend.haveByRole.payoff.length
      ? tr("synergy.combosWithInTheDeck", { listNames: listNames(extend.haveByRole.payoff) })
      : extend.role !== "enabler" && extend.haveByRole.enabler.length
        ? tr("synergy.combosWithInTheDeck", { listNames: listNames(extend.haveByRole.enabler) })
        : tr("synergy.fitsThePackageYouHave", { extend: extend.name, listNames: listNames(extend.have) });
    return extend.countBefore >= 2 && partners
      ? tr("synergy.package", { lead, extend: extend.name })
      : lead;
  }
  return null;
}

// formatSynergyDetail — подробно: состав пакета кандидата и чего не хватает.
function formatSynergyDetail(result) {
  if (!result) return [];
  const lines = [];
  for (const pkg of result.packages || []) {
    const have = Object.entries(pkg.haveByRole)
      .filter(([, list]) => list.length)
      .map(([role, list]) => `${ROLE_LABELS[role]}: ${list.join(", ")}`)
      .join("; ");
    const missing = pkg.missingAfter
      .map((role) => `${ROLE_LABELS[role]}${pkg.suggestions[role]?.length ? ` (${pkg.suggestions[role].join(", ")})` : ""}`)
      .join(", ");
    lines.push(tr("synergy.packageThisCardIsThe", { pkg: pkg.name, ROLELABELS: ROLE_LABELS[pkg.role], extra: have ? tr("synergy.youHave", { have }) : tr("synergy.noOtherPiecesInThe"), extra2: missing ? tr("synergy.missing", { missing }) : tr("synergy.thePackageIsComplete") }));
  }
  for (const anti of result.anti || []) {
    lines.push(tr("synergy.theDeckIsAlreadyIn", { anti: anti.name, have: anti.have.join(", "), ownName: anti.ownName, signed: signed(anti.winPoints) }));
  }
  return lines;
}

function getSynergyInfo() {
  const data = loadData();
  return data ? { generatedAt: data.generatedAt, source: data.source } : null;
}

module.exports = {
  evaluateSynergy,
  formatSynergyDetail,
  formatSynergyReason,
  isPartnerReason,
  getSynergyInfo,
  invalidateSynergyCache,
  packageStatus,
  winPoints
};
