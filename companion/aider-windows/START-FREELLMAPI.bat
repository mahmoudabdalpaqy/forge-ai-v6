@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-aider.ps1" -Mode FreeLLMAPI
pause
