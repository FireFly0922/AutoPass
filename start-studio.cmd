@echo off
cd /d "%~dp0"
title Handwriting Report Studio
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:8787/api/health' | Out-Null; exit 0 } catch { exit 1 }" >nul 2>nul
if not errorlevel 1 (
  start "" "http://127.0.0.1:8787"
  exit /b 0
)
node studio\server.js --open
pause
