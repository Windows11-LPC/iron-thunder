@echo off
cd /d "%~dp0"
echo.
echo   IRON THUNDER server (Python)
echo   Open: http://<this-ip>:8124/   (friends via Radmin VPN)
echo   Press Ctrl+C to stop.
echo.
python server\server.py 8124
if errorlevel 1 py server\server.py 8124
pause