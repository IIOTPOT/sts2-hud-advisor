// Renderer for the SEPARATE focusable settings/diagnostics window.
// НЕ трогает click-through оверлей (отдельное окно). Общается с main через
// preload-мост sts2Panel (getSettings/setSettings invoke + onDiagnostics).

const DIAG_KEYS = ["tesseract", "swift", "screenRecording", "accessibility", "gameWindow", "savePath"];
const { tx } = window.hudStrings;
const OK_PATTERN = /^(ok|visible|granted|trusted)$/i;

function renderDiagnostics(status) {
  if (!status || typeof status !== "object") return;
  for (const key of DIAG_KEYS) {
    const el = document.getElementById(`diag-${key}`);
    if (!el) continue;
    const value = status[key];
    el.textContent = value === undefined || value === null ? "—" : String(value);
    el.dataset.ok = String(OK_PATTERN.test(String(value)));
  }
}

function applyLanguage(language) {
  window.hudStrings.setLanguage(language);
  document.documentElement.lang = window.hudStrings.getLanguage();
  document.title = tx("p_title");
  for (const node of document.querySelectorAll("[data-text]")) node.textContent = tx(node.dataset.text);
}

function fillForm(settings) {
  if (!settings || typeof settings !== "object") return;
  applyLanguage(settings.language);
  const overlay = settings.overlay || {};
  document.getElementById("overlay-width").value = overlay.width ?? "";
  document.getElementById("overlay-height").value = overlay.height ?? "";
  document.getElementById("overlay-opacity").value = overlay.opacity ?? "";
  document.getElementById("language").value = settings.language || "en";
  const toolPaths = settings.toolPaths || {};
  document.getElementById("tool-tesseract").value = toolPaths.tesseract || "";
  document.getElementById("tool-swift").value = toolPaths.swift || "";
  document.getElementById("telemetry-enabled").checked = Boolean(settings.telemetry && settings.telemetry.enabled);
}

function collectForm() {
  const tesseract = document.getElementById("tool-tesseract").value.trim();
  const swift = document.getElementById("tool-swift").value.trim();
  return {
    overlay: {
      width: Number(document.getElementById("overlay-width").value),
      height: Number(document.getElementById("overlay-height").value),
      opacity: Number(document.getElementById("overlay-opacity").value)
    },
    language: document.getElementById("language").value,
    toolPaths: {
      tesseract: tesseract || null,
      swift: swift || null
    },
    telemetry: { enabled: document.getElementById("telemetry-enabled").checked }
  };
}

async function init() {
  if (window.sts2Panel) {
    window.sts2Panel.onDiagnostics(renderDiagnostics);
    try {
      const settings = await window.sts2Panel.getSettings();
      fillForm(settings);
    } catch {
      // Настройки недоступны — оставляем форму пустой (defaults подтянутся на save).
    }
  }

  const form = document.getElementById("settings-form");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const statusEl = document.getElementById("settings-status");
    try {
      const saved = await window.sts2Panel.setSettings(collectForm());
      fillForm(saved);
      statusEl.textContent = tx("p_saved");
    } catch (error) {
      statusEl.textContent = tx("p_error", { message: error?.message || error });
    }
  });
}

init();
