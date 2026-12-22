#!/usr/bin/env node
"use strict";
// Сверка автоматов ходов монстров (data/generated-monster-moves.json) с реальными боями из логов игры.
// Логи только читаются; в вывод идут только сводные числа и id ходов (без содержимого логов).
//
// Запуск: node scripts/check-monster-moves-log.js [<папка логов>]
//   по умолчанию ~/Library/Application Support/SlayTheSpire2/logs (godot*.log)
//
// Разбор: бой — от «Creating NCombatRoom with mode=ActiveCombat encounter=…»; ход врагов — подряд идущие
// «Monster X performing move Y» до действия игрока; одинаковые монстры в ходе нумеруются по порядку.
// Переход a → b точен, если b достижим из a по автомату с учётом лога (запреты повтора, кулдауны);
// условия, которых нет в логе (поля монстра), считаются неизвестными (любая ветка допустима).
// Синтетические ходы (STUNNED, REVIVE_MOVE — оглушение/воскрешение через SetMoveImmediate) пропускаются:
// после них игра возвращается к прерванному ходу.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { machineOf, resolveState, START_SLEEP, envAfter } = require("../src/advisor/enemy-script");

const SYNTHETIC = new Set(["STUNNED", "REVIVE_MOVE"]);

function parseLogs(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^godot.*\.log$/.test(f)).sort();
  const fights = [];
  for (const f of files) {
    let fight = null;
    let block = null;
    const lines = fs.readFileSync(path.join(dir, f), "utf8").split(/\r?\n/);
    for (const line of lines) {
      const enc = /Creating NCombatRoom with mode=ActiveCombat encounter=(\w+)/.exec(line);
      if (enc) {
        fight = { encounter: enc[1], turns: [] };
        fights.push(fight);
        block = null;
        continue;
      }
      if (!fight) continue;
      const mv = /Monster (\w+) performing move (\w+)/.exec(line);
      if (mv) {
        if (!block) {
          block = [];
          fight.turns.push(block);
        }
        block.push({ id: `MONSTER.${mv[1]}`, move: mv[2] });
        continue;
      }
      if (/\bPlayer \d+ /.test(line)) block = null;
    }
  }
  return fights;
}

function sequences(fight) {
  const seqs = new Map();
  for (const turn of fight.turns) {
    const seen = new Map();
    for (const a of turn) {
      const n = seen.get(a.id) || 0;
      seen.set(a.id, n + 1);
      const key = `${a.id}#${n}`;
      if (!seqs.has(key)) seqs.set(key, { id: a.id, moves: [], shared: false });
      seqs.get(key).moves.push(a.move);
    }
  }
  // Несколько одинаковых монстров: ходы приписаны по порядку в ходе — после смерти одного порядок сдвигается.
  for (const turn of fight.turns) {
    const ids = turn.map((a) => a.id);
    for (const id of ids) if (ids.indexOf(id) !== ids.lastIndexOf(id)) for (const q of seqs.values()) if (q.id === id) q.shared = true;
  }
  return [...seqs.values()];
}

function check(dir) {
  const fights = parseLogs(dir);
  const stats = { fights: fights.length, transitions: 0, ok: 0, external: 0, bad: [], sharedBad: [], unknownMonster: new Set(), unknownMove: new Set(), monsters: new Set() };
  for (const fight of fights) {
    for (const seq of sequences(fight)) {
      const machine = machineOf(seq.id);
      if (!machine) {
        stats.unknownMonster.add(seq.id);
        continue;
      }
      stats.monsters.add(seq.id);
      const external = new Set((machine.externalBy || []).map((x) => x.move));
      const afterSynthetic = new Set();
      const moves = [];
      for (const m of seq.moves) {
        if (SYNTHETIC.has(m)) afterSynthetic.add(moves.length);
        else moves.push(m);
      }
      const log = [];
      for (let i = 0; i < moves.length; i += 1) {
        const b = moves[i];
        if (!machine.states[b]) {
          stats.unknownMove.add(`${seq.id}.${b}`);
          log.push(b);
          continue;
        }
        if (i > 0) {
          const a = moves[i - 1];
          const from = machine.states[a]?.next;
          stats.transitions += 1;
          const env = { fields: null, slot: null, hp: 1, maxHp: 1, teammatesAlive: 1, powers: new Set(Object.keys(START_SLEEP[seq.id] || {})) };
          const opts = typeof from === "string" ? resolveState(from, machine, log, envAfter(env, START_SLEEP[seq.id], i)) : [];
          if (opts.some((o) => o.move === b && o.p > 0)) stats.ok += 1;
          else if (external.has(b) || afterSynthetic.has(i) || external.has(a)) stats.external += 1;
          else (seq.shared ? stats.sharedBad : stats.bad).push(`${fight.encounter}: ${seq.id} ${a} → ${b} (автомат: ${opts.map((o) => o.move).join("/") || "нет"})`);
        }
        log.push(b);
      }
    }
  }
  return stats;
}

function main() {
  const dir = process.argv[2] || path.join(os.homedir(), "Library", "Application Support", "SlayTheSpire2", "logs");
  if (!fs.existsSync(dir)) {
    console.log(`нет папки логов: ${dir}`);
    return;
  }
  const s = check(dir);
  console.log(`боёв: ${s.fights}, монстров (видов): ${s.monsters.size}, переходов: ${s.transitions}, по автомату: ${s.ok}, внешних (оглушение/смерть/воскрешение): ${s.external}, расхождений: ${s.bad.length}, сомнительных (одинаковые монстры, приписка по порядку): ${s.sharedBad.length}`);
  for (const b of s.bad) console.log(`  расхождение: ${b}`);
  for (const b of s.sharedBad) console.log(`  одинаковые монстры: ${b}`);
  for (const m of s.unknownMonster) console.log(`  нет автомата: ${m}`);
  for (const m of s.unknownMove) console.log(`  неизвестный ход: ${m}`);
}

if (require.main === module) main();

module.exports = { parseLogs, sequences, check };
