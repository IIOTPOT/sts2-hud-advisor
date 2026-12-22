#!/usr/bin/env node
"use strict";
// Скрипты ходов монстров из декомпиляции sts2.dll (только чтение): автомат MonsterMoveStateMachine
// каждого монстра — ходы (намерения с числами, эффекты), переходы (FollowUpState), случайные ветки
// (веса, запрет повтора, кулдаун, «только раз») и условные ветки (текст условия), стартовый ход.
//
// Декомпиляция (один раз): ilspycmd -p -o <dir> <...>/sts2.dll
// Запуск: node scripts/extract-monster-moves.js <decompiled-dir> [out.json]
//   (npm run build:monster-moves -- <decompiled-dir>)
// Пишет data/generated-monster-moves.json; src/advisor/enemy-script.js прогнозирует по нему ходы врагов.
// Числа: base — без Ascension, asc — с уровнем ascLevel (AscensionHelper.GetValueIfAscension).

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const ASC_LEVELS = {
  None: 0, SwarmingElites: 1, WearyTraveler: 2, Poverty: 3, TightBelt: 4, AscendersBane: 5,
  Inflation: 6, Scarcity: 7, ToughEnemies: 8, DeadlyEnemies: 9, DoubleBoss: 10
};

const asArray = (v) => (Array.isArray(v) ? v : []);

function monsterId(cls) {
  return `MONSTER.${cls.replace(/(?<!^)(?=[A-Z])/g, "_").toUpperCase()}`;
}
function powerId(cls) {
  return `POWER.${cls.replace(/(?<!^)(?=[A-Z])/g, "_").toUpperCase()}_POWER`;
}

// Блок в фигурных скобках, начиная с первой «{» после позиции from.
function braceBlock(src, from) {
  const start = src.indexOf("{", from);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  return null;
}

// Разбить по разделителю на верхнем уровне скобок (строки в кавычках не делим).
function splitTop(text, sep) {
  const out = [];
  let depth = 0;
  let cur = "";
  let quote = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\"" && text[i - 1] !== "\\") quote = !quote;
    if (!quote) {
      if ("({[".includes(ch)) depth += 1;
      else if (")}]".includes(ch)) depth -= 1;
      else if (ch === sep && depth === 0) {
        out.push(cur.trim());
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Снять внешние скобки «( … )», если они охватывают всё выражение.
function unwrap(expr) {
  let e = expr.trim();
  for (;;) {
    if (!e.startsWith("(")) return e;
    let depth = 0;
    let closes = -1;
    for (let i = 0; i < e.length; i += 1) {
      if (e[i] === "(") depth += 1;
      else if (e[i] === ")") {
        depth -= 1;
        if (depth === 0) {
          closes = i;
          break;
        }
      }
    }
    if (closes !== e.length - 1) return e;
    e = e.slice(1, -1).trim();
  }
}

// Свойства класса (и его базовых классов из той же папки): int/decimal X => expr;
function readClass(folder, cls, seen = new Set()) {
  const file = path.join(folder, `${cls}.cs`);
  if (seen.has(cls) || !fs.existsSync(file)) return { src: "", chain: [] };
  seen.add(cls);
  const src = fs.readFileSync(file, "utf8");
  const base = new RegExp(`class\\s+${cls}\\s*:\\s*(\\w+)`).exec(src);
  if (base && base[1] !== "MonsterModel") {
    const parent = readClass(folder, base[1], seen);
    return { src: `${src}\n${parent.src}`, chain: [cls, ...parent.chain], own: src };
  }
  return { src, chain: [cls], own: src };
}

function propsOf(src) {
  const props = {};
  const re = /\b(?:int|decimal|float)\s+(\w+)\s*=>\s*([^;]+);/g;
  let m;
  while ((m = re.exec(src))) if (!(m[1] in props)) props[m[1]] = m[2].trim();
  // const int X = 5;
  const reConst = /\bconst\s+(?:int|decimal|float)\s+(\w+)\s*=\s*([^;]+);/g;
  while ((m = reConst.exec(src))) if (!(m[1] in props)) props[m[1]] = m[2].trim();
  return props;
}

// Число из выражения: {base, asc, ascLevel} или {expr} (динамика: зависит от состояния боя).
function resolveNum(expr, props, depth = 0) {
  if (expr === undefined || expr === null) return null;
  let e = unwrap(String(expr)).replace(/^\(\)\s*=>\s*/, "").trim();
  e = unwrap(e);
  if (depth > 6) return { expr: e };
  const lit = /^(-?\d+(?:\.\d+)?)[mfMF]?$/.exec(e);
  if (lit) return { base: Number(lit[1]), asc: Number(lit[1]) };
  const asc = /^AscensionHelper\.GetValueIfAscension\(\s*AscensionLevel\.(\w+)\s*,\s*([^,]+),\s*([^)]+)\)$/.exec(e);
  if (asc) {
    const a = resolveNum(asc[2], props, depth + 1);
    const b = resolveNum(asc[3], props, depth + 1);
    if (a && b && Number.isFinite(a.base) && Number.isFinite(b.base)) {
      return { base: b.base, asc: a.asc, ascLevel: ASC_LEVELS[asc[1]] ?? null };
    }
    return { expr: e };
  }
  const neg = /^-\s*(\w+)$/.exec(e);
  if (neg && props[neg[1]] !== undefined) {
    const v = resolveNum(props[neg[1]], props, depth + 1);
    if (v && Number.isFinite(v.base)) return { ...v, base: -v.base, asc: -v.asc };
  }
  if (/^\w+$/.test(e) && props[e] !== undefined) return resolveNum(props[e], props, depth + 1);
  // Арифметика из литералов и известных свойств: X * 2, X + Y.
  if (/^[\w\s+\-*/().]+$/.test(e)) {
    let ascLevel = null;
    const sub = (which) => e.replace(/\b[A-Za-z_]\w*\b/g, (name) => {
      if (props[name] === undefined) return "NaN";
      const v = resolveNum(props[name], props, depth + 1);
      if (!v || !Number.isFinite(v.base)) return "NaN";
      if (v.ascLevel !== undefined && v.ascLevel !== null) ascLevel = v.ascLevel;
      return String(which === "asc" ? v.asc : v.base);
    }).replace(/(\d)[mfMF]\b/g, "$1");
    try {
      const b = Function(`"use strict";return (${sub("base")});`)();
      const a = Function(`"use strict";return (${sub("asc")});`)();
      if (Number.isFinite(b) && Number.isFinite(a)) {
        const out = { base: Math.floor(b) === b ? b : Math.floor(b), asc: Math.floor(a) === a ? a : Math.floor(a) };
        if (ascLevel !== null) out.ascLevel = ascLevel;
        return out;
      }
    } catch {
      // не арифметика — динамика
    }
  }
  return { expr: e };
}

const INTENT_KIND = {
  SingleAttackIntent: "attack", MultiAttackIntent: "attack", DeathBlowIntent: "attack",
  BuffIntent: "buff", DebuffIntent: "debuff", DefendIntent: "defend", StatusIntent: "status",
  CardDebuffIntent: "cardDebuff", HealIntent: "heal", SummonIntent: "summon", EscapeIntent: "escape",
  StunIntent: "stun", SleepIntent: "sleep", HiddenIntent: "hidden"
};

function parseIntent(expr, props) {
  const m = /^new\s+(\w+Intent)\s*\(([\s\S]*)\)$/.exec(expr.trim());
  if (!m) return null;
  const args = m[2].trim() ? splitTop(m[2], ",") : [];
  const it = { type: m[1], kind: INTENT_KIND[m[1]] || "other" };
  if (m[1] === "SingleAttackIntent" || m[1] === "DeathBlowIntent") {
    it.damage = resolveNum(args[0], props);
    it.hits = { base: 1, asc: 1 };
  } else if (m[1] === "MultiAttackIntent") {
    it.damage = resolveNum(args[0], props);
    it.hits = resolveNum(args[1], props);
  } else if (m[1] === "StatusIntent") {
    it.count = resolveNum(args[0], props);
  }
  return it;
}

// Эффекты хода — из тела метода, который ход вызывает.
function moveEffects(src, fn, props) {
  if (!fn) return {};
  const re = new RegExp(`Task\\s+${fn}\\s*\\(`);
  const m = re.exec(src);
  if (!m) return {};
  const body = braceBlock(src, m.index) || "";
  const fx = {};
  // Локальные числа хода: int strengthAmount = AscensionHelper.GetValueIfAscension(…);
  props = { ...props };
  const reLocal = /\b(?:int|decimal)\s+(\w+)\s*=\s*([^;]+);/g;
  let loc;
  while ((loc = reLocal.exec(body))) if (!(loc[1] in props)) props[loc[1]] = loc[2].trim();
  const powers = [];
  const rePow = /PowerCmd\.Apply<(\w+)Power>\(([^;]*)\);/g;
  let p;
  while ((p = rePow.exec(body))) {
    const args = splitTop(p[2], ",");
    const target = (args[1] || "").trim();
    const who = target === "base.Creature" ? "self" : /^targets?$|target\b|player/i.test(target) ? "player" : "ally";
    powers.push({ power: powerId(p[1]), target: who, amount: resolveNum(args[2], props) });
  }
  if (powers.length) fx.powers = powers;
  const reBlock = /CreatureCmd\.GainBlock\(([^,]+),\s*([^,]+),/g;
  while ((p = reBlock.exec(body))) {
    const who = p[1].trim() === "base.Creature" ? "self" : "ally";
    (fx.block = fx.block || []).push({ target: who, amount: resolveNum(p[2], props) });
  }
  const reCards = /CardPileCmd\.AddToCombatAndPreview<(\w+)>\(\s*[^,]+,\s*PileType\.(\w+),\s*([^,]+),/g;
  while ((p = reCards.exec(body))) (fx.cards = fx.cards || []).push({ card: p[1], pile: p[2], count: resolveNum(p[3], props) });
  if (/CardPileCmd\.AddGeneratedCardToCombat/.test(body)) fx.generatedCards = true;
  const reAdd = /CreatureCmd\.Add<(\w+)>\(/g;
  while ((p = reAdd.exec(body))) (fx.summon = fx.summon || []).push(monsterId(p[1]));
  if (/CreatureCmd\.Add\(/.test(body)) fx.summonRandom = true;
  if (/CreatureCmd\.Escape\(/.test(body)) fx.escape = true;
  if (/CreatureCmd\.Heal\(/.test(body)) fx.heal = true;
  if (/CreatureCmd\.Kill\(\s*base\.Creature/.test(body)) fx.selfKill = true;
  if (/CreatureCmd\.Stun\(/.test(body)) fx.stun = true;
  if (/SetMaxAndCurrentHp|SetMaxHp/.test(body)) fx.setHp = true;
  if (/PowerCmd\.Remove/.test(body)) fx.removesPower = true;
  if (/SetMoveImmediate/.test(body)) fx.forcesMove = true;
  return fx;
}

const REPEAT = new Set(["CannotRepeat", "CanRepeatForever", "UseOnlyOnce", "CanRepeatXTimes"]);

function parseWeight(arg, props) {
  if (arg === undefined) return 1;
  const v = resolveNum(arg, props);
  if (v && Number.isFinite(v.base)) return v.base;
  return { expr: unwrap(String(arg)).replace(/^\(\)\s*=>\s*/, "").trim() };
}

function parseBranch(args, props) {
  // Перегрузки RandomBranchState.AddBranch (см. игру):
  //   (s, cooldown, repeatType[, w]) | (s, cooldown, maxRepeats, w) | (s, maxRepeats[, w]) | (s, repeatType[, w])
  const a = args.slice(1);
  const isInt = (x) => x !== undefined && /^\d+$/.test(x.trim());
  const rep = (x) => {
    const m = /MoveRepeatType\.(\w+)/.exec(x || "");
    return m && REPEAT.has(m[1]) ? m[1] : null;
  };
  const b = { cooldown: 0, repeat: "CanRepeatForever", maxTimes: 0, weight: 1 };
  if (isInt(a[0]) && rep(a[1])) {
    b.cooldown = Number(a[0]);
    b.repeat = rep(a[1]);
    b.weight = parseWeight(a[2], props);
  } else if (isInt(a[0]) && isInt(a[1])) {
    b.cooldown = Number(a[0]);
    b.repeat = "CanRepeatXTimes";
    b.maxTimes = Number(a[1]);
    b.weight = parseWeight(a[2], props);
  } else if (isInt(a[0])) {
    b.repeat = "CanRepeatXTimes";
    b.maxTimes = Number(a[0]);
    b.weight = parseWeight(a[1], props);
  } else if (rep(a[0])) {
    b.repeat = rep(a[0]);
    b.weight = parseWeight(a[1], props);
  } else {
    b.unparsed = args.join(", ");
  }
  return b;
}

// Символьный разбор GenerateMoveStateMachine: переменные → состояния, присваивания FollowUpState,
// AddBranch/AddState, стартовое состояние.
function parseMachine(body, src, props) {
  const vars = {}; // имя переменной/свойства → id состояния
  const states = {};
  const notes = [];
  let initial = null;

  const evalExpr = (raw) => {
    let e = unwrap(raw);
    // Приведение типа: (MoveState)(expr) / (RandomBranchState)(…)
    const cast = /^\((?:MoveState|RandomBranchState|ConditionalBranchState|MonsterState)\)\s*([\s\S]+)$/.exec(e);
    if (cast) return evalExpr(cast[1]);
    // Присваивание как выражение: a.FollowUpState = expr (вложенные — справа налево).
    const asg = /^([\w.]+?)\.FollowUpState\s*=\s*([\s\S]+)$/.exec(e);
    if (asg) {
      const target = evalExpr(asg[2]);
      setFollow(asg[1], target);
      return target;
    }
    const plain = /^(\w+)\s*=\s*([\s\S]+)$/.exec(e);
    if (plain && !/^new\b/.test(e)) {
      const target = evalExpr(plain[2]);
      vars[plain[1]] = target;
      return target;
    }
    const mv = /^new\s+MoveState\s*\(([\s\S]*?)\)\s*(\{([\s\S]*)\})?$/.exec(e);
    if (mv) {
      const args = splitTop(mv[1], ",");
      const id = JSON.parse(args[0]);
      const fn = (args[1] || "").trim();
      const intents = args.slice(2).map((x) => parseIntent(x, props)).filter(Boolean);
      states[id] = { kind: "move", id, intents, next: null, effects: moveEffects(src, fn, props) };
      if (mv[3]) {
        for (const part of splitTop(mv[3], ",")) {
          const kv = /^(\w+)\s*=\s*([\s\S]+)$/.exec(part);
          if (!kv) continue;
          if (kv[1] === "MustPerformOnceBeforeTransitioning") states[id].mustPerformOnce = kv[2].trim() === "true";
          if (kv[1] === "FollowUpState") states[id].next = evalExpr(kv[2]);
        }
      }
      return id;
    }
    const rb = /^new\s+RandomBranchState\s*\(\s*"([^"]+)"\s*\)$/.exec(e);
    if (rb) {
      states[rb[1]] = { kind: "random", id: rb[1], branches: [] };
      return rb[1];
    }
    const cb = /^new\s+ConditionalBranchState\s*\(\s*"([^"]+)"\s*\)$/.exec(e);
    if (cb) {
      states[cb[1]] = { kind: "cond", id: cb[1], branches: [] };
      return cb[1];
    }
    // Тернарный выбор (стартовое состояние зависит от слота/флага).
    const tern = splitTop(e, "?");
    if (tern.length === 2) {
      const [a, b] = splitTop(tern[1], ":");
      return { choice: [evalExpr(a), evalExpr(b)].flat(), cond: tern[0].trim() };
    }
    if (/^\w+$/.test(e) && vars[e] !== undefined) return vars[e];
    return { unknown: e };
  };

  const setFollow = (lhs, target) => {
    const id = vars[lhs];
    if (typeof id === "string" && states[id]) states[id].next = target;
    else notes.push(`follow of unknown ${lhs}`);
  };

  // Операторы: if/else разворачиваем в оба варианта (обе ветки возможны в разных боях).
  const statements = [];
  const collect = (text) => {
    for (let st of splitTop(text, ";")) {
      for (;;) {
        st = st.trim();
        const head = /^(if\s*\(|else\b)/.exec(st);
        if (head) {
          if (head[1].startsWith("if")) {
            let depth = 0;
            let i = st.indexOf("(");
            for (; i < st.length; i += 1) {
              if (st[i] === "(") depth += 1;
              else if (st[i] === ")" && --depth === 0) break;
            }
            notes.push(`if: ${st.slice(st.indexOf("(") + 1, i).trim()}`);
            st = st.slice(i + 1).trim();
          } else st = st.slice(4).trim();
          continue;
        }
        if (st.startsWith("{")) {
          const inner = braceBlock(st, 0);
          collect(inner);
          st = st.slice(inner.length + 2);
          continue;
        }
        break;
      }
      if (st) statements.push(st);
    }
  };
  collect(body);
  for (const st of statements) {
    if (!st || st.startsWith("List<MonsterState>") || /^list\.Add\(/.test(st)) continue;
    let m;
    const swRet = /^return\s+(\([\s\S]*?\))\s*switch\s*\{([\s\S]*)\}$/.exec(st);
    if (swRet) {
      const opts = splitTop(swRet[2], ",").map((arm) => {
        const mm = /MonsterMoveStateMachine\(\s*[^,]+,\s*(\w+)\s*\)/.exec(arm);
        return mm ? evalExpr(mm[1]) : null;
      }).filter(Boolean);
      initial = { choice: opts, cond: swRet[1] };
      continue;
    }
    if ((m = /^return\s+new\s+MonsterMoveStateMachine\(\s*(?:list|new\s+[^,]+\([^)]*\))\s*,\s*([\s\S]+)\)$/.exec(st))) {
      const sw = /switch\s*\{([\s\S]*)\}/.exec(m[1]);
      if (sw) {
        const opts = splitTop(sw[1], ",").map((arm) => evalExpr(arm.split("=>")[1] || ""));
        const v = { choice: opts.flat(), cond: m[1].split("switch")[0].trim() };
        initial = initial ? { choice: [...new Set([...(initial.choice || [initial]), ...v.choice])], cond: `${initial.cond || "if"} | ${v.cond}` } : v;
      } else {
        const v = evalExpr(m[1]);
        initial = initial ? { choice: [...new Set([...(initial.choice || [initial]), ...(v.choice || [v])])], cond: initial.cond || "if" } : v;
      }
      continue;
    }
    if ((m = /^return\s+([\s\S]+)$/.exec(st))) continue;
    if ((m = /^(\w+)\.AddBranch\(([\s\S]*)\)$/.exec(st))) {
      const args = splitTop(m[2], ",");
      const id = vars[m[1]];
      const to = evalExpr(args[0]);
      if (states[id]) states[id].branches.push({ to, ...parseBranch(args, props) });
      continue;
    }
    if ((m = /^(\w+)\.AddState\(([\s\S]*)\)$/.exec(st))) {
      const args = splitTop(m[2], ",");
      const id = vars[m[1]];
      const to = evalExpr(args[0]);
      const cond = (args[1] || "").replace(/^\(\)\s*=>\s*/, "").trim();
      if (states[id]) states[id].branches.push({ to, cond });
      continue;
    }
    if ((m = /^(?:MoveState|RandomBranchState|ConditionalBranchState|MonsterState|var)\s+(\w+)\s*=\s*([\s\S]+)$/.exec(st))) {
      vars[m[1]] = evalExpr(m[2]);
      continue;
    }
    if ((m = /^([\w.]+)\.FollowUpState\s*=\s*([\s\S]+)$/.exec(st))) {
      setFollow(m[1], evalExpr(m[2]));
      continue;
    }
    if ((m = /^(\w+)\s*=\s*([\s\S]+)$/.exec(st))) {
      vars[m[1]] = evalExpr(m[2]);
      continue;
    }
    notes.push(`skip: ${st.slice(0, 80)}`);
  }
  return { states, initial, notes };
}

function main() {
  const decomp = process.argv[2];
  if (!decomp) {
    console.error("usage: node scripts/extract-monster-moves.js <decompiled-dir> [out.json]");
    process.exit(2);
  }
  const out = process.argv[3] || path.join(ROOT, "data", "generated-monster-moves.json");
  const folder = path.join(decomp, "MegaCrit.Sts2.Core.Models.Monsters");
  const monsters = {};
  const problems = [];
  for (const file of fs.readdirSync(folder).filter((f) => f.endsWith(".cs")).sort()) {
    const cls = file.replace(/\.cs$/, "");
    const { src, own, chain } = readClass(folder, cls);
    if (/\babstract\s+class\b/.test(own || "")) continue;
    const at = src.indexOf("GenerateMoveStateMachine()");
    if (at < 0) continue;
    const body = braceBlock(src, at);
    if (!body) continue;
    const props = propsOf(src);
    const parsed = parseMachine(body, src, props);
    const id = monsterId(cls);
    const hp = { min: resolveNum(props.MinInitialHp, props), max: resolveNum(props.MaxInitialHp, props) };
    // Внешние переходы (не через автомат): SetMoveImmediate из кода монстра/его сил.
    const external = [];
    const reSet = /SetMoveImmediate\(\s*(\w+)/g;
    let m;
    while ((m = reSet.exec(src))) {
      const target = parsed.states[m[1]] ? m[1] : null;
      external.push(target || m[1]);
    }
    for (const s of Object.values(parsed.states)) {
      if (s.kind === "move" && s.next === null) problems.push(`${id}: ${s.id} has no follow-up`);
      if (s.kind !== "move" && !s.branches.length) problems.push(`${id}: ${s.id} has no branches`);
      for (const b of s.branches || []) if (b.unparsed) problems.push(`${id}: ${s.id} branch ${b.unparsed}`);
    }
    monsters[id] = {
      class: cls,
      base: chain.length > 1 ? chain.slice(1) : undefined,
      hp,
      initial: parsed.initial,
      states: parsed.states,
      external: external.length ? [...new Set(external)] : undefined,
      notes: parsed.notes.length ? parsed.notes : undefined
    };
  }
  // Переходы извне автомата — из сил (Shriek, Asleep, Burrowed, Flutter, Imbalanced, Reattach, Illusion,
  // Steam Eruption, Adaptable): CreatureCmd.Stun(…, "ХОД") / SetMoveImmediate / Trigger…State.
  const powersDir = path.join(decomp, "MegaCrit.Sts2.Core.Models.Powers");
  if (fs.existsSync(powersDir)) {
    for (const file of fs.readdirSync(powersDir).filter((f) => f.endsWith(".cs"))) {
      const psrc = fs.readFileSync(path.join(powersDir, file), "utf8");
      const pcls = file.replace(/\.cs$/, "");
      const targets = [];
      let m;
      const reStun = /CreatureCmd\.Stun\(\s*base\.Owner\s*(?:,\s*([^;]*))?\);/g;
      while ((m = reStun.exec(psrc))) {
        const args = m[1] ? splitTop(m[1], ",") : [];
        const last = args[args.length - 1] || "";
        const lit = /^"(\w+)"$/.exec(last.trim());
        const prop = /\(\((\w+)\)base\.Owner\.Monster\)\.(\w+)\.StateId/.exec(last);
        targets.push({ kind: "stun", move: lit ? lit[1] : null, monster: prop ? prop[1] : null, prop: prop ? prop[2] : null });
      }
      const reTrig = /\(\((\w+)\)[^)]*\)\.(Trigger\w+State)\(/g;
      while ((m = reTrig.exec(psrc))) targets.push({ kind: "trigger", monster: m[1], method: m[2] });
      if (/SetMoveImmediate/.test(psrc)) targets.push({ kind: "set", monster: /is\s+(\w+Segment)\b/.exec(psrc)?.[1] || null, move: /"(\w+_MOVE)"/.exec(psrc)?.[1] || null });
      if (!targets.length) continue;
      const pid = powerId(pcls.replace(/Power$/, ""));
      for (const [mid, rec] of Object.entries(monsters)) {
        const msrc = readClass(folder, rec.class).src;
        const usesPower = new RegExp(`\\b${pcls}\\b`).test(msrc);
        for (const t of targets) {
          const ownerMatch = t.monster ? (rec.class === t.monster || asArray(rec.base).includes(t.monster)) : usesPower;
          if (!ownerMatch) continue;
          let move = t.move;
          if (t.prop) move = Object.values(rec.states).find((st) => st.kind === "move" && msrc.includes(`${t.prop} = new MoveState("${st.id}"`))?.id || null;
          if (t.method) {
            const body = braceBlock(msrc, msrc.indexOf(`Task ${t.method}(`)) || "";
            const sm = /SetMoveImmediate\(\s*(\w+)/.exec(body);
            move = sm ? Object.values(rec.states).find((st) => msrc.includes(`${sm[1]} = new MoveState("${st.id}"`))?.id || null : null;
          }
          if (t.kind === "set" && !move && rec.states.DEAD_MOVE) move = "DEAD_MOVE";
          if (t.kind === "set" && pcls === "IllusionPower") move = "REVIVE_MOVE";
          rec.externalBy = rec.externalBy || [];
          if (!rec.externalBy.some((x) => x.power === pid && x.move === move)) {
            rec.externalBy.push({ power: pid, kind: t.kind, move: move || "STUNNED" });
          }
        }
      }
    }
  }
  // Внешние переходы самого монстра (смерть союзника и т. п.): SetMoveImmediate(XState).
  for (const rec of Object.values(monsters)) {
    const msrc = readClass(folder, rec.class).src;
    const re = /SetMoveImmediate\(\s*(\w+)/g;
    let m;
    while ((m = re.exec(msrc))) {
      const st = Object.values(rec.states).find((x) => msrc.includes(`${m[1]} = new MoveState("${x.id}"`));
      if (!st) continue;
      rec.externalBy = rec.externalBy || [];
      if (!rec.externalBy.some((x) => x.move === st.id)) rec.externalBy.push({ power: null, kind: "self", move: st.id });
    }
    delete rec.external;
  }
  const data = {
    schema: "sts2-monster-moves/1",
    source: "decompiled sts2.dll — MonsterModel.GenerateMoveStateMachine (read-only)",
    count: Object.keys(monsters).length,
    problems,
    monsters
  };
  fs.writeFileSync(out, `${JSON.stringify(data)}\n`);
  console.log(`monster moves: ${data.count} monsters → ${path.relative(ROOT, out)}; problems: ${problems.length}`);
  for (const p of problems) console.log(`  ${p}`);
}

if (require.main === module) main();

module.exports = { resolveNum, splitTop, parseMachine, propsOf };
