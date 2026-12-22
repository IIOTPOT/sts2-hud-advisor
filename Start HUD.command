#!/bin/bash
# Double-click in Finder to start the STS2 HUD from the project folder.
# The game can be started before or after: the HUD waits for it.
# Quit the HUD: Ctrl+Option+Q, or close this Terminal window.
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

case "$(defaults read -g AppleLocale 2>/dev/null)" in ru*) RU=1 ;; *) RU=0 ;; esac
say() { if [ "$RU" = 1 ]; then echo "$2"; else echo "$1"; fi; }
stop() { say "$1" "$2"; read -r -p "Enter… " _; exit 1; }

command -v npm >/dev/null 2>&1 || stop \
  "npm was not found. Install Node.js (for example: brew install node) and try again." \
  "Не найден npm. Установи Node.js (например: brew install node) и запусти снова."

if [ ! -d node_modules/electron ]; then
  say "First start: installing dependencies (npm ci)…" "Первый запуск: ставлю зависимости (npm ci)…"
  npm ci --no-fund --no-audit || stop "npm ci failed, see the messages above." "npm ci не удался, см. сообщения выше."
fi

say "Starting the STS2 HUD. Advice appears by itself; Ctrl+Option+A refreshes it, Ctrl+Option+Q quits." \
    "Запускаю STS2 HUD. Совет появляется сам; Ctrl+Option+A — обновить вручную, Ctrl+Option+Q — закрыть."
exec npm start
