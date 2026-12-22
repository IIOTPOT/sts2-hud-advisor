# STS2 HUD Advisor

**English** · [Русский](README.ru.md)

A small overlay for **Slay the Spire 2** on macOS. It reads what is on the screen and tells you which card to take, how to play the turn, what to buy and where to go, with a short reason.

- **Appears by itself** on card rewards, in combat, in shops, at events, rest sites, relic choices and on the map.
- **Calculates the turn**: energy, block, enemy intents, powers, relics and potions, and shows the HP you will have left.
- **Explains itself**: a tier, a score and one short reason for each option, based on your deck and on community statistics.
- **Read-only and offline**: it never plays for you, never changes a save file and makes no network requests while it runs.
- **Click-through**: the card never blocks a click in the game.

| Combat | Card reward |
|---|---|
| ![Turn plan in combat](docs/images/hud-combat.en.png) | ![Card reward advice](docs/images/hud-reward.en.png) |
| **Map** | **Shop** |
| ![Route advice](docs/images/hud-map.en.png) | ![Shop advice](docs/images/hud-shop.en.png) |

<sub>Pictures are made from synthetic test data with `scripts/readme-images.js`.</sub>

## What it advises on

| Screen | Advice |
|---|---|
| Combat | Order of cards and targets, lethal, HP after the enemy turn, when a potion is worth it |
| Card reward, card choice | Which card fits this deck, or skip |
| Relic choice, chest | Which relic fits the deck |
| Shop | What to buy for your gold, card removal included |
| Event | Which option, with locked and deadly options taken into account |
| Rest site | Rest or upgrade, and which card to upgrade |
| Map | Route: fights, elites and rest sites against your HP |
| Choosing cards from the deck | What to remove, upgrade, transform or enchant |
| Crystal Sphere | Where to click ([how it is calculated](docs/CRYSTAL-SPHERE.md)) |

After a run, `npm run review` looks at your card choices in the local run history and points out habits.

## How it works

```
Slay the Spire 2 ──► StsHudBridge mod ──► sts-hud-state.json ──► HUD (Electron)
                     reads, never writes    a local file          calculates and draws
```

A small mod inside the game writes the visible state to a local JSON file. The HUD reads the file about three times a second and shows advice. Without the mod the HUD can still read some screens by OCR (`Ctrl+Option+A`), with much less detail. More: [docs/architecture.md](docs/architecture.md).

## Safe and fair

- **Not a bot.** The app sends no clicks or keys to the game. You make every decision.
- **Nothing in the game changes.** The mod has no patches, declares `affects_gameplay: false` and does not write saves.
- **No network while running.** No account, no analytics. The network is used only by `npm ci` during setup and by the scripts that refresh community statistics.
- **Your data stays on your Mac.** What is stored and where: [docs/privacy.md](docs/privacy.md).

## Requirements

- macOS. Tested on Apple Silicon; Intel should work but is not tested.
- Slay the Spire 2 from Steam, version **v0.111.1**, in windowed or borderless mode.
- [Node.js](https://nodejs.org) 22.12 or newer: `brew install node`
- .NET SDK 9 or 10, to build the mod: `brew install dotnet`
- Xcode Command Line Tools: `xcode-select --install`
- Optional, for OCR without the mod: `brew install tesseract`

The mod is built on your Mac against your own copy of the game, so this repository contains no game binaries.

## Installation

1. Get the code:
   ```bash
   git clone https://github.com/IIOTPOT/sts2-hud-advisor.git
   ```
   ```bash
   cd sts2-hud-advisor
   ```
2. Close the game and run the installer. It checks the tools, installs dependencies, finds the game in your Steam libraries, builds the mod, and builds card texts and translated names from your copy of the game. It does not use `sudo` and asks before it installs anything with Homebrew.
   ```bash
   ./install.sh
   ```
3. Start the game and accept its prompt about mods. Then double-click **`Start HUD.command`** or run:
   ```bash
   npm start
   ```

To see what the installer would do first: `./install.sh --dry-run`. To check the setup at any time: `npm run doctor`.

### Card texts and translations

The repository contains only ids, English names and numbers of the game. Card texts and names in other languages belong to Mega Crit, so the installer builds them from your copy of the game into `data/local/`. It takes a second, needs nothing extra and only reads the game. To do it again, for example after a game update:

```bash
npm run data:local
```

Without these files the HUD works and gives the same advice from the mod. What you lose: names in the language of the game next to the English ones, and some accuracy of OCR when a card title is hard to read.

### Mods and your saves

With mods on, Slay the Spire 2 uses **separate save files**. Your normal progress is not deleted. It is back as soon as you turn mods off in the game.

## Using it

Start the game and the HUD in any order. Advice appears by itself.

All hotkeys are `Ctrl+Option` plus a key:

| Key | Action |
|---|---|
| `A` | Refresh; on a screen without mod data, read it by OCR |
| `H` | Hide or show the HUD |
| `C` | Compact or detailed card |
| `L` | Language: English or Russian |
| `M` | Move: left, top center, top right; also resets a position set by mouse |
| `G` | Move by mouse: drag the whole card; `G` or `Esc` ends it |
| `-` `=` | Smaller, larger |
| `[` `]` | Background more transparent, more solid |
| `S` | Remember the recommended card as taken (needed only without the mod) |
| `P` | Settings |
| `I` | Diagnostics |
| `D` | Technical details |
| `Q` | Quit |

You can also drag the HUD at any time by the strip on its left edge; a double-click there resets the position. Clicks on the rest of the card go to the game.

## Settings

Open them with `Ctrl+Option+P`, or edit `settings.json` in the project folder:

| Setting | Values | Default |
|---|---|---|
| `language` | `en`, `ru` | `en` |
| `overlay.position` | `left`, `top-center`, `top-right` | `left` |
| `overlay.scale` | 0.7 to 1.6 | 1 |
| `overlay.opacity` | 0.1 to 1 | 0.6 |
| `overlay.compact` | `true`, `false` | `true` |
| `overlay.eco` | `off`, `on`, `battery`: no background blur, to save power | `off` |
| `telemetry.enabled` | a local log of card choices, never sent anywhere | `false` |

## Troubleshooting

Start with `npm run doctor`. It checks everything below and says what to do.

<details><summary><b>The HUD says the mod is not loaded</b></summary>

Restart the game after installing the mod. Check that mods and "STS2 HUD Bridge" are on in the game's mod menu. After a game update, run `./mod/build.sh` again: Steam removes the mods folder.
</details>

<details><summary><b>I cannot see the HUD</b></summary>

Use windowed or borderless mode, not exclusive full screen. Press `Ctrl+Option+H`: the HUD may be hidden.
</details>

<details><summary><b>The game was not found</b></summary>

The installer looks in every Steam library. For another place, run:

```bash
STS2GamePath="/path/to/SlayTheSpire2.app/Contents" ./install.sh
```
</details>

<details><summary><b>The game crashes at start with mods on (Apple Silicon)</b></summary>

In Finder, select `SlayTheSpire2.app`, press `Cmd+I`, turn on "Open using Rosetta" and open the app from Finder. Early versions of the game needed this.
</details>

<details><summary><b>Why does macOS ask for Screen Recording?</b></summary>

Only OCR needs it, that is `Ctrl+Option+A` on a screen without mod data. With the mod you can refuse.
</details>

<details><summary><b>My progress is gone</b></summary>

It is not. See [Mods and your saves](#mods-and-your-saves).
</details>

<details><summary><b>How do I remove it?</b></summary>

Delete the project folder and the folder `SlayTheSpire2.app/Contents/MacOS/mods/StsHudBridge` inside the game.
</details>

## How complete is the combat model

Numbers for v0.111.1 from `npm run combat:coverage`:

| What | Calculated exactly | Exactly or on average |
|---|---|---|
| Cards, weighted by how often they are taken | 95 to 100 % depending on the character | 100 % |
| Combat relics (164) | 92.3 % | 100 % |
| Combat potions (63) | 82.5 % | 100 % |
| Enemy powers (87) | 100 % | 100 % |

Of 120 monsters, 96 have a fully known move pattern; the other 24 choose moves at random. When a plan relies on an estimate, the HUD says so.

## Limitations

- macOS only, single player only. Multiplayer is not supported.
- The plan covers this turn and estimates the next ones. It is not a perfect solver.
- Community statistics show what players pick and how often they win, not what is best for your run.
- The game is in early access. After a patch, new or changed cards can be judged wrong until the data is rebuilt.
- OCR mode is a fallback and makes mistakes.

## After a game update

1. Close the game and run `./mod/build.sh`, then `npm run data:local`.
2. Run `npm run doctor`. If it says the card data is older than the game, look for a newer version of this project, or rebuild the data yourself: [docs/development.md](docs/development.md#after-a-game-patch).

## For developers

```bash
npm run check
```
```bash
npm test
```

- [Architecture](docs/architecture.md)
- [The mod and its JSON](docs/mod.md)
- [Development, data and game patches](docs/development.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## Thanks

- [Spire Codex](https://spire-codex.com), for the public API and run exports behind the community statistics.
- [Electron](https://www.electronjs.org), [Tesseract](https://github.com/tesseract-ocr/tesseract), [ILSpy](https://github.com/icsharpcode/ILSpy) and [dnfile](https://github.com/malwarefrank/dnfile).
- Mega Crit, for the game.

## License and disclaimer

The code is under the [MIT License](LICENSE). The license does not cover game names and numbers in `data/` and the tests: see [NOTICE](NOTICE.md).

This is an unofficial fan project. It is not affiliated with or endorsed by Mega Crit. Slay the Spire 2 is a trademark of Mega Crit.
