const test = require("node:test");
const assert = require("node:assert/strict");
const { boundsAtPoint, computeOverlayBounds, nextPosition, overlayPlaceFor, stepValue } = require("../src/advisor/hud-layout");
const { clampGeometry } = require("../src/advisor/settings");

const GAME = { x: 0, y: 34, width: 1710, height: 1073 };

test("hud-layout: по умолчанию — левый край под реликвиями, окно по размеру карточки", () => {
  const b = computeOverlayBounds(GAME, { width: 320, height: 150 }, clampGeometry({}));
  assert.deepEqual(b, { x: 16, y: 34 + Math.round(1073 * 0.19), width: 320, height: 150 });
});

test("hud-layout: масштаб умножает размер, отступы сдвигают", () => {
  const b = computeOverlayBounds(GAME, { width: 320, height: 150 }, { scale: 1.25, offsetX: 10, offsetY: -20 });
  assert.equal(b.width, 400);
  assert.equal(b.height, 188);
  assert.equal(b.x, 26);
  assert.equal(b.y, 34 + Math.round(1073 * 0.19) - 20);
});

test("hud-layout: правый верх и центр не выходят за окно игры", () => {
  const right = computeOverlayBounds(GAME, { width: 320, height: 150 }, { position: "top-right" });
  assert.equal(right.x, 1710 - 320 - 24);
  const center = computeOverlayBounds(GAME, { width: 320, height: 150 }, { position: "top-center" });
  assert.equal(center.x, (1710 - 320) / 2);
  const far = computeOverlayBounds(GAME, { width: 320, height: 150 }, { position: "top-right", offsetX: 900, offsetY: 5000 });
  assert.ok(far.x + far.width <= 1710 - 8);
  assert.ok(far.y + far.height <= 34 + 1073);
});

test("hud-layout: высоту ограничивает потолок и низ окна игры", () => {
  const b = computeOverlayBounds(GAME, { width: 320, height: 2000 }, { height: 600 });
  assert.equal(b.height, 600);
});

test("hud-layout: переключение мест по кругу и шаги значений", () => {
  assert.equal(nextPosition("left"), "top-center");
  assert.equal(nextPosition("top-center"), "top-right");
  assert.equal(nextPosition("top-right"), "left");
  assert.equal(nextPosition("bogus"), "left");
  assert.equal(stepValue(0.6, 0.1, 0.1, 1), 0.7);
  assert.equal(stepValue(0.95, 0.1, 0.1, 1), 1);
  assert.equal(stepValue(0.7, -0.1, 0.7, 1.6), 0.7);
});

test("settings: новые поля HUD зажимаются и имеют умолчания", () => {
  const g = clampGeometry({ scale: 9, position: "nowhere", offsetX: "12.6", compact: "yes" });
  assert.equal(g.scale, 1.6);
  assert.equal(g.position, "left");
  assert.equal(g.offsetX, 13);
  assert.equal(g.compact, true);
  assert.equal(clampGeometry({}).opacity, 0.6);
});

test("hud-layout: место из перетаскивания — те же position/offset, и расчёт возвращает ту же точку", () => {
  const content = { width: 320, height: 150 };
  for (const scale of [0.7, 1, 1.3]) {
    for (const point of [{ x: 40, y: 60 }, { x: 611, y: 333 }, { x: 700, y: 500 }, { x: 1300, y: 900 }, { x: -500, y: 9000 }]) {
      const dropped = boundsAtPoint(GAME, content, { scale }, point);
      const place = overlayPlaceFor(GAME, dropped);
      assert.deepEqual(clampGeometry(place).offsetX, place.offsetX);
      assert.deepEqual(computeOverlayBounds(GAME, content, { ...place, scale }), dropped);
    }
  }
});

test("hud-layout: брошенный у края HUD держится этого края при другом размере и месте окна игры", () => {
  const content = { width: 320, height: 150 };
  const place = overlayPlaceFor(GAME, boundsAtPoint(GAME, content, {}, { x: 1370, y: 700 }));
  assert.equal(place.position, "top-right");
  for (const game of [{ x: -1920, y: 0, width: 1920, height: 1080 }, { x: 100, y: 50, width: 1000, height: 640 }, { x: 0, y: 0, width: 3440, height: 1440 }]) {
    const b = computeOverlayBounds(game, content, place);
    assert.equal(game.x + game.width - (b.x + b.width), 1710 - 1370 - 320);
    assert.ok(b.y >= game.y && b.y + b.height <= game.y + game.height);
  }
});

test("hud-layout: внизу карточка поднимается целиком, а не обрезается", () => {
  const place = overlayPlaceFor(GAME, boundsAtPoint(GAME, { width: 180, height: 35 }, {}, { x: 40, y: 9000 }));
  const b = computeOverlayBounds(GAME, { width: 320, height: 300 }, place);
  assert.equal(b.height, 300);
  assert.equal(b.y + b.height, GAME.y + GAME.height - 8);
});

test("hud-layout: окно игры частью за краем монитора — HUD остаётся на видимой части", () => {
  const display = { x: 0, y: 0, width: 1440, height: 900 };
  const b = computeOverlayBounds({ x: 600, y: 200, width: 1710, height: 1073 }, { width: 320, height: 150 }, { position: "top-right", offsetY: 800 }, display);
  assert.ok(b.x + b.width <= 1440 && b.y + b.height <= 900);
  const tiny = computeOverlayBounds({ x: 10, y: 10, width: 200, height: 150 }, { width: 320, height: 400 }, {});
  assert.equal(tiny.x, 18);
  assert.equal(tiny.y, 18);
});
