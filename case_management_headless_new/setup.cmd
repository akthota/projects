@echo off
setlocal enabledelayedexpansion

echo.
echo ============================================================
echo  Headless Case Management -- Bootstrap (Windows CMD)
echo ============================================================
echo.

:: ── 1. Copy .env.example to .env ─────────────────────────────
if not exist ".env" (
    copy ".env.example" ".env" >nul
    echo [1/5] Created .env from .env.example
    echo       ^> Edit .env and set DATABASE_URL before continuing.
    echo.
    pause
) else (
    echo [1/5] .env already exists -- skipping copy
)

:: ── 2. Install dependencies ───────────────────────────────────
echo.
echo [2/5] Installing npm dependencies...
call npm install
if errorlevel 1 (
    echo ERROR: npm install failed. Check your Node.js installation.
    exit /b 1
)

:: ── 3. Generate Prisma client ─────────────────────────────────
echo.
echo [3/5] Generating Prisma client...
call npx prisma generate
if errorlevel 1 (
    echo ERROR: prisma generate failed.
    exit /b 1
)

:: ── 4. Run database migrations ────────────────────────────────
echo.
echo [4/5] Running database migrations...
call npx prisma migrate dev --name init
if errorlevel 1 (
    echo ERROR: prisma migrate dev failed.
    echo        Ensure DATABASE_URL in .env points to a running PostgreSQL instance.
    exit /b 1
)

:: ── 5. Start dev server ───────────────────────────────────────
echo.
echo [5/5] Starting development server...
echo       Server will be available at http://localhost:3000
echo       Press Ctrl+C to stop.
echo.
call npm run dev
