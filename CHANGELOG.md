# Changelog

Versions of the mod are listed because the HUD and the mod are updated together.

## 0.1.0 — 2026-12-25

First public release, with mod 0.3.17 for game v0.111.1. [Release notes](docs/release-notes/v0.1.0.md).

- Card choices inside combat: options are compared by the expected result after the draw; the best pair is found even when one of its cards is weak alone; the heaviest known case takes half the work.
- The same game state gives the same advice on a fast and on a slow computer.
- The HUD does not use the keychain of the system.
- The dragged HUD no longer trails the cursor.
- New README with pictures of every main screen and a list of what the advisor can and cannot do.
- One-step setup (`./install.sh`), environment check (`npm run doctor`), search in all Steam libraries.
- Early support for Windows and Linux: installer, mod, `doctor` and the HUD with a fixed place on the screen. Tested automatically, not yet with the game.
- English and Russian documentation, MIT license.
- No texts or translations of the game in the repository: `npm run data:local`, a step of the installer, builds them from your copy of the game.

## December 2026: advice from the mod (game v0.111.1, mod 0.2 to 0.3.17)

- The mod exports the game state, so advice appears by itself and does not depend on OCR.
- Turn plan in combat: energy, card draw, powers, relics, potions, orbs, Osty, Doom, forging, enemy move patterns, elite and boss mechanics.
- Advice for shops, events, rest sites, potions, routes, choosing cards from the deck and the Crystal Sphere.
- Community statistics from Spire Codex: card, relic and potion ratings, card synergies, route risk.
- Run review: `npm run review`.
- New compact HUD that follows the game window; names in the game language next to English ones.
- Lower load on the game and the Mac: adaptive polling, power-saving mode.

## June 2026

- Skip as a separate option on card rewards.
- Real monster HP and intents in combat advice; relic choice scoring.

## May 2026: first version

- Screenshot, local OCR and card reward advice in a click-through overlay.
