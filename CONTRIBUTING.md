# Contributing

Bug reports and pull requests are welcome, in English or Russian.

## Wrong advice

This is the most useful report. Say what was on the screen, what the HUD advised, what you think is right and why. A screenshot of the game helps. Please **do not attach save files, run history or logs**: they can contain your Steam ID.

## Windows and Linux

The project is made on macOS. If you play on Windows or Linux, a report is very useful, also when everything works: the system, how the game runs (native or Proton), the output of `npm run doctor`, what works from the [table](README.md#supported-systems) and what does not.

## Pull requests

1. Set up the project: `./install.sh` (Windows: `install.cmd`). For work without the game add `--skip-mod`.
2. Keep the change small and about one thing.
3. Before you change a rule, add a test that fails without the change. For combat, add a fixture to `test/fixtures/mod-bridge/`.
4. Run `npm run check` and `npm test`. The tests must pass on Linux and Windows too: build paths with `path.join`, and check what differs between systems with a `platform` parameter (`test/platform.test.js`).

## Rules that do not change

- The app only watches. It sends no input to the game and does not change saves or memory.
- No network requests while the HUD runs. Only the data scripts may use the network.
- No personal data in the repository: no home folders, Steam IDs, seeds, saves or screenshots of real runs. `test/privacy-guard.test.js` checks a part of this.
- No game binaries or decompiled game code.

## Style

CommonJS, no TypeScript, no new runtime dependencies without a good reason. Card names stay in English in both languages. Comments may be in English or Russian.

More: [docs/development.md](docs/development.md).
