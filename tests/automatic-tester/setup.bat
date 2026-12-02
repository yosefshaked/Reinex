@echo off
setlocal enabledelayedexpansion
title Reinex - Automatic Tester Setup
cd /d "%~dp0"
set "SUPABASE_TELEMETRY_DISABLED=1"
set "TESTER_ROOT=%CD%"

echo.
echo =====================================================
echo   Reinex Automatic Tester - Setup
echo =====================================================
echo.

REM == 1. Node.js ==
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install from https://nodejs.org/
    pause & exit /b 1
)
for /f "tokens=*" %%v in ('node -v') do echo [OK] Node %%v

REM == 2. Docker ==
where docker >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Docker not found. Install Docker Desktop from https://www.docker.com/
    pause & exit /b 1
)
docker info >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Docker is not running. Start Docker Desktop and try again.
    pause & exit /b 1
)
echo [OK] Docker is running

REM == 3. Supabase ==
echo.
echo Checking Supabase...
where supabase >nul 2>&1
if errorlevel 1 (
    echo [ERROR] The Supabase CLI is required to configure local S3 storage.
    echo        Install CLI: https://supabase.com/docs/guides/cli
    exit /b 1
)

set "SUPABASE_STATUS_LOG=%TEMP%\reinex-supabase-status-%RANDOM%.log"
pushd "%TESTER_ROOT%"
call supabase status > "%SUPABASE_STATUS_LOG%" 2>&1
set "SUPABASE_STATUS_ERROR=%ERRORLEVEL%"
popd

if "%SUPABASE_STATUS_ERROR%"=="0" (
    echo [OK] Supabase already running
    if exist "%SUPABASE_STATUS_LOG%" del "%SUPABASE_STATUS_LOG%" >nul 2>&1
    goto :after_supabase
)

echo [WARN] supabase status failed from automatic-tester:
echo        %TESTER_ROOT%
echo.
if exist "%SUPABASE_STATUS_LOG%" (
    type "%SUPABASE_STATUS_LOG%"
    del "%SUPABASE_STATUS_LOG%" >nul 2>&1
) else (
    echo        No status output was captured.
)
echo.
if not exist "%TESTER_ROOT%\supabase\config.toml" (
    echo Supabase config is missing. Creating automatic-tester project config...
    pushd "%TESTER_ROOT%"
    call supabase init --force
    set "SUPABASE_INIT_ERROR=!ERRORLEVEL!"
    popd
    if not "!SUPABASE_INIT_ERROR!"=="0" (
        echo.
        echo [ERROR] supabase init failed. See the message above.
        pause & exit /b 1
    )
)

echo Starting the local tester Supabase stack...
call supabase start >nul
if errorlevel 1 exit /b 1

echo Verifying Supabase after startup...
pushd "%TESTER_ROOT%"
call supabase status >nul
set "SUPABASE_STATUS_ERROR=%ERRORLEVEL%"
popd
if not "%SUPABASE_STATUS_ERROR%"=="0" (
    echo.
    echo [ERROR] Supabase still is not available. See the message above.
    pause & exit /b 1
)
echo [OK] Supabase is running

:after_supabase

REM == 5. npm install ==
echo.
echo Installing npm dependencies...
call npm install
if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause & exit /b 1
)
echo [OK] Dependencies installed

call node setup-storage.js
if errorlevel 1 exit /b 1
powershell -NoProfile -ExecutionPolicy Bypass -File "%TESTER_ROOT%\setup-functions.ps1"
if errorlevel 1 exit /b 1

REM == 4. Reinex app ==
echo.
echo Checking Reinex app (port 4280 or 5173)...
curl -sf --max-time 2 http://localhost:4280/api/config >nul 2>&1
if not errorlevel 1 (
    echo [OK] App is running on port 4280
    goto :after_app
)
curl -sf --max-time 2 http://127.0.0.1:5173/ >nul 2>&1
if not errorlevel 1 goto :after_app
curl -sf --max-time 2 http://localhost:5173/ >nul 2>&1
if not errorlevel 1 (
    echo [OK] App is running on port 5173
    goto :after_app
)

echo Starting the local frontend...
pushd "%~dp0..\.."
start "Reinex Dev" /min cmd /c "npm run dev"
popd
for /l %%i in (1,1,60) do (
    curl -sf --max-time 2 http://localhost:5173/api/config >nul 2>&1 && goto :after_app
    ping -n 2 127.0.0.1 >nul
)
echo [ERROR] Frontend did not become ready.
exit /b 1

:after_app

REM == 6. Playwright browsers ==
echo.
echo Installing Playwright browser binaries...
call npm run setup:browsers
if errorlevel 1 (
    echo [ERROR] Playwright browser setup failed.
    pause & exit /b 1
)
echo [OK] Playwright ready

REM == 7. Auto-configure (schema + users + .env) ==
echo.
echo Running setup.js...
call node setup.js
if errorlevel 1 (
    echo.
    echo [ERROR] setup.js failed. See the output above for details.
    exit /b 1
) else (
    echo [OK] Setup complete - .env is ready
)

REM == 8. Done ==
echo.
echo =====================================================
echo   Ready!
echo =====================================================
echo.
echo   Run tests:       node runner.js --all --headed
echo   One script:      node runner.js --script student-lifecycle --headed
echo   Validate only:   node runner.js --validate
echo.
if /i "%~1"=="--all" goto :run_all
set /p RUN_NOW=Run all tests now? [Y/N]:
if /i "!RUN_NOW!"=="Y" (
    echo.
    goto :run_all
)

echo.
pause
exit /b 0

:run_all
call npm run test:headed -- --no-stop-on-fail
exit /b %ERRORLEVEL%
