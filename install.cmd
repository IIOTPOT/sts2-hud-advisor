@echo off
rem STS2 HUD: one-step setup for Windows. The work is done by scripts\install.js.
rem Options: install.cmd --help
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.12 or newer is required: https://nodejs.org
  echo or: winget install OpenJS.NodeJS.LTS   ^(then open a new window^)
  pause
  exit /b 1
)
node scripts\install.js %*
set RESULT=%ERRORLEVEL%
rem Keep the window open after a double-click; not when options are given.
if "%~1"=="" pause
exit /b %RESULT%
