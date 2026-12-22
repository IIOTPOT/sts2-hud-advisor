// Готовый для окна HUD совет: один язык и, по-русски, подписи-переводы к английским именам.
// Исходный payload (тексты на обоих языках) не меняется — его можно показать снова на другом языке.

const { localize } = require("./i18n");
const { withLocalNames } = require("./localized-names");

function presentAnalysis(payload, language, options = {}) {
  if (!payload || typeof payload !== "object") return payload;
  const shown = localize(payload, language);
  // English — только английские названия, без перевода в скобках.
  return { ...(language === "ru" ? withLocalNames(shown, options) : shown), uiLanguage: language };
}

module.exports = { presentAnalysis };
