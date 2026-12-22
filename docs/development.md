# Development

```bash
./install.sh --skip-mod
```
```bash
npm run check
```
```bash
npm test
```

Tests need neither the game nor Tesseract. The combat tests use snapshots of the mod from `test/fixtures/mod-bridge/`.

## Useful commands

| Command | What it does |
|---|---|
| `npm run test:clean` | All tests in a copy with committed files only; run it before a pull request |
| `npm run doctor` | Checks the environment |
| `STS2_HUD_DEBUG=1 npm start` | HUD with a log |
| `npx electron scripts/hud-preview.js --only=combat` | Pictures of the HUD in many states, in `captures/hud-preview/` |
| `npx electron scripts/readme-images.js --lang=en` | Pictures for the README |
| `npm run combat:coverage` | What the combat model covers |
| `npm run review` | Review of your last run |
| `npm run perf` | Load of the mod and the HUD |
| `npm run dist` | Unsigned app and DMG |

If you change a scoring rule on purpose, the golden tests will fail. Check the difference, then run `node scripts/generate-golden-fixtures.js`.

## Data

Everything the advice needs is in `data/`, so none of these steps is necessary to use the project.

**No texts of the game in git.** The repository holds ids, English names, numbers and facts. Descriptions and translations stay on each Mac:

- `npm run data:local` builds `data/local/` (git-ignored) from the installed game: `descriptions.json` with English card texts for OCR matching, `names.<language>.json` for the names next to the English ones. The reader is `src/advisor/local-data.js`.
- The advice must not depend on these files. If a rule needs something from a text, add a signal to `src/advisor/text-signals.js` and rebuild: the build scripts store the signals in `generated-card-db` and `generated-potions-db` (`textSignals`, `textNumbers`, `effectTags`).
- Fixtures use `loc:Name` instead of a translated name and synthetic card texts (`test/fixtures/local-data/`). Replace the real ones when you record a new snapshot.
- `test/game-text-guard.test.js` fails if a description or a translation gets into `data/` or `test/fixtures/`.

| Files | Made by | Needs |
|---|---|---|
| `generated-card-db`, `generated-relics-db`, `generated-potions-db`, `generated-events-db`, `auto-card-priors` | `npm run build:all` | The game, Python package `dnfile` |
| `localized-names` (English only) | `node scripts/extract-localized-names.js` | The game |
| `local/` (not in git) | `npm run data:local` | The game |
| `generated-monsters-db`, `generated-encounters-db`, `generated-monster-moves`, `generated-card-effects`, `generated-power-hooks`, `generated-relic-hooks`, `generated-elite-mechanics` | `scripts/extract-*` | The game and a local decompilation |
| `codex-metrics`, `codex-extra-metrics` | `npm run fetch:codex`, `npm run fetch:codex-extra` | Network |
| `codex-context`, `route-stats`, `review-benchmarks` | `npm run build:codex-context`, `build:route-stats`, `build:review-benchmarks` | Run exports of Spire Codex |
| `synergy`, `upgrade-effects`, `deck-role-effects` | `scripts/analyze-*` | Run exports of Spire Codex |
| `cards`, `events`, `card-priors`, `relic-priors`, `combat-model-gaps` | Written by hand | |

Intermediate files (`assembly-*.json`, `generated-cards-db.json`, `extracted-game-strings.json`, `cache/`) are not in git; the scripts create them.

Run exports are large and go to `data/cache/codex-runs/`:

```bash
curl -L -C - --create-dirs -o data/cache/codex-runs/runs-v0.111.1.jsonl.gz "https://spire-codex.com/api/exports/runs?version=v0.111.1"
```

Please respect the [terms](https://spire-codex.com/terms) and rate limits of Spire Codex.

## After a game patch

1. `./mod/build.sh`. A compile error or `api-drift` in the `debug` field shows what the game renamed.
2. `python3 -m pip install --user dnfile`, then `npm run build:all` and `npm run audit:cards`.
3. `node scripts/extract-localized-names.js` and `npm run data:local`.
4. Decompile the game for the mechanics. Keep the result outside the repository and never commit it:
   ```bash
   dotnet tool install -g ilspycmd
   ```
   ```bash
   ilspycmd -p -o ~/sts2-decompiled "$(node scripts/lib/game-paths.js)/Resources/data_sts2_macos_arm64/sts2.dll"
   ```
   Then run `npm run build:monster-moves -- ~/sts2-decompiled` and, with the same folder as the argument, `python3` on `extract-monster-stats.py`, `extract-card-effects.py`, `extract-power-hooks.py`, `extract-relic-hooks.py` and `extract-elite-mechanics.py` from `scripts/`.
5. Read the diff of `data/`, then run `npm run combat:coverage`, `npm run check` and `npm test`. The coverage test names every new card, relic and potion without a rule.
6. Update the game version in the READMEs and `min_game_version` of the mod.

If the game is not in a Steam library, set `STS2_RESOURCES_PATH=<…>/SlayTheSpire2.app/Contents/Resources` for the extractors, or `STS2GamePath=<…>/SlayTheSpire2.app/Contents` for everything.
