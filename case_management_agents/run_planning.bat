@echo off
REM ============================================================
REM  Planning Agent
REM  Identifies the case type and creates a case instance.
REM
REM  Usage:
REM    run_planning.bat <domain> "<situation>"
REM
REM  Examples:
REM    run_planning.bat insurance "Customer Jane Doe (policy #INS-2024-9982) is reporting a flood damage claim at 45 Maple Avenue, Austin TX. Estimated loss $12,500."
REM    run_planning.bat it-support "Production API server prod-api-03 is down since 02:14 UTC. Error rate 100%, 2000 users affected. Engineer: Bob Smith."
REM    run_planning.bat healthcare "Patient John Richards referred by Dr. Adams for cardiology assessment. DOB: 1965-04-22, NHS: 123 456 7890."
REM ============================================================

if "%~1"=="" (
    echo Usage: run_planning.bat ^<domain^> "^<situation^>"
    echo.
    echo Example:
    echo   run_planning.bat insurance "Customer Jane Doe is reporting a flood damage claim..."
    exit /b 1
)

if "%~2"=="" (
    echo Usage: run_planning.bat ^<domain^> "^<situation^>"
    echo.
    echo You must provide a description of the situation to open a case for.
    exit /b 1
)

py planning_agent.py %1 %2
