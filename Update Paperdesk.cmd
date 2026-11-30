@echo off
setlocal DisableDelayedExpansion
rem Parse the whole block before the updater replaces these command files.
(
  call "%~dp0Install Paperdesk.cmd" --update
  exit /b
)
