# STS2 HUD Bridge — read-only мод-мост (v0.3.17, игра v0.111.1)

Мод пишет состояние игры в JSON, а HUD (`src/main.js`) берёт из него предложенные карты и контекст
забега вместо OCR. Совет HUD строит прежними скорерами (`reward-scorer`, `relic-scorer`), а на
экранах `shop` и `event` — модулями `src/advisor/advice/shop.js` и `adviseModEvent` в
`src/advisor/advice/event.js` (событие ищется в базе по точному `event.id`, заблокированные
варианты не советуются). На экране `combat` (схема 0.3) — план хода модулем
`src/advisor/advice/mod-combat.js`. С 0.3.3 — костёр (`src/advisor/advice/rest.js`: отдых или
улучшение и 3 лучших кандидата по Upgrade Elo) и зелья на экране наград (`src/advisor/potion-advice.js`).
Статистика сообщества для событий, костров, улучшений и зелий — офлайн-снимок
`data/codex-extra-metrics.json` (`npm run fetch:codex-extra`). С 0.3.4 — совет по маршруту на экране
карты (`src/advisor/advice/route.js` по графу акта и таблице `data/route-stats.json`). HUD читает файл сам ~3 раза в секунду и пересчитывает совет,
когда меняется экран или его содержимое (без клавиш).

**Инвариант:** только чтение. Мод не управляет игрой, не меняет сейв, не ставит Harmony-патчи,
не ходит в сеть. В манифесте `affects_gameplay: false`.

## Как это устроено

- `ModEntry.cs`: `[ModInitializer("Initialize")]` подписывает опрос на сигнал `SceneTree.ProcessFrame`.
- `BridgePoller.cs` работает в игровом потоке и с 0.3.6 подстраивает частоту опроса под экран.
  - Каждый кадр он только сравнивает время.
  - Раз в 100 мс проверяет, сменился ли объект текущего экрана и идёт ли забег. Проверка дешёвая и
    без выделения памяти.
  - Полный снимок строит сразу после смены экрана, затем 1,5 с раз в 250 мс, пока экран заполняется.
  - В бою и на экранах выбора (награда, выбор карты или реликвии, магазин, событие, Crystal Sphere)
    строит снимок раз в 250 мс.
  - На статичных экранах (карта, меню, костёр, награды, торговец, сундук) — раз в 1 с.
  - Файл пишет только при изменении содержимого (`ts`, `seq` и `perf` изменением не считаются) и не
    реже раза в 2 с, чтобы HUD мог судить о свежести по `ts` (HUD считает снимок старым через 10 с).
  - JSON компактный, без отступов. Для чтения глазами: `jq . sts-hud-state.json`.
- `Snapshot.cs` определяет экран через `ActiveScreenContext.Instance.GetCurrentScreen()`, то есть тем
  же способом, каким игра находит верхний экран. Данные читаются через публичные модели:
  `RunManager.Instance.DebugOnlyGetState()`, `LocalContext.GetMe()`, `Player`, `CardModel`,
  `MerchantInventory`, `EventRoom`. Варианты на экранах выбора хранятся только в приватных полях узла.
  Их мод читает по точным именам с проверкой типа: `_options`, `_extraOptions`, `_cards`, `_canSkip`,
  `_relics`, `EventModel._currentOptions`. Если игра переименует поле, в `debug` появится
  `api-drift: field … missing or retyped`.
- Блок `perf` (0.3.6) лежит рядом с `ts` и `seq`: `intervalMs` (текущий период опроса), `polls`,
  `writes`, `unchanged` (опросы без записи), `screenChanges`, `buildMsAvg` и `buildMsMax` (сборка
  снимка, среднее и максимум за 1–2 минуты), `jsonMsAvg` (сериализация), `bytes`, `uptimeS`. Счётчики
  почти ничего не стоят: две отметки времени на опрос. HUD блок не читает, его выводит `npm run perf`.
- `StateWriter.cs` пишет атомарно (`.tmp` + rename) в фоновом потоке. Файл:
  `~/Library/Application Support/SlayTheSpire2/sts-hud-state.json` (macOS; другие системы — [docs/mod.md](../docs/mod.md)).

## Схема `sts-hud-bridge/0.3`

0.3 совместима с 0.2: все поля 0.2 на месте, добавлен блок `combat` на экране боя. 0.3.1 добавляет
в `combat` поля `turnState`, `actions`, `potions` (мод 0.3.1); 0.3.2 — `vs` у Calculated-урона и
`displayAmount`/`description` у сил; 0.3.3 — блоки `rest` и `rewards` и `wouldKill` у вариантов события;
0.3.4 — блок `map` (граф карты акта) на экране карты (см. ниже). HUD принимает
и 0.2, и 0.3 (на 0.2 в бою — строка состояния и OCR по Ctrl+Option+A).

Общие поля: `schema`, `mod{id,version}`, `affects_gameplay:false`, `ts` (Unix-время **в мс**),
`seq`, `inRun`, `screen` (класс узла игры), `screenType`, `run`, `debug[]`.

`run`: `characterId`, `character` (локализованное имя), `act` (с 1), `floor` (этаж в акте),
`totalFloor`, `ascension`, `room`, `hp`, `maxHp`, `gold`, `maxEnergy`,
`deck[]`, `relics[]`, `potions[]`, `potionSlots`.
Карта: `{id:"CARD.X", name, upgraded, upgrades, type, rarity, enchantment}`.
Реликвия и зелье: `{id, name}`.

| `screenType` | Экран игры | Блок с данными |
|---|---|---|
| `card_reward` | `NCardRewardSelectionScreen` (награда за бой) | `cardReward{cards[], canSkip, canReroll, alternatives[]}` |
| `card_choice` | `NChooseACardSelectionScreen` (выбор карты в событии и т. п.) | `cardChoice{cards[], canSkip, room}` |
| `relic_choice` | `NChooseARelicSelection` или сундук (`NTreasureRoom`) | `relicChoice{source:"choose"\|"treasure", relics[], canSkip, room}` |
| `shop` | `NMerchantInventory` (открытая лавка) | `shop{cards[] (+cost, onSale, colorless, affordable), relics[], potions[], cardRemoval{available,cost}}` |
| `event` | `NEventRoom` | `event{id, name, finished, options[{index,key,title,description,locked,proceed,relic,wouldKill}]}` |
| `combat` | `NCombatRoom` | `combat{…}` (0.3, см. ниже) |
| `rest` | `NRestSiteRoom` (костёр) | `rest{options[], healAmount, upgradable[], ahead{…}}` (0.3.3, см. ниже) |
| `rewards` | `NRewardsScreen` (награды после боя) | `rewards{items[]}` (0.3.3, см. ниже) |
| `map` | `NMapScreen` (карта акта) | `map{act, boss, nodes[], available[], current, …}` (0.3.4, см. ниже) |
| `crystal_sphere` | `NCrystalSphereScreen` (мини-игра Crystal Sphere) | `crystalSphere{width, height, rows[], parts[], items[], divinationsLeft, tool, finished}` (0.3.5, только видимое игроку; см. `docs/CRYSTAL-SPHERE.md`) |
| `merchant`, `treasure`, `other`, `menu` | остальные экраны | только `run` (на `menu` — без `run`) |

### Блок `map` (0.3.4)

Граф карты текущего акта — только публичные геттеры: `RunState.Map` (`ActMap.GetAllMapPoints()`,
`StartingMapPoint`, `BossMapPoint`, `SecondBossMapPoint`, `GetRowCount/GetColumnCount`),
`MapPoint.coord/PointType/Children`, `RunState.VisitedMapCoords`/`CurrentMapPoint`,
`RunState.Act.BossEncounter`/`SecondBossEncounter`, `Hook.ShouldAllowFreeTravel`. Координаты — `[col, row]`.

- `act` (с 1), `actId` (`ACT.OVERGROWTH`…), `boss{id,name}`, `secondBoss{id,name}|null` (двойной босс A10).
- `rows`, `cols`; `current` — текущая точка (`null` до первого шага акта); `start` — стартовая точка
  (Ancient); `bossPoint`, `secondBossPoint`.
- `available[]` — куда можно пойти сейчас, ровно как `NMapScreen` помечает узлы `Travelable`: ничего не
  посещено → стартовая точка; текущая точка в последнем ряду → босс (после первого босса — второй);
  иначе `MapTravel.GetTravelablePointsFrom` (дети текущей точки или весь следующий ряд при свободном
  перемещении, `freeTravel`).
- `nodes[]`: `{col, row, type, visited, children[[col,row]…]}`; `type` — `MapPointType`: `Monster`,
  `Elite`, `RestSite`, `Shop`, `Treasure`, `Unknown` («?»), `Boss`, `Ancient`.
- Старый мод (≤ 0.3.3) блока не пишет — HUD показывает строку состояния с подсказкой собрать 0.3.4;
  ручной OCR-совет по карте (Ctrl+Option+A) остаётся запасным путём.

Совет HUD по карте (`src/advisor/advice/route.js`): лучший путь от каждого доступного узла до босса
(лучевой поиск по рядам), каждый путь проигрывается «в среднем» по таблице `data/route-stats.json`
(потеря HP в обычном бою/у элиты/у босса по персонажу, полосе возвышения, акту и этажу; доля смертей
по HP до боя; лечение у костра; исходы «?»; золото). Сила колоды — HP, потерянные в боях этого забега
(история сейва), против ожидаемых. Пути, где перед элитой или боссом риск смерти высок, отбрасываются;
среди остальных — очки (элита +4, сундук +1,5, улучшение +1, полезный магазин +1, «?» +0,6, бой +0,5,
+6 × доля HP у босса, −25 × риск не дойти). Вывод: «Иди: влево → Элита», чипы «HP у босса», «Элит»,
«Костров», 1–2 причины и оговорка «ожидание, не гарантия».

### Блоки 0.3.3: `rest`, `rewards`, `event.options[].wouldKill`

Только публичные геттеры, которые игра сама вызывает для кнопок и подсказок; ничего не выбирается.

- `rest.options[]`: `{id, title, description, enabled}` — список действий костра локального игрока
  (`RestSiteRoom.Options`). `id` — `RestSiteOption.OptionId`: `HEAL` (отдых), `SMITH` (улучшение),
  `MEND` (только в кооперативе) и действия от реликвий `DIG`, `LIFT`, `COOK`, `CLONE`, `KINDLE`,
  `HATCH`, `RESTORE`, `EVOLVE`. `enabled` — `IsEnabled` (например, `SMITH` выключен, если улучшать
  нечего; `COOK` — если меньше 2 удаляемых карт). После выбора действия список пуст.
- `rest.healAmount` — сколько HP даст отдых (`HealRestSiteOption.GetHealAmount`, 30% макс. HP с
  модификаторами реликвий).
- `rest.upgradable[]` — индексы карт `run.deck`, которые можно улучшить (`CardModel.IsUpgradable`).
- `rest.ahead` — расстояния по карте акта от текущей точки по связям `Children` (поиск в ширину):
  `bossIn` (этажей до босса), `eliteIn`, `restIn`, `shopIn` (ближайшие, `null` — недостижимо),
  `eliteAvoidable` (есть путь к боссу без элиты), `next[]` (типы соседних узлов), `row`.
- `rewards.items[]`: `{type, skipped, potion?{id,name}, relic?{id,name}, amount?, linked?[]}` — ещё не
  забранные награды (`NRewardsScreen._rewardButtons`; пропущенные помечены `skipped`). `type` — имя
  класса (`PotionReward`, `RelicReward`, `GoldReward`, `CardReward`, `CardRemovalReward`,
  `SpecialCardReward`, `LinkedRewardSet` — у последнего варианты в `linked`).
- `event.options[].wouldKill` — `EventOption.WillKillPlayer(me)`: вариант игра подсветила бы красным
  (HP или макс. HP не хватит). HUD такие варианты не советует.

Совет HUD по этим блокам:

- **Костёр.** Цель по доле HP зависит от того, что впереди (босс следующим — 75%, неизбежная элита
  в ≤ 2 этажах — 65%, обходимая — 55%, босс в ≤ 3 этажах без костров — 65%, иначе 50%, в акте 3
  55%; +10 п.п., если лучшее улучшение слабое). Ниже цели — отдых с причиной («HP 24/80, через 2
  этажа босс»); если отдых почти весь «сгорит» — улучшение. Какую карту улучшать — Upgrade Elo Codex
  для персонажа (A10 → все → общий срез) с усадкой к медиане при малой выборке, минус за уже
  улучшенные копии; нет данных — редкость и тип. Действия от реликвий советуются вместо улучшения,
  если их lift у сильных игроков заметно выше. Старый мод без блока `rest` — строка состояния.
- **События.** Вариант сопоставляется с Codex по точному `event.id` и последнему сегменту
  `options[].key` (`…options.ORNATE` → `ORNATE`). Доля пересчитывается среди доступных вариантов;
  заблокированные и `wouldKill` не советуются. Совет — самый частый выбор сильных игроков, если его
  винрейт не хуже лучшего более чем на 5 п.п.; кураторский текст остаётся причиной. Нет строки в
  Codex — прежний совет.
- **Зелья.** Сила по Codex (lift с усадкой + оценка Codex) в магазине и на экране наград; при занятых
  слотах в магазине зелье не покупается, на экране наград — замена худшего, только если новое
  заметно сильнее. В бою payload получает поле `potionNotes[{id,name,kind,note,useNow}]`.

### Блок `combat` (0.3)

Только публичные геттеры и те же чистые расчёты, что игра делает каждый кадр для интерфейса:
`Hook.ModifyDamage`/`ModifyBlock` (числа на картах в руке), `AttackIntent.GetSingleDamage`/
`GetTotalDamage` (цифры намерений), `CardModel.CanPlay` (подсветка играбельных карт). Приватные поля
не нужны.

- `turn`, `round`, `side` (`Player`/`Enemy`), `phase`, `energy`, `maxEnergy`, `stars`.
- (0.3.1) `turnState`: `player` — фаза Play и ничего не разыгрывается (можно планировать ход);
  `busy` — Play, но карта/зелье или очередь действий ещё работают (добор, сброс); `dealing` — начало
  хода (сброс блока, энергия, раздача, авто-эффекты); `ending` — конец хода; `enemy` — ход врагов.
  Источники: `PlayerCombatState.Phase`, `CombatState.CurrentSide`, `CombatManager.IsEnemyTurnStarted`/
  `EndingPlayerTurnPhase*`/`PlayerActionsDisabled`, `RunManager.ActionExecutor.IsRunning`,
  `ActionQueueSet.IsEmpty` (сырые значения — в `actions{…}`).
- (0.3.1) `potions[]`: `{id, name, target, vars{Имя:{base}}}` — зелья с числами (Block, Damage, WeakPower…).
- `player{hp, maxHp, block, powers[]}`; сила/статус: `{id:"POWER.X", name, amount, type:"Buff"|"Debuff"}`.
- (0.3.2) у сил (игрока и врагов) добавлены `displayAmount` (число на иконке; у Hardened Shell —
  остаток лимита на ход) и `description` (локализованный текст силы).
- (0.3.2) у `CalculatedDamageVar` (Perfected Strike и т. п.) тоже есть `value` и `vs[]`: `Calculate(target)`
  плюс `Hook.ModifyDamage` по каждому врагу, т. е. с потолками (Hard To Kill, Intangible). В 0.3.0/0.3.1
  `vs` у таких карт нет — HUD сам применяет потолок за удар (`src/advisor/power-effects.js`).
- `drawPile`, `discardPile`, `exhaustPile` — размеры колод.
- (0.3.4) `handLimit` (`CardPile.MaxCardsInHand`, 10: добор в полную руку останавливается),
  `drawPileCards[]`, `discardPileCards[]` — состав колод добора и сброса **без порядка** (отсортирован по
  `id`; порядок игроку не виден): поля карты, `cost`, `costsX`, `target`, `keywords[]`, `vars` (как в руке,
  без `vs`).
- (0.3.4) `vars` читаются по одной (переменная, которую не прочитать, не роняет остальные; ошибка — в
  `debug`); у `CalculatedBlockVar` есть `value` (`Calculate(null)` + `Hook.ModifyBlock`), у прочих
  `CalculatedVar` — `value = Calculate(null)`. Энергия (`Energy`), добор (`Cards`), `HpLoss`, `DamageBack`
  отдаются как `base`.
- `hand[]`: поля карты из 0.2 плюс `cost` (с модификаторами), `costsX`, `starCost`, `canPlay`,
  `target` (`AnyEnemy`, `AllEnemies`, `Self`, …), `keywords[]`, `vars{Имя:{base, preview, value?, vs?}}`.
  `base` — число карты; для `DamageVar` `value` — урон с учётом сил и реликвий без цели, `vs[]` — урон
  по каждому живому врагу (порядок как в `enemies`, учитывает Vulnerable и т. п.); для `BlockVar`
  `value` — блок с учётом Dexterity/Frail. `preview` — то, что сейчас нарисовано на карте (меняется
  при наведении; HUD его не использует, кроме `Calculated*`).
- `enemies[]` (только живые): `index`, `combatId`, `id` (`MONSTER.X`), `name`, `hp`, `maxHp`, `block`,
  `hittable`, `move` (id хода), `powers[]`, `intents[{type, kind, damage?, hits?, total?}]`; урон
  атаки — как на значке намерения (с силой врага, слабостью, уязвимостью игрока).
- (0.3.5, схема та же) `enemies[].followUp[{move, certain, intents[]}]` — возможные ходы врага после
  текущего: обход машины ходов (`MoveState.FollowUpState`, ветки `RandomBranchState`/`ConditionalBranchState`)
  только на чтение — RNG не бросается, условия и веса веток не вызываются; `certain` — следующий ход один.
- (0.3.5) `powers[].facing` (`Left`/`Right`) у `SURROUNDED_POWER` игрока (Kaiser Crab: краб за спиной бьёт ×1,5).
- (схема та же, дополнение) `enemies[].x` — экранная x узла врага (`NCombatRoom.GetCreatureNode(e).GlobalPosition.X`,
  только чтение): порядок слева направо для «левый/правый» в плане хода; нет поля — порядок по `index`.

Тексты `name`/`title` локализованы (язык игры). Английские имена HUD берёт из базы по `id`.

## Сборка и установка

Нужен `dotnet` SDK: цель net9.0, SDK 10 из Homebrew подходит. Godot не нужен, это мод только с кодом
(`has_pck:false`).

```bash
./mod/build.sh
```

Скрипт проверяет компиляцию против `data_sts2_macos_x86_64/sts2.dll` (сборка для Rosetta),
собирает против `data_sts2_macos_arm64/sts2.dll` и копирует `StsHudBridge.dll` и `StsHudBridge.json` в

`…/Slay the Spire 2/SlayTheSpire2.app/Contents/MacOS/mods/StsHudBridge/`

Загрузчик v0.111.1 (`ModManager.Initialize`) ищет манифесты `*.json` рекурсивно в папке `mods`
рядом с исполняемым файлом. Обновление игры через Steam стирает эту папку (так было при переходе
0.103 → 0.111). **После каждого обновления игры заново запусти `./mod/build.sh`.**

## Проверка в игре

1. Полностью закрой игру и запусти её снова: моды загружаются только при старте.
2. Согласись с вопросом о модах. В меню модов «STS2 HUD Bridge» должен быть включён и без ошибок.
   С модами игра ведёт отдельные сейвы (`modded/profileN/`), HUD читает и их.
3. Выполни `npm run doctor`: строка «Game state file» должна быть с ✓.
4. Подробнее, с советом в терминале: `node scripts/mod-bridge-watch.js`.

Если что-то не так, посмотри массив `debug` в `sts-hud-state.json` и строки `StsHudBridge` в
`~/Library/Application Support/SlayTheSpire2/logs/godot.log`. Лог целиком не публикуй: в нём может быть
Steam ID. Если игра падает при запуске с модами, открой её под Rosetta (Finder → «Свойства» →
«Открывать в режиме Rosetta»): это было нужно ранним версиям.

## Экран `deck_select` (0.3.8)

Выбор карты из колоды — `screenType: "deck_select"`, блок `deckSelect`: `kind`
(`enchant`/`upgrade`/`transform`/`deck`), `purpose` (ключ подсказки игры: `TO_ENCHANT`, `TO_UPGRADE`,
`TO_REMOVE`, `TO_TRANSFORM`…), `minSelect`/`maxSelect`, `cancelable`, `room`, `eventId`, для
зачарования — `enchantment`/`enchantmentName`.
