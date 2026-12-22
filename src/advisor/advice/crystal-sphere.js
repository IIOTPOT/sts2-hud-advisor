// Мини-игра события Crystal Sphere: куда ставить предсказание. Правила — из кода игры
// (sts2.dll v0.111.1, CrystalSphereMinigame / CrystalSphereItem*), подробно в
// docs/CRYSTAL-SPHERE.md. Совет строится ТОЛЬКО по видимому игроку: какие плитки открыты
// и какие части предметов на них видны. Содержимое закрытых плиток мод не отдаёт.
//
// Модель:
// 1. Набор предметов известен из кода (CATALOG). Видимые предметы вычитаются из набора,
//    их положение известно по видимой части (dx, dy).
// 2. Остальные предметы раскладываются случайно по закрытым плиткам в том же порядке и
//    тем же правилом, что в игре (равновероятно среди допустимых позиций). Сэмплов
//    SAMPLES, генератор с фиксированным зерном от состояния сетки — совет детерминирован.
// 3. Для каждого хода (большое предсказание 3×3 вокруг плитки или малое — одна плитка)
//    считается средняя по сэмплам ценность: предметы, которые этот ход откроет целиком
//    (награда даётся только за полностью открытый предмет; Doubt — штраф), плюс
//    FUTURE_WEIGHT от ценности предметов, которые ход начал открывать и которые можно
//    добить оставшимися предсказаниями.
// 4. Ценность предметов — в «золотом эквиваленте» (VALUES), см. обоснование ниже.

const { tr } = require("../i18n");

const GRID = 11;

// Порядок — как в CrystalSphereMinigame.PopulateItems (важен для раскладки).
const CATALOG = [
  { key: "relic", type: "Relic", w: 4, h: 4, count: 1 },
  { key: "potion_common", type: "Potion", rarity: "Common", w: 1, h: 3, count: 2 },
  { key: "potion_rare", type: "Potion", rarity: "Rare", w: 2, h: 2, count: 1 },
  { key: "card_common", type: "CardReward", rarity: "Common", w: 2, h: 2, count: 1 },
  { key: "card_uncommon", type: "CardReward", rarity: "Uncommon", w: 2, h: 2, count: 1 },
  { key: "card_rare", type: "CardReward", rarity: "Rare", w: 2, h: 2, count: 1 },
  { key: "curse", type: "Curse", w: 2, h: 2, count: 1 },
  { key: "gold_small", type: "Gold", big: false, w: 1, h: 1, count: 5 },
  { key: "gold_big", type: "Gold", big: true, w: 2, h: 1, count: 2 }
];

// Ценность в золотом эквиваленте. Золото — номинал (10/30). Реликвия — около цены
// реликвии в лавке. Награда картой — выбор из 3 карт заданной редкости, её можно
// пропустить: дешевле цены карты в лавке. Зелье — около цены в лавке. Doubt (проклятие:
// неиграбельно, в конце хода в руке даёт 1 Weak) — около цены удаления карты.
const VALUES = {
  relic: 150,
  potion_common: 25,
  potion_rare: 50,
  card_common: 25,
  card_uncommon: 45,
  card_rare: 80,
  curse: -70,
  gold_small: 10,
  gold_big: 30
};

// Debt (вариант Payment Plan): неиграбельное проклятие, −10 золота в конце хода в руке.
// Цена — удаление карты (~75–100) плюс потери золота до удаления (≈10 за бой, где Debt
// пришла в руку).
const DEBT_COST = 120;

const LABELS = {
  get relic() { return tr("sphere.aRelic"); },
  get potion_common() { return tr("sphere.aCommonPotion"); },
  get potion_rare() { return tr("sphere.aRarePotion"); },
  get card_common() { return tr("sphere.aCommonCard"); },
  get card_uncommon() { return tr("sphere.anUncommonCard"); },
  get card_rare() { return tr("sphere.aRareCard"); },
  curse: "Doubt",
  get gold_small() { return tr("sphere.n10Gold"); },
  get gold_big() { return tr("sphere.n30Gold"); }
};

const SAMPLES = 400;
const FUTURE_WEIGHT = 0.5;

// Средняя ценность за всю мини-игру при игре этим советником на случайных сетках по
// правилам игры (scripts/simulate-crystal-sphere.js, 300 сеток на вариант). Пересчитать
// скриптом при изменении VALUES или логики.
const SIMULATED_EV = { 3: 103, 6: 281 };

function signed(value) {
  const v = Math.round(value);
  return v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : "0";
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function keyOf(item) {
  if (item.type === "Gold") return item.bigGold || item.big ? "gold_big" : "gold_small";
  const entry = CATALOG.find((c) => c.type === item.type && (!c.rarity || c.rarity === item.rarity));
  return entry ? entry.key : null;
}

function catalogByKey(key) {
  return CATALOG.find((c) => c.key === key);
}

// Детерминированный генератор (mulberry32) с зерном от строки.
function rngFrom(seedText) {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Нормализованное видимое состояние: hidden[y][x], known items с полной площадью.
function readBoard(block) {
  const width = Number(block.width) || GRID;
  const height = Number(block.height) || GRID;
  const rows = asArray(block.rows);
  const hidden = [];
  for (let y = 0; y < height; y += 1) {
    hidden.push([]);
    for (let x = 0; x < width; x += 1) hidden[y].push((rows[y] || "")[x] !== "." && (rows[y] || "")[x] !== "o");
  }
  const known = [];
  for (const item of asArray(block.items)) {
    const key = keyOf(item);
    const cat = key && catalogByKey(key);
    const part = asArray(block.parts).find((p) => p.item === item.item);
    if (!cat || !part) continue;
    const x0 = part.x - part.dx;
    const y0 = part.y - part.dy;
    known.push({ key, x0, y0, w: cat.w, h: cat.h, revealed: item.revealed === true, known: true });
  }
  return { width, height, hidden, known };
}

function cellsOf(item) {
  const out = [];
  for (let dy = 0; dy < item.h; dy += 1) for (let dx = 0; dx < item.w; dx += 1) out.push([item.x0 + dx, item.y0 + dy]);
  return out;
}

function remainingCatalog(known) {
  const left = [];
  const seen = {};
  for (const k of known) seen[k.key] = (seen[k.key] || 0) + 1;
  for (const cat of CATALOG) {
    const n = Math.max(0, cat.count - (seen[cat.key] || 0));
    for (let i = 0; i < n; i += 1) left.push(cat);
  }
  return left;
}

// Одна раскладка скрытых предметов: occupancy[y][x] = индекс предмета или -1.
function sampleLayout(board, unknown, rnd) {
  const { width, height, hidden, known } = board;
  const occ = Array.from({ length: height }, () => new Array(width).fill(-1));
  const items = known.map((k) => ({ ...k }));
  items.forEach((item, index) => {
    for (const [x, y] of cellsOf(item)) if (y >= 0 && y < height && x >= 0 && x < width) occ[y][x] = index;
  });
  for (const cat of unknown) {
    const spots = [];
    for (let x = 0; x + cat.w <= width; x += 1) {
      for (let y = 0; y + cat.h <= height; y += 1) {
        let ok = true;
        for (let dy = 0; dy < cat.h && ok; dy += 1) {
          for (let dx = 0; dx < cat.w && ok; dx += 1) {
            if (!hidden[y + dy][x + dx] || occ[y + dy][x + dx] !== -1) ok = false;
          }
        }
        if (ok) spots.push([x, y]);
      }
    }
    if (!spots.length) continue;
    const [x0, y0] = spots[Math.floor(rnd() * spots.length)];
    const item = { key: cat.key, x0, y0, w: cat.w, h: cat.h, revealed: false, known: false };
    items.push(item);
    for (const [x, y] of cellsOf(item)) occ[y][x] = items.length - 1;
  }
  return { items, occ };
}

function actionCells(tool, cx, cy, width, height) {
  if (tool === "small") return [[cx, cy]];
  const out = [];
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const x = cx + dx;
      const y = cy + dy;
      if (x >= 0 && x < width && y >= 0 && y < height) out.push([x, y]);
    }
  }
  return out;
}

// Сколько предсказаний нужно, чтобы открыть оставшиеся закрытые плитки предмета.
function divinationsNeeded(cells) {
  if (!cells.length) return 0;
  if (cells.length === 1) return 1;
  const xs = cells.map((c) => c[0]);
  const ys = cells.map((c) => c[1]);
  const w = Math.max(...xs) - Math.min(...xs) + 1;
  const h = Math.max(...ys) - Math.min(...ys) + 1;
  return Math.ceil(w / 3) * Math.ceil(h / 3);
}

function evaluate(board, layouts, tool, cx, cy, left) {
  const { width, height, hidden } = board;
  const cells = actionCells(tool, cx, cy, width, height);
  const fresh = cells.filter(([x, y]) => hidden[y][x]);
  if (!fresh.length) return null;
  const freshSet = new Set(fresh.map(([x, y]) => y * width + x));
  const leftAfter = left - 1;
  let total = 0;
  let curseRisk = 0;
  const gains = {};
  for (const layout of layouts) {
    const touched = new Set();
    for (const [x, y] of fresh) {
      const index = layout.occ[y][x];
      if (index >= 0) touched.add(index);
    }
    for (const index of touched) {
      const item = layout.items[index];
      if (item.revealed) continue;
      const rest = cellsOf(item).filter(([x, y]) => hidden[y][x] && !freshSet.has(y * width + x));
      const value = VALUES[item.key];
      if (!rest.length) {
        total += value;
        gains[item.key] = (gains[item.key] || 0) + 1;
        if (item.key === "curse") curseRisk += 1;
      } else if (value > 0) {
        const need = divinationsNeeded(rest);
        if (need <= leftAfter) total += FUTURE_WEIGHT * value / need;
      }
    }
  }
  return {
    tool,
    x: cx,
    y: cy,
    cells,
    fresh: fresh.length,
    score: total / layouts.length,
    curseRisk: curseRisk / layouts.length,
    gains,
    n: layouts.length
  };
}

function bestMoves(board, layouts, left) {
  const moves = [];
  for (const tool of ["big", "small"]) {
    for (let y = 0; y < board.height; y += 1) {
      for (let x = 0; x < board.width; x += 1) {
        const move = evaluate(board, layouts, tool, x, y, left);
        if (move) moves.push(move);
      }
    }
  }
  // Детерминированный порядок: score, затем большее (открывает больше), затем по
  // координатам сверху вниз, слева направо.
  moves.sort((a, b) => b.score - a.score || (a.tool === "big" ? -1 : 1) - (b.tool === "big" ? -1 : 1) || a.y - b.y || a.x - b.x);
  return moves;
}

// «левый верхний угол», «центр», «вверху по центру»…
function zoneName(x, y, width, height) {
  const col = x < width / 3 ? 0 : x >= (2 * width) / 3 ? 2 : 1;
  const row = y < height / 3 ? 0 : y >= (2 * height) / 3 ? 2 : 1;
  const names = [
    [tr("sphere.topLeftCorner"), tr("sphere.topMiddle"), tr("sphere.topRightCorner")],
    [tr("sphere.leftEdge"), tr("sphere.center"), tr("sphere.rightEdge")],
    [tr("sphere.bottomLeftCorner"), tr("sphere.bottomMiddle"), tr("sphere.bottomRightCorner")]
  ];
  return names[row][col];
}

function placeText(move, board) {
  return tr("sphere.rowCol", { zoneName: zoneName(move.x, move.y, board.width, board.height), y: move.y + 1, x: move.x + 1 });
}

// Мини-схема для подробного вида: # закрыто, . пусто, o предмет, * зона хода.
function diagram(board, block, move) {
  const target = new Set((move?.cells || []).map(([x, y]) => y * board.width + x));
  const rows = asArray(block.rows);
  const out = [];
  for (let y = 0; y < board.height; y += 1) {
    let line = "";
    for (let x = 0; x < board.width; x += 1) {
      line += target.has(y * board.width + x) ? "*" : (rows[y] || "")[x] || "#";
    }
    out.push(line);
  }
  return out;
}

function reasonFor(move, left) {
  const best = Object.entries(move.gains)
    .filter(([key]) => key !== "curse")
    .sort((a, b) => VALUES[b[0]] * b[1] - VALUES[a[0]] * a[1])[0];
  const risk = move.curseRisk >= 0.05 ? tr("sphere.doubtRisk", { curseRisk: Math.round(move.curseRisk * 100) }) : "";
  if (best && best[1] / move.n >= 0.5) {
    return tr("sphere.revealsGold", { LABELS: LABELS[best[0]], risk, score: Math.round(move.score) });
  }
  if (left > 1) return tr("sphere.bestOddsOfStartingA", { risk, score: Math.round(move.score) });
  return tr("sphere.bestChanceToRevealA", { risk, score: Math.round(move.score) });
}

function prepare(block, samples = SAMPLES) {
  const board = readBoard(block);
  const unknown = remainingCatalog(board.known);
  const rnd = rngFrom(asArray(block.rows).join("|") + "#" + asArray(block.parts).map((p) => `${p.x},${p.y}`).join(";"));
  const layouts = [];
  for (let i = 0; i < samples; i += 1) layouts.push(sampleLayout(board, unknown, rnd));
  return { board, layouts };
}

// adviseCrystalSphere(block) → { recommendation, detail, move, diagram, … }.
function adviseCrystalSphere(block = {}, options = {}) {
  const left = Number(block.divinationsLeft);
  if (block.finished || !(left > 0)) {
    const got = asArray(block.items).filter((i) => i.revealed).map((i) => LABELS[keyOf(i)]).filter(Boolean);
    return {
      recommendation: tr("sphere.outOfDivinationsPressProceed"),
      detail: got.length ? tr("sphere.youGet", { got: got.join(", ") }) : tr("sphere.noFullyRevealedItems"),
      pick: null,
      move: null
    };
  }
  const { board, layouts } = prepare(block, options.samples || SAMPLES);
  const moves = bestMoves(board, layouts, left);
  const move = moves[0] || null;
  if (!move) {
    return { recommendation: tr("sphere.noHiddenTilesLeft"), detail: "", pick: null, move: null };
  }
  const toolText = move.tool === "big" ? tr("sphere.big") : tr("sphere.small");
  const switchNote = block.tool && block.tool !== move.tool ? tr("sphere.switchMode") : "";
  return {
    recommendation: `${toolText}: ${placeText(move, board)}${switchNote}`,
    detail: tr("sphere.left", { reasonFor: reasonFor(move, left), left }),
    pick: null,
    move: { tool: move.tool, x: move.x, y: move.y, score: Math.round(move.score * 10) / 10, curseRisk: move.curseRisk },
    alternatives: moves.slice(1, 3).map((m) => ({ tool: m.tool, x: m.x, y: m.y, score: Math.round(m.score * 10) / 10 })),
    diagram: diagram(board, block, move),
    confidence: 70
  };
}

// --- Вход в событие: Uncover Future (51–99 золота, 3 предсказания) или Payment Plan
// (Debt, 6 предсказаний). Оценка по правилам: SIMULATED_EV минус цена.
function entryEstimate(options = [], gold = null) {
  const ev3 = SIMULATED_EV[3];
  const ev6 = SIMULATED_EV[6];
  if (!Number.isFinite(ev3) || !Number.isFinite(ev6)) return null;
  const uncover = options.find((o) => /UNCOVER_FUTURE/.test(o.key || ""));
  const match = String(uncover?.description || "").match(/(\d+)/);
  const cost = match ? Number(match[1]) : 75;
  const uncoverNet = ev3 - cost;
  const planNet = ev6 - DEBT_COST;
  const uncoverOpen = uncover && !uncover.locked && !(Number.isFinite(gold) && gold < cost);
  const best = uncoverOpen && uncoverNet > planNet ? "uncover" : "plan";
  return {
    best,
    cost,
    uncoverNet: Math.round(uncoverNet),
    planNet: Math.round(planNet),
    text: tr("sphere.byTheRules3Divinations", { signed: signed(uncoverNet), signed2: signed(planNet) })
  };
}

// Симуляция для SIMULATED_EV: случайная сетка по правилам игры, ходы советника по видимому.
function simulateGame(divinations, rnd, samples = 120, opts = {}) {
  // Расчистка углов: угол и плитки на расстоянии ≤2 по горизонтали/вертикали.
  const hidden = Array.from({ length: GRID }, (_, y) => Array.from({ length: GRID }, (_, x) => {
    const corners = [[0, 0], [GRID - 1, 0], [GRID - 1, GRID - 1], [0, GRID - 1]];
    return !corners.some(([cx, cy]) => Math.abs(cx - x) + Math.abs(cy - y) <= 2);
  }));
  const truth = sampleLayout({ width: GRID, height: GRID, hidden, known: [] },
    CATALOG.flatMap((c) => new Array(c.count).fill(c)), rnd);
  const revealed = new Set();
  let total = 0;
  for (let left = divinations; left > 0; left -= 1) {
    const block = visibleBlock(hidden, truth);
    block.divinationsLeft = left;
    let move;
    if (opts.naive) {
      // Наивная игра: большое предсказание в случайный центр, где есть закрытые плитки.
      const centers = [];
      for (let y = 0; y < GRID; y += 1) for (let x = 0; x < GRID; x += 1) {
        if (actionCells("big", x, y, GRID, GRID).some(([cx, cy]) => hidden[cy][cx])) centers.push({ tool: "big", x, y });
      }
      move = centers[Math.floor(rnd() * centers.length)];
    } else {
      move = adviseCrystalSphere(block, { samples }).move;
    }
    if (!move) break;
    for (const [x, y] of actionCells(move.tool, move.x, move.y, GRID, GRID)) hidden[y][x] = false;
    truth.items.forEach((item, index) => {
      if (revealed.has(index)) return;
      if (cellsOf(item).every(([x, y]) => !hidden[y][x])) {
        revealed.add(index);
        total += VALUES[item.key];
      }
    });
  }
  return total;
}

function visibleBlock(hidden, truth) {
  const rows = [];
  const parts = [];
  const seen = [];
  for (let y = 0; y < GRID; y += 1) {
    let line = "";
    for (let x = 0; x < GRID; x += 1) {
      if (hidden[y][x]) { line += "#"; continue; }
      const index = truth.occ[y][x];
      if (index < 0) { line += "."; continue; }
      line += "o";
      let v = seen.indexOf(index);
      if (v < 0) { seen.push(index); v = seen.length - 1; }
      const item = truth.items[index];
      parts.push({ x, y, item: v, dx: x - item.x0, dy: y - item.y0 });
    }
    rows.push(line);
  }
  const items = seen.map((index, v) => {
    const item = truth.items[index];
    const cat = catalogByKey(item.key);
    return {
      item: v,
      type: cat.type,
      rarity: cat.rarity || null,
      bigGold: cat.type === "Gold" ? cat.big : null,
      good: VALUES[item.key] > 0,
      w: cat.w,
      h: cat.h,
      revealed: cellsOf(item).every(([x, y]) => !hidden[y][x])
    };
  });
  return { width: GRID, height: GRID, rows, parts, items, tool: "big", finished: false };
}

module.exports = {
  CATALOG,
  VALUES,
  DEBT_COST,
  SIMULATED_EV,
  adviseCrystalSphere,
  entryEstimate,
  simulateGame,
  rngFrom,
  zoneName,
  divinationsNeeded
};
