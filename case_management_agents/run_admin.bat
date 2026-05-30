@echo off
REM ============================================================
REM  Planning Admin Agent
REM  Deploys a case type definition for a specific domain.
REM
REM  Usage:
REM    run_admin.bat <domain> "<instruction>"
REM
REM  Examples:
REM    run_admin.bat insurance "Create an insurance claim case with Intake, Investigation, Decision, and Payout stages"
REM    run_admin.bat it-support "Create an IT incident case with Triage, Investigation, Resolution, and Post-Mortem stages"
REM    run_admin.bat healthcare "Create a patient referral case with Referral, Assessment, Treatment, and Discharge stages"
REM ============================================================

if "%~1"=="" (
    echo Usage: run_admin.bat ^<domain^> "^<instruction^>"
    echo.
    echo Example:
    echo   run_admin.bat insurance "Create an insurance claim case with Intake, Investigation, Decision, and Payout stages"
    exit /b 1
)

if "%~2"=="" (
    echo Usage: run_admin.bat ^<domain^> "^<instruction^>"
    echo.
    echo You must provide an instruction describing the case type to create.
    exit /b 1
)

py planning_admin_agent.py %1 %2
