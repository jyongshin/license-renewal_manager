@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
if not exist "%~dp0node_modules\electron\dist\electron.exe" goto missing
if not exist "%~dp0dist\main\index.cjs" goto missing
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." --sample
exit /b

:missing
echo Run npm ci and npm run build from the project folder first.
pause
exit /b 1
