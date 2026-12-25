# STS2 HUD Advisor

**English** · [Русский](README.ru.md)

[![Release 0.1.0](https://img.shields.io/badge/release-v0.1.0-e2b85c)](https://github.com/IIOTPOT/sts2-hud-advisor/releases) [![Slay the Spire 2 v0.111.1](https://img.shields.io/badge/Slay%20the%20Spire%202-v0.111.1-8a4fff)](#requirements) [![macOS: played, Windows and Linux: tests only](https://img.shields.io/badge/macOS-played%20%C2%B7%20Windows%20%2F%20Linux%20tests%20only-2f6f4f)](#supported-systems) [![MIT license](https://img.shields.io/badge/license-MIT-4c78c8)](LICENSE)

**A second brain for Slay the Spire 2.** It sees your hand, your deck and the enemy's next move, does the math, and puts the answer on top of the game: *play this, hit that one, you will be left with 56 HP.*

You still press every button and make every call. The arithmetic is on the house.

<img src="docs/images/hud-combat.en.png" width="560" alt="Turn plan in combat: Inflame, then Strike the middle Nibbit, then Strike the right Fuzzy Wurm Crawler; 4 HP lost, 56 left">

- ⚔️ **Plays the turn in its head** before you play it for real: order, targets, lethal, HP after the enemy hits back.
- 🃏 **Judges every offer against *your* deck**: a tier, a score and a reason you can argue with.
- 📊 **Backed by 245,000 public runs** from [Spire Codex](https://spire-codex.com) in event and route advice.
- 🔒 **Read-only and offline.** No clicks, no save edits, no network requests while you play.
- 👻 **Shows up by itself**, and clicks go straight through it into the game.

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

Start the game, accept its prompt about mods, and the first advice is waiting at Neow. Windows, Linux and details: [Installation](#installation).

## What you get, screen by screen

### ⚔️ Combat: the whole turn, worked out

Energy, block, draw, powers, relics, potions, orbs, Osty, Doom, forging: the HUD simulates your options and shows the best line it found, card by card and target by target. It knows the move scripts of **120 monsters** and all **89 encounters** of the game version it is built for, so it plans for the hit that comes *next* turn too. If the turn is deadly, survival comes first. If nothing saves you, it says so.

### 🎯 Card choices inside combat: take the right one

Pull a card from the discard pile, put one on top, discard, exhaust, upgrade: each option is put into the fight and the turn is calculated again.

<img src="docs/images/hud-choice.en.png" width="560" alt="Card choice in combat: take Backstab, it gives lethal">

### 🃏 Card rewards: take, or walk away

A tier, a score and one short reason. Your deck, relics, act and HP move the numbers, and **Skip** is a real option.

<img src="docs/images/hud-reward.en.png" width="560" alt="Card reward: Shrug It Off is tier A, Inflame and Anger are tier B, Skip is listed">

### 🔮 Neow and events: gambling with statistics

Options are ranked by how often real runs that took them went on to win, compared with the average pick, with curses, HP cost, locked and deadly options taken into account.

<img src="docs/images/hud-event.en.png" width="560" alt="Neow: Large Capsule is tier A with plus 3.0 points to win rate, Winged Boots is C, Hefty Tablet is D">

### 💰 Shop: spend it like you mean it

What to buy together for the gold you have, card removal included, and what is out of reach.

<img src="docs/images/hud-shop.en.png" width="560" alt="Shop: buy Battle Trance and remove Strike, 18 gold left">

### 🔥 Rest site and 🗺️ map: live to see the boss

Rest or upgrade, and which card. On the map: the route, the HP you can expect at the boss, elites and rests on the way.

| Rest site | Map |
|---|---|
| ![Rest site: rest for 24 HP, the boss is 2 floors away](docs/images/hud-rest.en.png) | ![Map: go left, about 36 HP at the boss](docs/images/hud-map.en.png) |

### And also

- **Potions**: when to drink one in combat, which to swap when the slots are full.
- **Relics**: relic choices and chests.
- **Cards from the deck**: what to remove, upgrade, transform or enchant.
- **Crystal Sphere**: where to click ([how it is calculated](docs/CRYSTAL-SPHERE.md)).
- **After the run**: `npm run review` finds the card choices where you and the numbers disagreed, and your habits.

### English or Russian, one key

`Ctrl+Option+L` switches the HUD at any moment. Card names stay in English, so you can look them up. If your game runs in one of 15 other languages, the HUD adds the name you see in the game.

| English | Русский |
|---|---|
| ![The same turn plan in English](docs/images/hud-combat.en.png) | ![The same turn plan in Russian](docs/images/hud-combat.ru.png) |

<sub>All pictures are the real HUD drawn from invented game states with `scripts/readme-images.js`, not screenshots of a run. They do not show translated names, because those belong to the game.</sub>

## What it can and cannot do

**It can**

- advise on card rewards, combat, card choices in combat, shops, events, Neow, rest sites, potions, relics, routes, cards from the deck and the Crystal Sphere;
- show the order of cards, the target of each and the HP you will have left;
- say when it is not sure: a plan built on an estimate is marked;
- review your finished runs;
- speak English and Russian, move wherever you drag it, get smaller, larger, more or less transparent.

**It cannot, and never will**

- play for you: it sends no clicks and no keys to the game;
- change your saves or the rules of the game;
- go online while it runs.

**Know before you install**

- **macOS on Apple Silicon is the only system it has been played on.** On Windows and Linux the automatic tests and a trial run of the installer pass, but nobody has checked it with the game yet: see [Supported systems](#supported-systems).
- **No ready-made app to download.** You need Node.js and the .NET SDK, because the mod is built on your computer.
- **Mods use separate saves.** Your normal progress is safe, but it is not visible while mods are on: see [Mods and your saves](#mods-and-your-saves).
- **Single player only.** Co-op is not supported.
- **Game updates can break it.** The mod may need a rebuild, and new or changed cards can be judged wrong until the data is updated.
- **It is an advisor, not an oracle.** The plan covers this turn and estimates the next ones. Random targets and draws are averaged.
- **Big hands take longer.** The heaviest card choice in the tests takes under a second on Apple Silicon; an unusual deck can take longer.
- **Statistics are not destiny.** They show what players pick and how often they win, not what is best for your exact run. For a rare option there may be no data.
- **Event options keep the language of the game** when the HUD is in English and the game is not.
- **OCR mode** (macOS, without the mod) is a fallback and makes mistakes.

## How it works

```
Slay the Spire 2 ──► StsHudBridge mod ──► sts-hud-state.json ──► HUD (Electron)
                     reads, never writes    a local file          calculates and draws
```

A small mod inside the game writes the visible state to a local JSON file. The HUD reads the file about three times a second and shows advice. Without the mod the HUD on macOS can still read some screens by OCR (`Ctrl+Option+A`), with much less detail. More: [docs/architecture.md](docs/architecture.md).

## Safe and fair

- **Not a bot.** The app sends no clicks or keys to the game. You make every decision.
- **Nothing in the game changes.** The mod has no patches, declares `affects_gameplay: false` and does not write saves.
- **No network while running.** No account, no analytics. The network is used only by `npm ci` during setup and by the scripts that refresh community statistics.
- **Your data stays on your computer.** What is stored and where: [docs/privacy.md](docs/privacy.md).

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
| Status | **Played with it.** Apple Silicon; Intel is not tested | **Not tested with the game.** Automatic tests only | **Not tested with the game.** Automatic tests only |
| Advice from the mod | Yes | Should work | Should work, also with the game under Proton |
| HUD position | Follows the game window | Stays where you put it on the screen | Stays where you put it on the screen |
| Dragging by the left strip | Yes | Should work | No: use `Ctrl+Alt+G` |
| OCR without the mod | Yes | No | No |
| Blur behind the card | Yes | No, the background is more solid | No, the background is more solid |
| Hotkeys | `Ctrl+Option` | `Ctrl+Alt` | `Ctrl+Alt`, X11 mode only |

What may go wrong on Windows and Linux: the installer does not find the game or its files, the game does not load the mod, the card is hidden behind the game or has a black background, a hotkey is taken by another program.

**If you try it on Windows or Linux, please [open an issue](https://github.com/IIOTPOT/sts2-hud-advisor/issues/new/choose) and say how it went, also when everything works.** Add the output of `npm run doctor`.

## Installation

1. Get the code:
   ```bash
   git clone https://github.com/IIOTPOT/sts2-hud-advisor.git
   ```
   ```bash
   cd sts2-hud-advisor
   ```
2. Close the game and run the installer. It checks the tools, installs dependencies, finds the game in your Steam libraries, builds the mod, and builds card texts and translated names from your copy of the game. It does not use `sudo` and asks before it installs anything with Homebrew (macOS).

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
| `A` | Refresh; on a screen without mod data, read it by OCR (macOS) |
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

You can also drag the HUD at any time by the strip on its left edge; a double-click there resets the position. Clicks on the rest of the card go to the game. On Linux the strip does not work: use `G`.

## Settings

Open them with `P` and the keys above, or edit `settings.json` in the project folder:

| Setting | Values | Default |
|---|---|---|
| `language` | `en`, `ru` | `en` |
| `overlay.position` | `left`, `top-center`, `top-right` | `left` |
| `overlay.scale` | 0.7 to 1.6 | 1 |
| `overlay.opacity` | 0.1 to 1; below 0.86 it matters on macOS only | 0.6 |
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

Of 120 monsters, 96 have a fully known move pattern; the other 24 choose moves at random. Random targets and random moves are calculated by their odds. When a plan relies on an estimate, the HUD says so.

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
