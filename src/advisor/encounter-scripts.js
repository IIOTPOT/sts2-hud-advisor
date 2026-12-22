"use strict";
// Планы на бой по скриптам врагов: для каждой встречи (обычной, элиты, босса, событийной) — правило,
// выведенное из автоматов ходов её монстров (data/generated-monster-moves.json) и их чисел, либо явная
// отметка «особого плана не нужно» с причиной. Ничего «из головы»: только переходы, урон, эффекты ходов.
//
// Разбор монстра: проход автомата от стартового хода на CYCLE_TURNS ходов (случайные ветки — по весам,
// условия без данных — поровну), по каждому ходу — ожидаемый урон и эффекты. Отсюда признаки:
//   escape  — побег (ход с Escape) и на каком ходу; summon — призыв; support — Сила союзникам;
//   scaling — своя Сила/Ritual за цикл; statuses — статусы в колоду за цикл; peak — пиковый удар
//   (≥ 2× среднего) и его ход; windows — ходы без удара в детерминированном цикле.

const fs = require("fs");
const path = require("path");
const { machineOf, resolveState, moveInfo, loadMoves, START_SLEEP, envAfter } = require("./enemy-script");
const { getLanguage, tr } = require("./i18n");

const ENCOUNTERS_PATH = path.resolve(__dirname, "..", "..", "data", "generated-encounters-db.json");
const CYCLE_TURNS = 6;
const RACE_STRENGTH = 4;

function monsterIdOf(cls) {
  return `MONSTER.${String(cls).replace(/(?<!^)(?=[A-Z])/g, "_").toUpperCase()}`;
}

function startMoves(machine) {
  const init = machine.initial;
  if (typeof init === "string") return [init];
  if (init && Array.isArray(init.choice)) return init.choice.filter((x) => typeof x === "string");
  return [];
}

// Проход автомата: [{k, dist:[{move,p,damage,info}], expected, max}] от стартового хода.
function walk(machine, turns = CYCLE_TURNS, ascension = 0, teammates = 1, sleep = null) {
  const env = { fields: null, slot: null, hp: 1, maxHp: 1, teammatesAlive: teammates, powers: new Set(Object.keys(sleep || {})) };
  const starts = startMoves(machine);
  if (!starts.length) return [];
  let branches = [];
  for (const s of starts) {
    for (const o of machine.states[s]?.kind === "move" ? [{ move: s, p: 1 }] : resolveState(s, machine, [], env)) {
      branches.push({ move: o.move, log: [o.move], p: o.p / starts.length, strength: 0 });
    }
  }
  const out = [];
  for (let k = 0; k < turns; k += 1) {
    const dist = branches.map((b) => {
      const info = moveInfo(machine, b.move, ascension);
      const damage = info ? info.attacks.reduce((sum, a) => sum + Math.max(0, (a.damage ?? 0) + b.strength) * a.hits, 0) : 0;
      return { move: b.move, p: b.p, damage, info };
    });
    const total = dist.reduce((s, d) => s + d.p, 0) || 1;
    out.push({ k, dist, expected: dist.reduce((s, d) => s + d.p * d.damage, 0) / total, max: Math.max(0, ...dist.map((d) => d.damage)) });
    const next = [];
    for (const b of branches) {
      const info = moveInfo(machine, b.move, ascension);
      if (info && (info.escape || machine.states[b.move]?.effects?.selfKill)) continue;
      const from = machine.states[b.move]?.next;
      if (typeof from !== "string") continue;
      for (const o of resolveState(from, machine, b.log, envAfter(env, sleep, k + 1))) {
        next.push({ move: o.move, log: [...b.log, o.move], p: b.p * o.p, strength: b.strength + (info ? info.selfStrength : 0) });
      }
    }
    const merged = new Map();
    for (const b of next) {
      const key = `${b.move}|${b.log.slice(-2).join(",")}|${b.strength}`;
      if (merged.has(key)) merged.get(key).p += b.p;
      else merged.set(key, b);
    }
    branches = [...merged.values()].sort((a, b) => b.p - a.p).slice(0, 12);
    if (!branches.length) break;
  }
  return out;
}

function hasRandom(machine) {
  return Object.values(machine.states).some((s) => s.kind === "random");
}

// Признаки монстра из его автомата.
function monsterTraits(cls, ascension = 0, teammates = 1) {
  const id = monsterIdOf(cls);
  const machine = machineOf(id);
  if (!machine) return null;
  const turns = walk(machine, CYCLE_TURNS, ascension, teammates, START_SLEEP[id]);
  const t = { id, name: String(cls).replace(/(?<!^)(?=[A-Z])/g, " "), random: hasRandom(machine), turns };
  const moves = Object.values(machine.states).filter((s) => s.kind === "move");
  const infos = moves.map((s) => moveInfo(machine, s.id, ascension)).filter(Boolean);
  const pAt = (pred) => turns.map((tt) => tt.dist.filter((d) => d.info && pred(d.info)).reduce((s, d) => s + d.p, 0));
  const esc = pAt((i) => i.escape);
  const escTurn = esc.findIndex((p) => p >= 0.5);
  if (escTurn >= 0) t.escape = { turn: escTurn + 1 };
  const sum = pAt((i) => i.summon);
  const sumTurn = sum.findIndex((p) => p >= 0.5);
  if (sumTurn >= 0) t.summon = { turn: sumTurn + 1 };
  t.allyStrength = Math.max(0, ...infos.map((i) => i.allyStrength));
  // Своя сила за цикл: прирост за CYCLE_TURNS ходов (по самому вероятному пути — ожидание).
  t.selfStrength = turns.reduce((s, tt) => s + tt.dist.reduce((a, d) => a + d.p * (d.info ? d.info.selfStrength + d.info.ritual * 2 : 0), 0), 0);
  t.statuses = turns.reduce((s, tt) => s + tt.dist.reduce((a, d) => a + d.p * (d.info ? d.info.statuses : 0), 0), 0);
  const exp = turns.map((tt) => tt.expected);
  t.mean = exp.length ? exp.reduce((a, b) => a + b, 0) / exp.length : 0;
  const peak = turns.reduce((best, tt) => (!best || tt.max > best.max ? tt : best), null);
  if (peak && peak.max >= 2 * Math.max(1, t.mean) && peak.max >= 12) {
    const top = peak.dist.slice().sort((a, b) => b.damage - a.damage)[0];
    const hits = top.info ? top.info.attacks.reduce((s, a) => s + a.hits, 0) : 1;
    t.peak = { turn: peak.k + 1, damage: peak.max, hits, certain: peak.dist.length === 1 };
  }
  // Окна: ходы с нулевым уроном наверняка (детерминированные).
  t.windows = turns.filter((tt) => tt.dist.length === 1 && tt.max === 0).map((tt) => tt.k + 1);
  t.dynamic = infos.some((i) => i.dynamic);
  return t;
}

function turnWord(n) {
  return tr("plan.turn", { n });
}

// Правило встречи: самый важный признак среди её монстров (одна строка ≤ ~60 символов).
function encounterPlan(enc, ascension = 0) {
  const traits = enc.monsters.map((m) => monsterTraits(m, ascension, enc.monsters.length));
  if (traits.some((t) => !t)) return { code: "no_model", text: null, missing: enc.monsters.filter((m, i) => !traits[i]) };
  const uniq = [];
  const seen = new Set();
  for (const t of traits) if (!seen.has(t.id)) {
    seen.add(t.id);
    uniq.push(t);
  }
  const rules = [];
  for (const t of uniq) {
    if (t.escape) rules.push({ pri: 95, code: "escape", text: tr("plan.fleesOnKillItBefore", { t: t.name, turnWord: turnWord(t.escape.turn) }), enemy: t.id });
    if (t.summon && uniq.length >= 1) rules.push({ pri: 85, code: "summoner", text: tr("plan.summonsTurnKillItFirst", { t: t.name, turn: t.summon.turn }), enemy: t.id });
    if (t.allyStrength > 0 && uniq.length > 1) rules.push({ pri: 80, code: "support", text: tr("plan.givesAlliesStrengthKillIt", { t: t.name, allyStrength: t.allyStrength }), enemy: t.id });
    // Меньше 4 Силы за цикл — не гонка: удары почти не растут.
    if (t.selfStrength >= RACE_STRENGTH) rules.push({ pri: 70, code: "scaling", text: tr("plan.raceStrengthOverTurns", { t: t.name, selfStrength: Math.round(t.selfStrength), CYCLETURNS: CYCLE_TURNS }), enemy: t.id });
    if (t.statuses >= 3) rules.push({ pri: 60, code: "statuses", text: tr("plan.statusesOverTurnsEndIt", { t: t.name, statuses: Math.round(t.statuses), CYCLETURNS: CYCLE_TURNS }), enemy: t.id });
    if (t.peak) {
      const hit = t.peak.hits > 1 ? `${t.peak.hits}×${Math.round(t.peak.damage / t.peak.hits)}` : `${t.peak.damage}`;
      rules.push({ pri: 50, code: "peak", text: tr("plan.peaksOnBlockAndWeak", { t: t.name, hit, turnWord: turnWord(t.peak.turn) }), enemy: t.id });
    }
    if (t.windows.length && !t.random) rules.push({ pri: 40, code: "windows", text: tr("plan.doesntAttackOnTurnsPlay", { t: t.name, windows: t.windows.slice(0, 3).join(", ") }), enemy: t.id });
  }
  rules.sort((a, b) => b.pri - a.pri);
  if (rules.length) {
    const { pri, ...r } = rules[0];
    return r;
  }
  // Особого плана не нужно — причина из чисел: ровные атаки, ход считает расчёт.
  const mean = uniq.reduce((s, t) => s + t.mean, 0);
  const anyRandom = uniq.some((t) => t.random);
  return {
    code: "plain",
    text: null,
    reason: tr("plan.steadyCycleDamagePerTurn", { extra: anyRandom ? tr("plan.withRandomness") : "", mean: Math.round(mean) })
  };
}

function loadEncounters() {
  try {
    return JSON.parse(fs.readFileSync(ENCOUNTERS_PATH, "utf8")).encounters || [];
  } catch {
    return [];
  }
}

// Встреча по живым врагам боя (набор классов монстров ⊆ состав встречи, лучшее совпадение).
function encounterForEnemies(enemies) {
  const ids = new Set((enemies || []).map((e) => String(e.id || "")));
  if (!ids.size) return null;
  let best = null;
  for (const enc of loadEncounters()) {
    const set = new Set(enc.monsters.map(monsterIdOf));
    let hit = 0;
    for (const id of ids) if (set.has(id)) hit += 1;
    if (hit !== ids.size) continue;
    const score = hit - set.size * 0.01;
    if (!best || score > best.score) best = { enc, score };
  }
  return best ? best.enc : null;
}

const planCache = new Map();
function scriptPlanFor(enemies, ascension = 0) {
  const enc = encounterForEnemies(enemies);
  if (!enc) return null;
  const key = `${enc.className}|${ascension}|${getLanguage()}`; // в плане — готовые тексты
  if (!planCache.has(key)) planCache.set(key, { encounter: enc.className, ...encounterPlan(enc, ascension) });
  return planCache.get(key);
}

// Покрытие: монстры (автомат точен / со случайностью / без модели) и встречи (план / «не нужен» / без).
function scriptCoverage() {
  const data = loadMoves();
  const monsters = { total: 0, exact: 0, random: 0, none: 0, dynamic: [], unknownConditions: [], noModel: [] };
  const condKnown = /^(!?\(?\(?\w+\)?base\.Creature\.Monster\)?\.)?!?\w+$|SlotName|CurrentHp|HasPower|GetAllyCount|[<>=]/;
  for (const [id, m] of Object.entries(data.monsters || {})) {
    monsters.total += 1;
    const states = Object.values(m.states);
    const broken = states.some((s) => (s.kind === "move" && s.next === null && !s.effects?.selfKill && !/EXPLODE/.test(s.id))
      || (s.kind !== "move" && (!s.branches.length || s.branches.some((b) => b.unparsed || !m.states[b.to]))));
    if (broken || !states.length) {
      monsters.none += 1;
      monsters.noModel.push(id);
      continue;
    }
    if (hasRandom(m)) monsters.random += 1;
    else monsters.exact += 1;
    for (const s of states) {
      if (s.kind === "move") {
        for (const it of s.intents) if ((it.damage && it.damage.expr) || (it.hits && it.hits.expr)) monsters.dynamic.push(`${id}.${s.id}`);
      }
      if (s.kind === "cond") for (const b of s.branches) if (!condKnown.test(b.cond)) monsters.unknownConditions.push(`${id}: ${b.cond}`);
    }
  }
  const encounters = loadEncounters().map((enc) => ({ encounter: enc.className, roomType: enc.roomType, ...encounterPlan(enc) }));
  return {
    monsters,
    encounters,
    withPlan: encounters.filter((e) => e.text).length,
    plain: encounters.filter((e) => e.code === "plain").length,
    without: encounters.filter((e) => e.code === "no_model").length
  };
}

module.exports = { monsterTraits, encounterPlan, encounterForEnemies, scriptPlanFor, scriptCoverage, walk };
