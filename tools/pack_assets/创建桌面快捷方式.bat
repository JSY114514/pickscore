@echo off
chcp 65001 >nul
setlocal
set "PS_ROOT=%~dp0"
powershell -NoProfile -Command "$root=$env:PS_ROOT; $ws=New-Object -ComObject WScript.Shell; $lnk=$ws.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\谱刻 PICKSCORE.lnk'); $lnk.TargetPath=$root + '启动谱刻.bat'; $lnk.WorkingDirectory=$root; $lnk.IconLocation=$root + '谱刻.ico'; $lnk.Description='谱刻 PICKSCORE · 把声音变成谱子'; $lnk.Save(); Write-Host '已创建桌面快捷方式：谱刻 PICKSCORE'"
echo.
pause