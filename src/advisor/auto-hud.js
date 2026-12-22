// Авто-HUD: HUD сам следит за снимком мода и пересчитывает совет, когда меняется экран или
// его значимое содержимое. Здесь только чистая логика:
//   autoKey()             — отпечаток значимого содержимого (без ts/seq/возраста);
//   createAutoRefresh()   — защита от дребезга: публикуем, когда отпечаток устоялся;
//   buildStatusAnalysis() — понятная строка состояния для экранов без совета.
// Чтение файла, таймер и отправка в окно — в src/main.js.

const { MOD_ADVICE_SCREENS } = require("./mod-bridge");
const { each, tr } = require("./i18n");

const KEYS_HINT = "status.ctrlOptionARefreshManually";

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

// Отпечаток того, что влияет на совет или строку состояния. Время записи, seq и возраст файла
// сюда не входят: мод перезаписывает файл раз в 2 с даже без изменений.
function autoKey(mod, options = {}) {
  if (!mod) return "none";
  const game = options.gameRunning === true ? "up" : options.gameRunning === false ? "down" : "unknown";
  if (mod.status !== "ok") return `status:${mod.status}|game:${game}`;
  const s = mod.state || {};
  return JSON.stringify([
    mod.screenType,
    mod.inRun === true,
    s.characterId || null,
    s.act ?? null,
    s.floor ?? null,
    s.hp ?? null,
    s.maxHp ?? null,
    s.gold ?? null,
    s.maxEnergy ?? null,
    asArray(s.deck),
    asArray(s.relicIds),
    asArray(s.potionIds),
    mod.offer ?? null,
    mod.combat ?? null
  ]);
}

// Публикуем только устоявшийся отпечаток: он должен совпасть settleReads раз подряд, а если
// передан settleMs — продержаться без изменений не меньше settleMs (в бою ~450 мс: пока карты
// ложатся в руку и пополняется энергия, план не строим). Тот же отпечаток повторно не публикуется.
//
// Смена экрана (timing.screen ≠ опубликованному) устаивается по самому экрану, а не по всему
// отпечатку: содержимое нового экрана может меняться на каждой записи мода (анимации, превью
// чисел), и тогда полный отпечаток не устоялся бы никогда — HUD залипал на прошлом экране
// (живой баг: «Раздача карт…» поверх выбора карты награды). На том же экране непрерывная смена
// содержимого тоже не держит HUD дольше maxWaitMs.
function createAutoRefresh(options = {}) {
  const settleReads = Math.max(1, Number(options.settleReads) || 2);
  const maxWaitMs = Number.isFinite(options.maxWaitMs) ? options.maxWaitMs : 1500;
  let published = null;
  let publishedScreen;
  let candidate = null;
  let seen = 0;
  let since = 0;
  let screenCandidate;
  let screenSeen = 0;
  let screenSince = 0;
  let pendingSince = null;
  const publish = (key, screen) => {
    published = key;
    publishedScreen = screen;
    candidate = null;
    seen = 0;
    screenCandidate = undefined;
    screenSeen = 0;
    pendingSince = null;
  };
  return {
    observe(key, timing = {}) {
      const now = Number.isFinite(timing.now) ? timing.now : Date.now();
      const timed = Number.isFinite(timing.settleMs);
      if (key === published) {
        candidate = null;
        seen = 0;
        screenCandidate = undefined;
        screenSeen = 0;
        pendingSince = null;
        return false;
      }
      if (pendingSince === null) pendingSince = now;
      if (key !== candidate) {
        candidate = key;
        seen = 1;
        since = now;
      } else {
        seen += 1;
      }
      let settled = timed ? now - since >= timing.settleMs : seen >= settleReads;
      const screen = timing.screen;
      if (!settled && screen !== undefined && screen !== publishedScreen) {
        if (screen !== screenCandidate) {
          screenCandidate = screen;
          screenSeen = 1;
          screenSince = now;
        } else {
          screenSeen += 1;
        }
        settled = timed ? screenSeen >= 2 && now - screenSince >= timing.settleMs : screenSeen >= settleReads;
      }
      if (!settled && timed && now - pendingSince >= maxWaitMs) settled = true;
      if (settled) {
        publish(key, screen);
        return true;
      }
      return false;
    },
    // Опубликовать сразу, без ожидания (первый показ при старте HUD).
    force(key, screen) {
      publish(key, screen);
    },
    reset() {
      publish(null, undefined);
    },
    get published() {
      return published;
    }
  };
}

function runContextLine(state = {}) {
  const parts = [];
  if (state.character) parts.push(state.character);
  if (Number.isFinite(state.act)) parts.push(tr("status.act", { act: state.act }));
  if (Number.isFinite(state.floor)) parts.push(tr("status.floor", { floor: state.floor }));
  if (Number.isFinite(state.hp) && Number.isFinite(state.maxHp)) parts.push(`HP ${state.hp}/${state.maxHp}`);
  return parts.join(" · ");
}

function headline(label, state) {
  const context = runContextLine(state);
  const text = context ? `${label} · ${context}` : label;
  return each((s) => (s.length <= 70 ? s : `${s.slice(0, 69)}…`), text);
}

const SCREEN_LABELS = {
  get card_reward() { return tr("status.cardReward"); },
  get card_choice() { return tr("status.cardChoice"); },
  get deck_select() { return tr("status.deckCardChoice"); },
  get relic_choice() { return tr("status.relicChoice"); },
  get shop() { return tr("status.shop"); },
  get event() { return tr("status.event"); },
  get combat() { return tr("status.combat"); },
  get crystal_sphere() { return tr("status.crystalSphere"); }
};

function restHint(state) {
  if (!Number.isFinite(state.hp) || !Number.isFinite(state.maxHp) || state.maxHp <= 0) {
    return tr("status.restSiteBelowHalfHp");
  }
  const ratio = state.hp / state.maxHp;
  if (ratio < 0.5) return tr("status.belowHalfHpUsuallyBetter");
  if (ratio < 0.7) return tr("status.mediumHpRestBeforeAn");
  return tr("status.hpIsFineUsuallyBetter");
}

function inRunStatus(mod) {
  const state = mod.state || {};
  switch (mod.screenType) {
    case "map":
      return {
        recommendation: headline(tr("status.map"), state),
        // Совет по пути строится по графу карты (мод 0.3.4); здесь — только если графа нет.
        detail: /\/0\.(2(\.\d+)?|3(\.[0-3])?)$/.test(String(mod.schema || ""))
          ? tr("status.pathAdviceNeedsMod0")
          : tr("status.pickYourPathAdviceAppears")
      };
    case "combat": {
      // Блок combat появился в схеме 0.3. Старый мод (0.2) его не пишет.
      const oldMod = /\/0\.2(\.|$)/.test(String(mod.schema || ""));
      return {
        recommendation: headline(tr("status.combat"), state),
        detail: oldMod
          ? tr("status.turnPlansNeedMod0")
          : tr("status.waitingForTheTurnTo")
      };
    }
    case "combat_card_select":
      // Выбор карт в бою (мод 0.3.14): совета нет — источник экрана не моделирую или карт нет.
      return {
        recommendation: headline(tr("status.combat"), state),
        detail: tr("status.cardChoiceThisEffectIsnt")
      };
    case "rest":
      return { recommendation: headline(tr("status.restSite"), state), detail: restHint(state) };
    case "rewards":
      return {
        recommendation: headline(tr("status.rewards"), state),
        detail: tr("status.openTheCardRewardOr")
      };
    case "merchant":
      return {
        recommendation: headline(tr("status.merchant"), state),
        detail: tr("status.openTheShopBuyingAdvice")
      };
    case "treasure":
      return {
        recommendation: headline(tr("status.treasure"), state),
        detail: tr("status.openTheChestRelicAdvice")
      };
    default:
      if (mod.screenType === "event" && (mod.offer?.finished || (mod.offer?.id && !asArray(mod.offer.options).length))) {
        return {
          recommendation: headline(tr("status.event"), state),
          detail: tr("status.eventFinishedWaitingForThe")
        };
      }
      if (MOD_ADVICE_SCREENS.has(mod.screenType) || SCREEN_LABELS[mod.screenType]) {
        return {
          recommendation: tr("status.waitingForScreenData", { SCREENLABELS: SCREEN_LABELS[mod.screenType] || mod.screenType }),
          detail: tr("status.theScreenIsStillOpening")
        };
      }
      return {
        recommendation: headline(tr("status.inARun"), state),
        detail: tr("status.waitingForAChoiceA")
      };
  }
}

function problemStatus(mod, gameRunning) {
  if (mod.status === "invalid") {
    return {
      recommendation: tr("status.modVersionMismatch"),
      detail: tr("status.theModsDataFormatDoesnt")
    };
  }
  if (gameRunning === false) {
    return {
      recommendation: tr("status.waitingForTheGame"),
      detail: tr("status.slayTheSpire2Isnt")
    };
  }
  if (mod.status === "stale" && gameRunning === true) {
    return {
      recommendation: tr("status.modNotResponding"),
      detail: tr("status.theGameIsRunningBut")
    };
  }
  if (gameRunning === true) {
    return {
      recommendation: tr("status.modNotLoaded"),
      detail: tr("status.theGameIsRunningWithout")
    };
  }
  return {
    recommendation: tr("status.modNotFound"),
    detail: tr("status.startTheGameViaSteam")
  };
}

// Анализ-«строка состояния» в той же форме, что и обычный анализ (renderer его понимает).
function buildStatusAnalysis(mod, options = {}) {
  const status = mod?.status || "missing";
  let text;
  if (status !== "ok") text = problemStatus(mod || { status }, options.gameRunning);
  else if (!mod.inRun) {
    text = {
      recommendation: tr("status.waitingForARun"),
      detail: tr("status.modConnectedStartOrContinue")
    };
  } else text = inRunStatus(mod);

  const state = (status === "ok" && mod.state) || {};
  return {
    kind: "status",
    screenType: status === "ok" ? (mod.inRun ? mod.screenType : "menu") : `mod-${status}`,
    modScreenType: status === "ok" ? mod.screenType : null,
    source: status === "ok" ? "mod" : "status",
    confidence: null,
    advice: { ...text, pick: null },
    keysHint: tr(KEYS_HINT),
    detectedCards: [],
    detectedEvent: null,
    observed: {
      hp: state.hp ?? null,
      maxHp: state.maxHp ?? null,
      gold: state.gold ?? null,
      floor: state.floor ?? null
    },
    ocrText: "",
    ocrLines: [],
    rewardOcr: null,
    imagePath: null,
    analyzedAt: new Date().toISOString()
  };
}

module.exports = {
  KEYS_HINT,
  autoKey,
  buildStatusAnalysis,
  createAutoRefresh,
  runContextLine
};
