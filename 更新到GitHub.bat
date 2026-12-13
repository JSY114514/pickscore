@echo off
chcp 65001 >nul
cd /d "%~dp0"
pwsh -NoProfile -ExecutionPolicy Bypass -File "推送到GitHub.ps1"
echo.
pause