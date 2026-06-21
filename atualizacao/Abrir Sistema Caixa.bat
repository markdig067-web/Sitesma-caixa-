@echo off
setlocal

cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js nao encontrado.
  echo.
  echo Instale o Node.js LTS em https://nodejs.org e depois abra este arquivo novamente.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Instalando dependencias do sistema...
  echo Isso pode demorar alguns minutos na primeira vez.
  echo.
  call npm install
  if errorlevel 1 (
    echo.
    echo Nao foi possivel instalar as dependencias.
    pause
    exit /b 1
  )
)

echo Iniciando o Sistema de Caixa...
echo.
echo Quando terminar de usar, feche esta janela para encerrar o sistema.
echo.

start "" "http://localhost:3000"
call npm start

endlocal
