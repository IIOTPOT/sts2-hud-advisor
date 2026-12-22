require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { simulationCount } = require("../src/advisor/advice/mod-combat");

// Одно и то же состояние → один и тот же совет: не зависит от скорости машины, часов и Math.random.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;

function run(file) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, file), "utf8"));
  snap.ts = TS;
  const before = simulationCount();
  const analysis = buildModAnalysis(interpretSnapshot(snap, { now: TS + 500 }), {});
  assert.ok(analysis?.advice, `${file}: advice`);
  return { advice: JSON.parse(JSON.stringify(analysis.advice)), runs: simulationCount() - before };
}

// Каждый взгляд на часы — ещё `step` мс: так расчёт выглядит на очень медленной машине.
function withClocks(step, random, fn) {
  const saved = { now: Date.now, perf: performance.now, hrtime: process.hrtime, cpu: process.cpuUsage, random: Math.random };
  let ticks = 0;
  const elapsed = () => { ticks += 1; return ticks * step; };
  Date.now = () => TS + elapsed();
  performance.now = elapsed;
  process.hrtime = Object.assign(() => [Math.floor(elapsed() / 1000), 0], { bigint: () => BigInt(elapsed()) * 1000000n });
  process.cpuUsage = () => ({ user: elapsed() * 1000, system: 0 });
  Math.random = () => random;
  try {
    return fn();
  } finally {
    Date.now = saved.now;
    performance.now = saved.perf;
    process.hrtime = saved.hrtime;
    process.cpuUsage = saved.cpu;
    Math.random = saved.random;
  }
}

for (const file of fs.readdirSync(FIXTURES).filter((f) => /^combat-.*\.json$/.test(f)).sort()) {
  test(`determinism/${file}: the same advice and the same amount of work on repeat, with slow clocks and another Math.random`, () => {
    const first = run(file);
    assert.deepEqual(run(file), first, "repeat");
    assert.deepEqual(withClocks(60000, 0, () => run(file)), first, "a minute per clock read, Math.random = 0");
    assert.deepEqual(withClocks(0, 0.999, () => run(file)), first, "stopped clocks, Math.random = 0.999");
  });
}
