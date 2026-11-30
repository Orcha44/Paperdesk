@echo off
cd /d "%~dp0"
if exist ".runtime\node\node.exe" set "PATH=%~dp0.runtime\node;%PATH%"
where node >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 24 LTS from https://nodejs.org and try again.
  pause
  exit /b 1
)
node scripts\start-local.mjs
if errorlevel 1 pause
