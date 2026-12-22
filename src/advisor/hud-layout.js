// Положение и размер окна HUD относительно окна игры. Окно HUD точно по размеру карточки
// (её размер сообщает рендерер в CSS-пикселях; масштаб settings.overlay.scale — zoom страницы).
//
// Места подобраны по раскладке боя STS2: игрок слева, враги и их намерения справа и по
// центру-справа, верхняя панель, реликвии слева под ней, рука и энергия внизу, кнопка
// конца хода справа внизу.
//   left       — левый край под рядом реликвий, над головой героя (умолчание: в бою там пусто);
//   top-center — по центру под верхней панелью;
//   top-right  — правый верх под панелью (прежнее место; на боссах закрывает намерения).

const { tr } = require("./i18n");

const POSITIONS = ["left", "top-center", "top-right"];
const EDGE = 16;
const MIN_GAP = 8;

function finite(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function anchorFor(position, game, width) {
  const h = game.height;
  if (position === "top-center") {
    return { x: game.x + Math.round((game.width - width) / 2), y: game.y + Math.round(h * 0.11) };
  }
  if (position === "top-right") {
    return { x: game.x + game.width - width - 24, y: game.y + Math.max(76, Math.round(h * 0.11)) };
  }
  return { x: game.x + EDGE, y: game.y + Math.round(h * 0.19) };
}

// Где HUD может стоять: окно игры, а если оно частью за краем монитора — только видимая часть.
function visibleArea(game, display) {
  if (!display) return game;
  const x = Math.max(game.x, display.x);
  const y = Math.max(game.y, display.y);
  const width = Math.min(game.x + game.width, display.x + display.width) - x;
  const height = Math.min(game.y + game.height, display.y + display.height) - y;
  return width >= 200 && height >= 120 ? { x, y, width, height } : game;
}

// Карточка целиком внутри области; если не влезает — прижата к левому верхнему краю.
function keepInside(point, size, area) {
  const right = area.x + area.width - size.width - MIN_GAP;
  const bottom = area.y + area.height - size.height - MIN_GAP;
  return {
    x: Math.round(Math.max(area.x + MIN_GAP, Math.min(point.x, right))),
    y: Math.round(Math.max(area.y + MIN_GAP, Math.min(point.y, bottom)))
  };
}

function overlaySize(content = {}, overlay = {}, area) {
  const scale = finite(overlay.scale, 1);
  const width = Math.max(120, Math.round(finite(content.width, 320) * scale));
  const height = Math.min(
    Math.round(finite(content.height, 80) * scale),
    Math.round(finite(overlay.height, 600) * scale),
    area.height - 2 * MIN_GAP
  );
  return { width, height: Math.max(40, height) };
}

// game: {x,y,width,height} окна игры; content: {width,height} карточки в CSS-пикселях;
// overlay: settings.overlay; display: монитор с игрой (необязательно). Возвращает целочисленные
// bounds окна HUD внутри видимой части окна игры.
function computeOverlayBounds(game, content = {}, overlay = {}, display = null) {
  const area = visibleArea(game, display);
  const size = overlaySize(content, overlay, area);
  const position = POSITIONS.includes(overlay.position) ? overlay.position : "left";
  const anchor = anchorFor(position, game, size.width);
  const point = { x: anchor.x + finite(overlay.offsetX, 0), y: anchor.y + finite(overlay.offsetY, 0) };
  return { ...keepInside(point, size, area), ...size };
}

// Перетаскивание: окно HUD с левым верхним углом в точке point, но не дальше края игры.
function boundsAtPoint(game, content, overlay, point, display = null) {
  const area = visibleArea(game, display);
  const size = overlaySize(content, overlay, area);
  return { ...keepInside(point, size, area), ...size };
}

// Точка → те же position/offsetX/offsetY, что меняют клавиши. Место берётся ближайшее по
// горизонтали: у правого края сдвиг считается от правого края и переживает смену размера окна.
function overlayPlaceFor(game, bounds) {
  const center = (bounds.x + bounds.width / 2 - game.x) / game.width;
  const position = center < 1 / 3 ? "left" : center > 2 / 3 ? "top-right" : "top-center";
  const anchor = anchorFor(position, game, bounds.width);
  return { position, offsetX: Math.round(bounds.x - anchor.x), offsetY: Math.round(bounds.y - anchor.y) };
}

function nextPosition(position) {
  const index = POSITIONS.indexOf(position);
  return POSITIONS[(index + 1) % POSITIONS.length];
}

function stepValue(value, delta, min, max) {
  return Math.round(Math.min(max, Math.max(min, finite(value, 1) + delta)) * 100) / 100;
}

const POSITION_LABELS = {
  get left() { return tr("hud.leftUnderTheRelics"); },
  get "top-center"() { return tr("hud.topCenter"); },
  get "top-right"() { return tr("hud.topRight"); }
};

module.exports = {
  POSITIONS,
  POSITION_LABELS,
  computeOverlayBounds,
  boundsAtPoint,
  overlayPlaceFor,
  nextPosition,
  stepValue
};
