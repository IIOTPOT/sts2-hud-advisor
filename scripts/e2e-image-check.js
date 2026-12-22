const fs = require("node:fs");
const path = require("node:path");

// Opt-in image E2E: прогоняет реальный OCR-pipeline по сырым картинкам пользователя.
// raw-captures/ — локальные приватные данные (gitignored), их нет в CI и у большинства машин,
// поэтому при отсутствии картинок скрипт авто-скипается с exit 0 (не ошибка).
const IMAGE_DIR = path.join(__dirname, "..", "raw-captures");

// silent-catch паттерн (как в src/advisor/card-db.js): любая I/O-ошибка трактуется как
// "картинок нет" → авто-skip, а не падение.
function imagesPresent() {
  try {
    return fs.existsSync(IMAGE_DIR) && fs.readdirSync(IMAGE_DIR).some((file) => /\.(png|jpe?g)$/i.test(file));
  } catch {
    return false;
  }
}

if (!imagesPresent()) {
  console.log(`E2E image check пропущен: нет картинок в ${IMAGE_DIR} (положи .png/.jpg для запуска).`);
  process.exit(0);
}

// OCR-движки (Tesseract / Apple Vision) вне scope детерминированных тестов — реальный прогон
// добавляется в последующих планах фазы. Здесь только заглушка точки входа.
// TODO(ocr-match): прогнать analyzeScreen по реальным крапам из raw-captures/.
console.log(`E2E image check: найдены картинки в ${IMAGE_DIR}; OCR-прогон будет добавлен в последующих планах.`);
