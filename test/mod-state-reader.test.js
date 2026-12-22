const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createModStateReader } = require("../src/advisor/mod-state-reader");
const { readModState } = require("../src/advisor/mod-bridge");
const { autoKey, createAutoRefresh } = require("../src/advisor/auto-hud");

// Авто-HUD читает снимок мода через stat: разбор — только когда мод записал новый файл
// (tmp + rename → новый inode). Результат тот же, что у readModState.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function tempState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mod-reader-"));
  const file = path.join(dir, "sts-hud-state.json");
  return {
    file,
    // Как пишет мод: tmp + rename.
    write(snap) {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(snap));
      fs.renameSync(`${file}.tmp`, file);
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test("mod-state-reader: same result as readModState, parse only on a new file", () => {
  const st = tempState();
  try {
    const ts = Date.now();
    const snap = { ...fixture("combat-block.json"), ts };
    st.write(snap);
    const reader = createModStateReader({ path: st.file });
    const a = reader.read(ts + 100);
    const expected = readModState({ path: st.file, now: ts + 100 });
    assert.equal(a.status, "ok");
    assert.deepEqual(autoKey(a, { gameRunning: true }), autoKey(expected, { gameRunning: true }));
    for (let i = 0; i < 20; i++) reader.read(ts + 200 + i * 150);
    assert.equal(reader.stats.parses, 1, "unchanged file is not re-read");
    assert.equal(reader.stats.interprets, 1, "fresh unchanged snapshot is not re-interpreted");
    assert.equal(reader.read(ts + 3000).ageMs, 3000, "age follows the clock without a re-parse");

    st.write({ ...snap, ts: ts + 4000, seq: 99 });
    const b = reader.read(ts + 4100);
    assert.equal(reader.stats.parses, 2, "new file (rename) is read once");
    assert.equal(b.seq, 99);
  } finally {
    st.cleanup();
  }
});

test("mod-state-reader: snapshot goes stale without a new write; missing file", () => {
  const st = tempState();
  try {
    const ts = Date.now();
    st.write({ ...fixture("menu.json"), ts });
    const reader = createModStateReader({ path: st.file });
    assert.equal(reader.read(ts + 500).status, "ok");
    assert.equal(reader.read(ts + 10500).status, "stale", "older than 10 s → stale, same as readModState");
    fs.unlinkSync(st.file);
    assert.equal(reader.read(ts + 11000).status, "missing");
  } finally {
    st.cleanup();
  }
});

test("mod-state-reader: broken JSON is invalid, recovers on the next write", () => {
  const st = tempState();
  try {
    fs.writeFileSync(st.file, "{ not json");
    const reader = createModStateReader({ path: st.file });
    assert.equal(reader.read().status, "invalid");
    st.write({ ...fixture("menu.json"), ts: Date.now() });
    assert.equal(reader.read().status, "ok");
  } finally {
    st.cleanup();
  }
});

// Задержка совета после смены экрана не выросла: раньше HUD читал файл каждые 150 мс (первое
// чтение — в среднем через 75 мс после записи), теперь fs.watch будит его через ~15 мс, дальше
// те же тики по 150 мс, пока содержимое устаивается.
function publishDelay(firstReadAfterWriteMs) {
  const refresh = createAutoRefresh({ settleReads: 2 });
  refresh.force("old", "map");
  let now = firstReadAfterWriteMs;
  for (let i = 0; i < 20; i++, now += 150) {
    if (refresh.observe("new", { now, settleMs: 250, screen: "card_reward" })) return now;
  }
  return Infinity;
}

test("mod-state-reader: event-driven read publishes a new screen no later than 150 ms polling", () => {
  const watched = publishDelay(15);
  for (const pollOffset of [0, 75, 149]) {
    assert.ok(watched <= publishDelay(pollOffset) + 15, `watch ${watched} ms vs poll (+${pollOffset}) ${publishDelay(pollOffset)} ms`);
  }
  assert.ok(watched <= 320, `publish ${watched} ms after the write`);
});

// Мод 0.3.6 пишет компактный JSON с ts/seq/perf в начале объекта. Для HUD это тот же снимок:
// схема принимается, perf на отпечаток (а значит, на пересчёт совета) не влияет.
test("mod-state-reader: 0.3.6 envelope with perf is accepted, perf does not change the key", () => {
  const st = tempState();
  try {
    const ts = Date.now();
    const base = fixture("combat-block.json");
    delete base.ts;
    delete base.seq;
    const body = JSON.stringify({ ...base, schema: "sts-hud-bridge/0.3.6" });
    const envelope = (seq, perf) => `{"ts":${ts},"seq":${seq},"perf":${JSON.stringify(perf)},${body.slice(1)}`;
    fs.writeFileSync(st.file, envelope(1, { intervalMs: 250, polls: 10, writes: 3, buildMsAvg: 0.8 }));
    const reader = createModStateReader({ path: st.file });
    const a = reader.read(ts + 100);
    assert.equal(a.status, "ok");
    assert.equal(a.schema, "sts-hud-bridge/0.3.6");
    fs.writeFileSync(`${st.file}.tmp`, envelope(2, { intervalMs: 1000, polls: 99, writes: 9, buildMsAvg: 1.7 }));
    fs.renameSync(`${st.file}.tmp`, st.file);
    const b = reader.read(ts + 200);
    assert.equal(b.seq, 2);
    assert.equal(autoKey(a, { gameRunning: true }), autoKey(b, { gameRunning: true }));
  } finally {
    st.cleanup();
  }
});
