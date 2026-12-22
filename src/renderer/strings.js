// Тексты окна HUD и панели настроек на двух языках. Окно без Node (sandbox), поэтому словарь
// отдельный от src/advisor/strings: подключается <script> перед renderer.js и panel.js.
// PATTERNS — строки совета, которые HUD узнаёт в готовом тексте (по языку этого текста).
(function (root) {
  const STRINGS = {
    ctx_card_reward: { ru: "Награда", en: "Reward" },
    ctx_card_choice: { ru: "Выбор карты", en: "Card choice" },
    ctx_deck_select: { ru: "Карта из колоды", en: "Deck card" },
    ctx_relic_choice: { ru: "Реликвия", en: "Relic" },
    ctx_shop: { ru: "Магазин", en: "Shop" },
    ctx_event: { ru: "Событие", en: "Event" },
    ctx_combat: { ru: "Бой", en: "Combat" },
    ctx_battle: { ru: "Бой", en: "Combat" },
    ctx_map: { ru: "Карта", en: "Map" },
    ctx_rest: { ru: "Костёр", en: "Rest site" },
    ctx_rest_site: { ru: "Костёр", en: "Rest site" },
    ctx_treasure: { ru: "Сундук", en: "Treasure" },
    ctx_rewards: { ru: "Награды", en: "Rewards" },
    ctx_crystal_sphere: { ru: "Хрустальный шар", en: "Crystal Sphere" },
    ctx_menu: { ru: "Меню", en: "Menu" },
    ctx_error: { ru: "Ошибка", en: "Error" },
    floor: { ru: " · этаж {n}", en: " · floor {n}" },
    starting: { ru: "Запускаю HUD…", en: "Starting HUD…" },
    startingDetail: { ru: "Ищу игру и мод — совет появится сам.", en: "Looking for the game and the mod — advice will appear on its own." },
    unsure: { ru: "не уверен в распознавании", en: "recognition uncertain" },
    moveHint: { ru: "Тащи карточку мышью. Двойной клик — место по умолчанию, ⌃⌥G или Esc — готово.", en: "Drag the card. Double-click resets the position, ⌃⌥G or Esc when done." },
    keysHint: { ru: "⌃⌥A обновить · ⌃⌥S принять · ⌃⌥D детали · ⌃⌥L язык EN/RU · ⌃⌥C компактно/подробно · ⌃⌥H скрыть · ⌃⌥M место · ⌃⌥G двигать мышью · ⌃⌥[ ] прозрачнее/плотнее · ⌃⌥− = меньше/больше", en: "⌃⌥A refresh · ⌃⌥S accept · ⌃⌥D details · ⌃⌥L language EN/RU · ⌃⌥C compact/detailed · ⌃⌥H hide · ⌃⌥M position · ⌃⌥G move by mouse · ⌃⌥[ ] lighter/denser · ⌃⌥− = smaller/larger" },
    incoming: { ru: "Входящий", en: "Incoming" },
    attacks: { ru: "Атаки", en: "Attacks" },
    none: { ru: "нет", en: "none" },
    block: { ru: "Блок", en: "Block" },
    hpLoss: { ru: "Потеря HP", en: "HP loss" },
    noLoss: { ru: "без потерь", en: "no loss" },
    minorIncoming: { ru: "входящий {n}", en: "incoming {n}" },
    minorBlock: { ru: "блок +{n}", en: "Block +{n}" },
    ostyDies: { ru: "Osty погибнет", en: "Osty dies" },
    stepTo: { ru: "{card} по {to}", en: "{card} ({to})" },
    rest: { ru: "Отдых", en: "Rest" },
    toBoss: { ru: "До босса", en: "Boss in" },
    gold: { ru: "Золото", en: "Gold" },
    goldLeft: { ru: "Останется", en: "Left" },
    damageToEnemies: { ru: "Урон по врагам: {text}", en: "Incoming by enemy: {text}" },
    potion: { ru: "Зелье", en: "Potion" },
    potions: { ru: "Зелья", en: "Potions" },
    node: { ru: "Узел", en: "Node" },
    mapBoss: { ru: "босс ~{n} HP", en: "boss ~{n} HP" },
    mapElites: { ru: "элит {n}", en: "elites {n}" },
    mapRests: { ru: "костров {n}", en: "rests {n}" },
    risk: { ru: "риск", en: "risk" },
    go: { ru: "иди", en: "go" },
    option: { ru: "Вариант", en: "Option" },
    locked: { ru: "недоступно", en: "locked" },
    take: { ru: "бери", en: "take" },
    buy: { ru: "купи", en: "buy" },
    pickThis: { ru: "эту", en: "this" },
    tag_enchant: { ru: "зачаруй", en: "enchant" },
    tag_upgrade: { ru: "улучши", en: "upgrade" },
    tag_remove: { ru: "удали", en: "remove" },
    tag_transform: { ru: "меняй", en: "transform" },
    cost: { ru: "{n} зол.", en: "{n}g" },
    skip: { ru: "Пропустить", en: "Skip" },
    skipTag: { ru: "пропусти", en: "skip" },
    auto: { ru: " · авто", en: " · auto" },
    confidence: { ru: "уверенность {n}%", en: "confidence {n}%" },
    notSerialized: { ru: "(не удалось сериализовать)", en: "(could not serialize)" },
    waiting: { ru: "Ожидание", en: "Waiting" },
    noAdvice: { ru: "Нет совета", en: "No advice" },
    accepted: { ru: "Принято: {pick}", en: "Accepted: {pick}" },
    p_title: { ru: "STS2 — Настройки и диагностика", en: "STS2 — Settings & Diagnostics" },
    p_diag: { ru: "Диагностика", en: "Diagnostics" },
    p_screen: { ru: "Screen Recording", en: "Screen Recording" },
    p_access: { ru: "Accessibility", en: "Accessibility" },
    p_window: { ru: "Окно игры", en: "Game window" },
    p_save: { ru: "Файл сейва", en: "Save file" },
    p_settings: { ru: "Настройки", en: "Settings" },
    p_width: { ru: "Ширина оверлея", en: "Overlay width" },
    p_height: { ru: "Высота оверлея", en: "Overlay height" },
    p_opacity: { ru: "Непрозрачность", en: "Opacity" },
    p_language: { ru: "Язык", en: "Language" },
    p_tesseract: { ru: "Путь к Tesseract", en: "Tesseract path" },
    p_swift: { ru: "Путь к Swift", en: "Swift path" },
    p_telemetry: { ru: "Включить телеметрию (opt-in)", en: "Enable telemetry (opt-in)" },
    p_telemetryNote: { ru: "Телеметрия по умолчанию ВЫКЛЮЧЕНА. При включении локально (только на этом компьютере, без отправки в сеть) записываются обезличенные события решений на экранах награды: тип экрана, рекомендованная и принятая карта, тир. Данные никуда не передаются и нужны только для оценки качества советов. Файл остаётся локальным; выключите опцию — запись прекращается полностью.", en: "Telemetry is OFF by default. When enabled, anonymous reward-screen decisions are recorded locally (on this computer only, nothing is sent over the network): screen type, recommended and accepted card, tier. The data goes nowhere and is only used to evaluate advice quality. The file stays local; turn the option off and recording stops completely." },
    p_saveButton: { ru: "Сохранить", en: "Save" },
    p_saved: { ru: "Сохранено", en: "Saved" },
    p_error: { ru: "Ошибка: {message}", en: "Error: {message}" }
  };

  const PATTERNS = {
    criticalReason: {
      ru: /не выжить|смертел|опасн|провер|осторож|не обещ|неизвест|возможно|зель|сначала|порядок|не играй|не трать|сбегут|наращивает|не больше \d+ HP|шип|отраж/i,
      en: /no survival|no way to survive|lethal|danger|risk|check|unknown|possibly|potion|\bfirst\b|don't play|play nothing|flee|gain(?:s|ing) (?:\+\d+ )?Strength|max \d+ HP|damage to you/i
    },
    dangerTitle: {
      ru: /^(Смертельно|Опасно)/,
      en: /^(Lethal hit|Danger)/
    },
    noSurvival: {
      ru: /не выжить/i,
      en: /no survival|no way to survive/i
    },
    bestChance: {
      ru: /^Лучший шанс/i,
      en: /^Best chance/i
    },
    eventRecognized: {
      ru: /^Событие распознано/i,
      en: /^Event recognized/i
    },
    lockedLine: {
      ru: /^Недоступно:/,
      en: /^Locked:/
    },
    tierLine: {
      ru: /^[^.:]{1,60}: тир [SABCD]$/i,
      en: /^[^.:]{1,60}: tier [SABCD]$/i
    },
    goldLeftLine: {
      ru: /^Останется \d+\s*g?$/i,
      en: /^\d+g left$/i
    },
    incomingBreakdown: {
      ru: /^Входящий урон \d+ \(([^)]+)\)/,
      en: /^Incoming damage \d+ \(([^)]+)\)/
    },
    incomingLine: {
      ru: /^Входящий урон \d+/,
      en: /^Incoming damage \d+/
    },
    noAttackLine: {
      ru: /^Враги в этот ход не атакуют/,
      en: /^Enemies don't attack this turn/
    },
    planPrefix: {
      ru: /^План:\s*/,
      en: /^Plan:\s*/
    },
    loseHp: {
      ru: /[,;]?\s*потеряешь \d+ HP \(останется \d+\)/g,
      en: /[,;]?\s*you lose \d+ HP \(\d+ left\)/g
    },
    potionFits: {
      ru: /^уместно/,
      en: /^good here/
    }
  };

  let lang = "en";
  // Клавиши в текстах — как на Mac (⌃⌥); на остальных системах это Ctrl+Alt.
  const MAC = /mac/i.test(root.navigator?.platform || "mac");

  const api = {
    STRINGS,
    PATTERNS,
    has: (key) => Object.hasOwn(STRINGS, key),
    getLanguage: () => lang,
    setLanguage(next) {
      if (next === "ru" || next === "en") lang = next;
    },
    tx(key, params = {}) {
      const text = STRINGS[key][lang].replace(/\{(\w+)\}/g, (_m, name) => String(params[name]));
      return MAC ? text : text.replaceAll("⌃⌥", "Ctrl+Alt+");
    },
    pattern: (key) => PATTERNS[key][lang]
  };

  if (typeof module === "object" && module.exports) module.exports = api;
  else root.hudStrings = api;
})(typeof window === "undefined" ? globalThis : window);
