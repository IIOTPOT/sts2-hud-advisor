# Contributing

Bug reports and pull requests are welcome, in English or Russian.

## Wrong advice

This is the most useful report. Say what was on the screen, what the HUD advised, what you think is right and why. A screenshot of the game helps. Please **do not attach save files, run history or logs**: they can contain your Steam ID.

## Pull requests

1. Set up the project: `./install.sh`. For work without the game: `./install.sh --skip-mod`.
2. Keep the change small and about one thing.
3. Before you change a rule, add a test that fails without the change. For combat, add a fixture to `test/fixtures/mod-bridge/`.
4. Run `npm run check` and `npm test`.

## Rules that do not change

- The app only watches. It sends no input to the game and does not change saves or memory.
- No network requests while the HUD runs. Only the data scripts may use the network.
- No personal data in the repository: no home folders, Steam IDs, seeds, saves or screenshots of real runs. `test/privacy-guard.test.js` checks a part of this.
- No game binaries or decompiled game code.

## Style

CommonJS, no TypeScript, no new runtime dependencies without a good reason. Card names stay in English in both languages. Comments may be in English or Russian.

More: [docs/development.md](docs/development.md).
