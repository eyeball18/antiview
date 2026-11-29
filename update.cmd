@echo off
rem Double-click to pull the latest Antiview from GitHub into this folder.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1"
pause
