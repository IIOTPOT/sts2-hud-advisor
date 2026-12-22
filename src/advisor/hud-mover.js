// Перемещение HUD мышью. Окно пропускает мышь в игру всегда, кроме двух случаев:
//   1) курсор над ручкой — узкой полоской у левого края карточки (о наведении сообщает рендерер);
//   2) включён режим перемещения (Ctrl+Option+G): тащится вся карточка.
// Застрять с HUD, который ловит клики, нельзя: уход курсора с ручки проверяет ещё и таймер здесь,
// режим сам выключается без движения, а потерянное отпускание кнопки завершает перетаскивание.
// Координаты берём у системы (getCursor), а не из событий страницы: на них не влияет масштаб.

const HANDLE_WIDTH = 14; // CSS-пиксели; та же ширина у .grip в styles.css
const HOVER_CHECK_MS = 150;
const MODE_IDLE_MS = 10000;
const DRAG_STALL_MS = 10000;
const DRAG_THRESHOLD = 3;

// deps: setInteractive(bool), getCursor() → {x,y}, getBounds() → bounds окна, getScale(),
// place({x,y}) — поставить окно (с ограничением), save() — запомнить место, onMode(bool),
// onHoverLost() — курсор ушёл с ручки, хотя рендерер об этом не сообщил.
function createHudMover(deps, options = {}) {
  const timers = options.timers || { setTimeout, clearTimeout, setInterval, clearInterval };
  const modeIdleMs = options.modeIdleMs || MODE_IDLE_MS;
  const dragStallMs = options.dragStallMs || DRAG_STALL_MS;
  let mode = false;
  let hover = false;
  let drag = null;
  let interactive = false;
  let hoverTimer = null;
  let modeTimer = null;
  let stallTimer = null;

  function sync() {
    const want = mode || hover || drag !== null;
    if (want !== interactive) {
      interactive = want;
      deps.setInteractive(want);
    }
    if (hover && !hoverTimer) hoverTimer = timers.setInterval(checkHover, HOVER_CHECK_MS);
    if (!hover && hoverTimer) {
      timers.clearInterval(hoverTimer);
      hoverTimer = null;
    }
  }

  function overHandle() {
    const cursor = deps.getCursor();
    const bounds = deps.getBounds();
    return cursor.x >= bounds.x && cursor.x <= bounds.x + HANDLE_WIDTH * deps.getScale() &&
      cursor.y >= bounds.y && cursor.y <= bounds.y + bounds.height;
  }

  function checkHover() {
    if (hover && !drag && !overHandle()) loseHover();
  }

  // Рендерер мог не увидеть ухода курсора — сообщаем, чтобы он заметил следующее наведение.
  function loseHover() {
    setHover(false);
    deps.onHoverLost();
  }

  function setHover(on) {
    hover = on === true;
    sync();
  }

  function armModeTimer() {
    timers.clearTimeout(modeTimer);
    modeTimer = mode ? timers.setTimeout(() => setMode(false), modeIdleMs) : null;
  }

  function setMode(on) {
    if (mode === on) return;
    if (!on) endDrag();
    mode = on;
    armModeTimer();
    sync();
    deps.onMode(mode);
  }

  function armStallTimer() {
    timers.clearTimeout(stallTimer);
    stallTimer = drag ? timers.setTimeout(endDrag, dragStallMs) : null;
  }

  // press — точка нажатия внутри страницы (CSS-пиксели). Пока сообщение о нажатии идёт сюда, курсор
  // успевает уехать, и карточка отставала бы от него до конца перетаскивания.
  function startDrag(press) {
    if (!mode && !hover) return;
    const bounds = deps.getBounds();
    const scale = deps.getScale();
    const cursor = Number.isFinite(press?.x) && Number.isFinite(press?.y)
      ? { x: bounds.x + press.x * scale, y: bounds.y + press.y * scale }
      : deps.getCursor();
    drag = { cursor, from: { x: bounds.x, y: bounds.y }, moved: false };
    timers.clearTimeout(modeTimer);
    armStallTimer();
    sync();
  }

  // Вызывается и на движение мыши, и когда карточка сменила размер посреди перетаскивания.
  function moveDrag() {
    if (!drag) return;
    const cursor = deps.getCursor();
    const dx = cursor.x - drag.cursor.x;
    const dy = cursor.y - drag.cursor.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    armStallTimer();
    deps.place({ x: Math.round(drag.from.x + dx), y: Math.round(drag.from.y + dy) });
  }

  function finishDrag(keep) {
    if (!drag) return;
    const { moved, from } = drag;
    drag = null;
    armStallTimer();
    armModeTimer();
    if (moved) {
      if (keep) deps.save();
      else deps.place(from);
    }
    if (hover && !overHandle()) loseHover();
    else sync();
  }

  function endDrag() {
    finishDrag(true);
  }

  // Esc: посреди перетаскивания — вернуть карточку, откуда взяли; и выйти из режима.
  function escape() {
    finishDrag(false);
    setMode(false);
  }

  // HUD спрятан или закрыт: мышь сразу снова идёт в игру.
  function release() {
    endDrag();
    setMode(false);
    if (hover) loseHover();
  }

  return {
    setHover,
    startDrag,
    moveDrag,
    endDrag,
    escape,
    release,
    toggleMode: () => setMode(!mode),
    isDragging: () => drag !== null,
    isInteractive: () => interactive
  };
}

module.exports = { createHudMover, HANDLE_WIDTH, MODE_IDLE_MS, DRAG_STALL_MS };
