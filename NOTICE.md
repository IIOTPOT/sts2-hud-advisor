# Notice about data

The [MIT License](LICENSE) covers the code and documentation of this project. It does not cover the following.

## Game content

Slay the Spire 2, its names, texts and numbers belong to Mega Crit.

**In this repository:** ids, English names, numbers (cost, damage, HP) and facts about mechanics, such as "this card gives Block" or the order of enemy moves. The advisor cannot recognize and calculate cards without them. Files: `data/generated-*.json`, `data/auto-card-priors.json`, `data/localized-names.json`, `data/cards.json`, `data/events.json`, names in other files of `data/` and `test/fixtures/`. Card summaries and notes in `data/cards.json` and `data/*-priors.json` are written for this project.

**Not in this repository:** descriptions, dialogue and translations of the game, its code, binaries, art, sound and music. Card texts and translated names are built on your computer from your own copy of the game (`npm run data:local`) into `data/local/`, which git ignores. A test (`test/game-text-guard.test.js`) keeps them out.

If you represent Mega Crit and want something changed or removed, please open an issue.

## Community statistics

Aggregated run statistics come from the public API and run exports of [Spire Codex](https://spire-codex.com). The files hold totals only, no individual runs and no player identifiers.

Files: `data/codex-*.json`, `data/event-options.json`, `data/route-stats.json`, `data/review-benchmarks.json`, `data/synergy.json`, `data/upgrade-effects.json`, `data/deck-role-effects.json`.

## Trademarks

Slay the Spire 2 is a trademark of Mega Crit. This is an unofficial fan project, not affiliated with or endorsed by Mega Crit or Spire Codex.
