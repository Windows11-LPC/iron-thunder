@echo off
cd /d "%~dp0"
echo.
echo   IRON THUNDER launcher bridge  (starts room server on demand)
echo   Keep this window open while playing.
echo.
python server\launcher.py 8125
if errorlevel 1 py server\launcher.py 8125
pause