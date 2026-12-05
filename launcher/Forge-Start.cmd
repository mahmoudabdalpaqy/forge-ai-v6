@echo off
rem Double-click to start Forge's desktop helper. Nothing to install by hand and no admin rights needed.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0forge-bootstrap.ps1" %*
if errorlevel 1 pause
