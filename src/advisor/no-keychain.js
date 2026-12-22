// HUD ничего не шифрует и секретов не хранит, но Chromium сам заводит в системной связке ключей запись
// «<имя приложения> Safe Storage» для cookie. А если домашняя папка подменена и связки в ней нет, macOS
// показывает окно «Связка ключей не найдена», кнопка которого сбрасывает связку пользователя.
// Поэтому: связка отключена при любом запуске Electron, а с чужой домашней папкой он не запускается.

const os = require("node:os");

function foreignHome({ platform = process.platform, home = os.homedir(), realHome = os.userInfo().homedir } = {}) {
  return platform === "darwin" && home !== realHome;
}

// Для скриптов, которые сами запускают Electron.
function assertRealHome(where) {
  if (foreignHome(where)) throw new Error("Electron must not start with a replaced HOME: macOS would offer to reset the keychain.");
}

// Первым делом в каждом главном процессе Electron, до app.whenReady().
function disableKeychain(app) {
  assertRealHome();
  app.commandLine.appendSwitch("use-mock-keychain"); // macOS
  app.commandLine.appendSwitch("password-store", "basic"); // Linux: без gnome-keyring и kwallet
}

module.exports = { assertRealHome, disableKeychain, foreignHome };
