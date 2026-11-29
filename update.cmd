@echo off
rem Double-click to pull the latest Antiview from GitHub into this folder.
rem Also sets up the popup's one-click Update button.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1"
pause
