@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0server"
set "PY=%~dp0python\python.exe"
set "LAUNCHER=%~dp0谱刻启动器.exe"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"

if not exist "%PY%" (
  echo 找不到内置 Python：%PY%
  echo 请重新解压安装包，不要只单独拷贝 bat 文件。
  pause
  exit /b 1
)

rem 检查后端是否已在运行（200 则 errorlevel 0）
powershell -NoProfile -Command "try { $r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8000/api/health' -TimeoutSec 1; if($r.StatusCode -eq 200){ exit 0 } } catch {}; exit 1"

rem 已经在运行：先播原生开屏动画，再打开主界面（?nosplash=1 避免网页首屏再播一遍）
if not errorlevel 1 (
  echo 谱刻后端已经在运行，直接打开页面……
  if exist "%LAUNCHER%" (
    start "" "%LAUNCHER%" --url "http://127.0.0.1:8000/?nosplash=1"
  ) else (
    start "" "http://127.0.0.1:8000/"
  )
  exit /b 0
)

rem v0.70.0：原生启动窗先播开屏动画；后台等后端就绪后自动打开浏览器（最多 90 秒）
if exist "%LAUNCHER%" (
  start "" "%LAUNCHER%" --url "http://127.0.0.1:8000/?nosplash=1" --wait-health
) else (
  start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 180;$i++){ try { $r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8000/api/health' -TimeoutSec 1; if($r.StatusCode -eq 200){ Start-Process 'http://127.0.0.1:8000/'; break } } catch {}; Start-Sleep -Milliseconds 500 }"
)

echo.
echo  ================================================
echo   谱刻 PICKSCORE · 正在启动本地服务
echo   首次启动会加载模型，大约需要 20~60 秒……
echo   浏览器会自动打开 http://127.0.0.1:8000/
echo   关闭这个窗口即可停止谱刻
echo  ================================================
echo.

"%PY%" -m uvicorn main:app --host 0.0.0.0 --port 8000
if errorlevel 1 (
  echo.
  echo 启动失败，错误信息见上方，窗口将保留以便查看。
  pause
)