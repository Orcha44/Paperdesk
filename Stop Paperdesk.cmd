@echo off
cd /d "%~dp0"
if exist ".runtime\node\node.exe" set "PATH=%~dp0.runtime\node;%PATH%"
node scripts\stop-local.mjs
if errorlevel 1 pause
