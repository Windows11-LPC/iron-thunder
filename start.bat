@echo off
setlocal
cd /d "%~dp0"
set PORT=8080

where python >nul 2>nul
if not errorlevel 1 goto :havepy
where py >nul 2>nul
if not errorlevel 1 goto :havepy2
echo.
echo   Python 3 was not found in PATH.
echo   Install Python, or serve this folder with another static server:
echo     npx serve .
echo.
pause
goto :eof

:havepy2
set PY=py
goto :run
:havepy
set PY=python

:run
echo.
echo   IRON THUNDER
echo   Battle server: http://127.0.0.1:%PORT%/
echo   Room launcher bridge starts in the background (game -> ?? -> ????).
echo   Press Ctrl+C to stop the battle server.
echo.
start "" /min %PY% server\launcher.py 8125
%PY% serve.py %PORT%
goto :eof