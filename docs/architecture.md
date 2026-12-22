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

`Ctrl+Option+A` on a screen without mod data captures the game window and runs Apple Vision and Tesseract locally (`window-capture.js`, `ocr.js`, `analyzer.js`).

## Main modules in `src/advisor/`

| Module | Role |
|---|---|
| `mod-bridge.js` | Reads the snapshot, picks the advice module |
| `advice/mod-combat.js` | Turn plan: tries card orders and targets, simulates the turn, compares HP, damage and long-term value |
| `card-effects.js`, `power-effects.js`, `advice/relic-model.js`, `advice/potion-model.js` | What cards, powers, relics and potions do. Each is marked exact, approximate or unknown |
| `enemy-script.js`, `encounter-scripts.js`, `fight-plans.js` | Enemy move patterns and special fights |
| `reward-scorer.js`, `relic-scorer.js`, `synergy.js`, `deck-needs.js` | Value of a card or relic for this deck |
| `advice/shop.js`, `event.js`, `rest.js`, `route.js`, `deck-select.js`, `crystal-sphere.js` | Advice for one screen |
| `game-save.js`, `run-state.js`, `settings.js` | Saves (read only), local state, settings |
| `review/` | Run review, `npm run review` |

## Principles

- **Only watching.** No input to the game, no changes to saves or memory, no network at runtime.
- **Honest numbers.** If something in the plan is unknown, the HUD marks the plan instead of promising a kill.
- **Survival before damage.** If the turn is deadly without defense, only plans that survive are compared.
- **Deterministic.** The same snapshot gives the same advice, so every rule can be tested without the game.
