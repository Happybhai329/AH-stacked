@echo off
cd /d "%~dp0"
if exist "%~dp0node_runtime\node-v20.18.0-win-x64\node.exe" (
    set "PATH=%~dp0node_runtime\node-v20.18.0-win-x64;%PATH%"
)
echo Starting Next.js frontend on http://localhost:3000
echo Make sure the Express backend is running (start-backend.bat) or run "npm run dev" at root.
echo.
cd apps\frontend
call npm run dev
pause
