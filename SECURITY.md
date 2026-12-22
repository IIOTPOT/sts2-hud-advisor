# Security

## Reporting

Report a vulnerability privately: the **Security** tab of this repository, then **Report a vulnerability**. Please do not open a public issue. Only the latest version is supported.

## What the app can do

- The HUD reads files of the game (state file, saves, run history) and can capture the game window for OCR. It writes only to its own folder and on macOS, a small cache in `~/Library/Caches/sts2-local-hud-advisor`.
- The mod runs inside the game process. It reads the game state and writes one file, `sts-hud-state.json`.
- Neither opens network connections or sends input to the game.
- Setup downloads npm packages, Electron included, and builds the mod from the source in this repository.

Breaking any of these statements is a security bug. What is stored: [docs/privacy.md](docs/privacy.md).
