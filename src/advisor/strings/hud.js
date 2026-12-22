module.exports = {
  leftUnderTheRelics: {
    ru: "слева под реликвиями",
    en: "left, under the relics"
  },
  topCenter: {
    ru: "сверху по центру",
    en: "top center"
  },
  topRight: {
    ru: "справа сверху",
    en: "top right"
  },
  statusCapture: {
    ru: "Захватываю окно игры...",
    en: "Capturing the game window..."
  },
  statusOcr: {
    ru: "OCR окна {source}...",
    en: "OCR of window {source}..."
  },
  statusRewardOcr: {
    ru: "OCR зон карт награды...",
    en: "OCR of reward card zones..."
  },
  statusUpdated: {
    ru: "Совет обновлён.",
    en: "Advice updated."
  },
  statusModUpdated: {
    ru: "Совет обновлён по данным мода.",
    en: "Advice updated from mod data."
  },
  statusAccepted: {
    ru: "Принято: {pick}; добавлено в run-state.json.",
    en: "Accepted: {pick}; added to run-state.json."
  },
  statusNoPick: {
    ru: "Нет выбранной карты для принятия.",
    en: "No card selected to accept."
  },
  statusAlreadyAnalyzing: {
    ru: "Анализ уже выполняется.",
    en: "Analysis already in progress."
  },
  statusGameWindowWaiting: {
    ru: "Жду окно игры. HUD сам подхватит игру.",
    en: "Waiting for the game window. The HUD will pick it up."
  },
  statusPaused: {
    ru: "Пауза: окно игры не видно",
    en: "Paused: game window not visible"
  },
  statusTelemetryFailed: {
    ru: "Телеметрия не записана (диск/права). Совет показан.",
    en: "Telemetry not recorded (disk/permissions). Advice still shown."
  },
  statusRunStateRecovered: {
    ru: "run-state.json повреждён — восстановлен по умолчанию.",
    en: "run-state.json was corrupted — restored to defaults."
  },
  statusError: {
    ru: "Ошибка захвата/OCR",
    en: "Capture/OCR error"
  },
  statusAuto: {
    ru: "Совет обновляется сам",
    en: "Advice refreshes itself"
  },
  statusAutoUpdated: {
    ru: "Обновлено само · {time}",
    en: "Auto-updated · {time}"
  },
  statusDetailsShown: {
    ru: "Детали показаны.",
    en: "Details shown."
  },
  statusDetailsHidden: {
    ru: "Детали скрыты.",
    en: "Details hidden."
  },
  autoAdviceError: {
    ru: "Авто-совет: ошибка {message}",
    en: "Auto-advice: error {message}"
  },
  hudBackground: {
    ru: "HUD: плотность фона {opacity}%",
    en: "HUD: background {opacity}%"
  },
  hudScale: {
    ru: "HUD: масштаб {scale}%",
    en: "HUD: scale {scale}%"
  },
  hudCompactView: {
    ru: "HUD: компактный вид",
    en: "HUD: compact view"
  },
  hudDetailedView: {
    ru: "HUD: подробный вид",
    en: "HUD: detailed view"
  },
  sts2HudIsAlreadyRunning: {
    ru: "STS2 HUD уже запущен — второй экземпляр не нужен.",
    en: "STS2 HUD is already running — no second instance needed."
  },
  ocrOnlyOnMac: {
    ru: "Чтение экрана (OCR) есть только на macOS. Здесь совет даёт мод: npm run doctor проверит его.",
    en: "Screen reading (OCR) works on macOS only. Here the advice comes from the mod: npm run doctor checks it."
  },
  nativeCaptureFailed: {
    ru: "Захват окна не удался, пробую через Electron: {message}",
    en: "Native window capture failed, trying Electron window source: {message}"
  },
  rewardOcrFailed: {
    ru: "OCR зон награды не удался, беру полный OCR: {message}",
    en: "Reward crop OCR failed, using full OCR: {message}"
  },
  stateUpdateFailed: {
    ru: "Не удалось обновить run-state.json: {message}",
    en: "State update failed: {message}"
  },
  hotkeysFailed: {
    ru: "Горячие клавиши заняты: {keys}",
    en: "Could not register hotkeys: {keys}"
  },
  uncaughtError: {
    ru: "Необработанная ошибка: {message}",
    en: "Uncaught error: {message}"
  },
  panelTitle: {
    ru: "STS2 — Настройки и диагностика",
    en: "STS2 — Settings & Diagnostics"
  }
};
