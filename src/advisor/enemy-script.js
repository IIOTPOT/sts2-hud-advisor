"use strict";
// Прогноз ходов врага на несколько ходов вперёд по его автомату из кода игры
// (data/generated-monster-moves.json, scripts/extract-monster-moves.js).
//
// Правила переходов — как в игре (MonsterMoveStateMachine):
//   ход → FollowUpState; случайная ветка — веса × запреты (CannotRepeat / CanRepeatXTimes: не больше
//   N подряд, UseOnlyOnce: раз за бой, cooldown: не в последних N ходах лога); условная ветка — первая
//   истинная. RNG игры не читаем: случайный переход — распределение по весам.
// Состояние — от мода ≥ 0.3.15 (enemy.script: state, followId, log, fields, slot); со старым модом —
// текущий ход (enemy.move) и лог из него одного, условия по полям монстра неизвестны (смесь веток).
// Урон будущих ходов: база (с Ascension) + Сила (текущая + прирост от своих ходов и Ritual) ×
// Слабость врага / Уязвимость игрока, пока они действуют; ход 0 — текущее намерение (числа мода).

const fs = require("fs");
const path = require("path");
const { tr } = require("./i18n");

const DATA_PATH = path.resolve(__dirname, "..", "..", "data", "generated-monster-moves.json");
let cache = null;

function loadMoves() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  } catch {
    cache = { monsters: {} };
  }
  return cache;
}

function machineOf(enemyId) {
  return loadMoves().monsters[String(enemyId || "")] || null;
}

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const asArray = (v) => (Array.isArray(v) ? v : []);
const powerKey = (id) => String(id || "").replace(/^POWER\./, "").replace(/_POWER$/, "");

function powerAmount(list, key) {
  return asArray(list).filter((p) => powerKey(p.id) === key).reduce((s, p) => s + num(p.amount), 0);
}

// Значение числа автомата при данном Ascension; null — динамика (зависит от состояния боя).
function valueAt(v, ascension) {
  if (!v || typeof v !== "object") return null;
  if (!Number.isFinite(v.base)) return null;
  if (Number.isFinite(v.ascLevel) && num(ascension) >= v.ascLevel) return v.asc;
  return v.base;
}

// Сон — счётчик: −1 в конце каждого хода врага (AsleepPower/SlumberPower.AfterSideTurnEnd), на нуле силы нет и
// ветка автомата будит. На старте боя — 3 (AfterAddedToRoom обоих монстров).
const SLEEP_POWERS = ["ASLEEP", "SLUMBER"];
const START_SLEEP = { "MONSTER.LAGAVULIN_MATRIARCH": { ASLEEP: 3 }, "MONSTER.SLUMBERING_BEETLE": { SLUMBER: 3 } };

// env через ended ходов врага: отсчитавший сон снят. sleep — {ASLEEP: n} (на начало отсчёта).
function envAfter(env, sleep, ended) {
  const done = SLEEP_POWERS.filter((key) => sleep && sleep[key] > 0 && sleep[key] - ended <= 0);
  if (!done.length) return env;
  return { ...env, powers: new Set([...env.powers].filter((key) => !done.includes(key))) };
}

// ---- условия ветвей ------------------------------------------------------------------------

function lowerFirst(s) {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

function fieldOf(fields, name) {
  if (!fields) return undefined;
  for (const k of [name, `_${lowerFirst(name)}`, lowerFirst(name)]) if (k in fields) return fields[k];
  return undefined;
}

// Свойства монстров, которые не поля (вычисляются из боя) — по коду игры.
const COMPUTED = {
  CanFabricate: (env) => env.teammatesAlive < 4,
  CanLay: (env) => env.teammatesAlive <= 3,
  "GetAllyCount()": (env) => env.teammatesAlive - 1
};

// C#-условие ветки → true/false/null (null — нужных данных нет).
function evalCondition(text, env) {
  let unknown = false;
  let js = String(text || "")
    .replace(/\(\((\w+)\)base\.Creature\.Monster\)\./g, "")
    .replace(/base\.Creature\.CurrentHp/g, "__hp")
    .replace(/base\.Creature\.MaxHp/g, "__maxHp")
    .replace(/base\.Creature\.SlotName/g, "__slot")
    .replace(/base\.Creature\.HasPower<(\w+)Power>\(\)/g, (all, p) => (env.powers.has(p.replace(/(?<!^)(?=[A-Z])/g, "_").toUpperCase()) ? "true" : "false"))
    .replace(/GetAllyCount\(\)/g, () => String(COMPUTED["GetAllyCount()"](env)));
  js = js.replace(/"[^"]*"|\b([A-Za-z_]\w*)\b/g, (name) => {
    if (name.startsWith("\"")) return name;
    if (["true", "false", "__hp", "__maxHp", "__slot"].includes(name)) return name;
    if (COMPUTED[name]) return String(COMPUTED[name](env));
    const v = fieldOf(env.fields, name);
    if (v === undefined) {
      unknown = true;
      return "null";
    }
    return JSON.stringify(v);
  });
  if (unknown) return null;
  if (/__slot/.test(js) && !env.slot) return null;
  try {
    const fn = Function("__hp", "__maxHp", "__slot", `"use strict";return (${js.replace(/(\w+)\s*\/\s*(\d+)/g, "Math.floor($1/$2)")});`);
    const r = fn(env.hp, env.maxHp, env.slot);
    return typeof r === "boolean" ? r : null;
  } catch {
    return null;
  }
}

// ---- веса случайных ветвей (RandomBranchState.GetStateWeight) -----------------------------

function weightOf(b, env) {
  if (Number.isFinite(b.weight)) return b.weight;
  const expr = b.weight && b.weight.expr;
  if (!expr) return 1;
  // (!CanSummon()) ? a : b — Two-Tailed Rat: призыв возможен, пока счётчики позволяют.
  const m = /^\(?(!?)(\w+)\(\)\)?\s*\?\s*([\d.]+)f?\s*:\s*\(?([\d.]+)f?(?:\s*\/\s*([\d.]+)f?)?\)?$/.exec(expr.replace(/\s+/g, " "));
  if (m) {
    const cond = summonable(m[2], env);
    if (cond === null) return null;
    const truth = m[1] === "!" ? !cond : cond;
    const elseVal = m[5] ? Number(m[4]) / Number(m[5]) : Number(m[4]);
    return truth ? Number(m[3]) : elseVal;
  }
  return null;
}

function summonable(name, env) {
  if (name !== "CanSummon") return null;
  const turns = fieldOf(env.fields, "TurnsUntilSummonable");
  const count = fieldOf(env.fields, "CallForBackupCount");
  if (turns === undefined || count === undefined) return null;
  return turns <= 0 && count < 3 && env.teammatesAlive < 4;
}

function repeatWeight(b, log, states) {
  const target = b.to;
  if (b.repeat === "UseOnlyOnce") return log.includes(target) ? 0 : 1;
  if (b.repeat === "CannotRepeat" || b.repeat === "CanRepeatXTimes") {
    const n = b.repeat === "CannotRepeat" ? 1 : Math.max(1, b.maxTimes);
    if (log.length < n) return 1;
    for (let k = 0; k < n; k += 1) if (log[log.length - 1 - k] !== target) return 1;
    return 0;
  }
  return 1;
}

function cooldownBlocked(b, log, machine) {
  if (!(b.cooldown > 0)) return false;
  const moves = log.filter((id) => machine.states[id]?.kind === "move");
  return moves.slice(-b.cooldown).includes(b.to);
}

// Распределение следующего хода из состояния id: [{move, p}].
function resolveState(id, machine, log, env, depth = 0) {
  const s = machine.states[id];
  if (!s || depth > 8) return [];
  if (s.kind === "move") return [{ move: id, p: 1 }];
  if (s.kind === "cond") {
    const out = [];
    let rest = 1;
    const open = [];
    for (const b of s.branches) {
      const r = evalCondition(b.cond, env);
      if (r === true) {
        open.push(b.to);
        break;
      }
      if (r === null) open.push(b.to);
    }
    if (!open.length) return [];
    // Первая истинная — наверняка; неизвестные до неё — поровну.
    for (const to of open) {
      const share = rest / open.length;
      for (const x of resolveState(to, machine, log, env, depth + 1)) out.push({ move: x.move, p: x.p * share });
    }
    return out;
  }
  if (s.kind === "random") {
    const ws = s.branches.map((b) => {
      const w = weightOf(b, env);
      const base = w === null ? 1 : w;
      if (cooldownBlocked(b, log, machine)) return 0;
      return repeatWeight(b, log, machine.states) * base;
    });
    const total = ws.reduce((a, b) => a + b, 0);
    if (total <= 0) return s.branches.length ? resolveState(s.branches[0].to, machine, log, env, depth + 1) : [];
    const out = [];
    s.branches.forEach((b, i) => {
      if (ws[i] <= 0) return;
      for (const x of resolveState(b.to, machine, log, env, depth + 1)) out.push({ move: x.move, p: x.p * ws[i] / total });
    });
    return out;
  }
  return [];
}

// ---- урон хода ------------------------------------------------------------------------------

const STATUS_KINDS = new Set(["status", "cardDebuff"]);

// Урон/удары, которые игра считает из состояния монстра (выражения автомата) — по коду игры:
//   CurrentPressureGunDamage / SteamEruptionDamage (Waterfall Giant) — поля _currentPressureGunDamage /
//   _steamEruptionDamage (мод 0.3.15); DreadDamage (The Forgotten) — 13 (15 на Deadly Enemies) + его Ловкость;
//   BaseMultiClawCount + ExtraMultiClawCount (Test Subject) — 3 + _extraMultiClawCount.
function dynamicValue(expr, env, ascension) {
  const f = env && env.fields;
  const fld = (name) => (f && Number.isFinite(f[name]) ? f[name] : null);
  switch (String(expr || "").trim()) {
    case "CurrentPressureGunDamage": return fld("_currentPressureGunDamage") ?? (num(ascension) >= 9 ? 23 : 20);
    case "SteamEruptionDamage": return fld("_steamEruptionDamage");
    case "DreadDamage": return (num(ascension) >= 9 ? 15 : 13) + num(env && env.dexterity);
    case "BaseMultiClawCount + ExtraMultiClawCount": return 3 + num(fld("_extraMultiClawCount"));
    default: return null;
  }
}

function moveInfo(machine, moveId, ascension, env = null) {
  const s = machine.states[moveId];
  if (!s || s.kind !== "move") return null;
  const attacks = [];
  let dynamic = false;
  const kinds = new Set();
  for (const it of s.intents) {
    kinds.add(it.kind);
    if (it.kind !== "attack") continue;
    const d = valueAt(it.damage, ascension) ?? (it.damage && it.damage.expr ? dynamicValue(it.damage.expr, env, ascension) : null);
    const h = valueAt(it.hits, ascension) ?? (it.hits && it.hits.expr ? dynamicValue(it.hits.expr, env, ascension) : null);
    if (d === null || h === null) dynamic = true;
    attacks.push({ damage: d, hits: h === null ? 1 : h, deathBlow: it.type === "DeathBlowIntent" });
  }
  const fx = s.effects || {};
  const selfStrength = asArray(fx.powers).filter((p) => p.target === "self" && p.power === "POWER.STRENGTH_POWER")
    .reduce((sum, p) => sum + num(valueAt(p.amount, ascension)), 0);
  const allyStrength = asArray(fx.powers).filter((p) => p.target === "ally" && p.power === "POWER.STRENGTH_POWER")
    .reduce((sum, p) => sum + num(valueAt(p.amount, ascension)), 0);
  const ritual = asArray(fx.powers).filter((p) => p.target === "self" && p.power === "POWER.RITUAL_POWER")
    .reduce((sum, p) => sum + num(valueAt(p.amount, ascension)), 0);
  const playerDebuffs = asArray(fx.powers).filter((p) => p.target === "player").map((p) => ({ power: p.power, amount: valueAt(p.amount, ascension) }));
  const block = asArray(fx.block).filter((b) => b.target === "self").reduce((sum, b) => sum + num(valueAt(b.amount, ascension)), 0);
  const statuses = asArray(fx.cards).reduce((sum, c) => sum + num(valueAt(c.count, ascension), 1), 0);
  return {
    id: moveId,
    attacks,
    dynamic,
    kinds: [...kinds],
    selfStrength,
    allyStrength,
    ritual,
    playerDebuffs,
    block,
    statuses: statuses || (s.intents.some((it) => STATUS_KINDS.has(it.kind)) ? num(valueAt(s.intents.find((it) => it.kind === "status")?.count, ascension), 1) : 0),
    summon: Boolean(fx.summon || fx.summonRandom || kinds.has("summon")),
    escape: Boolean(fx.escape || kinds.has("escape")),
    stun: kinds.has("stun") || kinds.has("sleep"),
    heal: Boolean(fx.heal || kinds.has("heal"))
  };
}

function hitDamage(base, strength, weak, vuln) {
  const raw = Math.max(0, base + strength);
  return Math.floor(raw * (weak ? 0.75 : 1) * (vuln ? 1.5 : 1));
}

// Уязвимость от хода врага на действии k (amount a): действует на его ходы k+1..k+a
// (накладывается в ход врага — первое снятие в конце раунда пропускается, как в игре).
function vulnFrom(info, k) {
  const v = info ? info.playerDebuffs.filter((d) => d.power === "POWER.VULNERABLE_POWER").reduce((s, d) => s + num(d.amount), 0) : 0;
  return v > 0 ? k + v : -1;
}

// ---- прогноз ------------------------------------------------------------------------------

const MAX_BRANCHES = 16;

// env: окружение врага (поля, HP, слот, живые союзники, силы); шаг — переход к следующему ходу.
function envOf(enemy, combat) {
  const script = enemy.script || null;
  const alive = asArray(combat?.enemies).filter((e) => num(e.hp) > 0).length || 1;
  return {
    fields: script ? script.fields : null,
    slot: script ? script.slot : null,
    hp: num(enemy.hp),
    maxHp: num(enemy.maxHp, num(enemy.hp)),
    teammatesAlive: alive,
    dexterity: powerAmount(enemy.powers, "DEXTERITY"),
    powers: new Set(asArray(enemy.powers).map((p) => powerKey(p.id)))
  };
}

// Ход 0 (текущее намерение) — из чисел мода; дальше — по автомату.
function intentNow(enemy) {
  let total = 0;
  let hits = 0;
  for (const it of asArray(enemy.intents)) {
    const d = num(it.damage);
    const h = Math.max(1, num(it.hits, 1));
    if (d > 0 || /attack/i.test(String(it.type || ""))) {
      total += d * h;
      hits += h;
    }
  }
  return { total, hits };
}

// forecast(enemy, combat, {turns, ascension}) → null | {
//   source: "script" | "move", exact: bool (без неизвестных условий/динамики),
//   turns: [ {k, dist:[{move, p, damage, hits, kinds, strength}], expected, max, attackChance, hits, certain} ] }
//   turns[0] — текущий ход (намерение мода), turns[1..] — следующие.
function forecast(enemy, combat, opts = {}) {
  const machine = machineOf(enemy?.id);
  const depth = Math.max(1, Math.min(4, num(opts.turns, 3)));
  const ascension = num(opts.ascension, 0);
  if (!machine || !enemy) return null;
  const script = enemy.script || null;
  const cur = script ? script.state : enemy.move;
  if (!cur) return null;
  const env = envOf(enemy, combat);
  const weakNow = powerAmount(enemy.powers, "WEAK");
  const vulnNow = powerAmount(combat?.player?.powers, "VULNERABLE");
  const growth = ["RITUAL", "TERRITORIAL", "HIGH_VOLTAGE"].reduce((s, k) => s + powerAmount(enemy.powers, k), 0);
  const now = intentNow(enemy);
  const turns = [{
    k: 0,
    dist: [{ move: cur, p: 1, damage: now.total, hits: now.hits, kinds: (moveInfo(machine, cur, ascension) || { kinds: [] }).kinds, strength: powerAmount(enemy.powers, "STRENGTH") }],
    expected: now.total,
    max: now.total,
    attackChance: now.total > 0 ? 1 : 0,
    hits: now.hits,
    certain: true
  }];
  let exact = Boolean(script);
  const log0 = script ? [...script.log] : [cur];
  // Ветви: {cur, log, strength, ritual, p, follow (id перехода текущего хода — от мода)}.
  const info0 = moveInfo(machine, cur, ascension, env);
  let branches = [{
    cur,
    log: log0,
    strength: powerAmount(enemy.powers, "STRENGTH") + (info0 ? info0.selfStrength : 0),
    ritual: growth + (info0 ? info0.ritual : 0),
    gone: Boolean(info0 && (info0.escape || machine.states[cur]?.effects?.selfKill)),
    p: 1,
    // Уязвимость игрока: последний ход врага (индекс), по которому она ещё действует.
    vulnUntil: Math.max(vulnNow - 1, vulnFrom(info0, 0)),
    follow: script && script.followId ? script.followId : null
  }];
  const sleep = Object.fromEntries(SLEEP_POWERS.map((key) => [key, powerAmount(enemy.powers, key)]));
  for (let k = 1; k <= depth - 1; k += 1) {
    const next = [];
    const envK = envAfter(env, sleep, k);
    for (const b of branches) {
      if (b.gone) {
        next.push({ ...b, move: null, info: null });
        continue;
      }
      const from = b.follow || machine.states[b.cur]?.next;
      let opts2 = [];
      if (typeof from === "string") {
        opts2 = resolveState(from, machine, b.log, envK);
        if (machine.states[from] && machine.states[from].kind !== "move") {
          // Неизвестные условия/веса — прогноз не точный.
          if (opts2.length > 1 && machine.states[from].kind === "cond") exact = false;
        }
      }
      if (!opts2.length) {
        exact = false;
        continue;
      }
      for (const o of opts2) {
        const info = moveInfo(machine, o.move, ascension, env);
        // Сила растёт после хода (бафф) и в конце хода врага (Ritual) — к следующему ходу.
        const strengthBefore = b.strength + b.ritual;
        next.push({
          cur: o.move,
          move: o.move,
          info,
          log: [...b.log, o.move],
          strengthAt: strengthBefore,
          strength: strengthBefore + (info ? info.selfStrength : 0),
          ritual: b.ritual + (info ? info.ritual : 0),
          gone: Boolean(info && info.escape),
          p: b.p * o.p,
          vulnAt: b.vulnUntil >= k,
          vulnUntil: Math.max(b.vulnUntil, vulnFrom(info, k)),
          follow: null
        });
      }
    }
    // Слияние одинаковых ветвей (тот же ход, хвост лога и сила).
    const merged = new Map();
    for (const b of next) {
      const key = `${b.move}|${b.log.slice(-3).join(",")}|${b.strength}|${b.gone}|${b.vulnUntil}`;
      const prev = merged.get(key);
      if (prev) prev.p += b.p;
      else merged.set(key, { ...b });
    }
    branches = [...merged.values()].sort((a, b) => b.p - a.p).slice(0, MAX_BRANCHES);
    const totalP = branches.reduce((s, b) => s + b.p, 0) || 1;
    const dist = [];
    for (const b of branches) {
      const info = b.info;
      let damage = 0;
      let hits = 0;
      if (info) {
        for (const a of info.attacks) {
          if (a.damage === null) {
            exact = false;
            // Динамический урон (Pressure Gun, Dread): оценка по текущему намерению, если это тот же ход.
            const same = b.move === cur ? now.total : 0;
            damage += same;
            hits += a.hits;
            continue;
          }
          const per = hitDamage(a.damage, b.strengthAt, weakNow > k, b.vulnAt);
          damage += per * a.hits;
          hits += a.hits;
        }
      }
      dist.push({ move: b.move, p: b.p / totalP, damage, hits, kinds: info ? info.kinds : [], strength: b.strengthAt, info });
    }
    const expected = dist.reduce((s, d) => s + d.p * d.damage, 0);
    turns.push({
      k,
      dist,
      expected,
      max: dist.length ? Math.max(...dist.map((d) => d.damage)) : 0,
      attackChance: dist.filter((d) => d.damage > 0).reduce((s, d) => s + d.p, 0),
      hits: dist.length ? Math.max(...dist.map((d) => d.hits)) : 0,
      certain: dist.length === 1
    });
  }
  return { source: script ? "script" : "move", exact, turns };
}

// Что делает ход без удара — ключ для текста (strings/plan.js: move*).
function moveKind(d) {
  const k = new Set(d.kinds || []);
  if (d.info?.escape || k.has("escape")) return "Escape";
  if (d.info?.summon || k.has("summon")) return "Summon";
  if (k.has("status") || k.has("cardDebuff")) return "Status";
  if (k.has("debuff")) return "Debuff";
  if (k.has("buff")) return "Buff";
  if (k.has("defend")) return "Defend";
  if (k.has("heal")) return "Heal";
  if (k.has("stun") || k.has("sleep")) return "Skip";
  return "None";
}

// Короткое описание хода для HUD: «3×12», «12», «бафф», «защита», «статусы», «призыв».
function moveText(d) {
  if (!d) return "";
  if (d.damage > 0) {
    const per = d.hits > 1 ? Math.round(d.damage / d.hits) : d.damage;
    return d.hits > 1 ? `${d.hits}×${per}` : `${d.damage}`;
  }
  return tr(`plan.move${moveKind(d)}`);
}

// Враг на следующий ход (для расчёта «следующего хода» — карта наверх колоды, выбор из колоды): ход —
// самый вероятный по автомату (урон — ожидаемый по всем вариантам, удары — у самого вероятного),
// лог продвинут, блок сброшен. Нет прогноза — враг как есть.
function advanceEnemy(enemy, combat, opts = {}) {
  const fc = forecast(enemy, combat, { turns: 2, ascension: opts.ascension });
  const t = fc && fc.turns[1];
  if (!t || !t.dist.length) return enemy;
  const top = t.dist[0];
  if (top.info && top.info.escape) return { ...enemy, hp: 0 };
  const hits = Math.max(1, top.hits || 1);
  const intents = t.expected > 0
    ? [{ type: "Attack", damage: Math.round(t.expected / hits), hits, total: Math.round(t.expected / hits) * hits }]
    : (top.kinds || []).map((k) => ({ type: k === "buff" ? "Buff" : k === "defend" ? "Defend" : k === "debuff" ? "Debuff" : "Unknown" }));
  const script = enemy.script
    ? { ...enemy.script, state: top.move, followId: null, log: [...enemy.script.log, top.move] }
    : null;
  return { ...enemy, block: 0, move: top.move, intents, followUp: null, script };
}

module.exports = {
  START_SLEEP, envAfter, advanceEnemy, loadMoves, machineOf, forecast, resolveState, evalCondition, moveInfo, moveKind, moveText, valueAt };
