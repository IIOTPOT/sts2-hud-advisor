const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sts2Hud", {
  onAnalysis(callback) {
    ipcRenderer.on("analysis", (_event, payload) => callback(payload));
  },
  onStatus(callback) {
    ipcRenderer.on("status", (_event, payload) => callback(payload));
  },
  // Вид HUD из settings.json: плотность подложки, компактный режим, масштаб.
  onConfig(callback) {
    ipcRenderer.on("hud-config", (_event, payload) => callback(payload));
  },
  // Размер карточки (CSS-пиксели): main подгоняет под него окно.
  reportSize(size) {
    ipcRenderer.send("hud:size", size);
  },
  // Перемещение мышью: наведение на ручку и перетаскивание (координаты main берёт у системы).
  onMove(callback) {
    ipcRenderer.on("hud-move", (_event, payload) => callback(payload));
  },
  reportHover(on) {
    ipcRenderer.send("hud:hover", on === true);
  },
  drag(phase, press) {
    ipcRenderer.send("hud:drag", phase, press);
  }
});

// Bridge for the SEPARATE focusable settings/diagnostics window (OBS-03/OBS-04).
// getSettings/setSettings — первые renderer→main каналы (invoke); onDiagnostics —
// push от main с собранным diagnostics-статусом. Оверлей этот мост не использует.
contextBridge.exposeInMainWorld("sts2Panel", {
  getSettings() {
    return ipcRenderer.invoke("settings:get");
  },
  setSettings(value) {
    return ipcRenderer.invoke("settings:set", value);
  },
  onDiagnostics(callback) {
    ipcRenderer.on("diagnostics", (_event, payload) => callback(payload));
  }
});
