@echo off
REM ============================================================
REM  Specialist Agent
REM  Progresses a case instance through all its stages.
REM
REM  Usage:
REM    run_specialist.bat <case_instance_id> <domain>
REM
REM  Examples:
REM    run_specialist.bat cm_abc12345 insurance
REM    run_specialist.bat cm_xyz98765 it-support
REM    run_specialist.bat cm_def45678 healthcare
REM
REM  The case_instance_id is returned by the Planning Agent.
REM ============================================================

if "%~1"=="" (
    echo Usage: run_specialist.bat ^<case_instance_id^> ^<domain^>
    echo.
    echo Example:
    echo   run_specialist.bat cm_abc12345 insurance
    exit /b 1
)

if "%~2"=="" (
    echo Usage: run_specialist.bat ^<case_instance_id^> ^<domain^>
    echo.
    echo You must provide the domain the case belongs to.
    exit /b 1
)

py specialist_agent.py %1 %2
