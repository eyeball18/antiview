@echo off
rem Started by Chrome/Edge when the popup's Update button is pressed.
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0host.ps1" %*
