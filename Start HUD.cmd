@echo off
rem Double-click to start the STS2 HUD from the project folder.
rem The game can be started before or after: the HUD waits for it.
rem Quit the HUD: Ctrl+Alt+Q, or close this window.
setlocal
cd /d "%~dp0"
where npm >nul 2>nul
if errorlevel 1 (
  echo npm was not found. Install Node.js from https://nodejs.org and try again.
  pause
  exit /b 1
)
if not exist "node_modules\electron" (
  echo First start: installing dependencies ^(npm ci^)...
  call npm ci --no-fund --no-audit
  if errorlevel 1 (
    echo npm ci failed, see the messages above.
    pause
    exit /b 1
  )
)
echo Starting the STS2 HUD. Advice appears by itself; Ctrl+Alt+Q quits.
call npm start
if errorlevel 1 pause
