@echo off
cd /d "%~dp0"
pwsh -NoProfile -ExecutionPolicy Bypass -File "ÍÆËÍµ½GitHub.ps1" %*
echo.
pause
