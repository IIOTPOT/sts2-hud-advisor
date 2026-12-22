"use strict";

require("./helpers/ru");
// Прогноз ходов врага по автомату из кода игры (src/advisor/enemy-script.js).

const test = require("node:test");
const assert = require("node:assert/strict");
const { forecast, machineOf, loadMoves, evalCondition, moveText } = require("../src/advisor/enemy-script");

const combatOf = (enemies, playerPowers = []) => ({ enemies, player: { powers: playerPowers } });
const atk = (damage, hits = 1) => [{ type: "Attack", damage, hits }];

test("data: every monster has a machine with a reachable move from each state", () => {
  const data = loadMoves();
  assert.ok(data.count >= 117, `monsters: ${data.count}`);
  for (const [id, m] of Object.entries(data.monsters)) {
    for (const s of Object.values(m.states)) {
      if (s.kind === "move") {
        if (s.next === null) assert.ok(s.effects.selfKill || /EXPLODE/.test(s.id), `${id}.${s.id} without follow-up`);
        else assert.ok(typeof s.next === "string" && m.states[s.next], `${id}.${s.id} → ${JSON.stringify(s.next)}`);
      } else {
        assert.ok(s.branches.length, `${id}.${s.id} has branches`);
        for (const b of s.branches) assert.ok(m.states[b.to], `${id}.${s.id} → ${b.to}`);
      }
    }
  }
});

test("deterministic chain: Byrdonis swoop → peck → swoop (Territorial grows strength)", () => {
  const e = { id: "MONSTER.BYRDONIS", hp: 84, maxHp: 84, move: "SWOOP_MOVE", intents: atk(17), powers: [{ id: "POWER.TERRITORIAL_POWER", amount: 1 }] };
  const f = forecast(e, combatOf([e]));
  assert.equal(f.turns[1].dist.length, 1);
  assert.equal(f.turns[1].dist[0].move, "PECK_MOVE");
  assert.equal(f.turns[1].dist[0].hits, 3);
  assert.equal(f.turns[2].dist[0].move, "SWOOP_MOVE");
  assert.ok(f.turns[2].max > 17, "strength from Territorial");
});

test("weighted random branch: Fogmog after Swipe — Headbutt 60%, Swipe 40%", () => {
  const e = { id: "MONSTER.FOGMOG", hp: 74, maxHp: 74, move: "SWIPE_MOVE", intents: atk(8), powers: [],
    script: { state: "SWIPE_MOVE", followId: "BRANCH", log: ["ILLUSION_MOVE", "SWIPE_MOVE"], fields: {}, slot: null } };
  const f = forecast(e, combatOf([e]));
  const head = f.turns[1].dist.find((d) => d.move === "HEADBUTT_MOVE");
  assert.ok(Math.abs(head.p - 0.6) < 1e-9);
  assert.equal(head.damage, 15, "14 + 1 strength from Swipe");
  assert.equal(f.source, "script");
  assert.equal(f.exact, true);
});

test("cannot repeat: Exoskeleton after Skitter will not Skitter again", () => {
  const e = { id: "MONSTER.EXOSKELETON", hp: 20, maxHp: 20, move: "SKITTER_MOVE", intents: atk(1, 3), powers: [],
    script: { state: "SKITTER_MOVE", followId: "RAND", log: ["SKITTER_MOVE"], fields: {}, slot: "first" } };
  const f = forecast(e, combatOf([e]));
  assert.deepEqual(f.turns[1].dist.map((d) => d.move), ["MANDIBLES_MOVE"]);
});

test("conditional branch from monster fields: Knowledge Demon's curse counter", () => {
  const base = { id: "MONSTER.KNOWLEDGE_DEMON", hp: 300, maxHp: 300, move: "PONDER_MOVE", intents: atk(11), powers: [] };
  const early = { ...base, script: { state: "PONDER_MOVE", followId: "CurseOfKnowledgeBranch", log: ["PONDER_MOVE"], fields: { _curseOfKnowledgeCounter: 1 }, slot: null } };
  const late = { ...base, script: { ...early.script, fields: { _curseOfKnowledgeCounter: 3 } } };
  assert.equal(forecast(early, combatOf([early])).turns[1].dist[0].move, "CURSE_OF_KNOWLEDGE_MOVE");
  assert.equal(forecast(late, combatOf([late])).turns[1].dist[0].move, "SLAP_MOVE");
  // Без полей (старый мод) — условие неизвестно: обе ветки, прогноз не точный.
  const old = forecast(base, combatOf([base]));
  assert.equal(old.turns[1].dist.length, 2);
  assert.equal(old.exact, false);
});

test("enemy Vulnerable on the player carries into the next hit (Test Subject: Skull Bash → Bite ×1.5)", () => {
  const e = { id: "MONSTER.TEST_SUBJECT", hp: 100, maxHp: 100, move: "SKULL_BASH_MOVE", intents: atk(14), powers: [] };
  const f = forecast(e, combatOf([e]));
  assert.equal(f.turns[1].dist[0].move, "BITE_MOVE");
  assert.equal(f.turns[1].dist[0].damage, 30);
});

test("escape: Thieving Hopper after Nab escapes — nothing after", () => {
  const e = { id: "MONSTER.THIEVING_HOPPER", hp: 30, maxHp: 30, move: "NAB_MOVE", intents: atk(10), powers: [] };
  const f = forecast(e, combatOf([e]));
  assert.equal(f.turns[1].dist[0].move, "ESCAPE_MOVE");
  assert.equal(moveText(f.turns[1].dist[0]), "сбежит");
  assert.equal(f.turns[2].max, 0);
});

test("stun from a power: the move after STUNNED comes from the mod's followId", () => {
  const e = { id: "MONSTER.TERROR_EEL", hp: 40, maxHp: 140, move: "STUNNED", intents: [{ type: "Stun" }], powers: [],
    script: { state: "STUNNED", followId: "TERROR_MOVE", log: ["CRASH_MOVE", "THRASH_MOVE"], fields: {}, slot: null } };
  const f = forecast(e, combatOf([e]));
  assert.equal(f.turns[1].dist[0].move, "TERROR_MOVE");
  assert.equal(f.turns[2].dist[0].move, "CRASH_MOVE");
});

test("ascension numbers: Deadly Enemies raises damage", () => {
  const e = { id: "MONSTER.BYRDONIS", hp: 84, maxHp: 84, move: "PECK_MOVE", intents: atk(3, 3), powers: [] };
  const low = forecast(e, combatOf([e]), { ascension: 0 }).turns[1].max;
  const high = forecast(e, combatOf([e]), { ascension: 10 }).turns[1].max;
  assert.ok(high > low, `${high} > ${low}`);
});

test("conditions: slot, HP threshold, powers", () => {
  const env = { fields: { _hasBeetleCharged: false }, slot: "second", hp: 40, maxHp: 100, teammatesAlive: 2, powers: new Set(["ASLEEP"]) };
  assert.equal(evalCondition('base.Creature.SlotName == "second"', env), true);
  assert.equal(evalCondition("!HasBeetleCharged && base.Creature.CurrentHp < base.Creature.MaxHp / 2", env), true);
  assert.equal(evalCondition("base.Creature.HasPower<AsleepPower>()", env), true);
  assert.equal(evalCondition("CanFabricate", env), true);
  assert.equal(evalCondition("Unknown > 2", env), null);
});

test("unknown monster or move → null forecast, no crash", () => {
  assert.equal(forecast({ id: "MONSTER.NOPE", move: "X" }, combatOf([])), null);
  assert.equal(machineOf("MONSTER.NOPE"), null);
});

test("damage the game computes from monster state: Waterfall Giant's Pressure Gun from its field, Test Subject's claws", () => {
  const giant = { id: "MONSTER.WATERFALL_GIANT", hp: 200, maxHp: 250, move: "SIPHON_MOVE", intents: [{ type: "Heal" }], powers: [],
    script: { state: "SIPHON_MOVE", followId: "PRESSURE_GUN_MOVE", log: ["SIPHON_MOVE"], fields: { _currentPressureGunDamage: 30 }, slot: null } };
  assert.equal(forecast(giant, combatOf([giant])).turns[1].dist[0].damage, 30);
  const subject = { id: "MONSTER.TEST_SUBJECT", hp: 100, maxHp: 100, move: "MULTI_CLAW_MOVE", intents: atk(9, 4), powers: [],
    script: { state: "MULTI_CLAW_MOVE", followId: "MULTI_CLAW_MOVE", log: ["MULTI_CLAW_MOVE"], fields: { _extraMultiClawCount: 2 }, slot: null } };
  assert.equal(forecast(subject, combatOf([subject])).turns[1].dist[0].hits, 5);
});

test("sleep counts down: the Matriarch on her last Asleep turn slashes next, with 3 left she sleeps on", () => {
  const boss = (amount) => ({ id: "MONSTER.LAGAVULIN_MATRIARCH", hp: 222, maxHp: 222, move: "SLEEP_MOVE", intents: [{ type: "Sleep" }],
    powers: [{ id: "POWER.ASLEEP_POWER", amount }],
    script: { state: "SLEEP_MOVE", followId: "SLEEP_BRANCH", log: ["SLEEP_MOVE"], fields: {}, slot: null } });
  const moves = (amount) => forecast(boss(amount), combatOf([boss(amount)])).turns.map((t) => t.dist[0].move);
  assert.deepEqual(moves(1), ["SLEEP_MOVE", "SLASH_MOVE", "DISEMBOWEL_MOVE"]);
  assert.deepEqual(moves(2), ["SLEEP_MOVE", "SLEEP_MOVE", "SLASH_MOVE"]);
  assert.deepEqual(moves(3), ["SLEEP_MOVE", "SLEEP_MOVE", "SLEEP_MOVE"]);
});
