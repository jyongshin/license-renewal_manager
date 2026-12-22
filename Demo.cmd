@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
if not exist "%~dp0node_modules\electron\dist\electron.exe" goto missing
if not exist "%~dp0dist\demo\main.cjs" goto missing
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0dist\demo\main.cjs"
exit /b

:missing
echo Run npm ci and npm run demo from the project folder first.
pause
exit /b 1
