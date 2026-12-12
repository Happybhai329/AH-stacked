@echo off
cd /d "%~dp0"
if exist "%~dp0node_runtime\node-v20.18.0-win-x64\node.exe" (
    set "PATH=%~dp0node_runtime\node-v20.18.0-win-x64;%PATH%"
)
echo Starting Unified Express Backend on http://localhost:10000
echo.
if not exist "server\node_modules" (
    echo Installing server dependencies...
    call npm --prefix server install
)
node server/index.js
echo.
echo Backend stopped.
pause
