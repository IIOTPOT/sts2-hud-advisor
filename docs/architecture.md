# Architecture

Two parts connected by one file.

```
game process                                   HUD process (Electron)
┌──────────────────────────┐                   ┌───────────────────────────────────────┐
│ StsHudBridge mod (C#)    │  sts-hud-state    │ mod-bridge  → advice/* → payload      │
│ poll → snapshot → write  │ ───── .json ────► │ auto-hud (when to refresh)            │
└──────────────────────────┘                   │ renderer (draws the card)             │
        save files ─────────── read only ────► │ game-save, run history                │
        game window ───── capture, on demand ► │ window-capture → OCR → analyzer       │
                                               └───────────────────────────────────────┘
```

## From a screen to advice

1. The mod finds the current screen and writes a snapshot when something changes, and at least every 2 seconds.
2. `src/main.js` reads the file about every 300 ms. `src/advisor/auto-hud.js` waits until the content is stable, then asks for advice.
3. `src/advisor/mod-bridge.js` checks the schema and age (10 seconds at most) and calls the module for this screen.
4. The result goes to `src/renderer/`, which draws the card. The window is transparent and click-through.

On macOS, `Ctrl+Option+A` on a screen without mod data captures the game window and runs Apple Vision and Tesseract locally (`window-capture.js`, `ocr.js`, `analyzer.js`).

## Main modules in `src/advisor/`

| Module | Role |
|---|---|
| `mod-bridge.js` | Reads the snapshot, picks the advice module |
| `advice/mod-combat.js` | Turn plan: tries card orders and targets, simulates the turn, compares HP, damage and long-term value |
| `card-effects.js`, `power-effects.js`, `advice/relic-model.js`, `advice/potion-model.js` | What cards, powers, relics and potions do. Each is marked exact, approximate or unknown |
| `enemy-script.js`, `encounter-scripts.js`, `fight-plans.js` | Enemy move patterns and special fights |
| `reward-scorer.js`, `relic-scorer.js`, `synergy.js`, `deck-needs.js` | Value of a card or relic for this deck |
| `advice/shop.js`, `event.js`, `rest.js`, `route.js`, `deck-select.js`, `crystal-sphere.js` | Advice for one screen |
| `platform-paths.js`, `game-process.js` | What differs between macOS, Windows and Linux |
| `game-save.js`, `run-state.js`, `settings.js` | Saves (read only), local state, settings |
| `review/` | Run review, `npm run review` |

## What depends on the system

| Layer | macOS | Windows, Linux |
|---|---|---|
| Folders of Steam and the game | `platform-paths.js` | `platform-paths.js` (registry, Flatpak, Proton) |
| Mod | the same code; Godot gives it the data folder | the same code |
| Game window | `window-capture.js`: the HUD follows it | not tracked; the HUD keeps its place on the chosen screen (`overlay.displayId`) |
| OCR | Apple Vision, Tesseract | off |
| Is the game running | `pgrep` | `tasklist`, `ps` (`game-process.js`) |
| HUD window | panel with system blur | plain window without blur; Linux in X11 mode |
| Keys and commands in texts | as written | replaced by `platformEntry` in `i18n.js` |

In `main.js` everything that exists only on macOS is behind the constant `MAC`.

## Principles

- **Only watching.** No input to the game, no changes to saves or memory, no network at runtime.
- **Honest numbers.** If something in the plan is unknown, the HUD marks the plan instead of promising a kill.
- **Survival before damage.** If the turn is deadly without defense, only plans that survive are compared.
- **Deterministic.** The same snapshot gives the same advice, so every rule can be tested without the game.
