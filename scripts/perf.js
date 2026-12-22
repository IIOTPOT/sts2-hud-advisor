#!/usr/bin/env node
// Замер нагрузки HUD и мода (без sudo, только чтение).
//
//   npm run perf                      — 60 с живого замера: CPU процессов HUD (main/GPU/renderer),
//                                       порождённые HUD процессы в минуту, CPU игры и WindowServer,
//                                       idle wakeups и «энергия» из top, частота записи файла мода
//                                       и счётчики самого мода (блок perf в снимке, мод ≥ 0.3.6).
//   npm run perf -- --seconds 120     — дольше (лучше на одном экране: бой, карта, награда, меню).
//   npm run perf -- --hud-pid 12345   — явный pid главного процесса HUD.
//   npm run perf -- --offline         — без игры: стоимость чтения/разбора снимков-фикстур
//                                       (старый путь «читать и разбирать каждые 150 мс» против
//                                       нового «stat, разбор только при изменении»).
//
// Игру не трогает и ввода не подаёт: смотрит ps/top и читает файл снимка.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { STATE_FILE, gameDataDirs } = require("../src/advisor/platform-paths");

const ROOT = path.resolve(__dirname, "..");
const GAME_PROCESS = "Slay the Spire 2";
const STATE_PATH = path.join(gameDataDirs()[0], STATE_FILE);

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function sh(cmd, args, opts = {}) {
  try {
    return childProcess.execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], ...opts });
  } catch (error) {
    return error.stdout ? String(error.stdout) : "";
  }
}

// "1:02.34" / "0:00.46" / "1-02:03:04" → секунды CPU.
function cpuSeconds(text) {
  const s = String(text || "").trim();
  if (!s) return null;
  let days = 0;
  let rest = s;
  if (s.includes("-")) [days, rest] = [Number(s.split("-")[0]), s.split("-")[1]];
  const parts = rest.split(":").map(Number);
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return days * 86400 + sec;
}

function psTable() {
  return sh("ps", ["-axo", "pid=,ppid=,time=,comm="])
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), cpu: cpuSeconds(m[3]), comm: m[4] }));
}

function findHudMain(table) {
  const explicit = Number(arg("--hud-pid"));
  if (explicit) return explicit;
  // Electron этого проекта: путь к бинарю лежит в node_modules репозитория.
  const main = table.find((p) => p.comm === path.join(ROOT, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"));
  return main ? main.pid : null;
}

function helperType(pid) {
  const cmd = sh("ps", ["-o", "command=", "-p", String(pid)]);
  const m = cmd.match(/--type=(\S+)/);
  const sub = cmd.match(/--utility-sub-type=(\S+)/);
  if (!m) return "main";
  if (m[1] === "gpu-process") return "gpu";
  if (m[1] === "renderer") return "renderer";
  return sub ? sub[1].split(".")[0] : m[1];
}

function fmt(n, digits = 2) {
  return Number.isFinite(n) ? n.toFixed(digits) : "—";
}

function readSnapshot() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

async function live() {
  const seconds = Math.max(5, Number(arg("--seconds", "60")) || 60);
  const table0 = psTable();
  const hudMain = findHudMain(table0);
  const gamePid = Number(sh("pgrep", ["-x", GAME_PROCESS]).trim().split("\n")[0]) || null;
  const ws = table0.find((p) => /WindowServer$/.test(p.comm));

  const hudPids = new Map(); // pid → role
  if (hudMain) {
    hudPids.set(hudMain, "main");
    for (const p of table0) if (p.ppid === hudMain && /Electron Helper/.test(p.comm)) hudPids.set(p.pid, helperType(p.pid));
  }
  const watched = [...hudPids.keys(), gamePid, ws?.pid].filter(Boolean);
  const start = new Map(table0.filter((p) => watched.includes(p.pid)).map((p) => [p.pid, p.cpu]));

  console.log(`perf: ${seconds} с · HUD main ${hudMain || "не найден"} · игра ${gamePid || "не запущена"} · файл мода ${STATE_PATH}`);

  // top за весь интервал: второй отсчёт усредняет CPU, idle wakeups и power по всему окну.
  const topPromise = new Promise((resolve) => {
    if (!watched.length) return resolve("");
    childProcess.execFile("top", ["-l", "2", "-s", String(seconds), "-stats", "pid,command,cpu,idlew,power", "-n", "400"],
      { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: (seconds + 30) * 1000 },
      (_e, stdout) => resolve(String(stdout || "")));
  });

  // Порождённые HUD процессы: опрос ps каждые 50 мс, уникальные pid детей HUD main.
  const children = new Map(); // pid → comm
  // Записи файла мода: каждый rename даёт новый inode.
  const inodes = new Set();
  const screens = new Map();
  let lastIno = null;
  let watcher = null;
  const onState = () => {
    try {
      const st = fs.statSync(STATE_PATH);
      if (st.ino !== lastIno) {
        lastIno = st.ino;
        inodes.add(st.ino);
        const snap = readSnapshot();
        if (snap?.screenType) screens.set(snap.screenType, (screens.get(snap.screenType) || 0) + 1);
      }
    } catch {
      // нет файла
    }
  };
  try {
    watcher = fs.watch(path.dirname(STATE_PATH), (_ev, name) => {
      if (!name || name === path.basename(STATE_PATH)) onState();
    });
  } catch {
    watcher = null;
  }
  try { lastIno = fs.statSync(STATE_PATH).ino; } catch { lastIno = null; }
  const firstSnap = readSnapshot();

  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (hudMain) {
      for (const p of psTable()) {
        if (p.ppid === hudMain && !hudPids.has(p.pid) && !children.has(p.pid)) children.set(p.pid, p.comm.split("/").pop());
      }
    }
    onState();
    await new Promise((r) => setTimeout(r, 50));
  }
  watcher?.close();

  const table1 = psTable();
  const end = new Map(table1.filter((p) => watched.includes(p.pid)).map((p) => [p.pid, p.cpu]));
  const top = await topPromise;
  const topRows = new Map();
  const samples = top.split(/^Processes:/m);
  const last = samples[samples.length - 1] || "";
  for (const line of last.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(.+?)\s+([\d.]+)\s+(\d+)\s+([\d.]+)\s*$/);
    if (m && watched.includes(Number(m[1]))) topRows.set(Number(m[1]), { cpu: Number(m[3]), idlew: Number(m[4]), power: Number(m[5]) });
  }

  const rows = [];
  const label = (pid) => (pid === gamePid ? "игра" : pid === ws?.pid ? "WindowServer (вся система)" : `HUD ${hudPids.get(pid)}`);
  for (const pid of watched) {
    const a = start.get(pid);
    const b = end.get(pid);
    const cpuPct = Number.isFinite(a) && Number.isFinite(b) ? ((b - a) / seconds) * 100 : null;
    const t = topRows.get(pid) || {};
    rows.push({ name: label(pid), pid, cpuPct, idlew: t.idlew ?? null, power: t.power ?? null });
  }
  console.log("\nпроцесс                        pid      CPU %   idle wakeups/с   power (top)");
  for (const r of rows) {
    console.log(`${r.name.padEnd(30)} ${String(r.pid).padEnd(8)} ${fmt(r.cpuPct).padStart(6)}   ${String(r.idlew ?? "—").padStart(14)}   ${String(r.power ?? "—").padStart(11)}`);
  }

  const byComm = {};
  for (const comm of children.values()) byComm[comm] = (byComm[comm] || 0) + 1;
  const perMin = (n) => (n / seconds) * 60;
  console.log(`\nпроцессы, порождённые HUD: ${fmt(perMin(children.size), 1)} в минуту`);
  for (const [comm, n] of Object.entries(byComm).sort((x, y) => y[1] - x[1])) console.log(`  ${comm.padEnd(24)} ${fmt(perMin(n), 1)}/мин`);

  const lastSnap = readSnapshot();
  console.log(`\nфайл мода: ${inodes.size} записей за ${seconds} с (${fmt(perMin(inodes.size), 1)}/мин)` + (watcher ? "" : " — fs.watch недоступен, счёт по опросу"));
  if (screens.size) console.log(`  экраны в записях: ${[...screens].map(([k, v]) => `${k}×${v}`).join(", ")}`);
  if (lastSnap) {
    console.log(`  схема ${lastSnap.schema} · мод ${lastSnap.mod?.version || "?"} · экран ${lastSnap.screenType} · размер ${fmt(Buffer.byteLength(JSON.stringify(lastSnap)) / 1024, 1)} КБ (компактно)`);
    const perf = lastSnap.perf;
    if (perf) {
      const dPolls = firstSnap?.perf && Number.isFinite(firstSnap.perf.polls) ? perf.polls - firstSnap.perf.polls : null;
      console.log(`  мод perf: опрос раз в ${perf.intervalMs} мс · сборка снимка ср. ${perf.buildMsAvg} мс, макс ${perf.buildMsMax} мс · JSON ср. ${perf.jsonMsAvg} мс · ${perf.bytes} байт`);
      console.log(`            опросов ${perf.polls} (за замер ${dPolls ?? "?"}), записей ${perf.writes}, пропущено без изменений ${perf.unchanged}, смен экрана по быстрой проверке ${perf.screenChanges}`);
    } else {
      console.log("  мод не пишет блок perf (версия < 0.3.6): частоту опроса и время сборки видно только по записям выше.");
    }
  } else {
    console.log("  снимка нет (игра с модом не запускалась).");
  }
}

function offline() {
  const { interpretSnapshot } = require("../src/advisor/mod-bridge");
  const { autoKey } = require("../src/advisor/auto-hud");
  const { createModStateReader } = require("../src/advisor/mod-state-reader");
  const dir = path.join(ROOT, "test", "fixtures", "mod-bridge");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sts-perf-"));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("legacy"));
  const N = 400;
  console.log(`офлайн: ${files.length} фикстур, по ${N} повторов; файл копируется во временную папку (компактный JSON, как пишет мод ≥ 0.3.6)\n`);
  console.log("фикстура                                   КБ   старый тик, мс   новый тик без изменений, мс");
  let oldSum = 0;
  let newSum = 0;
  for (const f of files) {
    const snap = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    const statePath = path.join(tmp, "sts-hud-state.json");
    snap.ts = Date.now();
    fs.writeFileSync(statePath, JSON.stringify(snap));
    const kb = fs.statSync(statePath).size / 1024;
    // Старый путь: каждый тик — прочитать, разобрать, интерпретировать, посчитать отпечаток.
    let t = process.hrtime.bigint();
    for (let i = 0; i < N; i++) {
      const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
      autoKey(interpretSnapshot(parsed), { gameRunning: true });
    }
    const oldMs = Number(process.hrtime.bigint() - t) / 1e6 / N;
    // Новый путь: stat; файл тот же — разбор не нужен, отпечаток не пересчитывается.
    const reader = createModStateReader({ path: statePath });
    reader.read();
    t = process.hrtime.bigint();
    for (let i = 0; i < N; i++) reader.read();
    const newMs = Number(process.hrtime.bigint() - t) / 1e6 / N;
    oldSum += oldMs;
    newSum += newMs;
    console.log(`${f.padEnd(40)} ${fmt(kb, 1).padStart(5)}   ${fmt(oldMs, 3).padStart(14)}   ${fmt(newMs, 3).padStart(27)}`);
  }
  const oldAvg = oldSum / files.length;
  const newAvg = newSum / files.length;
  console.log(`\nсреднее: старый тик ${fmt(oldAvg, 3)} мс × 400 тиков/мин (150 мс) = ${fmt(oldAvg * 400, 0)} мс CPU в минуту`);
  console.log(`         новый тик ${fmt(newAvg, 3)} мс × ~60 страховочных тиков/мин (1 с) = ${fmt(newAvg * 60, 1)} мс CPU в минуту + разбор только при записи мода`);
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (process.argv.includes("--offline")) offline();
else live().catch((error) => {
  console.error(`perf: ${error.message}`);
  process.exitCode = 1;
});
