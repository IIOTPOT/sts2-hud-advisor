const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHudMover, DRAG_STALL_MS, HANDLE_WIDTH, MODE_IDLE_MS } = require("../src/advisor/hud-mover");
const { boundsAtPoint, computeOverlayBounds, overlayPlaceFor } = require("../src/advisor/hud-layout");
const { loadSettings, saveSettings } = require("../src/advisor/settings");

const GAME = { x: 0, y: 34, width: 1710, height: 1073 };
const CONTENT = { width: 320, height: 150 };

// Поддельное окно HUD: курсор двигает тест, место считает настоящий hud-layout.
function setup(t) {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.after(() => mock.timers.reset());
  const hud = { bounds: { x: 100, y: 200, ...CONTENT }, cursor: { x: 105, y: 220 }, caught: false, saved: [], modes: [], hoverLost: 0 };
  hud.mover = createHudMover({
    setInteractive: (on) => { hud.caught = on; },
    getCursor: () => ({ ...hud.cursor }),
    getBounds: () => ({ ...hud.bounds }),
    getScale: () => 1,
    place: (point) => { hud.bounds = boundsAtPoint(GAME, CONTENT, {}, point); },
    save: () => hud.saved.push(overlayPlaceFor(GAME, hud.bounds)),
    onMode: (on) => hud.modes.push(on),
    onHoverLost: () => { hud.hoverLost += 1; }
  });
  hud.moveTo = (x, y) => { hud.cursor = { x, y }; hud.mover.moveDrag(); };
  return hud;
}

test("ручка: мышь ловится только над ней, уход курсора замечает и таймер", (t) => {
  const hud = setup(t);
  assert.equal(hud.caught, false);
  hud.mover.setHover(true);
  assert.equal(hud.caught, true);
  mock.timers.tick(1000);
  assert.equal(hud.caught, true);
  hud.cursor = { x: 100 + HANDLE_WIDTH + 5, y: 220 }; // рендерер промолчал
  mock.timers.tick(200);
  assert.equal(hud.caught, false);
  assert.equal(hud.hoverLost, 1);
});

test("без ручки и режима перетащить нельзя", (t) => {
  const hud = setup(t);
  hud.mover.startDrag();
  hud.moveTo(500, 500);
  assert.equal(hud.bounds.x, 100);
  assert.equal(hud.mover.isDragging(), false);
});

test("перетаскивание: окно идёт за курсором, место сохраняется один раз, мышь возвращается игре", (t) => {
  const hud = setup(t);
  hud.mover.setHover(true);
  hud.mover.startDrag();
  hud.moveTo(405, 520);
  assert.deepEqual([hud.bounds.x, hud.bounds.y], [400, 500]);
  hud.moveTo(5000, 5000);
  assert.ok(hud.bounds.x + hud.bounds.width <= 1710 && hud.bounds.y + hud.bounds.height <= 34 + 1073);
  hud.moveTo(705, 420);
  hud.mover.endDrag();
  assert.equal(hud.saved.length, 1);
  assert.deepEqual(computeOverlayBounds(GAME, CONTENT, hud.saved[0]), { x: 700, y: 400, ...CONTENT });
  assert.equal(hud.caught, true); // курсор всё ещё на ручке
  hud.cursor = { x: 1500, y: 900 };
  mock.timers.tick(200);
  assert.equal(hud.caught, false);
});

test("курсор успел уехать, пока шло сообщение о нажатии: карточка не отстаёт", (t) => {
  const hud = setup(t);
  hud.mover.setHover(true);
  hud.cursor = { x: 145, y: 250 };
  hud.mover.startDrag({ x: 5, y: 20 }); // нажали в (105, 220)
  hud.moveTo(405, 520);
  assert.deepEqual([hud.bounds.x, hud.bounds.y], [400, 500]);
});

test("щелчок без движения место не меняет", (t) => {
  const hud = setup(t);
  hud.mover.setHover(true);
  hud.mover.startDrag();
  hud.moveTo(106, 221);
  hud.mover.endDrag();
  assert.equal(hud.saved.length, 0);
  assert.equal(hud.bounds.x, 100);
});

test("режим: выключается сам без движения, повторной клавишей и Esc", (t) => {
  const hud = setup(t);
  hud.mover.toggleMode();
  assert.equal(hud.caught, true);
  mock.timers.tick(MODE_IDLE_MS - 1);
  assert.equal(hud.caught, true);
  mock.timers.tick(1);
  assert.equal(hud.caught, false);
  hud.mover.toggleMode();
  hud.mover.toggleMode();
  assert.equal(hud.caught, false);
  hud.mover.toggleMode();
  hud.mover.escape();
  assert.equal(hud.caught, false);
  assert.deepEqual(hud.modes, [true, false, true, false, true, false]);
});

test("режим: перетаскивание продлевает его, Esc посреди движения возвращает карточку", (t) => {
  const hud = setup(t);
  hud.mover.toggleMode();
  mock.timers.tick(MODE_IDLE_MS - 100);
  hud.mover.startDrag();
  hud.moveTo(305, 320);
  hud.mover.endDrag();
  mock.timers.tick(MODE_IDLE_MS - 100);
  assert.equal(hud.caught, true);
  hud.mover.startDrag();
  hud.moveTo(900, 700);
  hud.mover.escape();
  assert.deepEqual([hud.bounds.x, hud.bounds.y], [300, 300]);
  assert.equal(hud.saved.length, 1);
  assert.equal(hud.caught, false);
});

test("отпускание кнопки потерялось: перетаскивание заканчивается само и мышь свободна", (t) => {
  const hud = setup(t);
  hud.mover.toggleMode();
  hud.mover.startDrag();
  hud.moveTo(400, 400);
  mock.timers.tick(DRAG_STALL_MS);
  assert.equal(hud.mover.isDragging(), false);
  assert.equal(hud.saved.length, 1);
  mock.timers.tick(MODE_IDLE_MS);
  assert.equal(hud.caught, false);
});

test("HUD спрятали посреди всего — мышь сразу в игру", (t) => {
  const hud = setup(t);
  hud.mover.setHover(true);
  hud.mover.toggleMode();
  hud.mover.startDrag();
  hud.moveTo(400, 400);
  hud.mover.release();
  assert.equal(hud.caught, false);
  assert.equal(hud.mover.isDragging(), false);
});

test("место из перетаскивания переживает перезапуск, остальные настройки целы", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-place-"));
  try {
    const settingsPath = path.join(dir, "settings.json");
    const dropped = boundsAtPoint(GAME, CONTENT, {}, { x: 1200, y: 640 });
    const before = saveSettings({ language: "ru", overlay: { scale: 1, opacity: 0.4 } }, { settingsPath });
    saveSettings({ ...before, overlay: { ...before.overlay, ...overlayPlaceFor(GAME, dropped) } }, { settingsPath });
    const after = loadSettings({ settingsPath });
    assert.deepEqual(computeOverlayBounds(GAME, CONTENT, after.overlay), dropped);
    assert.equal(after.language, "ru");
    assert.equal(after.overlay.opacity, 0.4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ширина ручки в стилях та же, что в main", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "styles.css"), "utf8");
  assert.match(css, new RegExp(`\\.grip \\{[^}]*width: ${HANDLE_WIDTH}px`));
});
