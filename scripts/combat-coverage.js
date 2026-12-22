#!/usr/bin/env node
// Покрытие карт боевой моделью (mod-combat.js) по персонажам: npm run combat:coverage [-- --json] [-- --top=N]
//
// Категории — src/advisor/card-effects.js (по командам из кода игры, data/generated-card-effects.json):
//   точно = game + modeled; в среднем = avg (случайные цели — симуляция считает ожидание, совет помечает
//   «проверь» при нескольких врагах); приближённо = approx (из них «проверь» — может менять исход хода).
// Вес карты — как часто её берут сильные игроки: picked (= доля взятия × показы) из data/codex-metrics.json,
// срез a10:<ПЕРСОНАЖ> (бесцветные — a10). Стартовые карты не показываются в наградах, но есть в каждой
// колоде: им вес самой взятой карты среза. Статусы/проклятия — без весов (считаются штуки).

const path = require("node:path");
const { cardEffect, loadEffects } = require("../src/advisor/card-effects");

const ROOT = path.resolve(__dirname, "..");
const metrics = require(path.join(ROOT, "data", "codex-metrics.json"));
const PICKED = metrics.rowFields.indexOf("picked");

const CHARACTERS = ["Ironclad", "Silent", "Defect", "Regent", "Necrobinder"];
const OTHER = ["Colorless", "Status", "Curse", "Token", "Event", "Quest"];

// Ключевые механики: какие карты их касаются (токены команд/сил или текст карты), что отдаёт снимок мода
// и что считает симуляция. Статусы — из кода mod/Snapshot.cs и mod-combat.js (обновлять вместе с ними).
const MECHANICS = [
  { character: "Silent", name: "Poison", match: { tokens: ["Power:Poison"] }, snapshot: "сила POISON на врагах", sim: "да: тик до атаки врага, остаток — будущее" },
  { character: "Silent", name: "Shiv", match: { text: /\bShiv/ }, snapshot: "карты в руке", sim: "да: Shiv из Blade Dance/Cloak and Dagger/Up My Sleeve/Leading Strike; Fan of Knives, Storm of Steel — нет" },
  { character: "Silent", name: "Sly / сброс", match: { tokens: ["CardCmd.Discard", "CardSelectCmd.FromHandForDiscard", "CardCmd.ApplySingleTurnSly", "CardCmd.DiscardAndDraw"] }, snapshot: "keywords карт", sim: "да: сброс лишней карты, Sly играется даром; Calculated Gamble — нет" },
  { character: "Defect", name: "Сферы", match: { tokens: ["OrbCmd.Channel", "OrbCmd.EvokeNext", "OrbCmd.Passive"] }, snapshot: "combat.orbs (мод 0.3.7)", sim: "да: канал/вызов/пассив, Focus" },
  { character: "Defect", name: "Focus", match: { tokens: ["Power:Focus"] }, snapshot: "сила FOCUS у игрока", sim: "к сферам — да; Focus, полученный в ходу, — нет" },
  { character: "Defect", name: "Слоты сфер", match: { tokens: ["OrbCmd.AddSlots", "OrbCmd.RemoveSlots"] }, snapshot: "combat.orbSlots (мод 0.3.7)", sim: "число слотов — да; изменение слотов — нет" },
  { character: "Regent", name: "Stars", match: { tokens: ["PlayerCmd.GainStars"], starCost: true }, snapshot: "combat.stars, hand[].starCost", sim: "да: ресурс хода, сальдо — будущее" },
  { character: "Regent", name: "Forge / Sovereign Blade", match: { tokens: ["ForgeCmd.Forge"] }, snapshot: "карты в руке", sim: "да: +урон Blade позже в ходу, иначе будущее" },
  { character: "Necrobinder", name: "Osty / Summon", match: { tokens: ["OstyCmd.Summon"] }, snapshot: "combat.osty (мод 0.3.7)", sim: "да: принимает удары, призыв" },
  { character: "Necrobinder", name: "Doom", match: { tokens: ["Power:Doom"] }, snapshot: "сила DOOM на врагах", sim: "да: смерть в конце хода врага" },
  { character: "Necrobinder", name: "Souls", match: { text: /\bSouls?\b/ }, snapshot: "карты в руке/колоде", sim: "нет" }
];

function codexRows(slice) {
  return metrics.cards.slices[slice]?.rows || {};
}

function dbIndex() {
  return metrics.cards.index || {};
}

let cardDb = null;
function description(id) {
  if (!cardDb) {
    cardDb = new Map();
    try {
      const { getAllCards } = require("../src/advisor/card-db");
      for (const c of getAllCards()) if (c.id) cardDb.set(String(c.id), String(c.description || ""));
    } catch {
      // Без базы карт — механики по тексту не считаются.
    }
  }
  return cardDb.get(id) || "";
}

function poolCards(pool) {
  return Object.entries(loadEffects()).filter(([, e]) => (e.pools || []).includes(pool));
}

function weightsFor(pool) {
  const slice = CHARACTERS.includes(pool) ? `a10:${pool.toUpperCase()}` : "a10";
  const rows = codexRows(slice);
  const index = dbIndex();
  const cards = poolCards(pool);
  const picked = (id) => {
    const row = rows[id.replace(/^CARD\./, "")];
    return row ? Math.max(0, Number(row[PICKED]) || 0) : 0;
  };
  const top = Math.max(1, ...cards.map(([id]) => picked(id)));
  const weights = new Map();
  for (const [id] of cards) {
    const basic = index[id.replace(/^CARD\./, "")]?.rarity === "Basic";
    weights.set(id, basic ? top : picked(id));
  }
  return { weights, weighted: CHARACTERS.includes(pool) || pool === "Colorless" };
}

function poolReport(pool) {
  const { weights, weighted } = weightsFor(pool);
  const rows = poolCards(pool).map(([id, e]) => {
    const eff = cardEffect(id);
    return { id, type: e.type, unplayable: e.unplayable, category: eff.category, turnRisk: eff.turnRisk, tokens: eff.tokens, weight: weights.get(id) || 0 };
  });
  const total = rows.length;
  const exact = rows.filter((r) => r.category === "game" || r.category === "modeled");
  const approx = rows.filter((r) => r.category === "approx");
  const avg = rows.filter((r) => r.category === "avg");
  const unknown = rows.filter((r) => r.category === "unknown");
  const wSum = (list) => list.reduce((s, r) => s + r.weight, 0);
  const wTotal = wSum(rows);
  return {
    pool,
    total,
    exact: exact.length,
    approx: approx.length,
    avg: avg.length,
    risky: approx.filter((r) => r.turnRisk).length,
    unknown: unknown.length,
    exactPct: total ? Math.round(100 * exact.length / total) : 0,
    weightedPct: weighted && wTotal > 0 ? Math.round(1000 * wSum(exact) / wTotal) / 10 : null,
    // Точно + в среднем (случайные цели по ожиданию).
    weightedAvgPct: weighted && wTotal > 0 ? Math.round(1000 * (wSum(exact) + wSum(avg)) / wTotal) / 10 : null,
    gaps: approx.sort((a, b) => b.weight - a.weight).map((r) => ({
      id: r.id, weightPct: wTotal > 0 ? Math.round(1000 * r.weight / wTotal) / 10 : 0, risky: r.turnRisk,
      missing: r.tokens.filter((t) => !isExactToken(t))
    }))
  };
}

const { GAME_TOKENS, SIM_TOKENS } = require("../src/advisor/card-effects");
function isExactToken(t) {
  return GAME_TOKENS.has(t) || SIM_TOKENS.has(t);
}

function mechanicReport() {
  return MECHANICS.map((m) => {
    const { weights } = weightsFor(m.character);
    const cards = poolCards(m.character).filter(([id, e]) => {
      const tokens = e.tokens || [];
      if (m.match.tokens && m.match.tokens.some((t) => tokens.includes(t))) return true;
      if (m.match.text && m.match.text.test(description(id))) return true;
      return false;
    });
    const all = poolCards(m.character).reduce((s, [id]) => s + (weights.get(id) || 0), 0);
    const w = cards.reduce((s, [id]) => s + (weights.get(id) || 0), 0);
    const exact = cards.filter(([id]) => ["game", "modeled"].includes(cardEffect(id).category)).length;
    return { ...m, cards: cards.length, exact, weightPct: all > 0 ? Math.round(1000 * w / all) / 10 : 0 };
  });
}

// Реликвии (src/advisor/advice/relic-model.js по data/generated-relic-hooks.json): боевые = game (мод/игра
// уже учли в превью и числах) + с моделью (modeled/avg) + без модели (approx); none — вне боя хода.
// Вес — picks среза all из codex-metrics; стартовые (rarity Starter, их нет в наградах) — вес самой
// взятой реликвии. «Было» — до модели реликвий: точно только game.
function relicReport() {
  const { classifyRelic } = require("../src/advisor/advice/relic-model");
  const hooks = require(path.join(ROOT, "data", "generated-relic-hooks.json")).relics;
  const rows = metrics.relics.slices.all.rows;
  const index = metrics.relics.index;
  const PICKS = metrics.rowFields.indexOf("picks");
  const pick = (key) => Math.max(0, Number(rows[key]?.[PICKS]) || 0);
  const keys = Object.keys(hooks).map((id) => id.replace(/^RELIC\./, ""));
  const top = Math.max(1, ...keys.map(pick));
  const weight = (key) => (index[key]?.rarity === "Starter" ? top : pick(key));
  const out = { total: 0, combat: 0, game: 0, modeled: 0, avg: 0, approx: 0, none: 0, w: { game: 0, modeled: 0, avg: 0, approx: 0, none: 0 }, gaps: [], future: [] };
  for (const key of keys) {
    const c = classifyRelic(key);
    out.total += 1;
    out[c.category] += 1;
    out.w[c.category] += weight(key);
    if (c.category === "approx") out.gaps.push({ key, weight: weight(key), hooks: c.hooks || [] });
    if (c.rule && c.rule.kind === "future") out.future.push(key);
  }
  out.combat = out.game + out.modeled + out.avg + out.approx;
  const cw = out.w.game + out.w.modeled + out.w.avg + out.w.approx;
  const pct = (v) => (cw > 0 ? Math.round((1000 * v) / cw) / 10 : 0);
  out.exactPct = pct(out.w.game + out.w.modeled);
  out.avgPct = pct(out.w.game + out.w.modeled + out.w.avg);
  out.approxPct = pct(out.w.approx);
  out.beforePct = pct(out.w.game);
  out.gaps.sort((a, b) => b.weight - a.weight);
  for (const g of out.gaps) g.weightPct = pct(g.weight);
  return out;
}

// Зелья (src/advisor/advice/potion-model.js по коду игры): точно / в среднем / вне хода / без модели. Весов
// нет (в codex-metrics зелий нет) — считаются штуки; «вне хода» — зелья, которые в бою хода не пьют.
function potionReport() {
  const { classifyPotion } = require("../src/advisor/advice/potion-model");
  const all = require(path.join(ROOT, "data", "generated-potions-db.json")).potions;
  const out = { total: all.length, exact: 0, avg: 0, none: 0, unknown: 0, gaps: [], noneList: [] };
  for (const p of all) {
    const c = classifyPotion(p.id);
    out[c.category] += 1;
    if (c.category === "unknown") out.gaps.push(p.key);
    if (c.category === "none") out.noneList.push(p.key);
  }
  const combat = out.exact + out.avg + out.unknown;
  out.combat = combat;
  out.exactPct = combat ? Math.round((1000 * out.exact) / combat) / 10 : 0;
  out.avgPct = combat ? Math.round((1000 * (out.exact + out.avg)) / combat) / 10 : 0;
  return out;
}

// Силы врагов (src/advisor/power-effects.js): все силы монстров (код Monsters) и наложенные на врагов твоими
// картами/зельями. Точно = игра (в числах мода) + модель + проверено «ход не меняет» + «смерть не
// окончательна» (летал не объявляем); без модели — unknown.
function enemyPowerReport() {
  const { monsterPowerCoverage } = require("../src/advisor/power-effects");
  const { counts, byCategory } = monsterPowerCoverage();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const exact = total - counts.unknown;
  return { total, ...counts, exact, exactPct: total ? Math.round((1000 * exact) / total) / 10 : 0, gaps: byCategory.unknown, byCategory };
}

// Скрипты врагов: автоматы ходов монстров (точен / со случайностью / без модели) и планы встреч
// (правило из скрипта / «особого плана не нужно» с причиной / без модели) — src/advisor/encounter-scripts.js.
function scriptReport() {
  const { scriptCoverage } = require("../src/advisor/encounter-scripts");
  const c = scriptCoverage();
  return {
    monsters: { total: c.monsters.total, exact: c.monsters.exact, random: c.monsters.random, none: c.monsters.none, noModel: c.monsters.noModel, dynamic: c.monsters.dynamic, unknownConditions: c.monsters.unknownConditions },
    encounters: { total: c.encounters.length, withPlan: c.withPlan, plain: c.plain, without: c.without },
    list: c.encounters
  };
}

function main() {
  const json = process.argv.includes("--json");
  const topArg = process.argv.find((a) => a.startsWith("--top="));
  const top = topArg ? Number(topArg.slice(6)) : 8;
  const pools = [...CHARACTERS, ...OTHER].map(poolReport);
  const mechanics = mechanicReport();
  const relics = relicReport();
  const potions = potionReport();
  const enemyPowers = enemyPowerReport();
  const scripts = scriptReport();
  if (json) {
    process.stdout.write(`${JSON.stringify({ pools, mechanics, relics, potions, enemyPowers, scripts }, null, 1)}\n`);
    return;
  }
  const pad = (v, n) => String(v).padStart(n);
  console.log("Покрытие карт боевой моделью (точно = game + modeled; в среднем — случайные цели по ожиданию; «проверь» — approx, меняющий исход хода)\n");
  console.log(`${"пул".padEnd(12)}${pad("карт", 6)}${pad("точно", 7)}${pad("в ср.", 7)}${pad("approx", 8)}${pad("проверь", 9)}${pad("точно %", 9)}${pad("взвеш. %", 10)}${pad("+в ср. %", 10)}`);
  for (const p of pools) {
    const dash = (v) => (v === null ? "—" : v);
    console.log(`${p.pool.padEnd(12)}${pad(p.total, 6)}${pad(p.exact, 7)}${pad(p.avg, 7)}${pad(p.approx, 8)}${pad(p.risky, 9)}${pad(p.exactPct, 9)}${pad(dash(p.weightedPct), 10)}${pad(dash(p.weightedAvgPct), 10)}`);
  }
  console.log("\nМеханики персонажей (вес — доля взятий карт с механикой):");
  for (const m of mechanics) {
    console.log(`  ${m.character.padEnd(12)}${m.name.padEnd(24)} карт ${pad(m.cards, 3)} (точно ${m.exact}), вес ${pad(m.weightPct, 5)}% · снимок: ${m.snapshot} · расчёт: ${m.sim}`);
  }
  console.log(`\nРеликвии: всего ${relics.total}, боевых ${relics.combat} (игра/мод ${relics.game}, модель ${relics.modeled}, в среднем ${relics.avg}, без модели ${relics.approx}), вне хода ${relics.none}`);
  console.log(`  взвеш. по боевым: точно ${relics.exactPct}% · +в ср. ${relics.avgPct}% · без модели ${relics.approxPct}% (до модели реликвий точно ${relics.beforePct}%)`);
  if (relics.future.length) console.log(`  на следующий ход (числа этого хода не меняют): ${relics.future.join(", ")}`);
  for (const g of relics.gaps.slice(0, top)) console.log(`  ${pad(g.weightPct, 5)}%  ${g.key.padEnd(24)}${g.hooks.join(", ")}`);
  console.log(`\nЗелья: всего ${potions.total}, боевых ${potions.combat} (точно ${potions.exact}, в среднем ${potions.avg}, без модели ${potions.unknown}), вне хода ${potions.none} (${potions.noneList.join(", ")})`);
  console.log(`  по боевым: точно ${potions.exactPct}% · +в ср. ${potions.avgPct}%`);
  if (potions.gaps.length) console.log(`  без модели: ${potions.gaps.join(", ")}`);
  const ep = enemyPowers;
  console.log(`\nСилы врагов: всего ${ep.total} — игра ${ep.game}, модель ${ep.modeled}, ход не меняют ${ep.neutral}, смерть не окончательна ${ep.nokill}, без модели ${ep.unknown}`);
  console.log(`  точно ${ep.exactPct}% · +в ср. ${ep.exactPct}%`);
  if (ep.gaps.length) console.log(`  без модели: ${ep.gaps.join(", ")}`);
  const sm = scripts.monsters;
  const se = scripts.encounters;
  console.log(`\nСкрипты врагов: монстров ${sm.total} — автомат точен ${sm.exact}, со случайностью (распределение по весам) ${sm.random}, без модели ${sm.none}`);
  if (sm.dynamic.length) console.log(`  урон из состояния монстра (поля мода 0.3.15, формулы игры в enemy-script.js): ${sm.dynamic.join(", ")}`);
  if (sm.unknownConditions.length) console.log(`  условия без данных: ${sm.unknownConditions.join("; ")}`);
  if (sm.noModel.length) console.log(`  без модели: ${sm.noModel.join(", ")}`);
  console.log(`  встреч ${se.total} — план из скрипта ${se.withPlan}, «особого плана не нужно» ${se.plain}, без модели ${se.without}`);
  if (process.argv.includes("--plans")) {
    for (const e of scripts.list) console.log(`  ${e.roomType.padEnd(8)}${e.encounter.padEnd(34)}${e.text || `особого плана не нужно: ${e.reason}`}`);
  }
  for (const p of pools.filter((x) => CHARACTERS.includes(x.pool))) {
    console.log(`\n${p.pool}: самые весомые приближённые карты`);
    for (const g of p.gaps.slice(0, top)) {
      console.log(`  ${pad(g.weightPct, 5)}%  ${g.id.replace(/^CARD\./, "").padEnd(24)}${g.risky ? "проверь " : "        "}${g.missing.join(", ")}`);
    }
  }
}

// Цель — 100%: код выхода 1, пока в любом пуле есть карта без модели (approx/unknown) или боевая реликвия
// без модели. Отдельная команда проверки, не часть npm test (там — защита от новых пробелов).
function fullyCovered() {
  const pools = [...CHARACTERS, ...OTHER].map(poolReport);
  const gaps = pools.reduce((n, p) => n + p.approx + p.unknown, 0);
  const sr = scriptReport();
  return { gaps, relicGaps: relicReport().approx, potionGaps: potionReport().unknown, enemyPowerGaps: enemyPowerReport().unknown, scriptGaps: sr.monsters.none + sr.encounters.without };
}

// Список известных пробелов для защитного теста (test/combat-coverage-guard.test.js): --write-gaps переписывает
// data/combat-model-gaps.json по текущим категориям (после новой модели — список только сокращается).
function writeGaps() {
  const { loadEffects } = require("../src/advisor/card-effects");
  const out = {};
  for (const [id, e] of Object.entries(loadEffects())) {
    const c = cardEffect(id).category;
    if (c !== "approx" && c !== "unknown") continue;
    for (const pool of e.pools || []) (out[pool] = out[pool] || []).push(id.replace(/^CARD\./, ""));
  }
  out.Potion = potionReport().gaps;
  out.EnemyPower = enemyPowerReport().gaps;
  for (const k of Object.keys(out)) out[k].sort();
  const text = JSON.stringify(out, null, 1).replace(/\[\n\s+/g, "[").replace(/",\n\s+"/g, "\", \"").replace(/\n\s+\]/g, "]");
  require("node:fs").writeFileSync(path.join(ROOT, "data", "combat-model-gaps.json"), `${text}\n`);
}

if (require.main === module) {
  if (process.argv.includes("--write-gaps")) writeGaps();
  main();
  const { gaps, relicGaps, potionGaps, enemyPowerGaps, scriptGaps } = fullyCovered();
  if (gaps + relicGaps + potionGaps + enemyPowerGaps + scriptGaps > 0) {
    console.error(`\nПокрытие ниже 100%: карт без модели ${gaps}, боевых реликвий без модели ${relicGaps}, зелий без модели ${potionGaps}, сил врагов без модели ${enemyPowerGaps}, скриптов врагов/встреч без модели ${scriptGaps}.`);
    process.exitCode = 1;
  }
}

module.exports = { poolReport, mechanicReport, weightsFor, relicReport, potionReport, enemyPowerReport, scriptReport };
