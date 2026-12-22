const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const {
  app,
  BrowserWindow,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerMonitor,
  screen,
  systemPreferences
} = require("electron");
require("./advisor/no-keychain").disableKeychain(app);

const { ocrPngBuffer } = require("./advisor/ocr");
const { analyzeScreen } = require("./advisor/analyzer");
const { ocrRewardCards } = require("./advisor/reward-ocr");
const { readModState, mergeModState, buildModAnalysis, resolveStatePath } = require("./advisor/mod-bridge");
const { autoKey, buildStatusAnalysis, createAutoRefresh } = require("./advisor/auto-hud");
const { createModStateReader } = require("./advisor/mod-state-reader");
const { safeAppendTelemetry: appendTelemetrySafely } = require("./advisor/telemetry");
const {
  mergeRunStateWithGameSave,
  readLatestGameSaveState
} = require("./advisor/game-save");
const {
  captureMacWindow,
  getMacWindowBounds,
  namesMatchCandidate
} = require("./advisor/window-capture");
const {
  createGameWindowLifecycle,
  isGameWindowMissingError
} = require("./advisor/game-window-lifecycle");
const {
  STATE_PATH,
  ensureRunState,
  addAcceptedCard,
  updateObservedBasics
} = require("./advisor/run-state");
const {
  loadSettings,
  saveSettings,
  updateSettings,
  clampScale,
  clampGeometry,
  DEFAULT_SETTINGS
} = require("./advisor/settings");
const { boundsAtPoint, computeOverlayBounds, nextPosition, overlayPlaceFor, stepValue, POSITION_LABELS } = require("./advisor/hud-layout");
const { createHudMover } = require("./advisor/hud-mover");
const { GAME_PROCESS_NAME, gameProcessProbe } = require("./advisor/game-process");
const { presentAnalysis } = require("./advisor/present");
const { runDiagnostics } = require("./advisor/diagnostics");
const { DEFAULT_LANGUAGE, localize, resolve, setLanguage, tr } = require("./advisor/i18n");

const execFile = promisify(childProcess.execFile);
const PROJECT_ROOT = path.resolve(__dirname, "..");
const CAPTURE_DIR = path.join(PROJECT_ROOT, "captures");

// Совет считается один раз с текстами на обоих языках; язык выбирается при отправке в окно.
setLanguage("both");
let uiLanguage = DEFAULT_LANGUAGE;

// Только на macOS: слежение за окном игры, захват окна и OCR, системное размытие, окно-панель.
// На Windows и Linux HUD стоит на выбранном месте экрана, а совет даёт мод.
const MAC = process.platform === "darwin";
// Окно HUD click-through и точно по размеру карточки (размер сообщает рендерер, "hud:size"):
// системное размытие (vibrancy) под ним, полупрозрачную тонировку рисует карточка.
// Место, масштаб, плотность — settings.json (overlay.*) и горячие клавиши; см. hud-layout.js.
const OVERLAY_WIDTH = 320;
const OVERLAY_HEIGHT = 80;
const GAME_WINDOW_QUIT_GRACE_MS = 5000;
// Авто-HUD: файл мода HUD узнаёт по fs.watch (≈10 мс после записи) и читает только новый файл.
// Пока новое содержимое устаивается — тики каждые AUTO_POLL_MS; дальше — редкая страховка
// (AUTO_IDLE_MS при живом моде, AUTO_NO_GAME_MS без него), чтобы заметить устаревание снимка.
const AUTO_POLL_MS = 150;
const AUTO_IDLE_MS = 1000;
const AUTO_NO_GAME_MS = 2000;
// Сколько содержимое должно не меняться, прежде чем HUD его покажет: в бою дольше — пока карты
// ложатся в руку и пополняется энергия, план не строим.
const SETTLE_MS = 250;
const COMBAT_SETTLE_MS = 450;
// Процесс игры (pgrep) проверяем, только пока мод молчит: свежий снимок сам говорит, что игра идёт.
const GAME_PROBE_MS = 5000;
// Окно игры (CGWindowList через собранный хелпер): при старте, при смене экрана в игре, при смене
// мониторов — и фоном раз в BOUNDS_REFRESH_MS, только когда игра запущена.
const BOUNDS_REFRESH_MS = 10000;
const BOUNDS_MIN_GAP_MS = 1000;
const HOUSEKEEPING_MS = 2500;
const MOD_WATCH_DEBOUNCE_MS = 15;
// Диагностический лог авто-HUD: STS2_HUD_DEBUG=1 npm start (или флаг --hud-debug).
const HUD_DEBUG = process.env.STS2_HUD_DEBUG === "1" || process.argv.includes("--hud-debug");

function debugLog(message) {
  if (HUD_DEBUG) console.log(`[hud ${new Date().toISOString().slice(11, 23)}] ${message}`);
}

// Только для диагностики: другой путь к файлу мода (проверка состояний «мода нет» и т. п.).
const MOD_STATE_PATH_OVERRIDE = HUD_DEBUG ? process.env.STS2_HUD_MOD_STATE || null : null;

// Только в режиме диагностики: прочитать, что реально показал renderer (заголовок HUD).
function debugEchoRenderer() {
  if (!HUD_DEBUG || !overlayWindow || overlayWindow.isDestroyed()) return;
  setTimeout(() => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    overlayWindow.webContents
      .executeJavaScript('[document.getElementById("recommendation").textContent, document.getElementById("detail").textContent, document.getElementById("status").textContent].join(" | ")')
      .then((text) => debugLog(`renderer shows: ${text}`))
      .catch(() => {});
  }, 250);
}

let overlayWindow = null;
let overlaySettings = clampGeometry({});
let overlayContentSize = { width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT };
let lastGameBounds = null;
// Окна игры ещё не видели, а HUD уже двигают: место считаем от монитора, на котором он стоит.
let standInBounds = null;
let hudHidden = false;
let lastAnalysis = null;
let lastRunState = null;
let lastGameSave = null;
let debugDetails = false;
let analyzing = false;
const telemetryState = { lastOk: true };
const gameWindowLifecycle = createGameWindowLifecycle({
  quitAfterMs: GAME_WINDOW_QUIT_GRACE_MS
});
// null — ещё не проверяли; true/false — есть ли процесс игры (pgrep).
let gameRunning = null;
// Мод жив (свежий снимок): игра запущена и рисует кадры. Тогда «окно не найдено» — это почти всегда
// другой рабочий стол (Space), полноэкранный режим или инструмент скриншота, а не пауза.
let modAlive = false;
const autoRefresh = createAutoRefresh({ settleReads: 2 });
const modReader = createModStateReader({ path: MOD_STATE_PATH_OVERRIDE || undefined });
let lastAutoKey = null;
let lastAutoScreen;
let lastAutoKeyAt = 0;
let lastAutoSettleMs = SETTLE_MS;
let autoTimer = null;
let modWatcher = null;
let modWatchedPath = null;
let lastBoundsAt = 0;
let lastGameProbeAt = 0;

function sendToOverlay(channel, payload) {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send(channel, channel === "analysis" ? presentAnalysis(payload, uiLanguage) : localize(payload, uiLanguage));
  }
}

function sendStatus(message, level = "info") {
  sendToOverlay("status", {
    message,
    level,
    at: new Date().toISOString()
  });
}

// STAB-05/D-10: сбой записи телеметрии НИКОГДА не рвёт анализ — advice всегда
// отрисовывается. Не пробрасывает throw. console.error всегда; warn-статус только
// на переходе ok→fail (lastTelemetryOk дебаунс, D-11/Pitfall 4).
function safeAppendTelemetry(analysis, runState, options) {
  // OBS-01 runtime gate completed: telemetry opt-in flag threaded from settings.
  // enabled !== true ⇒ telemetry.js no-ops (privacy default OFF). Covers BOTH
  // call-sites (analysis + accepted) without editing them.
  return appendTelemetrySafely(localize(analysis, uiLanguage), runState, {
    ...options,
    enabled: loadSettings().telemetry.enabled === true,
    _state: telemetryState,
    onStatus: (level) => sendStatus(tr("hud.statusTelemetryFailed"), level)
  });
}

// Is the game running (STAB-03/D-01/D-04): pgrep on macOS, a process list elsewhere (game-process.js).
// Any unclear outcome (timeout/ENOENT/permission) is treated as alive (fail-safe): never close the
// HUD on uncertainty (D-04).
async function isGameProcessAlive() {
  const probe = gameProcessProbe();
  let result;
  try {
    const { stdout } = await execFile(probe.command, probe.args, {
      timeout: MAC ? 1500 : 5000, windowsHide: true, maxBuffer: 16 * 1024 * 1024
    });
    result = { code: 0, stdout };
  } catch (error) {
    result = { code: error?.code, stdout: "" };
  }
  return probe.isRunning(result) !== false;
}

async function handleMissingGameWindow(error) {
  const alive = await isGameProcessAlive();
  const state = gameWindowLifecycle.recordMissing(error, { processAlive: alive });
  gameRunning = alive;
  if (modAlive) {
    debugLog(`game window not found, but the mod is alive — no pause status (${error?.message || error})`);
    return false;
  }
  if (state.paused) {
    // Окно временно не видно (minimize/move/смена дисплея), но процесс жив —
    // бессрочная пауза: overlay остаётся виден, lastAnalysis сохранён (D-02/D-03).
    sendStatus(tr("hud.statusPaused"), "warn");
    return false;
  }
  // HUD больше не закрывается сам, когда игры нет: игру могут перезапускать или
  // обновлять. Он ждёт и сам подхватит окно; строку состояния ведёт авто-HUD.
  // Закрыть HUD — Ctrl+Option+Q.
  debugLog(`game window missing for ${state.missingForMs} ms (process alive: ${alive})`);
  sendStatus(tr("hud.statusGameWindowWaiting"), "warn");
  return false;
}

async function getSystemEventsGameBounds() {
  const script = `
    tell application "System Events"
      if exists process "${GAME_PROCESS_NAME}" then
        tell process "${GAME_PROCESS_NAME}"
          if exists window 1 then
            set windowPosition to position of window 1
            set windowSize to size of window 1
            return (item 1 of windowPosition as text) & "," & (item 2 of windowPosition as text) & "," & (item 1 of windowSize as text) & "," & (item 2 of windowSize as text)
          end if
        end tell
      end if
    end tell
    return ""
  `;

  const { stdout } = await execFile("osascript", ["-e", script], { timeout: 2000 });
  const values = stdout.trim().split(",").map((part) => Number(part));
  if (values.length === 4 && values.every((value) => Number.isFinite(value)) && values[2] > 200 && values[3] > 200) {
    return {
      x: values[0],
      y: values[1],
      width: values[2],
      height: values[3],
      source: "system-events"
    };
  }

  return null;
}

// Без слежения за окном (не macOS) место HUD считается от рабочей области монитора: его выбирают
// перетаскиванием (overlay.displayId), по умолчанию — основной.
function screenArea() {
  const chosen = screen.getAllDisplays().find((display) => display.id === overlaySettings.displayId);
  return { ...(chosen || screen.getPrimaryDisplay()).workArea, source: "screen" };
}

async function getGameBounds() {
  if (!MAC) return screenArea();
  let nativeBoundsError = null;
  try {
    const bounds = await getMacWindowBounds(GAME_PROCESS_NAME);
    gameWindowLifecycle.recordVisible();
    return bounds;
  } catch (error) {
    nativeBoundsError = error;
    debugLog(`native game bounds failed: ${error.message}`);
  }

  // System Events (osascript, ~0,5 млрд инструкций и до секунд ожидания) — только если родной
  // путь сломан (нет swift и т. п.), а не когда окна игры просто нет.
  if (!isGameWindowMissingError(nativeBoundsError)) {
    try {
      const bounds = await getSystemEventsGameBounds();
      if (bounds) {
        gameWindowLifecycle.recordVisible();
        return bounds;
      }
    } catch (error) {
      return {
        ...screen.getPrimaryDisplay().bounds,
        source: "display-fallback",
        error: error.message
      };
    }
  }

  const missingError = isGameWindowMissingError(nativeBoundsError)
    ? nativeBoundsError
    : new Error(`Could not find a visible ${GAME_PROCESS_NAME} window.`);
  await handleMissingGameWindow(missingError);
  throw missingError;
}

// Окно игры спрашиваем по поводу, а не по таймеру каждые 2,5 с: при старте, при смене экрана в
// игре, при смене мониторов и фоном раз в BOUNDS_REFRESH_MS (только когда игра запущена).
// Ручной анализ не перебиваем (STAB-02/D-05).
async function refreshGameBounds(reason) {
  if (analyzing) return;
  lastBoundsAt = Date.now();
  debugLog(`game bounds refresh: ${reason}`);
  await positionOverlay();
}

function refreshGameBoundsSoon(reason) {
  if (Date.now() - lastBoundsAt < BOUNDS_MIN_GAP_MS) return;
  refreshGameBounds(reason).catch(() => {});
}

async function positionOverlay() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  // Re-assert top-most + fullscreen visibility every tick: macOS can silently
  // demote an always-on-top window after Space/focus changes, dropping the HUD
  // behind a borderless / windowed-fullscreen game. Idempotent + cheap, so the
  // overlay reliably stays above the game in fullscreen. (True exclusive-fullscreen
  // is a macOS OS limitation — use Borderless/Windowed Fullscreen in the game.)
  overlayWindow.setAlwaysOnTop(true, "screen-saver");
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  try {
    lastGameBounds = await getGameBounds();
  } catch (_error) {
    return;
  }
  applyOverlayLayout();
}

// Окно HUD по размеру карточки на месте из настроек (без ожидания getGameBounds).
function applyOverlayLayout() {
  const game = lastGameBounds || standInBounds;
  if (!overlayWindow || overlayWindow.isDestroyed() || !game) return;
  // Во время перетаскивания место задаёт мышь: здесь меняется только размер карточки.
  if (hudMover.isDragging()) {
    placeOverlayAt(overlayWindow.getBounds());
    return;
  }
  setOverlayBounds(computeOverlayBounds(game, overlayContentSize, overlaySettings, displayOf(game)));
}

function setOverlayBounds(next) {
  const current = overlayWindow.getBounds();
  if (current.x !== next.x || current.y !== next.y || current.width !== next.width || current.height !== next.height) {
    overlayWindow.setBounds(next);
  }
}

function displayOf(game) {
  return screen.getDisplayMatching({
    x: Math.round(game.x), y: Math.round(game.y), width: Math.round(game.width), height: Math.round(game.height)
  }).bounds;
}

// Относительно чего двигаем: окно игры, а пока его нет — монитор под HUD.
function moveReference() {
  if (lastGameBounds) return lastGameBounds;
  standInBounds = displayOf(overlayWindow.getBounds());
  return standInBounds;
}

function placeOverlayAt(point) {
  if (!MAC) {
    // Без окна игры карточку можно унести на любой монитор: край — у того, где курсор (или точка возврата).
    const at = hudMover.isDragging() ? screen.getCursorScreenPoint() : point;
    lastGameBounds = { ...screen.getDisplayNearestPoint(at).workArea, source: "screen" };
  }
  const game = moveReference();
  setOverlayBounds(boundsAtPoint(game, overlayContentSize, overlaySettings, point, displayOf(game)));
}

// Мышь: ручка слева на карточке или режим Ctrl+Option+G (см. hud-mover.js).
const hudMover = createHudMover({
  setInteractive(on) {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    if (on) overlayWindow.setIgnoreMouseEvents(false);
    else overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    debugLog(`mouse ${on ? "caught by the HUD" : "goes to the game"}`);
  },
  getCursor: () => screen.getCursorScreenPoint(),
  getBounds: () => overlayWindow.getBounds(),
  getScale: () => overlaySettings.scale,
  place: placeOverlayAt,
  save: () => updateOverlaySettings({
    ...overlayPlaceFor(moveReference(), overlayWindow.getBounds()),
    ...(MAC ? {} : { displayId: screen.getDisplayMatching(overlayWindow.getBounds()).id })
  }),
  onMode(on) {
    if (on) globalShortcut.register("Escape", () => hudMover.escape());
    else globalShortcut.unregister("Escape");
    sendToOverlay("hud-move", { mode: on });
  },
  onHoverLost: () => sendToOverlay("hud-move", { hover: false })
});

function toggleMoveMode() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (hudHidden) toggleHudHidden();
  hudMover.toggleMode();
}

function resetHudPlace() {
  hudMover.endDrag();
  moveReference();
  const { position, offsetX, offsetY } = DEFAULT_SETTINGS.overlay;
  updateOverlaySettings({ position, offsetX, offsetY }, (o) => `HUD: ${POSITION_LABELS[o.position]}`);
}

ipcMain.on("hud:hover", (_event, on) => hudMover.setHover(on));
ipcMain.on("hud:drag", (_event, phase, press) => {
  if (phase === "start") hudMover.startDrag(press);
  else if (phase === "move") hudMover.moveDrag();
  else if (phase === "end") hudMover.endDrag();
  else if (phase === "reset") resetHudPlace();
});

function sendHudConfig(extra = {}) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  overlayWindow.webContents.setZoomFactor(overlaySettings.scale);
  sendToOverlay("hud-config", {
    opacity: overlaySettings.opacity,
    compact: overlaySettings.compact,
    scale: overlaySettings.scale,
    // Без системного размытия (не macOS) фон карточки такой же плотный, как в экономном режиме.
    eco: ecoActive || !MAC,
    language: uiLanguage,
    ...extra
  });
}

// Экономный режим (settings.json overlay.eco): без системного размытия, фон карточки плотнее.
// "battery" включает его сам при работе от батареи и выключает от сети.
let ecoActive = false;

function ecoWanted() {
  if (overlaySettings.eco === "on") return true;
  if (overlaySettings.eco !== "battery") return false;
  try {
    return powerMonitor.isOnBatteryPower();
  } catch {
    return false;
  }
}

function applyEcoMode() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  const want = ecoWanted();
  if (want === ecoActive) return;
  ecoActive = want;
  try {
    overlayWindow.setVibrancy(want ? null : "hud");
  } catch {
    // setVibrancy есть только на macOS.
  }
  debugLog(`eco mode ${want ? "on" : "off"} (setting ${overlaySettings.eco})`);
  sendHudConfig();
}

function setupEcoMode() {
  powerMonitor.on("on-battery", applyEcoMode);
  powerMonitor.on("on-ac", applyEcoMode);
  applyEcoMode();
}

// Горячие клавиши вида HUD: меняют settings.json и применяют сразу.
function updateOverlaySettings(patch, message) {
  const settings = loadSettings();
  const saved = saveSettings({ ...settings, overlay: { ...settings.overlay, ...patch } });
  applyLiveSettings(saved);
  if (message) sendToOverlay("status", { message: message(saved.overlay), level: "info", flash: true, at: new Date().toISOString() });
}

// Ctrl+Option+L: английский ↔ русский. Совет не пересчитывается — тот же lastAnalysis уходит
// в окно на другом языке.
function toggleLanguage() {
  const saved = saveSettings({ ...loadSettings(), language: uiLanguage === "en" ? "ru" : "en" });
  applyLiveSettings(saved);
}

function toggleHudHidden() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  hudHidden = !hudHidden;
  if (hudHidden) hudMover.release();
  if (hudHidden) overlayWindow.hide();
  else overlayWindow.showInactive();
}

function createOverlayWindow() {
  overlayWindow = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    x: 80,
    y: 80,
    frame: false,
    transparent: true,
    // Настоящее размытие игры под карточкой (CSS backdrop-filter в прозрачном окне не работает).
    // type "panel" не активирует приложение: клик по ручке не забирает фокус у игры.
    ...(MAC ? { vibrancy: "hud", visualEffectState: "active", type: "panel" } : {}),
    roundedCorners: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: true,
    skipTaskbar: true,
    focusable: false,
    // Первый же щелчок по ручке — уже перетаскивание, а не «разбудить окно».
    acceptFirstMouse: true,
    show: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      // Окно без фокуса поверх полноэкранной игры macOS может счесть скрытым — не тормозим
      // его отрисовку, иначе карточка остаётся пустой или старого размера.
      backgroundThrottling: false
    }
  });

  overlayWindow.setAlwaysOnTop(true, "screen-saver");
  overlayWindow.setOpacity(1);
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
  overlayWindow.webContents.on("did-finish-load", () => sendHudConfig());

  overlayWindow.once("ready-to-show", async () => {
    await positionOverlay();
    if (!hudHidden) overlayWindow.showInactive();
    ensureRunState(() => sendStatus(tr("hud.statusRunStateRecovered"), "warn"));
    // Совет и строку состояния HUD показывает сам по файлу мода (autoTick); первый
    // снимок — сразу, без задержки на дребезг.
    sendStatus(tr("hud.statusAuto"), "info");
    autoTick({ immediate: true });
  });
}

// OBS-04 live-apply: clamp + apply overlay geometry/opacity and language without
// restart. NEVER touches the overlay's focusable:false / setIgnoreMouseEvents
// click-through invariant (only hudMover does, for the handle and the move mode).
function applyLiveSettings(settings = loadSettings()) {
  const languageChanged = settings.language !== uiLanguage;
  uiLanguage = settings.language;
  overlaySettings = clampGeometry(settings.overlay || {});
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  // Окно всегда непрозрачно на 100%: overlay.opacity — плотность подложки карточки, текст
  // остаётся чётким.
  try {
    overlayWindow.setOpacity(1);
  } catch {
    // setOpacity may be a no-op on some platforms — ignore.
  }
  if (languageChanged && lastAnalysis) sendToOverlay("analysis", { ...lastAnalysis, debugDetails });
  sendHudConfig({ languageChanged });
  applyEcoMode();
  applyOverlayLayout();
}

// Рендерер сообщает размер карточки (CSS-пиксели) — окно подгоняется под неё.
ipcMain.on("hud:size", (_event, size) => {
  const width = Number(size?.width);
  const height = Number(size?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 50 || height < 20) return;
  overlayContentSize = { width: Math.ceil(width), height: Math.ceil(height) };
  applyOverlayLayout();
});

// OBS-03/OBS-04: a SEPARATE focusable BrowserWindow for settings + diagnostics.
// This window is NOT click-through (it must accept input) — keeping it separate is
// exactly what preserves the always-on-top overlay's click-through invariant.
let panelWindow = null;

function openPanelWindow() {
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.show();
    panelWindow.focus();
    return panelWindow;
  }
  panelWindow = new BrowserWindow({
    width: 420,
    height: 640,
    title: resolve(tr("hud.panelTitle"), uiLanguage),
    resizable: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  panelWindow.loadFile(path.join(__dirname, "renderer", "panel.html"));
  panelWindow.once("ready-to-show", () => {
    panelWindow.show();
    panelWindow.focus();
  });
  panelWindow.on("closed", () => {
    panelWindow = null;
  });
  return panelWindow;
}

function sendToPanel(channel, payload) {
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send(channel, payload);
  }
}

async function openDiagnostics() {
  const win = openPanelWindow();
  let status;
  try {
    status = await runDiagnostics();
  } catch (error) {
    // runDiagnostics is fail-safe, but guard anyway — never break the HUD.
    status = { error: error?.message || String(error) };
  }
  const deliver = () => sendToPanel("diagnostics", status);
  if (win.webContents.isLoading()) {
    win.webContents.once("did-finish-load", deliver);
  } else {
    deliver();
  }
}

function openSettings() {
  openPanelWindow();
}

ipcMain.handle("settings:get", () => loadSettings());
ipcMain.handle("settings:set", (_event, value) => {
  const next = updateSettings(value);
  applyLiveSettings(next);
  return next;
});

async function findGameWindowSource() {
  const display = screen.getPrimaryDisplay();
  const thumbnailSize = {
    width: Math.max(1600, display.size.width),
    height: Math.max(1000, display.size.height)
  };
  const sources = await desktopCapturer.getSources({
    types: ["window"],
    thumbnailSize,
    fetchWindowIcons: false
  });

  const windowSource = sources.find((source) => namesMatchCandidate(source.name, GAME_PROCESS_NAME));
  if (windowSource) return windowSource;

  throw new Error("Could not find a Slay the Spire 2 window source. Check Screen Recording permission and keep the game window visible.");
}

async function captureGameWindow() {
  await positionOverlay();
  try {
    return await captureMacWindow(GAME_PROCESS_NAME, CAPTURE_DIR);
  } catch (error) {
    sendStatus(tr("hud.nativeCaptureFailed", { message: error.message }), "warn");
  }

  let source;
  try {
    source = await findGameWindowSource();
    gameWindowLifecycle.recordVisible();
  } catch (error) {
    await handleMissingGameWindow(error);
    throw error;
  }
  const image = source.thumbnail;
  if (!image || image.isEmpty()) {
    throw new Error("Capture source returned an empty thumbnail. Check Screen Recording permission.");
  }
  const png = image.toPNG();
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  const capturePath = path.join(CAPTURE_DIR, "latest-window.png");
  fs.writeFileSync(capturePath, png);
  return {
    sourceName: source.name,
    sourceId: source.id,
    sourceType: "electron-window",
    capturePath,
    png
  };
}

function shouldRunRewardCropOcr(ocr = {}) {
  const text = String(ocr.text || "").toLowerCase();
  if (/\bchoose\s*a\s*card\b|\bskip\b/.test(text)) return true;
  const hasCardTypeLabels = /\b(attack|skill|power|skil|ill)\b/.test(text);
  const hasRewardEffects = /\b(deal|gain|lose|apply|exhaust|damage|block|strength|vulnerable)\b/.test(text);
  return Number(ocr.confidence || 0) < 55 || (hasCardTypeLabels && hasRewardEffects);
}

function summarizeModState(modState) {
  if (!modState) return null;
  return {
    status: modState.status,
    screenType: modState.screenType || null,
    ageMs: modState.ageMs ?? null,
    inRun: modState.inRun ?? null,
    statePath: modState.statePath || null,
    errors: modState.errors || []
  };
}

function publishAnalysis(analysis, { runState, gameSave, modState, trustObserved }) {
  analysis.gameSave = gameSave
    ? {
        path: gameSave.path,
        savedAt: gameSave.state.gameSave.savedAt,
        character: gameSave.state.character,
        hp: gameSave.state.hp,
        maxHp: gameSave.state.maxHp,
        gold: gameSave.state.gold,
        maxEnergy: gameSave.state.maxEnergy,
        floor: gameSave.state.floor,
        deckSize: gameSave.state.deck.length,
        relicCount: gameSave.state.relics.length,
        potions: gameSave.state.potions
      }
    : null;
  analysis.modState = summarizeModState(modState);
  analysis.statePath = STATE_PATH;
  analysis.debugDetails = debugDetails;
  lastAnalysis = analysis;

  if (trustObserved) {
    updateObservedBasics(analysis.observed);
  }
  // Выбор карты из события (modScreenType "card_choice") — не награда за бой:
  // в телеметрию наград его не пишем, чтобы не портить калибровку.
  if (analysis.screenType === "card_reward" && (!analysis.modScreenType || analysis.modScreenType === "card_reward")) {
    safeAppendTelemetry(analysis, runState, {
      eventType: "analysis",
      gameSavePath: gameSave?.path || null
    });
  }
  sendToOverlay("analysis", analysis);
}

// Авто-HUD: читает снимок мода, и если значимое содержимое изменилось и устоялось —
// пересчитывает совет (экраны с советом) или строку состояния (меню, карта, бой, костёр,
// мод не найден). Тот же экран с тем же содержимым повторно не пересчитывается, поэтому
// ручной OCR-совет (Ctrl+Option+A) держится, пока экран не сменится.
function autoTick(options = {}) {
  if (analyzing) return; // ручной анализ идёт — подождём следующего чтения
  let modState;
  try {
    // stat на каждом тике; чтение и разбор — только если мод записал новый файл.
    modState = modReader.read();
  } catch (error) {
    modState = { status: "invalid", errors: [error.message] };
  }
  const wasAlive = modAlive;
  modAlive = modState.status === "ok";
  // Свежий снимок мода и есть признак, что игра запущена — отдельный pgrep не нужен.
  if (modAlive) gameRunning = true;
  else if (wasAlive) probeGameProcess().then(() => scheduleAutoTick(0)).catch(() => {});
  const key = autoKey(modState, { gameRunning });
  const screen = modState.status === "ok" ? modState.screenType || null : null;
  // Сменился экран или мод только что ожил — заодно сверить положение окна игры.
  if (modAlive && (!wasAlive || screen !== lastAutoScreen)) refreshGameBoundsSoon(wasAlive ? "screen" : "mod-alive");
  lastAutoScreen = screen;
  if (key !== lastAutoKey) lastAutoKeyAt = Date.now();
  lastAutoKey = key;
  lastAutoSettleMs = modState.screenType === "combat" ? COMBAT_SETTLE_MS : SETTLE_MS;
  if (options.immediate) autoRefresh.force(key, screen);
  else if (!autoRefresh.observe(key, { screen, settleMs: modState.screenType === "combat" ? COMBAT_SETTLE_MS : SETTLE_MS })) return;

  try {
    let runState = null;
    let gameSave = null;
    let modAnalysis = null;
    if (modState.status === "ok" && modState.inRun) {
      const localRunState = ensureRunState(() => sendStatus(tr("hud.statusRunStateRecovered"), "warn"));
      gameSave = readLatestGameSaveState();
      runState = mergeModState(mergeRunStateWithGameSave(localRunState, gameSave?.state), modState);
      lastRunState = runState;
      lastGameSave = gameSave;
      modAnalysis = buildModAnalysis(modState, runState);
    }
    if (modAnalysis) {
      modAnalysis.auto = true;
      publishAnalysis(modAnalysis, { runState, gameSave, modState, trustObserved: true });
      sendStatus(tr("hud.statusAutoUpdated", { time: new Date().toLocaleTimeString("ru-RU") }), "success");
      debugLog(`auto: ${modState.screenType} → advice "${resolve(modAnalysis.advice?.recommendation, uiLanguage)}"`);
      debugEchoRenderer();
      return;
    }
    const status = buildStatusAnalysis(modState, { gameRunning });
    status.auto = true;
    status.modState = summarizeModState(modState);
    status.statePath = STATE_PATH;
    status.debugDetails = debugDetails;
    lastAnalysis = status;
    sendToOverlay("analysis", status);
    sendStatus(tr("hud.statusAuto"), modState.status === "ok" ? "info" : "warn");
    debugLog(`auto: ${modState.status}/${modState.screenType || "-"} (game ${gameRunning}) → status "${resolve(status.advice.recommendation, uiLanguage)}"`);
    debugEchoRenderer();
  } catch (error) {
    debugLog(`auto: failed: ${error.stack || error.message}`);
    sendStatus(tr("hud.autoAdviceError", { message: error.message }), "error");
    // Отпечаток уже отмечен опубликованным — без сброса HUD держал бы совет прошлого экрана.
    autoRefresh.reset();
  }
}

async function probeGameProcess() {
  lastGameProbeAt = Date.now();
  const alive = await isGameProcessAlive();
  if (alive !== gameRunning) debugLog(`game process ${alive ? "running" : "not running"}`);
  gameRunning = alive;
}

// Цикл авто-HUD на одном таймере: быстрые тики, пока новое содержимое устаивается; иначе
// редкая страховка. fs.watch будит его сразу после записи мода.
function scheduleAutoTick(delayMs) {
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = setTimeout(runAutoLoop, delayMs);
}

function runAutoLoop() {
  autoTimer = null;
  autoTick();
  const pending = lastAutoKey !== autoRefresh.published;
  if (!pending) {
    scheduleAutoTick(modAlive ? AUTO_IDLE_MS : AUTO_NO_GAME_MS);
    return;
  }
  // Следующий тик — ровно когда новое содержимое продержится settle-время (но не реже AUTO_POLL_MS):
  // совет появляется через ~settle после записи мода, а не на ближайшей «сетке» опроса.
  const untilSettled = lastAutoKeyAt + lastAutoSettleMs - Date.now() + 5;
  scheduleAutoTick(Math.min(AUTO_POLL_MS, Math.max(10, untilSettled)));
}

// Следим за папкой (мод пишет tmp + rename, файл каждый раз новый) и реагируем только на свой файл.
function ensureModWatcher() {
  const statePath = resolveStatePath(MOD_STATE_PATH_OVERRIDE || undefined);
  if (modWatcher && modWatchedPath === statePath) return;
  modWatcher?.close(); // снимок теперь в другой папке (Linux: игра для Linux или под Proton)
  modWatchedPath = statePath;
  const base = path.basename(statePath);
  try {
    modWatcher = fs.watch(path.dirname(statePath), { persistent: false }, (_event, name) => {
      if (!name || String(name) === base) scheduleAutoTick(MOD_WATCH_DEBOUNCE_MS);
    });
    modWatcher.on("error", () => {
      try { modWatcher.close(); } catch { /* уже закрыт */ }
      modWatcher = null;
    });
    debugLog(`watching ${statePath}`);
  } catch (error) {
    modWatcher = null; // папки ещё нет (игра не запускалась) — попробуем позже
    debugLog(`fs.watch unavailable: ${error.message}`);
  }
}

// Фон раз в HOUSEKEEPING_MS, без порождения процессов, пока мод жив: pgrep — только когда мод
// молчит, окно игры — раз в BOUNDS_REFRESH_MS и только при запущенной игре.
async function housekeeping() {
  ensureModWatcher();
  const now = Date.now();
  if (!modAlive && now - lastGameProbeAt >= GAME_PROBE_MS) {
    const before = gameRunning;
    await probeGameProcess();
    if (before !== gameRunning) scheduleAutoTick(0);
  }
  if ((modAlive || gameRunning) && Date.now() - lastBoundsAt >= BOUNDS_REFRESH_MS) {
    await refreshGameBounds("timer");
  }
}

async function analyzeCurrentScreen() {
  if (analyzing) {
    sendStatus(tr("hud.statusAlreadyAnalyzing"), "warn");
    return;
  }

  analyzing = true;
  sendStatus(tr("hud.statusCapture"), "info");
  try {
    const localRunState = ensureRunState(() => sendStatus(tr("hud.statusRunStateRecovered"), "warn"));
    const gameSave = readLatestGameSaveState();
    // Mod bridge (StsHudBridge): если свежий снимок мода есть, его контекст забега
    // приоритетнее сейва, а на экранах награды/выбора карты/реликвии, магазина и события
    // совет строится целиком из него, без захвата окна и OCR. Нет файла, он старше 10 с
    // или экран без данных — прежний OCR-путь.
    const modState = readModState();
    const runState = mergeModState(mergeRunStateWithGameSave(localRunState, gameSave?.state), modState);
    lastRunState = runState;
    lastGameSave = gameSave;
    const modAnalysis = buildModAnalysis(modState, runState);
    if (modAnalysis) {
      publishAnalysis(modAnalysis, { runState, gameSave, modState, trustObserved: true });
      sendStatus(tr("hud.statusModUpdated"), "success");
      return;
    }
    if (!MAC) {
      // Захват окна и OCR есть только на macOS; строку состояния по снимку мода покажет авто-HUD.
      sendToOverlay("status", { message: tr("hud.ocrOnlyOnMac"), level: "warn", flash: true, at: new Date().toISOString() });
      return;
    }
    const capture = await captureGameWindow();
    sendStatus(tr("hud.statusOcr", { source: capture.sourceName }), "info");
    const ocr = await ocrPngBuffer(capture.png, {
      captureDir: CAPTURE_DIR,
      psm: 4,
      extraPsmModes: [6, 11],
      timeoutMs: 15000
    });
    let rewardOcr = null;
    if (shouldRunRewardCropOcr(ocr)) {
      try {
        sendStatus(tr("hud.statusRewardOcr"), "info");
        rewardOcr = await ocrRewardCards(capture.png, {
          captureDir: CAPTURE_DIR,
          timeoutMs: 9000,
          extraPsmModes: [],
          nativeImage
        });
      } catch (error) {
        sendStatus(tr("hud.rewardOcrFailed", { message: error.message }), "warn");
      }
    }
    const analysis = analyzeScreen({
      fullOcr: ocr,
      rewardOcr,
      state: runState
    });
    analysis.capture = {
      sourceName: capture.sourceName,
      sourceId: capture.sourceId,
      capturePath: capture.capturePath
    };
    publishAnalysis(analysis, { runState, gameSave, modState, trustObserved: ocr.confidence >= 45 });
    sendStatus(tr("hud.statusUpdated"), "success");
  } catch (error) {
    const payload = {
      screenType: "error",
      confidence: 0,
      advice: {
        recommendation: tr("hud.statusError"),
        detail: error.message,
        pick: null
      },
      detectedCards: [],
      detectedEvent: null,
      observed: {},
      statePath: STATE_PATH,
      debugDetails,
      analyzedAt: new Date().toISOString()
    };
    lastAnalysis = payload;
    sendToOverlay("analysis", payload);
    sendStatus(error.message, "error");
  } finally {
    analyzing = false;
  }
}

function acceptCurrentRecommendation() {
  const pick = lastAnalysis?.advice?.pick;
  if (!pick) {
    sendStatus(tr("hud.statusNoPick"), "warn");
    return;
  }

  try {
    addAcceptedCard(pick, "hud-hotkey");
    if (lastAnalysis?.screenType === "card_reward") {
      safeAppendTelemetry(lastAnalysis, lastRunState || ensureRunState(), {
        eventType: "accepted",
        acceptedPick: pick,
        gameSavePath: lastGameSave?.path || null
      });
    }
    sendStatus(tr("hud.statusAccepted", { pick }), "success");
    sendToOverlay("analysis", {
      ...lastAnalysis,
      acceptedPick: pick,
      statePath: STATE_PATH,
      debugDetails
    });
  } catch (error) {
    sendStatus(tr("hud.stateUpdateFailed", { message: error.message }), "error");
  }
}

function toggleDebugDetails() {
  debugDetails = !debugDetails;
  sendStatus(debugDetails ? tr("hud.statusDetailsShown") : tr("hud.statusDetailsHidden"), "info");
  if (lastAnalysis) {
    sendToOverlay("analysis", {
      ...lastAnalysis,
      debugDetails
    });
  }
}

function registerShortcuts() {
  const shortcuts = [
    ["Control+Alt+A", analyzeCurrentScreen],
    ["Control+Alt+S", acceptCurrentRecommendation],
    ["Control+Alt+D", toggleDebugDetails],
    ["Control+Alt+I", openDiagnostics],
    ["Control+Alt+P", openSettings],
    ["Control+Alt+Q", () => app.quit()],
    ["Control+Alt+L", toggleLanguage],
    ["Control+Alt+G", toggleMoveMode],
    // Вид HUD: скрыть, прозрачнее/плотнее, меньше/больше, компактный/подробный, место.
    ["Control+Alt+H", toggleHudHidden],
    ["Control+Alt+[", () => updateOverlaySettings(
      { opacity: stepValue(overlaySettings.opacity, -0.1, 0.1, 1) },
      (o) => tr("hud.hudBackground", { opacity: Math.round(o.opacity * 100) }))],
    ["Control+Alt+]", () => updateOverlaySettings(
      { opacity: stepValue(overlaySettings.opacity, 0.1, 0.1, 1) },
      (o) => tr("hud.hudBackground", { opacity: Math.round(o.opacity * 100) }))],
    ["Control+Alt+-", () => updateOverlaySettings(
      { scale: clampScale(stepValue(overlaySettings.scale, -0.1, 0.7, 1.6)) },
      (o) => tr("hud.hudScale", { scale: Math.round(o.scale * 100) }))],
    ["Control+Alt+=", () => updateOverlaySettings(
      { scale: clampScale(stepValue(overlaySettings.scale, 0.1, 0.7, 1.6)) },
      (o) => tr("hud.hudScale", { scale: Math.round(o.scale * 100) }))],
    ["Control+Alt+C", () => updateOverlaySettings(
      { compact: !overlaySettings.compact },
      (o) => (o.compact ? tr("hud.hudCompactView") : tr("hud.hudDetailedView")))],
    ["Control+Alt+M", () => updateOverlaySettings(
      { position: nextPosition(overlaySettings.position), offsetX: 0, offsetY: 0 },
      (o) => `HUD: ${POSITION_LABELS[o.position] || o.position}`)]
  ];

  const failures = [];
  for (const [accelerator, handler] of shortcuts) {
    if (!globalShortcut.register(accelerator, handler)) failures.push(accelerator);
  }
  if (failures.length) {
    sendStatus(tr("hud.hotkeysFailed", { keys: failures.join(", ") }), "warn");
  }
}

// Двойной запуск (например, второй двойной клик по «Start HUD.command») не плодит HUD.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  console.log(resolve(tr("hud.sts2HudIsAlreadyRunning"), loadSettings().language));
  app.quit();
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  if (MAC) app.dock?.hide();

  await probeGameProcess();
  uiLanguage = loadSettings().language;
  createOverlayWindow();
  applyLiveSettings(loadSettings());
  registerShortcuts();
  await refreshGameBounds("start");
  ensureModWatcher();
  setInterval(() => { housekeeping().catch(() => {}); }, HOUSEKEEPING_MS).unref();
  scheduleAutoTick(AUTO_POLL_MS);
  for (const event of ["display-metrics-changed", "display-added", "display-removed"]) {
    screen.on(event, () => refreshGameBounds(event).catch(() => {}));
  }
  setupEcoMode();
  if (process.platform === "linux" && process.env.WAYLAND_DISPLAY && app.commandLine.getSwitchValue("ozone-platform") !== "x11") {
    console.warn("Wayland: the HUD cannot place its window or register hotkeys. Start it with ./start-hud.sh (X11 mode).");
  }
  debugLog(`auto-HUD started: watch + ${AUTO_POLL_MS}/${AUTO_IDLE_MS}/${AUTO_NO_GAME_MS} ms ticks`);
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  if (!MAC) app.quit();
});

process.on("uncaughtException", (error) => {
  sendStatus(tr("hud.uncaughtError", { message: error.message }), "error");
});

process.on("unhandledRejection", (error) => {
  sendStatus(`Unhandled error: ${error?.message || error}`, "error");
});
