@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   拾谱 后端
echo   本机地址 http://127.0.0.1:8000/
echo   手机连接：同一 Wi-Fi 下打开桌面端「连接电脑」里显示的局域网地址
echo   （首次启动若弹出 Windows 防火墙提示，请勾选「专用网络」并允许）
echo   关掉这个窗口就是停止服务
echo ============================================
start "" cmd /c "timeout /t 4 >nul && start http://127.0.0.1:8000/"
".venv\Scripts\python.exe" -m uvicorn main:app --host 0.0.0.0 --port 8000
pause