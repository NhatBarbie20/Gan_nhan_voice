@echo off
setlocal EnableExtensions

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"
cd /d "%ROOT_DIR%"

echo ============================================================
echo   VoiceLabel Studio - Local Dev Launcher
echo ============================================================

where uv >nul 2>&1
if errorlevel 1 (
    echo [ERROR] 'uv' was not found in PATH. Please install uv first.
    echo         https://docs.astral.sh/uv/
    pause
    exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
    echo [ERROR] 'npm' was not found in PATH. Please install Node.js first.
    pause
    exit /b 1
)

if not exist "%ROOT_DIR%\.env" (
    if exist "%ROOT_DIR%\.env.example" (
        echo [INFO] Creating .env from .env.example...
        copy /Y "%ROOT_DIR%\.env.example" "%ROOT_DIR%\.env" >nul
    )
)

if not exist "%ROOT_DIR%\.venv\Scripts\python.exe" (
    echo [INFO] .venv not found. Running 'uv sync'...
    call uv sync
    if errorlevel 1 (
        echo [ERROR] 'uv sync' failed.
        pause
        exit /b 1
    )
)

if not exist "%ROOT_DIR%\frontend\node_modules" (
    echo [INFO] frontend\node_modules not found. Running 'npm install'...
    pushd "%ROOT_DIR%\frontend"
    call npm install
    if errorlevel 1 (
        popd
        echo [ERROR] 'npm install' failed.
        pause
        exit /b 1
    )
    popd
)

echo [INFO] Starting Backend API on http://127.0.0.1:8000 ...
start "VoiceLabel Backend (:8000)" /D "%ROOT_DIR%" cmd /k "uv run uvicorn voice_api.main:app --reload --host 127.0.0.1 --port 8000 --app-dir backend/src"

echo [INFO] Waiting for Backend /health (up to 15s)...
powershell -NoProfile -Command "$deadline=(Get-Date).AddSeconds(15); while((Get-Date) -lt $deadline){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8000/health' -TimeoutSec 2; if($r.StatusCode -eq 200){ exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }; exit 0"

echo [INFO] Starting Frontend Dev Server on http://localhost:5173 ...
start "VoiceLabel Frontend (:5173)" /D "%ROOT_DIR%\frontend" cmd /k "npm run dev"

echo.
echo Both services are launching in separate windows:
echo   - Frontend UI  : http://localhost:5173
echo   - User Guide   : http://localhost:5173/guide
echo   - Backend API  : http://localhost:8000/docs
echo   - Health Check : http://localhost:8000/health
echo.
echo Close the two service windows to stop them.
endlocal
exit /b 0
