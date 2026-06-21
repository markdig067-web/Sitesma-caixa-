@echo off
setlocal

cd /d "%~dp0"

set "PACKAGE_NAME=atualizacao-sistema-caixa.zip"
set "TEMP_DIR=%TEMP%\sistema-caixa-atualizacao"

echo Criando pacote de atualizacao sem dados do banco...
echo.

if exist "%TEMP_DIR%" (
  rmdir /s /q "%TEMP_DIR%"
)

mkdir "%TEMP_DIR%"

robocopy "%CD%" "%TEMP_DIR%" /E /XD data node_modules .git /XF "%PACKAGE_NAME%" >nul
if errorlevel 8 (
  echo Nao foi possivel preparar os arquivos da atualizacao.
  pause
  exit /b 1
)

if exist "%PACKAGE_NAME%" (
  del "%PACKAGE_NAME%"
)

powershell -NoProfile -Command "Compress-Archive -Path '%TEMP_DIR%\*' -DestinationPath '%CD%\%PACKAGE_NAME%' -Force"
if errorlevel 1 (
  echo Nao foi possivel criar o arquivo ZIP.
  pause
  exit /b 1
)

rmdir /s /q "%TEMP_DIR%"

echo Pacote criado:
echo %CD%\%PACKAGE_NAME%
echo.
echo Esse ZIP nao inclui a pasta data, entao nao leva nem apaga estoque, vendas, caixa ou usuarios.
echo.
pause

endlocal
