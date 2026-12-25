# STS2 HUD Advisor

**English** · [Русский](README.ru.md)

[![Release 0.1.0](https://img.shields.io/badge/release-v0.1.0-e2b85c)](https://github.com/IIOTPOT/sts2-hud-advisor/releases) [![Slay the Spire 2 v0.111.1](https://img.shields.io/badge/Slay%20the%20Spire%202-v0.111.1-8a4fff)](#requirements) [![macOS: played, Windows and Linux: tests only](https://img.shields.io/badge/macOS-played%20%C2%B7%20Windows%20%2F%20Linux%20tests%20only-2f6f4f)](#supported-systems) [![MIT license](https://img.shields.io/badge/license-MIT-4c78c8)](LICENSE)

STS2 HUD Advisor is an advisor that stays on top of Slay the Spire 2. It reads your hand, your deck and the next move of the enemy. Then it calculates your options and shows the result on top of the game. You see which card to play, which enemy to hit and how much HP you will have left.

You make every decision and press every button.

<img src="docs/images/hud-combat.en.png" width="560" alt="Turn plan in combat: Inflame, then Strike the middle Nibbit, then Strike the right Fuzzy Wurm Crawler. 4 HP lost, 56 left">

- In combat it calculates the turn before you play it: the order of cards, the targets, lethal, and your HP after the enemy attacks.
- It judges each offer against your deck. You get a tier, a score and a reason.
- Event and route advice uses 245,000 public runs from [Spire Codex](https://spire-codex.com).
- It only reads. It sends no clicks, does not edit saves and makes no network requests while you play.
- It appears by itself, and clicks go through it into the game.

## Quick start

With [Node.js](https://nodejs.org) and the [.NET SDK](https://dotnet.microsoft.com/download) installed ([full list](#requirements)) and the game closed:

```bash
git clone https://github.com/IIOTPOT/sts2-hud-advisor.git && cd sts2-hud-advisor
```
```bash
./install.sh
```
```bash
npm start
```

Start the game and accept its prompt about mods. The first advice appears at Neow. Windows, Linux and details: [Installation](#installation).

## What it shows on each screen

### Combat

The HUD simulates your options and shows the best line that it found, with the order of cards and a target for each card. The simulation counts energy, block, draw, powers, relics, potions, orbs, Osty, Doom and forging. The HUD knows the move scripts of 120 monsters and all 89 encounters of the game version it is built for. So the plan also prepares for the attack of the next turn. If the turn can kill you, the HUD looks for survival first. If nothing saves you, it says so.

### Card choices in combat

Some cards make you choose a card: take one from the discard pile, put one on top of the deck, discard, exhaust or upgrade. The HUD puts each option into the fight and calculates the turn again.

<img src="docs/images/hud-choice.en.png" width="560" alt="Card choice in combat: take Backstab, it gives lethal">

### Card rewards

The HUD gives each card a tier, a score and one short reason. Your deck, relics, act and HP change the numbers. Skip is one of the options.

<img src="docs/images/hud-reward.en.png" width="560" alt="Card reward: Shrug It Off is tier A, Inflame and Anger are tier B, Skip is listed">

### Neow and events

The HUD ranks the options by how often the real runs that took them went on to win, compared with the average pick. It also counts curses, HP cost, locked options and deadly options.

<img src="docs/images/hud-event.en.png" width="560" alt="Neow: Large Capsule is tier A with plus 3.0 points to win rate, Winged Boots is C, Hefty Tablet is D">

### Shop

The HUD shows what to buy together for the gold that you have, card removal included. It also shows what you cannot afford.

<img src="docs/images/hud-shop.en.png" width="560" alt="Shop: buy Battle Trance and remove Strike, 18 gold left">

### Rest site and map

At a rest site the HUD says whether to rest or upgrade, and which card to upgrade. On the map it shows the route, the HP you can expect at the boss, and the elites and rest sites on the way.

| Rest site | Map |
|---|---|
| ![Rest site: rest for 24 HP, the boss is 2 floors away](docs/images/hud-rest.en.png) | ![Map: go left, about 36 HP at the boss](docs/images/hud-map.en.png) |

### Other advice

- Potions: when to drink one in combat, and which one to swap when the slots are full.
- Relics: relic choices and chests.
- Cards from the deck: what to remove, upgrade, transform or enchant.
- Crystal Sphere: where to click ([how it is calculated](docs/CRYSTAL-SPHERE.md)).
- After the run: `npm run review` finds the card choices where you and the numbers disagreed. It also finds your habits.

### English and Russian

`Ctrl+Option+L` switches the language of the HUD at any moment. Card names stay in English, so you can look them up. If your game runs in one of 15 other languages, the HUD adds the name that you see in the game.

| English | Русский |
|---|---|
| ![The same turn plan in English](docs/images/hud-combat.en.png) | ![The same turn plan in Russian](docs/images/hud-combat.ru.png) |

<sub>All pictures show the real HUD. `scripts/readme-images.js` draws it from invented game states, so the pictures are not screenshots of a run. They do not show translated names, because those names belong to the game.</sub>

## What it can and cannot do

**It can**

- It advises on card rewards, combat, card choices in combat, shops, events, Neow, rest sites, potions, relics, routes, cards from the deck and the Crystal Sphere.
- It shows the order of cards, the target of each card and the HP you will have left.
- It marks a plan that relies on an estimate.
- It reviews your finished runs.
- It works in English and Russian. You can drag it, change its size and change its transparency.

**It cannot, and will not**

- It does not play for you. It sends no clicks and no keys to the game.
- It does not change your saves or the rules of the game.
- It does not go online while it runs.

**Know before you install**

- macOS on Apple Silicon is the only system it has been played on. On Windows and Linux the automatic tests and a trial run of the installer pass. Nobody has checked it with the game there yet: see [Supported systems](#supported-systems).
- There is no ready-made app to download. You need Node.js and the .NET SDK, because the installer builds the mod on your computer.
- With mods on, the game uses separate saves. Your normal progress is safe, but you cannot see it while mods are on: see [Mods and your saves](#mods-and-your-saves).
- It supports single player only. It does not support co-op.
- A game update can break it. You may have to build the mod again. The HUD can judge new or changed cards wrong until the data is updated.
- The plan calculates this turn and estimates the next turns. It averages random targets and random draws.
- A big hand takes longer to calculate. The heaviest card choice in the tests takes less than a second on Apple Silicon. An unusual deck can take longer.
- The statistics show what players pick and how often they win. They do not show what is best for your exact run. For a rare option there may be no data.
- Event options stay in the language of the game when the HUD is in English and the game is not.
- OCR mode (macOS, without the mod) is a fallback, and it makes mistakes.

## How it works

```
Slay the Spire 2 ──► StsHudBridge mod ──► sts-hud-state.json ──► HUD (Electron)
                     reads, never writes    a local file          calculates and draws
```

A small mod inside the game writes the visible state to a local JSON file. The HUD reads the file about three times a second and shows advice. Without the mod the HUD on macOS can still read some screens by OCR (`Ctrl+Option+A`), with much less detail. More: [docs/architecture.md](docs/architecture.md).

## Safe and fair

- This is not a bot. The app sends no clicks or keys to the game. You make every decision.
- Nothing in the game changes. The mod has no patches, declares `affects_gameplay: false` and does not write saves.
- The HUD uses no network while it runs. It has no account and no analytics. Only `npm ci` during setup and the scripts that refresh community statistics use the network.
- Your data stays on your computer. What is stored and where: [docs/privacy.md](docs/privacy.md).

## Requirements

- macOS, Windows or Linux: see [Supported systems](#supported-systems).
- Slay the Spire 2 from Steam, version **v0.111.1**, in windowed or borderless mode.
- [Node.js](https://nodejs.org) 22.12 or newer. macOS: `brew install node`
- [.NET SDK](https://dotnet.microsoft.com/download) 9 or 10, to build the mod. macOS: `brew install dotnet`
- macOS only: Xcode Command Line Tools, `xcode-select --install`
- macOS only, optional, for OCR without the mod: `brew install tesseract`

The mod is built on your computer against your own copy of the game, so this repository contains no game binaries.

## Supported systems

| | macOS | Windows | Linux |
|---|---|---|---|
| Status | **Played with it.** Apple Silicon. Intel is not tested | **Not tested with the game.** Automatic tests only | **Not tested with the game.** Automatic tests only |
| Advice from the mod | Yes | Should work | Should work, also with the game under Proton |
| HUD position | Follows the game window | Stays where you put it on the screen | Stays where you put it on the screen |
| Dragging by the left strip | Yes | Should work | No: use `Ctrl+Alt+G` |
| OCR without the mod | Yes | No | No |
| Blur behind the card | Yes | No, the background is more solid | No, the background is more solid |
| Hotkeys | `Ctrl+Option` | `Ctrl+Alt` | `Ctrl+Alt`, X11 mode only |

What can go wrong on Windows and Linux:

- The installer does not find the game or its files.
- The game does not load the mod.
- The card is behind the game or has a black background.
- Another program uses a hotkey.

**If you try it on Windows or Linux, please [open an issue](https://github.com/IIOTPOT/sts2-hud-advisor/issues/new/choose) and say how it went, also when everything works.** Add the output of `npm run doctor`.

## Installation

1. Get the code:
   ```bash
   git clone https://github.com/IIOTPOT/sts2-hud-advisor.git
   ```
   ```bash
   cd sts2-hud-advisor
   ```
2. Close the game and run the installer. The installer checks the tools, installs dependencies and finds the game in your Steam libraries. Then it builds the mod, and it builds card texts and translated names from your copy of the game. It does not use `sudo`. On macOS it asks before it installs anything with Homebrew.

   macOS, Linux:
   ```bash
   ./install.sh
   ```
   Windows: double-click **`install.cmd`**, or run it in a terminal:
   ```bat
   install.cmd
   ```
3. Start the game and accept its prompt about mods. Then start the HUD:

   | System | Double-click | Or in a terminal |
   |---|---|---|
   | macOS | `Start HUD.command` | `npm start` |
   | Windows | `Start HUD.cmd` | `npm start` |
   | Linux | | `./start-hud.sh` |

4. Windows and Linux: press `Ctrl+Alt+G` and drag the card to a free place over the game. It stays there next time.

To see what the installer would do first, add `--dry-run`. To check the setup at any time: `npm run doctor`.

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

All hotkeys are `Ctrl+Option` plus a key on macOS, `Ctrl+Alt` plus a key on Windows and Linux:

| Key | Action |
|---|---|
| `A` | Refresh. On a screen without mod data, read it by OCR (macOS) |
| `H` | Hide or show the HUD |
| `C` | Compact or detailed card |
| `L` | Language: English or Russian |
| `M` | Move: left, top center, top right. Also resets a position set by mouse |
| `G` | Move by mouse: drag the whole card. `G` or `Esc` ends it |
| `-` `=` | Smaller, larger |
| `[` `]` | Background more transparent, more solid |
| `S` | Remember the recommended card as taken (needed only without the mod) |
| `P` | Settings |
| `I` | Diagnostics |
| `D` | Technical details |
| `Q` | Quit |

You can also drag the HUD at any time by the strip on its left edge. A double-click there resets the position. Clicks on the rest of the card go to the game. On Linux the strip does not work: use `G`.

## Settings

Open them with `P` and the keys above, or edit `settings.json` in the project folder:

| Setting | Values | Default |
|---|---|---|
| `language` | `en`, `ru` | `en` |
| `overlay.position` | `left`, `top-center`, `top-right` | `left` |
| `overlay.scale` | 0.7 to 1.6 | 1 |
| `overlay.opacity` | 0.1 to 1. Below 0.86 it matters on macOS only | 0.6 |
| `overlay.compact` | `true`, `false` | `true` |
| `overlay.eco` | `off`, `on`, `battery`: no background blur, to save power | `off` |
| `telemetry.enabled` | a local log of card choices, never sent anywhere | `false` |

## Troubleshooting

Start with `npm run doctor`. It checks everything below and says what to do.

<details><summary><b>The HUD says the mod is not loaded</b></summary>

Restart the game after installing the mod. Check that mods and "STS2 HUD Bridge" are on in the game's mod menu. After a game update, run `npm run mod` again: Steam may remove the mods folder.
</details>

<details><summary><b>I cannot see the HUD</b></summary>

Use windowed or borderless mode, not exclusive full screen. Press `Ctrl+Option+H` (`Ctrl+Alt+H`): the HUD may be hidden.
</details>

<details><summary><b>Linux: the HUD does not start, "SUID sandbox helper"</b></summary>

Some systems, for example Ubuntu 24.04, do not let programs create the sandbox that Electron uses. Give the helper of Electron in this folder the rights it asks for. This needs `sudo`, and must be repeated after every `npm ci`:

```bash
sudo chown root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```
</details>

<details><summary><b>Linux: hotkeys do not work, or the card is in the wrong place</b></summary>

Start the HUD with `./start-hud.sh`, not with `npm start`. It uses X11 mode, also in a Wayland session: Wayland does not let a program place its own window or register global hotkeys.
</details>

<details><summary><b>The game was not found</b></summary>

The installer looks in every Steam library. For another place, run:

```bash
STS2GamePath="/path/to/SlayTheSpire2.app/Contents" ./install.sh
```

On Linux, give the folder `…/steamapps/common/Slay the Spire 2`. On Windows, in a terminal:

```bat
set "STS2GamePath=D:\SteamLibrary\steamapps\common\Slay the Spire 2"
install.cmd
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

Delete the project folder and the mod inside the game: `SlayTheSpire2.app/Contents/MacOS/mods/StsHudBridge` on macOS, `mods/StsHudBridge` in the game folder on Windows and Linux.
</details>

## How complete is the combat model

Numbers for v0.111.1 from `npm run combat:coverage`:

| What | Calculated exactly | Exactly or on average |
|---|---|---|
| Cards, weighted by how often they are taken | 95 to 100 % depending on the character | 100 % |
| Combat relics (164) | 92.3 % | 100 % |
| Combat potions (63) | 82.5 % | 100 % |
| Enemy powers (87) | 100 % | 100 % |

Of 120 monsters, 96 have a fully known move pattern. The other 24 choose moves at random. The HUD calculates random targets and random moves by their odds. When a plan relies on an estimate, the HUD says so.

## After a game update

1. Close the game and run `npm run mod`, then `npm run data:local`.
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
- [Release notes for v0.1.0](docs/release-notes/v0.1.0.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## Thanks

- [Spire Codex](https://spire-codex.com), for the public API and run exports behind the community statistics.
- [Electron](https://www.electronjs.org), [Tesseract](https://github.com/tesseract-ocr/tesseract), [ILSpy](https://github.com/icsharpcode/ILSpy) and [dnfile](https://github.com/malwarefrank/dnfile).
- Mega Crit, for the game.

## License and disclaimer

The code is under the [MIT License](LICENSE). The license does not cover game names and numbers in `data/` and the tests: see [NOTICE](NOTICE.md).

This is an unofficial fan project. It is not affiliated with or endorsed by Mega Crit. Slay the Spire 2 is a trademark of Mega Crit.
