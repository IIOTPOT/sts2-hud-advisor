# Privacy

Everything stays on your computer. The HUD and the mod make no network requests, and there is no account, analytics or crash reporting.

## What is read

| Data | Why |
|---|---|
| `sts-hud-state.json`, written by the mod | The current screen and run |
| `current_run.save` and run history of the game, read only | Context for OCR mode; run review |
| Names and card texts in the files of the game, read only, when you run the installer or `npm run data:local` | Translated names; better OCR |
| A picture of the **game window** only, not of the whole screen | OCR on `Ctrl+Option+A`, macOS only |

## What is stored

In the project folder, and all of it is ignored by git:

| Path | Content |
|---|---|
| `settings.json` | HUD settings |
| `run-state.json` | The last known run: character, HP, gold, deck |
| `captures/`, `raw-captures/`, `.debug-captures/` | Pictures of the game window from OCR and debugging |
| `data/telemetry/` | Log of card choices, **off by default**, never sent |
| `data/local/` | Card texts and translated names from your copy of the game; nothing about you |
| `calibration/`, `save-backups/` | Results of developer scripts |

Outside it: `~/Library/Caches/sts2-local-hud-advisor` (macOS: a compiled helper that finds the game window), the mod in the game folder and its `sts-hud-state.json`.

The HUD does not use the keychain of the system: it has no passwords or keys to store. (Versions before 22 December 2026 created an unused entry "sts2-hud-advisor Safe Storage" there; you can delete it.)

You can delete any of these at any time.

## When the network is used

Only when you run it yourself: `npm ci`, the build of the mod (.NET may download its packages), Homebrew, and the data scripts `npm run fetch:codex` and `npm run fetch:codex-extra`. The data scripts only download public statistics and send nothing about you.

## Reporting a bug

Do not attach saves, run history or game logs: they can contain your Steam ID and seeds. `npm run doctor` shortens your home folder to `~`, so its output is safe to paste.
