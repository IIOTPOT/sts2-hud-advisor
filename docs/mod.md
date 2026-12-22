# The StsHudBridge mod

A read-only mod for Slay the Spire 2 that writes the visible game state to `sts-hud-state.json` in the data folder of the game. Other tools can use the file too.

| System | Data folder |
|---|---|
| macOS | `~/Library/Application Support/SlayTheSpire2/` |
| Windows | `%APPDATA%\SlayTheSpire2\` (not tested) |
| Linux | `~/.local/share/SlayTheSpire2/`; under Proton, the Windows folder in `steamapps/compatdata/2868840/pfx/` (not tested) |

It has no Harmony patches, does not write saves, does not use the network and declares `affects_gameplay: false`.

## Build and install

```bash
npm run mod
```

The script finds the game in your Steam libraries, builds against its `sts2.dll` and installs two files to `mods/StsHudBridge/` next to the executable of the game:
`SlayTheSpire2.app/Contents/MacOS/mods/StsHudBridge/` on macOS, `Slay the Spire 2/mods/StsHudBridge/` on Windows and Linux. `./mod/build.sh` does the same. You need the .NET SDK (9 or 10), but not Godot.

| Variable | Meaning |
|---|---|
| `STS2GamePath` | Another game location: `<…>/SlayTheSpire2.app/Contents`, or the game folder on Windows and Linux |
| `MODS_DIR` | Install to this folder instead of the game |

A Steam update of the game can remove the `mods` folder, so run the script after every update. A running game keeps the old version until it restarts; on Windows close it first, because it locks the file.

If somebody gives you a built mod, `npm run mod -- --from <folder>` installs it without the .NET SDK. A mod is code that runs on your computer, so use only sources you trust.

## The file

```json
{
  "schema": "sts-hud-bridge/0.3.17",
  "mod": { "id": "StsHudBridge", "version": "0.3.17" },
  "affects_gameplay": false,
  "ts": 1797700000000,
  "seq": 42,
  "inRun": true,
  "screenType": "card_reward",
  "run": { "characterId": "CHARACTER.IRONCLAD", "act": 1, "floor": 3, "hp": 62, "maxHp": 80, "gold": 131, "deck": [], "relics": [], "potions": [] },
  "cardReward": { "cards": [], "canSkip": true },
  "debug": []
}
```

- `ts` is Unix time in milliseconds. A file older than 10 seconds means the game is closed or the mod is not running.
- The file is replaced atomically, so a reader never sees half of it.
- Each screen has its own block: `cardReward`, `cardChoice`, `relicChoice`, `shop`, `event`, `combat`, `rest`, `rewards`, `map`, `deckSelect`, `crystalSphere`.
- `debug` lists fields that the mod could not read. `api-drift` there means that a game update renamed something.

The fields are described in [mod/README.md](../mod/README.md) (in Russian); the newest ones are described in the comments of `mod/Snapshot.cs`. Examples: `test/fixtures/mod-bridge/`.

To watch the file live with advice in the terminal:

```bash
node scripts/mod-bridge-watch.js
```

`npm run perf` measures the load of the mod and the HUD.
