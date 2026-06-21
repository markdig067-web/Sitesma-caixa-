@echo off
set "TASK_NAME=Sistema Caixa - Checagem de Seguranca"
set "PROJECT_DIR=%~dp0"
set "CHECK_BAT=%PROJECT_DIR%Checar seguranca diariamente.bat"

schtasks /Create /F /SC DAILY /ST 09:00 /TN "%TASK_NAME%" /TR "\"%CHECK_BAT%\""

echo.
echo Checagem diaria configurada para 09:00.
echo Relatorios: %PROJECT_DIR%data\security-reports
pause
