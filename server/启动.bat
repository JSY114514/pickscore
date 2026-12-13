@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   拾谱 后端
echo   地址 http://127.0.0.1:8000/pickscore.html
echo   关掉这个窗口就是停止服务
echo ============================================
start "" cmd /c "timeout /t 4 >nul && start http://127.0.0.1:8000/pickscore.html"
".venv\Scripts\python.exe" -m uvicorn main:app --host 127.0.0.1 --port 8000
pause